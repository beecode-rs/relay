import { constant } from '@/constants/constant';

// Session names can never contain ':' (tmux replaces it), so ':' separates
// the fields and the session name comes last. A path may contain ':' as well,
// so the fields between the activity and the name are rejoined into it.
const FIELD_SEPARATOR = ':';
const PANE_PREFIX = 'P:';
const PROCESS_PREFIX = 'R:';
const PROCESS_ROW_PATTERN = /^(\d+)\s+(\d+)$/;

const PANE_FORMAT = 'P:#{pane_pid}:#{session_activity}:#{pane_current_path}:#{session_name}';

export type TmuxLocateMatchSource = 'pid' | 'cwd';

export type TmuxLocatePaneRow = {
  // In seconds, as tmux reports session_activity.
  activity: number;
  currentPath: string;
  pid: number;
  sessionName: string;
};

export type TmuxLocateSnapshot = {
  paneRows: TmuxLocatePaneRow[];
  parentByPid: ReadonlyMap<number, number>;
};

// The pane that answered a lookup, and on what grounds: 'pid' is certain,
// 'cwd' is the fallback and a guess, since any pane may sit in a directory.
export type TmuxLocatedSession = { matchedBy: TmuxLocateMatchSource; sessionName: string };

export const tmuxLocateUtil = {
  // One exec lists every pane and the whole process table, and nothing of the
  // caller's is interpolated: the pid and the cwd arrive through a URL from
  // another app, so the shell string is constant and the matching happens in
  // toLocatedSession. tmux errors go to /dev/null because "no server running"
  // means no panes, and the trailing true keeps the exit code at 0, so a
  // non-zero code means the exec itself failed.
  toLocateScript(): string {
    return `sh -c '${constant.tmux.pathPrelude} tmux list-panes -a -F "${PANE_FORMAT}" 2>/dev/null; ps ax -o pid=,ppid= 2>/dev/null | sed "s/^ */${PROCESS_PREFIX}/"; true'`;
  },

  parse(params: { stdout: string }): TmuxLocateSnapshot {
    const { stdout } = params;
    const lines = tmuxLocateUtil._toLines(stdout);

    return {
      paneRows: tmuxLocateUtil._toPaneRows({ lines }),
      parentByPid: tmuxLocateUtil._toParentByPid({ lines }),
    };
  },

  // The pid answers first: the pane whose process it is, or the nearest pane
  // up its parent chain, holds it for certain. Only when no pane does, the
  // cwd names the most recently active pane whose directory is it.
  toLocatedSession(params: { cwd?: string; pid?: number; snapshot: TmuxLocateSnapshot }): TmuxLocatedSession | null {
    const { cwd, pid, snapshot } = params;
    const paneRowByPid = tmuxLocateUtil._toPaneRowByPid(snapshot.paneRows);
    const sessionNameByPid = tmuxLocateUtil._toSessionNameByPid({
      paneRowByPid,
      parentByPid: snapshot.parentByPid,
      pid,
    });
    if (sessionNameByPid !== null) {
      return { matchedBy: 'pid', sessionName: sessionNameByPid };
    }
    const sessionNameByCwd = tmuxLocateUtil._toSessionNameByCwd({ cwd, paneRows: snapshot.paneRows });
    if (sessionNameByCwd !== null) {
      return { matchedBy: 'cwd', sessionName: sessionNameByCwd };
    }

    return null;
  },

  // A link without a pid has nothing to walk from; any other pid is walked,
  // and one that is not a whole number simply matches no process.
  _toSessionNameByPid(params: {
    paneRowByPid: ReadonlyMap<number, TmuxLocatePaneRow>;
    parentByPid: ReadonlyMap<number, number>;
    pid: number | undefined;
  }): string | null {
    const { paneRowByPid, parentByPid, pid } = params;
    if (pid === undefined) {
      return null;
    }
    const paneRow = tmuxLocateUtil._toPaneRowOfAncestry({ hopCount: 0, paneRowByPid, parentByPid, pid });

    return paneRow?.sessionName ?? null;
  },

  // Follows at most constant.tmux.locate.maxParentHops parents upwards and
  // stops at a pid of 1 or less (init, launchd), which is never a pane; the
  // hop bound also ends a walk through a process table that loops. The first
  // pane met is the one nearest to the pid, so tmux inside tmux resolves to
  // the inner pane.
  _toPaneRowOfAncestry(params: {
    hopCount: number;
    paneRowByPid: ReadonlyMap<number, TmuxLocatePaneRow>;
    parentByPid: ReadonlyMap<number, number>;
    pid: number;
  }): TmuxLocatePaneRow | null {
    const { hopCount, paneRowByPid, parentByPid, pid } = params;
    if (hopCount > constant.tmux.locate.maxParentHops || pid <= 1) {
      return null;
    }
    const paneRow = paneRowByPid.get(pid);
    if (paneRow !== undefined) {
      return paneRow;
    }
    const parentPid = parentByPid.get(pid);
    if (parentPid === undefined) {
      return null;
    }

    return tmuxLocateUtil._toPaneRowOfAncestry({ hopCount: hopCount + 1, paneRowByPid, parentByPid, pid: parentPid });
  },

  // Compared as the two strings, as the desktop does: tmux reports
  // pane_current_path with symlinks resolved, so a cwd that reaches the same
  // directory through a symlink or a trailing slash never matches.
  _toSessionNameByCwd(params: { cwd: string | undefined; paneRows: TmuxLocatePaneRow[] }): string | null {
    const { cwd, paneRows } = params;
    if (cwd === undefined || cwd === '') {
      return null;
    }
    const matchedRows = paneRows.filter((paneRow) => {
      return paneRow.currentPath === cwd;
    });
    const firstRow = matchedRows[0];
    if (firstRow === undefined) {
      return null;
    }
    const mostRecentRow = matchedRows.slice(1).reduce((bestRow, candidateRow) => {
      return tmuxLocateUtil._toMoreRecentPaneRow({ bestRow, candidateRow });
    }, firstRow);

    return mostRecentRow.sessionName;
  },

  _toMoreRecentPaneRow(params: { bestRow: TmuxLocatePaneRow; candidateRow: TmuxLocatePaneRow }): TmuxLocatePaneRow {
    const { bestRow, candidateRow } = params;
    if (candidateRow.activity > bestRow.activity) {
      return candidateRow;
    }

    return bestRow;
  },

  _toPaneRowByPid(paneRows: TmuxLocatePaneRow[]): Map<number, TmuxLocatePaneRow> {
    return new Map(
      paneRows.map((paneRow): [number, TmuxLocatePaneRow] => {
        return [paneRow.pid, paneRow];
      })
    );
  },

  _toPaneRows(params: { lines: string[] }): TmuxLocatePaneRow[] {
    const { lines } = params;

    return lines
      .filter((line) => {
        return line.startsWith(PANE_PREFIX);
      })
      .map((line) => {
        return tmuxLocateUtil._toPaneRow(line.slice(PANE_PREFIX.length).split(FIELD_SEPARATOR));
      })
      .filter((paneRow): paneRow is TmuxLocatePaneRow => {
        return paneRow !== null;
      });
  },

  _toPaneRow(fields: string[]): TmuxLocatePaneRow | null {
    if (fields.length < 4 || fields[fields.length - 1] === '') {
      return null;
    }
    const pid = tmuxLocateUtil._toNumber(fields[0]);
    if (pid <= 0) {
      return null;
    }

    return {
      activity: tmuxLocateUtil._toNumber(fields[1]),
      currentPath: fields.slice(2, -1).join(FIELD_SEPARATOR),
      pid,
      sessionName: fields[fields.length - 1],
    };
  },

  // Only a row of exactly two numbers is a process: a ps that cannot print
  // pid and ppid (busybox) prints usage, a header or other columns, none of
  // which parse, so an unusable process table yields no parents. A walk
  // without parents ends at its own pid and can name no wrong session.
  _toParentByPid(params: { lines: string[] }): Map<number, number> {
    const { lines } = params;
    const entries = lines
      .filter((line) => {
        return line.startsWith(PROCESS_PREFIX);
      })
      .map((line) => {
        return PROCESS_ROW_PATTERN.exec(line.slice(PROCESS_PREFIX.length).trim());
      })
      .filter((match): match is RegExpExecArray => {
        return match !== null;
      })
      .map((match): [number, number] => {
        return [Number.parseInt(match[1], 10), Number.parseInt(match[2], 10)];
      })
      .filter(([pid]) => {
        return pid > 0;
      });

    return new Map(entries);
  },

  _toLines(stdout: string): string[] {
    return stdout.split('\n').map((line) => {
      return line.replace(/\r$/, '');
    });
  },

  _toNumber(value: string | undefined): number {
    const parsed = Number.parseInt(value ?? '', 10);
    if (Number.isNaN(parsed)) {
      return 0;
    }

    return parsed;
  },
};
