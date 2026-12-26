import { constant } from '@/constants/constant';
import { tmuxClientUtil } from '@/services/terminal/tmux-client';

const PACKAGE_MANAGERS = ['apt-get', 'dnf', 'yum', 'apk', 'pacman', 'zypper', 'brew', 'pkg'] as const;
const CLIENT_TTY_PREFIX = 'ct=';
const CLIENT_TTY_SEPARATOR = ':';
const CS_PREFIX_LENGTH = 'cs='.length;
const PM_PREFIX_LENGTH = 'pm='.length;
const TMUXENV_PREFIX_LENGTH = 'tmuxenv '.length;
const TS_PREFIX_LENGTH = 'ts='.length;
const UID_PREFIX_LENGTH = 'uid='.length;

export type TmuxPackageManager = (typeof PACKAGE_MANAGERS)[number];
export type TmuxProbeStatus = 'missing' | 'present' | 'unknown';

export type TmuxProbeResult = {
  packageManager: TmuxPackageManager | 'unknown';
  tmuxStatus: TmuxProbeStatus;
  uid: string;
};

export type TmuxListOutcome =
  | { kind: 'listed'; currentSessionName: string | null; sessionNames: string[] }
  | { kind: 'no-server'; envDetails: string }
  | { kind: 'not-run' };

export const tmuxCheckUtil = {
  probeScript:
    `sh -c '${constant.tmux.pathPrelude} command -v tmux >/dev/null 2>&1 && echo tmux=present || echo tmux=missing; for pm in apt-get dnf yum apk pacman zypper brew pkg; do if command -v $pm >/dev/null 2>&1; then echo pm=$pm; break; fi; done; echo uid=$(id -u 2>/dev/null || echo unknown)'`,

  // Clients are listed twice: by session (cs=) and by terminal and session
  // (ct=). Session names never contain ':', so it separates the two.
  loginListScript:
    constant.tmux.pathPrelude +
    ' umask 077; { tmux list-sessions -F "ts=#S"; echo "rc=$?"; echo "tmuxenv TMPDIR=${TMPDIR:-unset} TMUX_TMPDIR=${TMUX_TMPDIR:-unset}"; tmux list-clients -F "cs=#{client_session}"; tmux list-clients -F "ct=#{client_tty}:#{client_session}"; } > "$HOME/.cmh-tmux-sessions" 2>/dev/null',

  readListScript: 'cat "$HOME/.cmh-tmux-sessions" 2>/dev/null || true',

  parse(params: { stdout: string }): TmuxProbeResult {
    const lines = tmuxCheckUtil._toLines(params.stdout);

    return {
      packageManager: tmuxCheckUtil._packageManagerOf(lines),
      tmuxStatus: tmuxCheckUtil._tmuxStatusOf(lines),
      uid: tmuxCheckUtil._uidOf(lines),
    };
  },

  // ownTty: the terminal of this app's own shell, when the server named it;
  // it decides which client is this shell's (see _currentSessionNameOf).
  parseListOutcome(params: { stdout: string; ownTty?: string | null }): TmuxListOutcome {
    return tmuxCheckUtil._listOutcomeOf({
      lines: tmuxCheckUtil._toLines(params.stdout),
      ownTty: params.ownTty ?? null,
    });
  },

  _toLines(stdout: string): string[] {
    return stdout.split('\n').map((line) => {
      return line.replace(/\r$/, '').trim();
    });
  },

  toInstallCommand(params: { isRoot: boolean; packageManager: TmuxPackageManager | 'unknown' }): string | null {
    if (params.packageManager === 'unknown') {
      return null;
    }
    const segments = tmuxCheckUtil._toCommandSegments({ packageManager: params.packageManager });
    const isSudoNeeded = !params.isRoot && params.packageManager !== 'brew';

    return segments
      .map((segment) => {
        if (!isSudoNeeded) {
          return segment;
        }

        return `sudo ${segment}`;
      })
      .join(' && ');
  },

  _listOutcomeOf(params: { lines: string[]; ownTty: string | null }): TmuxListOutcome {
    const { lines, ownTty } = params;
    const rcLine = lines.find((line) => {
      return line.startsWith('rc=');
    });
    if (rcLine === undefined) {
      return { kind: 'not-run' };
    }
    if (rcLine !== 'rc=0') {
      return { kind: 'no-server', envDetails: tmuxCheckUtil._envDetailsOf(lines) };
    }

    return {
      kind: 'listed',
      currentSessionName: tmuxCheckUtil._currentSessionNameOf({ lines, ownTty }),
      sessionNames: tmuxCheckUtil._sessionNamesOf(lines),
    };
  },

  _envDetailsOf(lines: string[]): string {
    const matched = lines.find((line) => {
      return line.startsWith('tmuxenv ');
    });
    if (matched === undefined) {
      return '';
    }

    return matched.slice(TMUXENV_PREFIX_LENGTH);
  },

  _packageManagerOf(lines: string[]): TmuxPackageManager | 'unknown' {
    const candidates = lines
      .filter((line) => {
        return line.startsWith('pm=');
      })
      .map((line) => {
        return line.slice(PM_PREFIX_LENGTH);
      });
    const matched = PACKAGE_MANAGERS.find((packageManager) => {
      return candidates.includes(packageManager);
    });
    if (matched === undefined) {
      return 'unknown';
    }

    return matched;
  },

  // The current session is the one this shell's own client shows. The
  // listing names each client's terminal (ct= lines): with ownTty, the
  // client on that terminal is read off, so another device's client that
  // attached after this one no longer passes for it. Without ownTty, or
  // from a listing without terminals, it is the newest client's session:
  // dropped connections leave zombie clients behind, listed oldest first,
  // so the newest is this shell's while nothing attached after it. A
  // control-mode client has no terminal and is skipped either way: Tmux
  // Companion keeps one on every session, and it is nobody's screen.
  _currentSessionNameOf(params: { lines: string[]; ownTty: string | null }): string | null {
    const { lines, ownTty } = params;
    const clientRows = lines
      .filter((line) => {
        return line.startsWith(CLIENT_TTY_PREFIX);
      })
      .map((line) => {
        return tmuxCheckUtil._toClientTtySession({ row: line.slice(CLIENT_TTY_PREFIX.length) });
      });
    if (ownTty !== null && clientRows.length > 0) {
      const ownRow = clientRows.find((row) => {
        return row.tty !== '' && tmuxClientUtil.isSameTty(row.tty, ownTty);
      });

      return ownRow?.session || null;
    }
    const terminalRows = clientRows.filter((row) => {
      return row.tty !== '';
    });
    const newestRow = terminalRows[terminalRows.length - 1];
    if (newestRow !== undefined) {
      return newestRow.session || null;
    }
    const clientSessions = lines
      .filter((line) => {
        return line.startsWith('cs=');
      })
      .map((line) => {
        return line.slice(CS_PREFIX_LENGTH);
      });
    const lastClientSession = clientSessions[clientSessions.length - 1];
    if (lastClientSession === undefined || lastClientSession === '') {
      return null;
    }

    return lastClientSession;
  },

  // One "<tty>:<session>" row of the listing. Session names never contain
  // ':', so the first one separates the two; a control-mode client's tty is
  // empty.
  _toClientTtySession(params: { row: string }): { session: string; tty: string } {
    const separatorIndex = params.row.indexOf(CLIENT_TTY_SEPARATOR);
    if (separatorIndex === -1) {
      return { session: '', tty: '' };
    }

    return { session: params.row.slice(separatorIndex + CLIENT_TTY_SEPARATOR.length), tty: params.row.slice(0, separatorIndex) };
  },

  _sessionNamesOf(lines: string[]): string[] {
    return lines
      .filter((line) => {
        return line.startsWith('ts=');
      })
      .map((line) => {
        return line.slice(TS_PREFIX_LENGTH);
      })
      .filter((sessionName) => {
        return sessionName !== '';
      });
  },

  _tmuxStatusOf(lines: string[]): TmuxProbeStatus {
    if (lines.includes('tmux=present')) {
      return 'present';
    }
    if (lines.includes('tmux=missing')) {
      return 'missing';
    }

    return 'unknown';
  },

  _uidOf(lines: string[]): string {
    const matched = lines.find((line) => {
      return /^uid=\d+$/.test(line);
    });
    if (matched === undefined) {
      return 'unknown';
    }

    return matched.slice(UID_PREFIX_LENGTH);
  },

  _toCommandSegments(params: { packageManager: TmuxPackageManager }): string[] {
    switch (params.packageManager) {
      case 'apk': {
        return ['apk add tmux'];
      }
      case 'apt-get': {
        return ['apt-get update', 'apt-get install -y tmux'];
      }
      case 'brew': {
        return ['brew install tmux'];
      }
      case 'dnf': {
        return ['dnf install -y tmux'];
      }
      case 'pacman': {
        return ['pacman -Sy --noconfirm tmux'];
      }
      case 'pkg': {
        return ['pkg install -y tmux'];
      }
      case 'yum': {
        return ['yum install -y tmux'];
      }
      case 'zypper': {
        return ['zypper --non-interactive install tmux'];
      }
      default: {
        throw new Error(`Unsupported package manager: ${String(params.packageManager)}`);
      }
    }
  },
};
