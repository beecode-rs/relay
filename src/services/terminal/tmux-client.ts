import { constant } from '@/constants/constant';

// Which tmux client is this app's own: the one on the terminal of its
// interactive shell. SSH never names that terminal to the client, so it is
// read once per connection from the server's process table. The exec that
// reads it shares the connection with the shell, so both hang under the
// connection's own sshd process, an ancestor that no other connection, no
// other device's terminal and no zombie client of a dropped connection has
// in common with them. Until it is known, client scripts fall back to the
// newest client, which is this shell's only while nothing attached after it.

const DEV_PREFIX = '/dev/';
const PROCESS_PREFIX = 'R:';
const PROCESS_ROW_PATTERN = /^(\d+)\s+(\d+)\s+(\S+)$/;
const SELF_PID_PATTERN = /^self=(\d+)$/;
// How ps prints a process without a terminal: `?` on Linux and the BSDs,
// `??` on macOS, `-` elsewhere.
const NO_TTY_PATTERN = /^[-?]+$/;
// A terminal as ps names it (pts/3, ttys003, tty1). It is embedded in a
// shell script as it is, so anything else is no terminal this app can use.
const TTY_NAME_PATTERN = /^[A-Za-z0-9_/-]+$/;

export type TmuxProcessRow = {
  parentPid: number;
  pid: number;
  // Empty for a process without a terminal, the asking exec included.
  tty: string;
};

export type TmuxProcessSnapshot = {
  processRows: TmuxProcessRow[];
  // Null when the run did not name itself, so there is no ancestry to go by.
  selfPid: number | null;
};

type Meeting = {
  // Hops from the asking exec up to the ancestor both processes share.
  ownHops: number;
  // Hops from the other process up to that ancestor.
  rowHops: number;
};

export const tmuxClientUtil = {
  // One exec names the asking shell and lists every process with its parent
  // and terminal. ps errors go to /dev/null and the trailing true keeps the
  // exit code at 0, so a ps that cannot print these columns (busybox) yields
  // no rows and leaves the terminal unknown.
  toOwnTtyScript(): string {
    return `sh -c '${constant.tmux.pathPrelude} echo self=$$; ps ax -o pid=,ppid=,tty= 2>/dev/null | sed "s/^ */${PROCESS_PREFIX}/"; true'`;
  },

  parse(params: { stdout: string }): TmuxProcessSnapshot {
    const lines = tmuxClientUtil._toLines(params.stdout);

    return {
      processRows: tmuxClientUtil._toProcessRows({ lines }),
      selfPid: tmuxClientUtil._toSelfPid({ lines }),
    };
  },

  // The terminal of this connection's shell: among the processes with a
  // terminal, the one that meets the asking exec's ancestry soonest. Another
  // connection and another device's terminal meet it only further up, at
  // the sshd listener or at init, which is never taken for an ancestor. A
  // pseudo terminal some program started below the shell (script, expect)
  // shares the same ancestor but sits further from it, so the shell wins.
  // Null when no process of this connection shows a terminal.
  toOwnTty(params: { snapshot: TmuxProcessSnapshot }): string | null {
    const { processRows, selfPid } = params.snapshot;
    if (selfPid === null) {
      return null;
    }
    const parentByPid = tmuxClientUtil._toParentByPid({ processRows });
    const ownAncestorHops = tmuxClientUtil._toAncestorHops({ parentByPid, pid: selfPid });
    const candidates = processRows.flatMap((row) => {
      if (row.tty === '') {
        return [];
      }
      const meeting = tmuxClientUtil._toMeeting({ ownAncestorHops, parentByPid, pid: row.pid });

      return meeting === null ? [] : [{ meeting, tty: row.tty }];
    });
    const best = candidates.reduce<(typeof candidates)[number] | null>((bestCandidate, candidate) => {
      if (bestCandidate === null || tmuxClientUtil._isNearerMeeting({ base: bestCandidate.meeting, candidate: candidate.meeting })) {
        return candidate;
      }

      return bestCandidate;
    }, null);

    return best?.tty ?? null;
  },

  // tmux reports a client terminal as its path (/dev/pts/3) and ps as its
  // name (pts/3); both name the same device.
  toTtyName(tty: string): string {
    return tty.startsWith(DEV_PREFIX) ? tty.slice(DEV_PREFIX.length) : tty;
  },

  toTtyPath(tty: string): string {
    return tty.startsWith('/') ? tty : `${DEV_PREFIX}${tty}`;
  },

  isSameTty(left: string, right: string): boolean {
    return tmuxClientUtil.toTtyName(left) === tmuxClientUtil.toTtyName(right);
  },

  // Every ancestor of the pid with its distance, up to
  // constant.tmux.ownClient.maxParentHops, never past pid 1 (init, launchd)
  // and never around a process table that loops.
  _toAncestorHops(params: { parentByPid: ReadonlyMap<number, number>; pid: number }): Map<number, number> {
    const ancestorHops = new Map<number, number>();
    let currentPid = params.pid;
    for (let hopCount = 1; hopCount <= constant.tmux.ownClient.maxParentHops; hopCount += 1) {
      currentPid = params.parentByPid.get(currentPid) ?? 0;
      if (currentPid <= 1 || ancestorHops.has(currentPid)) {
        break;
      }
      ancestorHops.set(currentPid, hopCount);
    }

    return ancestorHops;
  },

  // The first ancestor of the pid that is an ancestor of the asking exec too,
  // with the distance of both, or null when the two lines never meet.
  _toMeeting(params: {
    ownAncestorHops: ReadonlyMap<number, number>;
    parentByPid: ReadonlyMap<number, number>;
    pid: number;
  }): Meeting | null {
    let currentPid = params.pid;
    for (let rowHops = 0; rowHops <= constant.tmux.ownClient.maxParentHops; rowHops += 1) {
      const ownHops = params.ownAncestorHops.get(currentPid);
      if (ownHops !== undefined) {
        return { ownHops, rowHops };
      }
      currentPid = params.parentByPid.get(currentPid) ?? 0;
      if (currentPid <= 1) {
        return null;
      }
    }

    return null;
  },

  // Nearer to the asking exec wins; of two equally near, the one that sits
  // nearer to the shared ancestor.
  _isNearerMeeting(params: { base: Meeting; candidate: Meeting }): boolean {
    const { base, candidate } = params;
    if (candidate.ownHops !== base.ownHops) {
      return candidate.ownHops < base.ownHops;
    }

    return candidate.rowHops < base.rowHops;
  },

  _toSelfPid(params: { lines: string[] }): number | null {
    const matched = params.lines
      .map((line) => {
        return SELF_PID_PATTERN.exec(line);
      })
      .find((match) => {
        return match !== null;
      });

    return matched === null || matched === undefined ? null : Number.parseInt(matched[1] ?? '', 10);
  },

  _toParentByPid(params: { processRows: TmuxProcessRow[] }): Map<number, number> {
    return new Map(
      params.processRows.map((row): [number, number] => {
        return [row.pid, row.parentPid];
      })
    );
  },

  // Only a row of a pid, its parent and a terminal name is a process: a ps
  // that cannot print these columns prints usage or other columns, none of
  // which parse, so an unusable process table yields no rows.
  _toProcessRows(params: { lines: string[] }): TmuxProcessRow[] {
    return params.lines
      .filter((line) => {
        return line.startsWith(PROCESS_PREFIX);
      })
      .map((line) => {
        return PROCESS_ROW_PATTERN.exec(line.slice(PROCESS_PREFIX.length).trim());
      })
      .filter((match): match is RegExpExecArray => {
        return match !== null;
      })
      .map((match) => {
        const pid = Number.parseInt(match[1] ?? '', 10);
        const parentPid = Number.parseInt(match[2] ?? '', 10);
        const tty = match[3] ?? '';

        return {
          parentPid,
          pid,
          tty: NO_TTY_PATTERN.test(tty) || !TTY_NAME_PATTERN.test(tty) ? '' : tty,
        };
      })
      .filter((row) => {
        return row.pid > 0;
      });
  },

  _toLines(stdout: string): string[] {
    return stdout.split('\n').map((line) => {
      return line.replace(/\r$/, '');
    });
  },
};
