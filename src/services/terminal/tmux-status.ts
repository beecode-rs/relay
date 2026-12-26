import { constant } from '@/constants/constant';
import { tmuxClientUtil } from '@/services/terminal/tmux-client';

// Session names can never contain ':' (tmux replaces it), so ':' separates
// the fields; the session name always comes last so it can be rejoined
// safely whatever else the row holds.
const FIELD_SEPARATOR = ':';
const MS_PER_SECOND = 1000;
const CLIENT_PREFIX = 'C:';
const PANE_PREFIX = 'P:';
const PROCESS_PREFIX = 'R:';
const SESSION_PREFIX = 'S:';

// pane_current_command names the process in the foreground of a pane: the
// shell itself while it shows a prompt, or the program launched from it.
// Everything that is not one of these is a program.
const SHELL_COMMAND_NAMES = [
  'ash',
  'bash',
  'csh',
  'dash',
  'elvish',
  'fish',
  'ksh',
  'mksh',
  'nu',
  'powershell',
  'pwsh',
  'sh',
  'tcsh',
  'xonsh',
  'zsh',
];

const SESSION_FORMAT = 'S:#{session_windows}:#{session_name}';
// The command name sits before the session name, so a ':' inside it splits
// neither the rest of the row nor the session name.
const PANE_FORMAT =
  'P:#{window_activity}:#{window_bell_flag}:#{pane_pid}:#{pane_dead}:#{pane_current_command}:#{session_name}';
const CLIENT_FORMAT = 'C:#{client_activity}:#{client_tty}:#{client_session}';

export type TmuxStatusSessionRow = { name: string; windows: number };

export type TmuxStatusPaneRow = {
  activity: number;
  commandName: string;
  hasBell: boolean;
  isDead: boolean;
  pid: number;
  sessionName: string;
};

export type TmuxStatusClientRow = { activity: number; session: string; tty: string };

export type TmuxStatusSnapshot = {
  clientRows: TmuxStatusClientRow[];
  paneRows: TmuxStatusPaneRow[];
  // Null when the process tree was not sampled by this run.
  parentPids: number[] | null;
  sessionRows: TmuxStatusSessionRow[];
};

// What tmux itself reports about one session on one poll.
export type TmuxSessionFacts = {
  // A live pane has a program in its foreground that is not the shell, as
  // after `tmux new-session htop`. That program is the pane's own process, so
  // it is nobody's child and the process tree sample alone would miss it.
  hasForegroundCommand: boolean;
  hasBell: boolean;
  isAttachedByApp: boolean;
  isAttachedElsewhere: boolean;
  lastOutputAtMs: number;
  name: string;
  panePids: number[];
  windows: number;
};

export const tmuxStatusUtil = {
  // One exec run lists sessions, panes and clients, and, when asked, the
  // remote process tree. Each tmux list is its own invocation so a live
  // server with zero sessions ("no current target" from list-panes) still
  // leaves the other sections intact; their errors go to /dev/null because
  // "no server running", "no sessions" and "no clients" all mean empty lists.
  toStatusScript(params: { isProcessTreeIncluded: boolean }): string {
    const processTreeCommand = params.isProcessTreeIncluded
      ? ` ps -A -o ppid= 2>/dev/null | sed "s/^ */${PROCESS_PREFIX}/";`
      : '';

    return `sh -c '${constant.tmux.pathPrelude} tmux list-sessions -F "${SESSION_FORMAT}" 2>/dev/null; tmux list-panes -a -F "${PANE_FORMAT}" 2>/dev/null; tmux list-clients -F "${CLIENT_FORMAT}" 2>/dev/null;${processTreeCommand} true'`;
  },

  parse(params: { isProcessTreeIncluded: boolean; stdout: string }): TmuxStatusSnapshot {
    const lines = params.stdout.split('\n').map((line) => {
      return line.replace(/\r$/, '');
    });

    return {
      clientRows: tmuxStatusUtil._toRows({ lines, prefix: CLIENT_PREFIX, toRow: tmuxStatusUtil._toClientRow }),
      paneRows: tmuxStatusUtil._toRows({ lines, prefix: PANE_PREFIX, toRow: tmuxStatusUtil._toPaneRow }),
      parentPids: params.isProcessTreeIncluded ? tmuxStatusUtil._toParentPids({ lines }) : null,
      sessionRows: tmuxStatusUtil._toRows({ lines, prefix: SESSION_PREFIX, toRow: tmuxStatusUtil._toSessionRow }),
    };
  },

  // This shell's own client. Known by its terminal when the server named the
  // shell's (ownTty): a terminal on another device, or the web build, that
  // attached after this one is then no longer taken for it. Without the tty
  // it is the newest client: dropped mobile connections leave zombie clients
  // behind and list-clients returns them oldest first, so the newest is this
  // shell's only while nothing attached after it - the rule the focus,
  // detach and scroll scripts fall back to as well.
  toOwnClient(params: { clientRows: TmuxStatusClientRow[]; ownTty: string | null }): TmuxStatusClientRow | null {
    const { clientRows, ownTty } = params;
    if (ownTty !== null) {
      return (
        clientRows.find((clientRow) => {
          return tmuxClientUtil.isSameTty(clientRow.tty, ownTty);
        }) ?? null
      );
    }

    return clientRows[clientRows.length - 1] ?? null;
  },

  toSessionFacts(params: { ownClientTty: string | null; snapshot: TmuxStatusSnapshot }): TmuxSessionFacts[] {
    const { ownClientTty, snapshot } = params;

    return snapshot.sessionRows.map((row) => {
      const sessionClients = snapshot.clientRows.filter((clientRow) => {
        return clientRow.session === row.name;
      });
      const sessionPanes = snapshot.paneRows.filter((paneRow) => {
        return paneRow.sessionName === row.name;
      });

      return {
        hasBell: sessionPanes.some((paneRow) => {
          return paneRow.hasBell;
        }),
        hasForegroundCommand: sessionPanes.some((paneRow) => {
          return tmuxStatusUtil._isProgramInForeground({ paneRow });
        }),
        isAttachedByApp: sessionClients.some((clientRow) => {
          return clientRow.tty === ownClientTty;
        }),
        isAttachedElsewhere: sessionClients.some((clientRow) => {
          return clientRow.tty !== ownClientTty;
        }),
        lastOutputAtMs:
          sessionPanes.reduce((latest, paneRow) => {
            return Math.max(latest, paneRow.activity);
          }, 0) * MS_PER_SECOND,
        name: row.name,
        panePids: sessionPanes
          .filter((paneRow) => {
            return !paneRow.isDead;
          })
          .map((paneRow) => {
            return paneRow.pid;
          }),
        windows: row.windows,
      };
    });
  },

  // A dead pane keeps the name of the command that ended, and a shell script
  // runs under its interpreter, which reads the same as an idle prompt: the
  // process tree sample is what finds a script.
  _isProgramInForeground(params: { paneRow: TmuxStatusPaneRow }): boolean {
    const { commandName, isDead } = params.paneRow;
    if (isDead || commandName === '') {
      return false;
    }
    // A login shell carries a leading dash.
    const name = commandName.replace(/^-/, '').split('/').pop() ?? '';

    return !SHELL_COMMAND_NAMES.includes(name);
  },

  _toRows<T>(params: { lines: string[]; prefix: string; toRow(fields: string[]): T | null }): T[] {
    return params.lines
      .filter((line) => {
        return line.startsWith(params.prefix);
      })
      .map((line) => {
        return params.toRow(line.slice(params.prefix.length).split(FIELD_SEPARATOR));
      })
      .filter((row): row is T => {
        return row !== null;
      });
  },

  _toSessionRow(fields: string[]): TmuxStatusSessionRow | null {
    if (fields.length < 2) {
      return null;
    }
    const name = fields.slice(1).join(FIELD_SEPARATOR);
    if (name === '') {
      return null;
    }

    return { name, windows: tmuxStatusUtil._toNumber(fields[0]) };
  },

  _toPaneRow(fields: string[]): TmuxStatusPaneRow | null {
    if (fields.length < 6) {
      return null;
    }

    return {
      activity: tmuxStatusUtil._toNumber(fields[0]),
      commandName: fields.slice(4, -1).join(FIELD_SEPARATOR),
      hasBell: fields[1] === '1',
      isDead: fields[3] === '1',
      pid: tmuxStatusUtil._toNumber(fields[2]),
      sessionName: fields[fields.length - 1],
    };
  },

  // Control-mode clients carry an empty tty; they are no terminal anyone
  // looks at, so they count neither as this app nor as elsewhere.
  _toClientRow(fields: string[]): TmuxStatusClientRow | null {
    if (fields.length < 3 || fields[1] === '') {
      return null;
    }

    return {
      activity: tmuxStatusUtil._toNumber(fields[0]),
      session: fields.slice(2).join(FIELD_SEPARATOR),
      tty: fields[1],
    };
  },

  _toParentPids(params: { lines: string[] }): number[] {
    return params.lines
      .filter((line) => {
        return line.startsWith(PROCESS_PREFIX);
      })
      .map((line) => {
        return Number.parseInt(line.slice(PROCESS_PREFIX.length).trim(), 10);
      })
      .filter((parentPid) => {
        return Number.isInteger(parentPid) && parentPid > 0;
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
