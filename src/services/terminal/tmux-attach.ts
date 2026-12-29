import { constant } from '@/constants/constant';
import { remotePathUtil } from '@/services/terminal/remote-path-util';
import { tmuxClientUtil } from '@/services/terminal/tmux-client';

const SAFE_WORD_PATTERN = /^[A-Za-z0-9_@%+=,.:-]+$/;
const DEFAULT_SESSION_NAME_PATTERN = /^s-(\d+)$/;
const TRAILING_NUMBER_PATTERN = /-(\d+)$/;
const WHOLE_NUMBER_PATTERN = /^\d+$/;
const FORBIDDEN_SESSION_NAME_CHARS_PATTERN = /[.:]/g;
const FOCUS_SWITCHED_MARKER = 'tmux-focus=switched';
const FOCUS_DETACHED_MARKER = 'tmux-focus=detached';
const DETACH_DETACHED_MARKER = 'tmux-detach=detached';
const DETACH_NONE_MARKER = 'tmux-detach=none';
const SCROLL_SCROLLED_MARKER = 'tmux-scroll=scrolled';
const SCROLL_LIVE_MARKER = 'tmux-scroll=live';
const SCROLL_NONE_MARKER = 'tmux-scroll=none';
const CAPTURE_MARKER_PREFIX = 'tmux-capture=';
const CAPTURE_GEOMETRY_PATTERN = /^(\d+) (\d+) (\d+) (\d+)(?: (\d+))?$/;
// A control-mode client (tmux -C, as Tmux Companion and iTerm2 keep on a
// session) has no terminal, so its "<tty> <session>" row starts with the
// space behind the empty tty. It is nobody's screen, and never this shell's,
// which always has a terminal, so the newest-client fallback skips it.
const NO_TERMINAL_CLIENT_FILTER = 'grep -v "^ "';

// One capture-pane run for the newest client's active pane: `lines` starts
// `historyRowCount` rows above the live pane top and ends at its bottom row;
// `scrollPosition` is how far copy-mode has scrolled the visible window up.
export type TmuxPaneCapture = {
  historyRowCount: number;
  lines: string[];
  paneHeight: number;
  paneLeft: number;
  paneTop: number;
  paneWidth: number;
  scrollPosition: number;
};

export type TmuxFocusOutcome = { kind: 'switched' } | { kind: 'detached' } | { kind: 'unknown' };
export type TmuxDetachOutcome = { kind: 'detached' } | { kind: 'none' } | { kind: 'unknown' };
export type TmuxScrollOutcome = { kind: 'scrolled' } | { kind: 'live' } | { kind: 'none' };

export const tmuxAttachUtil = {

  toCommand(params: { preferredSessionName?: string; startPath?: string }): string {
    const preferredSessionClause = tmuxAttachUtil._toPreferredSessionClause(params.preferredSessionName);
    const startDirClause = tmuxAttachUtil._toStartDirClause(params.startPath);

    return `${constant.tmux.pathPrelude} ${preferredSessionClause}tmux attach-session 2>/dev/null || tmux new-session -A -s ${tmuxAttachUtil.toNextSessionName({ sessionNames: [] })}${startDirClause}`;
  },

  toAttachSessionCommand(params: { sessionName: string }): string {
    const target = tmuxAttachUtil._toShellWord(params.sessionName);

    return `${constant.tmux.pathPrelude} tmux attach-session -t ${target}`;
  },

  toCreateSessionScript(params: { sessionName: string; startPath?: string }): string {
    const target = tmuxAttachUtil._toShellWordForShC(params.sessionName);
    const startDirClause = tmuxAttachUtil._toStartDirClauseForShC(params.startPath);

    return tmuxAttachUtil._toExecScript(`tmux new-session -d -s ${target}${startDirClause}`);
  },

  // tty: the terminal of this app's own shell, when the server named it. The
  // switch then goes to the client on that terminal and to no other; without
  // it the switch goes to the newest client (see _toClientScript).
  toFocusScript(params: { sessionName: string; tty?: string | null }): string {
    const name = tmuxAttachUtil._toShellWordForShC(params.sessionName);

    return `relay_tmux_name=${name} ${tmuxAttachUtil._toClientScript({
      attachedCommand: `tmux switch-client -c "$relay_tmux_tty" -t "$relay_tmux_name" >/dev/null 2>&1 && echo ${FOCUS_SWITCHED_MARKER}`,
      detachedCommand: `echo ${FOCUS_DETACHED_MARKER}`,
      tty: params.tty ?? null,
    })}`;
  },

  toFocusOutcome(params: { stdout: string }): TmuxFocusOutcome {
    const lines = tmuxAttachUtil._toStdoutLines(params.stdout);
    if (lines.includes(FOCUS_SWITCHED_MARKER)) {
      return { kind: 'switched' };
    }
    if (lines.includes(FOCUS_DETACHED_MARKER)) {
      return { kind: 'detached' };
    }

    return { kind: 'unknown' };
  },

  toDetachScript(params: { tty?: string | null } = {}): string {
    return tmuxAttachUtil._toClientScript({
      attachedCommand: `tmux detach-client -t "$relay_tmux_tty" >/dev/null 2>&1 && echo ${DETACH_DETACHED_MARKER}`,
      detachedCommand: `echo ${DETACH_NONE_MARKER}`,
      tty: params.tty ?? null,
    });
  },

  toDetachOutcome(params: { stdout: string }): TmuxDetachOutcome {
    const lines = tmuxAttachUtil._toStdoutLines(params.stdout);
    if (lines.includes(DETACH_DETACHED_MARKER)) {
      return { kind: 'detached' };
    }
    if (lines.includes(DETACH_NONE_MARKER)) {
      return { kind: 'none' };
    }

    return { kind: 'unknown' };
  },

  toScrollScript(params: { rows: number; tty?: string | null }): string {
    const count = Math.abs(params.rows);
    const scrollCommands =
      params.rows < 0
        ? `if [ "$(tmux display-message -p -t "$relay_tmux_session" "#{pane_in_mode}" 2>/dev/null)" != "1" ]; then tmux copy-mode -e -t "$relay_tmux_session" >/dev/null 2>&1; fi; tmux send-keys -t "$relay_tmux_session" -X -N ${count} scroll-up >/dev/null 2>&1; echo ${SCROLL_SCROLLED_MARKER}`
        : `if [ "$(tmux display-message -p -t "$relay_tmux_session" "#{pane_in_mode}" 2>/dev/null)" = "1" ]; then tmux send-keys -t "$relay_tmux_session" -X -N ${count} scroll-down >/dev/null 2>&1; echo ${SCROLL_SCROLLED_MARKER}; else echo ${SCROLL_LIVE_MARKER}; fi`;

    return `sh -c '${constant.tmux.pathPrelude} ${tmuxAttachUtil._toClientLineLookup(params.tty ?? null)} relay_tmux_session=$(printf "%s\\n" "$relay_tmux_line" | cut -d" " -f2); if [ -n "$relay_tmux_session" ]; then ${scrollCommands}; else echo ${SCROLL_NONE_MARKER}; fi'`;
  },

  toScrollOutcome(params: { stdout: string }): TmuxScrollOutcome {
    const lines = tmuxAttachUtil._toStdoutLines(params.stdout);
    if (lines.includes(SCROLL_SCROLLED_MARKER)) {
      return { kind: 'scrolled' };
    }
    if (lines.includes(SCROLL_LIVE_MARKER)) {
      return { kind: 'live' };
    }

    return { kind: 'none' };
  },

  // Captures the own client's active pane with its SGR codes (-e), from
  // `historyRows` above the copy-mode window down to the live bottom row. The
  // geometry line comes first so the parser can place the window; an empty
  // scroll_position means the pane is not in copy-mode.
  toCaptureScript(params: { historyRows: number; tty?: string | null }): string {
    const historyRows = Math.max(0, Math.floor(params.historyRows));
    const captureCommands = `relay_tmux_geometry=$(tmux display-message -p -t "$relay_tmux_session" "#{pane_id} #{pane_top} #{pane_left} #{pane_width} #{pane_height} #{scroll_position}" 2>/dev/null); set -- $relay_tmux_geometry; if [ -n "$5" ]; then echo ${CAPTURE_MARKER_PREFIX}$2 $3 $4 $5 $6; tmux capture-pane -p -e -t "$1" -S -$((\${6:-0} + ${historyRows})) 2>/dev/null; fi`;

    return `sh -c '${constant.tmux.pathPrelude} ${tmuxAttachUtil._toClientLineLookup(params.tty ?? null)} relay_tmux_session=$(printf "%s\\n" "$relay_tmux_line" | cut -d" " -f2); if [ -n "$relay_tmux_session" ]; then ${captureCommands}; fi'`;
  },

  toCaptureOutcome(params: { stdout: string }): TmuxPaneCapture | null {
    const outputLines = params.stdout.split('\n');
    const markerIndex = outputLines.findIndex((line) => {
      return line.startsWith(CAPTURE_MARKER_PREFIX);
    });
    if (markerIndex === -1) {
      return null;
    }
    const geometry = CAPTURE_GEOMETRY_PATTERN.exec(
      outputLines[markerIndex].slice(CAPTURE_MARKER_PREFIX.length).trim()
    );
    if (geometry === null) {
      return null;
    }
    const [paneTop, paneLeft, paneWidth, paneHeight] = geometry.slice(1, 5).map((value) => {
      return Number.parseInt(value, 10);
    });
    const scrollPosition = geometry[5] === undefined ? 0 : Number.parseInt(geometry[5], 10);
    // capture-pane ends every row with a newline, so the split leaves one
    // empty trailing entry behind the last row.
    const capturedLines = outputLines.slice(markerIndex + 1);
    const lines =
      capturedLines.length > 0 && capturedLines[capturedLines.length - 1] === ''
        ? capturedLines.slice(0, -1)
        : capturedLines;
    if (paneWidth <= 0 || paneHeight <= 0 || lines.length < paneHeight) {
      return null;
    }

    return {
      historyRowCount: lines.length - paneHeight,
      lines,
      paneHeight,
      paneLeft,
      paneTop,
      paneWidth,
      scrollPosition,
    };
  },

  toKillSessionScript(params: { sessionName: string }): string {
    const target = tmuxAttachUtil._toShellWordForShC(params.sessionName);

    return tmuxAttachUtil._toExecScript(`tmux kill-session -t ${target}`);
  },

  toRenameSessionScript(params: { nextSessionName: string; sessionName: string }): string {
    const target = tmuxAttachUtil._toShellWordForShC(params.sessionName);
    const nextName = tmuxAttachUtil._toShellWordForShC(params.nextSessionName);

    return tmuxAttachUtil._toExecScript(`tmux rename-session -t ${target} ${nextName}`);
  },

  toNextSessionName(params: { sessionNames: string[] }): string {
    const maxNumber = params.sessionNames.reduce((accumulator, sessionName) => {
      const match = DEFAULT_SESSION_NAME_PATTERN.exec(sessionName);
      if (match === null) {
        return accumulator;
      }

      return Math.max(accumulator, Number.parseInt(match[1], 10));
    }, 0);

    return `s-${String(maxNumber + 1).padStart(2, '0')}`;
  },

  // tmux has no native clone; a clone is a new session started in the source
  // session's working directory, which this script reads from its active pane.
  toSessionPathScript(params: { sessionName: string }): string {
    const target = tmuxAttachUtil._toShellWord(params.sessionName);

    return `${constant.tmux.pathPrelude} tmux display-message -p -t ${target} '#{pane_current_path}'`;
  },

  toSessionPathOf(params: { stdout: string }): string | null {
    const firstLine = tmuxAttachUtil._toStdoutLines(params.stdout).find((line) => {
      return line !== '';
    });

    return firstLine ?? null;
  },

  // Same rule as Tmux Companion, so both apps name clones of one session
  // identically: a clone continues the source's number run behind a hyphen
  // (work -> work-01, work-01 -> work-02) and takes the smallest free number
  // from the source's number + 1 up. A digit run counts as a number only when a
  // hyphen introduces it, so cloning work01 gives work01-01.
  toCloneSessionName(params: { sessionName: string; sessionNames: string[] }): string {
    const match = TRAILING_NUMBER_PATTERN.exec(params.sessionName);
    const trailingNumber = match?.[1] ?? '';
    const familyPrefix = `${params.sessionName.slice(0, match?.index ?? params.sessionName.length)}-`;
    const startNumber = (Number.parseInt(trailingNumber, 10) || 0) + 1;
    const minWidth = trailingNumber.length || 2;
    const takenNumbers = params.sessionNames
      .filter((name) => {
        return name.startsWith(familyPrefix) && WHOLE_NUMBER_PATTERN.test(name.slice(familyPrefix.length));
      })
      .map((name) => {
        return Number.parseInt(name.slice(familyPrefix.length), 10);
      })
      .filter((takenNumber) => {
        return takenNumber >= startNumber;
      })
      .sort((left, right) => {
        return left - right;
      });
    const nextNumber = takenNumbers.reduce((candidate, takenNumber) => {
      if (takenNumber > candidate) {
        return candidate;
      }

      return takenNumber + 1;
    }, startNumber);

    return `${familyPrefix}${String(nextNumber).padStart(minWidth, '0')}`;
  },

  // A session named after the last folder of a path. tmux forbids '.' and ':'
  // in names and writes '_' for them itself. Null for the root, which has no
  // folder name.
  toFolderSessionName(params: { path: string }): string | null {
    const folderName = remotePathUtil.toParts({ path: params.path }).at(-1);
    if (folderName === undefined) {
      return null;
    }

    return folderName.replace(FORBIDDEN_SESSION_NAME_CHARS_PATTERN, '_');
  },

  // Runs one command on this shell's tmux client and another when the shell
  // has none, with the client's tty in $relay_tmux_tty. Dropped mobile
  // connections leave zombie tmux clients behind (sshd holds the PTY while
  // the dead socket lingers), so the client is never simply the first one.
  // With the shell's own tty it is the client on that terminal, whoever else
  // is attached: a terminal on another device or the web build that attached
  // after this one would otherwise take every switch, and this screen would
  // stay on its session until the app restarted. Without the tty (a server
  // whose ps cannot name it) it is the newest client with a terminal, this
  // shell's only while nothing attached after it; list-clients returns them
  // oldest first, and a control-mode client is skipped (see
  // NO_TERMINAL_CLIENT_FILTER).
  _toClientScript(params: { attachedCommand: string; detachedCommand: string; tty: string | null }): string {
    return `sh -c '${constant.tmux.pathPrelude} ${tmuxAttachUtil._toClientTtyLookup(params.tty)}; if [ -n "$relay_tmux_tty" ]; then ${params.attachedCommand}; else ${params.detachedCommand}; fi'`;
  },

  // Fills $relay_tmux_tty with the path tmux reports for this shell's client,
  // or with nothing when the shell has none. tmux names a client terminal by
  // its path and both spellings are matched.
  _toClientTtyLookup(tty: string | null): string {
    if (tty === null) {
      return `relay_tmux_tty=$(tmux list-clients -F "#{client_tty} #{client_session}" 2>/dev/null | ${NO_TERMINAL_CLIENT_FILTER} | tail -n 1 | cut -d" " -f1)`;
    }
    const path = tmuxClientUtil.toTtyPath(tty);

    return `relay_tmux_tty=$(tmux list-clients -F "#{client_tty}" 2>/dev/null | grep -x -e "${path}" -e "${tty}")`;
  },

  // Fills $relay_tmux_line with the "<tty> <session>" row of this shell's
  // client, or with nothing when the shell has none.
  _toClientLineLookup(tty: string | null): string {
    if (tty === null) {
      return `relay_tmux_line=$(tmux list-clients -F "#{client_tty} #{client_session}" 2>/dev/null | ${NO_TERMINAL_CLIENT_FILTER} | tail -n 1);`;
    }
    const path = tmuxClientUtil.toTtyPath(tty);

    return `relay_tmux_line=$(tmux list-clients -F "#{client_tty} #{client_session}" 2>/dev/null | grep -e "^${path} " -e "^${tty} ");`;
  },

  _toStdoutLines(stdout: string): string[] {
    return stdout.split('\n').map((line) => {
      return line.replace(/\r$/, '').trim();
    });
  },

  _toPreferredSessionClause(preferredSessionName: string | undefined): string {
    const trimmedName = preferredSessionName?.trim();
    if (trimmedName === undefined || trimmedName === '') {
      return '';
    }

    return `tmux attach-session -t ${tmuxAttachUtil._toShellWord(trimmedName)} 2>/dev/null || `;
  },

  _toShellWord(value: string): string {
    if (SAFE_WORD_PATTERN.test(value)) {
      return value;
    }

    return `'${value.replaceAll("'", "'\\''")}'`;
  },

  // _toShellWord may emit single quotes, which would end the sh -c '...'
  // wrapper early; re-close, escape, and reopen them so the inner shell still
  // sees the quoted word after the outer shell strips the wrapper quotes.
  _toShellWordForShC(value: string): string {
    return tmuxAttachUtil._toShellWord(value).replaceAll("'", "'\\''");
  },

  _toStartDirClause(startPath: string | undefined): string {
    const trimmedPath = startPath?.trim();
    if (trimmedPath === undefined || trimmedPath === '') {
      return '';
    }

    return ` -c ${tmuxAttachUtil._toShellWord(trimmedPath)}`;
  },

  _toStartDirClauseForShC(startPath: string | undefined): string {
    const trimmedPath = startPath?.trim();
    if (trimmedPath === undefined || trimmedPath === '') {
      return '';
    }

    return ` -c ${tmuxAttachUtil._toShellWordForShC(trimmedPath)}`;
  },

  _toExecScript(body: string): string {
    return `sh -c '${constant.tmux.pathPrelude} ${body}'`;
  },
};
