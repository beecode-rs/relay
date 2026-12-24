export type TerminalKeyName =
  | 'escape'
  | 'tab'
  | 'enter'
  | 'backspace'
  | 'up'
  | 'down'
  | 'left'
  | 'right'
  | 'home'
  | 'end'
  | 'pgup'
  | 'pgdn'
  | 'f1'
  | 'f2'
  | 'f3'
  | 'f4'
  | 'f5'
  | 'f6'
  | 'f7'
  | 'f8'
  | 'f9'
  | 'f10'
  | 'f11'
  | 'f12';

const FIXED_SEQUENCES: Record<string, string> = {
  escape: '\x1b',
  tab: '\t',
  enter: '\r',
  backspace: '\x7f',
  pgup: '\x1b[5~',
  pgdn: '\x1b[6~',
  f1: '\x1bOP',
  f2: '\x1bOQ',
  f3: '\x1bOR',
  f4: '\x1bOS',
  f5: '\x1b[15~',
  f6: '\x1b[17~',
  f7: '\x1b[18~',
  f8: '\x1b[19~',
  f9: '\x1b[20~',
  f10: '\x1b[21~',
  f11: '\x1b[23~',
  f12: '\x1b[24~',
};

// Back-tab has a sequence of its own instead of a shifted form of tab.
const BACK_TAB_SEQUENCE = '\x1b[Z';
// A cursor key sends no parameters, so a modifier is appended to this default.
const DEFAULT_CSI_PARAMETER = '1';
// xterm encodes held modifiers as one parameter appended to the key's own: 1
// for the key by itself, plus 1 while shift is held and 4 while ctrl is.
const UNMODIFIED_PARAMETER = 1;
const SHIFT_MODIFIER_PARAMETER = 1;
const CTRL_MODIFIER_PARAMETER = 4;
// What each key of a US layout produces with shift held; letters go upper case.
const SHIFTED_CHARACTERS: Record<string, string> = {
  '`': '~',
  '1': '!',
  '2': '@',
  '3': '#',
  '4': '$',
  '5': '%',
  '6': '^',
  '7': '&',
  '8': '*',
  '9': '(',
  '0': ')',
  '-': '_',
  '=': '+',
  '[': '{',
  ']': '}',
  '\\': '|',
  ';': ':',
  "'": '"',
  ',': '<',
  '.': '>',
  '/': '?',
};
const ASCII_LETTER_PATTERN = /^[a-z]$/i;
// The parameter section of a CSI key: digits at most, so a sequence that
// carries anything else is left alone.
const CSI_PARAMETER_PATTERN = /^\d*$/;

const shiftedCharacterOf = (character: string): string => {
  if (ASCII_LETTER_PATTERN.test(character)) {
    return character.toUpperCase();
  }
  return SHIFTED_CHARACTERS[character] ?? character;
};

const modifierParameterOf = (params: { isCtrl: boolean; isShift: boolean }): number => {
  const { isCtrl, isShift } = params;

  if (isCtrl && isShift) {
    return UNMODIFIED_PARAMETER + SHIFT_MODIFIER_PARAMETER + CTRL_MODIFIER_PARAMETER;
  }
  if (isCtrl) {
    return UNMODIFIED_PARAMETER + CTRL_MODIFIER_PARAMETER;
  }
  if (isShift) {
    return UNMODIFIED_PARAMETER + SHIFT_MODIFIER_PARAMETER;
  }
  return UNMODIFIED_PARAMETER;
};

// The parameters a CSI or SS3 key carries of its own, with the default a key
// without parameters shares, or null for any other sequence. An SS3 key sends
// none, and a CSI key sends digits at most, so one final byte has to follow
// its bracket.
const keyParametersOf = (sequence: string): string | null => {
  if (sequence.startsWith('\x1bO') && sequence.length === 3) {
    return DEFAULT_CSI_PARAMETER;
  }
  if (!sequence.startsWith('\x1b[') || sequence.length < 3) {
    return null;
  }
  const ownParameters = sequence.slice(2, -1);
  if (!CSI_PARAMETER_PATTERN.test(ownParameters)) {
    return null;
  }
  return ownParameters === '' ? DEFAULT_CSI_PARAMETER : ownParameters;
};

const CURSOR_KEY_SEQUENCES: Record<string, { normal: string; application: string }> = {
  up: { normal: '\x1b[A', application: '\x1bOA' },
  down: { normal: '\x1b[B', application: '\x1bOB' },
  right: { normal: '\x1b[C', application: '\x1bOC' },
  left: { normal: '\x1b[D', application: '\x1bOD' },
  home: { normal: '\x1b[H', application: '\x1bOH' },
  end: { normal: '\x1b[F', application: '\x1bOF' },
};

export const keySequences = {
  sequenceFor(params: { key: TerminalKeyName; isApplicationCursorMode: boolean }): string {
    const fixed = FIXED_SEQUENCES[params.key];
    if (fixed !== undefined) {
      return fixed;
    }
    const cursor = CURSOR_KEY_SEQUENCES[params.key];
    if (cursor === undefined) {
      throw new Error(`unknown key: ${params.key}`);
    }
    if (params.isApplicationCursorMode) {
      return cursor.application;
    }
    return cursor.normal;
  },

  scrollSequence(params: {
    rows: number;
    isApplicationCursorKeys: boolean;
    isMouseTrackingEnabled: boolean;
    x: number;
    y: number;
  }): string {
    if (params.rows === 0) {
      return '';
    }
    const rowEvents = Math.abs(params.rows);
    if (params.isMouseTrackingEnabled) {
      const button = params.rows > 0 ? 65 : 64;
      return `\x1b[<${button};${params.x + 1};${params.y + 1}M`.repeat(rowEvents);
    }
    const key = params.rows > 0 ? 'down' : 'up';
    const arrow = this.sequenceFor({ key, isApplicationCursorMode: params.isApplicationCursorKeys });
    return arrow.repeat(rowEvents);
  },

  ctrlChar(char: string): string {
    return String.fromCharCode(char.charCodeAt(0) & 0x1f);
  },

  altPrefixed(sequence: string): string {
    return `\x1b${sequence}`;
  },

  // Shift and ctrl have no code of their own on a CSI or SS3 key: the key
  // gains the xterm modifier parameter, and an SS3 key takes its CSI form.
  // Any other sequence, or neither modifier held, gets null. Alt is a plain
  // escape prefix in front of the key and stays with the caller.
  withModifierParameter(params: { isCtrl: boolean; isShift: boolean; sequence: string }): string | null {
    const { isCtrl, isShift, sequence } = params;
    if (!isCtrl && !isShift) {
      return null;
    }
    const ownParameters = keyParametersOf(sequence);
    if (ownParameters === null) {
      return null;
    }
    const modifierParameter = modifierParameterOf({ isCtrl, isShift });
    return `\x1b[${ownParameters};${modifierParameter}${sequence.slice(-1)}`;
  },

  // Shift has no code of its own: a character becomes its shifted symbol, tab
  // becomes back-tab, and a CSI or SS3 key gains the shift modifier parameter.
  shiftMapped(sequence: string): string {
    if (sequence === FIXED_SEQUENCES.tab) {
      return BACK_TAB_SEQUENCE;
    }
    if (sequence.length === 1) {
      return shiftedCharacterOf(sequence);
    }
    const withParameter = this.withModifierParameter({ isCtrl: false, isShift: true, sequence });
    return withParameter ?? sequence;
  },
};
