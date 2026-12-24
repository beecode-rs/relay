import '@/services/terminal/xterm-navigator-shim';

import { Terminal } from '@xterm/headless';

import type { TerminalMouseEncoding } from '@/services/terminal/key-sequences';
import { createScrollbackCache, invalidateScrollbackCache, serializeTerminal } from '@/services/terminal/terminal-serializer';
import type { TerminalSnapshot } from '@/services/terminal/terminal-serializer';
import { terminalUnicodeProvider } from '@/services/terminal/terminal-unicode-provider';

export type TerminalMouseTracking = {
  encoding: TerminalMouseEncoding;
  // X10 tracking (DECSET 9) reports the press alone; every other mode pairs it
  // with a release.
  isReleaseReported: boolean;
};

export type TerminalEmulator = {
  write(data: string, onComplete?: () => void): void;
  resize(cols: number, rows: number): void;
  readonly cols: number;
  readonly rows: number;
  readonly isMouseTrackingEnabled: boolean;
  // The mouse reports the host asked for. Null while it tracks none, since a
  // report would then reach it as keystrokes.
  readonly mouseTracking: TerminalMouseTracking | null;
  readonly isAlternateBuffer: boolean;
  snapshotRows(): TerminalSnapshot;
  reset(): void;
};

export type TerminalEmulatorFactory = (params: { cols: number; rows: number }) => TerminalEmulator;

// The report encoding lives on xterm's mouse service, which the public typings
// leave out.
type XtermMouseInternals = { _core?: { coreMouseService?: { activeEncoding?: unknown } } };

const mouseEncodingOf = (terminal: Terminal): TerminalMouseEncoding => {
  const encoding = (terminal as unknown as XtermMouseInternals)._core?.coreMouseService?.activeEncoding;
  switch (encoding) {
    case 'DEFAULT':
      return 'default';
    case 'SGR_PIXELS':
      return 'sgrPixels';
    default:
      // SGR is the fallback as well: every current TUI asks for it, and the
      // wheel events already assume it.
      return 'sgr';
  }
};

export const createTerminalEmulator = (params: { cols: number; rows: number }): TerminalEmulator => {
  const terminal = new Terminal({
    allowProposedApi: true,
    cols: params.cols,
    rows: params.rows,
    scrollback: 1000,
  });
  // xterm measures cells with its built-in Unicode 6 widths, but tmux lays
  // out its grid with modern Unicode (utf8proc): emoji get two columns there
  // and one here, which drifts absolutely-positioned redraws and splits
  // grapheme clusters across cells.
  terminal.unicode.register(terminalUnicodeProvider);
  terminal.unicode.activeVersion = terminalUnicodeProvider.version;
  const scrollbackCache = createScrollbackCache();
  terminal.onScroll(() => {
    if (terminal.buffer.active.type === 'normal') {
      scrollbackCache.scrollEventCount += 1;
      // A hidden terminal takes no snapshots, so an erased history can grow
      // past its cached length unseen; catch the shrink when it happens.
      if (terminal.buffer.active.baseY < scrollbackCache.baseY) {
        invalidateScrollbackCache(scrollbackCache);
      }
    }
  });
  return {
    write: (data, onComplete) => {
      terminal.write(data, onComplete);
    },
    resize: (cols, rows) => {
      terminal.resize(cols, rows);
    },
    get cols() {
      return terminal.cols;
    },
    get rows() {
      return terminal.rows;
    },
    get isMouseTrackingEnabled() {
      return terminal.modes.mouseTrackingMode !== 'none';
    },
    get mouseTracking(): TerminalMouseTracking | null {
      const { mouseTrackingMode } = terminal.modes;
      if (mouseTrackingMode === 'none') {
        return null;
      }

      return {
        encoding: mouseEncodingOf(terminal),
        isReleaseReported: mouseTrackingMode !== 'x10',
      };
    },
    get isAlternateBuffer() {
      return terminal.buffer.active.type === 'alternate';
    },
    snapshotRows: () => {
      return serializeTerminal(terminal, scrollbackCache);
    },
    reset: () => {
      terminal.reset();
    },
  };
};
