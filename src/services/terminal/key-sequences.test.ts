import { keySequences } from '@/services/terminal/key-sequences';

describe('keySequences.sequenceFor', () => {
  const fixedExpectations: { key: Parameters<typeof keySequences.sequenceFor>[0]['key']; sequence: string }[] = [
    { key: 'escape', sequence: '\x1b' },
    { key: 'tab', sequence: '\t' },
    { key: 'enter', sequence: '\r' },
    { key: 'backspace', sequence: '\x7f' },
    { key: 'pgup', sequence: '\x1b[5~' },
    { key: 'pgdn', sequence: '\x1b[6~' },
    { key: 'f1', sequence: '\x1bOP' },
    { key: 'f2', sequence: '\x1bOQ' },
    { key: 'f3', sequence: '\x1bOR' },
    { key: 'f4', sequence: '\x1bOS' },
    { key: 'f5', sequence: '\x1b[15~' },
    { key: 'f6', sequence: '\x1b[17~' },
    { key: 'f7', sequence: '\x1b[18~' },
    { key: 'f8', sequence: '\x1b[19~' },
    { key: 'f9', sequence: '\x1b[20~' },
    { key: 'f10', sequence: '\x1b[21~' },
    { key: 'f11', sequence: '\x1b[23~' },
    { key: 'f12', sequence: '\x1b[24~' },
  ];

  it.each(fixedExpectations)('maps $key to its fixed sequence', ({ key, sequence }) => {
    expect(keySequences.sequenceFor({ key, isApplicationCursorMode: false })).toBe(sequence);
    expect(keySequences.sequenceFor({ key, isApplicationCursorMode: true })).toBe(sequence);
  });

  it('maps arrows and home/end to CSI sequences in normal mode', () => {
    expect(keySequences.sequenceFor({ key: 'up', isApplicationCursorMode: false })).toBe('\x1b[A');
    expect(keySequences.sequenceFor({ key: 'down', isApplicationCursorMode: false })).toBe('\x1b[B');
    expect(keySequences.sequenceFor({ key: 'right', isApplicationCursorMode: false })).toBe('\x1b[C');
    expect(keySequences.sequenceFor({ key: 'left', isApplicationCursorMode: false })).toBe('\x1b[D');
    expect(keySequences.sequenceFor({ key: 'home', isApplicationCursorMode: false })).toBe('\x1b[H');
    expect(keySequences.sequenceFor({ key: 'end', isApplicationCursorMode: false })).toBe('\x1b[F');
  });

  it('switches arrows and home/end to SS3 sequences in application mode', () => {
    expect(keySequences.sequenceFor({ key: 'up', isApplicationCursorMode: true })).toBe('\x1bOA');
    expect(keySequences.sequenceFor({ key: 'down', isApplicationCursorMode: true })).toBe('\x1bOB');
    expect(keySequences.sequenceFor({ key: 'right', isApplicationCursorMode: true })).toBe('\x1bOC');
    expect(keySequences.sequenceFor({ key: 'left', isApplicationCursorMode: true })).toBe('\x1bOD');
    expect(keySequences.sequenceFor({ key: 'home', isApplicationCursorMode: true })).toBe('\x1bOH');
    expect(keySequences.sequenceFor({ key: 'end', isApplicationCursorMode: true })).toBe('\x1bOF');
  });

  it('throws for an unknown key name', () => {
    expect(() => {
      return keySequences.sequenceFor({ key: 'pause' as never, isApplicationCursorMode: false });
    }).toThrow('unknown key');
  });
});

describe('keySequences.ctrlChar', () => {
  it('maps lowercase letters to their control codes', () => {
    expect(keySequences.ctrlChar('c')).toBe('\x03');
    expect(keySequences.ctrlChar('a')).toBe('\x01');
    expect(keySequences.ctrlChar('z')).toBe('\x1a');
  });

  it('maps uppercase letters to the same control codes', () => {
    expect(keySequences.ctrlChar('C')).toBe('\x03');
  });

  it('maps space to nul', () => {
    expect(keySequences.ctrlChar(' ')).toBe('\x00');
  });
});

describe('keySequences.altPrefixed', () => {
  it('prefixes the escape character', () => {
    expect(keySequences.altPrefixed('x')).toBe('\x1bx');
    expect(keySequences.altPrefixed('\r')).toBe('\x1b\r');
  });
});

describe('keySequences.shiftMapped', () => {
  it('upper-cases letters', () => {
    expect(keySequences.shiftMapped('a')).toBe('A');
    expect(keySequences.shiftMapped('z')).toBe('Z');
    expect(keySequences.shiftMapped('A')).toBe('A');
  });

  it('swaps symbol keys for their shifted symbol', () => {
    expect(keySequences.shiftMapped('/')).toBe('?');
    expect(keySequences.shiftMapped('-')).toBe('_');
    expect(keySequences.shiftMapped('1')).toBe('!');
    expect(keySequences.shiftMapped('`')).toBe('~');
  });

  it('leaves characters without a shifted form unchanged', () => {
    expect(keySequences.shiftMapped('~')).toBe('~');
    expect(keySequences.shiftMapped(' ')).toBe(' ');
    expect(keySequences.shiftMapped('\r')).toBe('\r');
  });

  it('maps tab to back-tab', () => {
    expect(keySequences.shiftMapped('\t')).toBe('\x1b[Z');
  });

  it('adds the shift parameter to cursor keys in either cursor mode', () => {
    expect(keySequences.shiftMapped('\x1b[A')).toBe('\x1b[1;2A');
    expect(keySequences.shiftMapped('\x1bOA')).toBe('\x1b[1;2A');
    expect(keySequences.shiftMapped('\x1b[F')).toBe('\x1b[1;2F');
  });

  it('adds the shift parameter behind the own parameters of tilde and function keys', () => {
    expect(keySequences.shiftMapped('\x1b[5~')).toBe('\x1b[5;2~');
    expect(keySequences.shiftMapped('\x1b[15~')).toBe('\x1b[15;2~');
    expect(keySequences.shiftMapped('\x1bOP')).toBe('\x1b[1;2P');
  });

  it('leaves sequences it cannot modify unchanged', () => {
    expect(keySequences.shiftMapped('\x1b')).toBe('\x1b');
    expect(keySequences.shiftMapped('\x1b[<64;1;1M')).toBe('\x1b[<64;1;1M');
  });
});

describe('keySequences.withModifierParameter', () => {
  const withShift = (sequence: string): string | null => {
    return keySequences.withModifierParameter({ isCtrl: false, isShift: true, sequence });
  };

  const withCtrl = (sequence: string): string | null => {
    return keySequences.withModifierParameter({ isCtrl: true, isShift: false, sequence });
  };

  const withBoth = (sequence: string): string | null => {
    return keySequences.withModifierParameter({ isCtrl: true, isShift: true, sequence });
  };

  it('returns null when neither modifier is held', () => {
    expect(keySequences.withModifierParameter({ isCtrl: false, isShift: false, sequence: '\x1b[A' })).toBeNull();
  });

  it('returns null for a sequence that is not a CSI or SS3 key', () => {
    expect(withCtrl('a')).toBeNull();
    expect(withCtrl('\x1b')).toBeNull();
    expect(withCtrl('\x1b[')).toBeNull();
    expect(withCtrl('\x1bO')).toBeNull();
    expect(withShift('\x1b[<64;1;1M')).toBeNull();
    expect(withShift('\x1b[1;2A')).toBeNull();
  });

  it('appends parameter 2 for shift behind the own parameters, or the default', () => {
    expect(withShift('\x1b[A')).toBe('\x1b[1;2A');
    expect(withShift('\x1b[5~')).toBe('\x1b[5;2~');
    expect(withShift('\x1bOP')).toBe('\x1b[1;2P');
  });

  it('appends parameter 5 for ctrl behind the own parameters, or the default', () => {
    expect(withCtrl('\x1b[A')).toBe('\x1b[1;5A');
    expect(withCtrl('\x1b[15~')).toBe('\x1b[15;5~');
    expect(withCtrl('\x1bOS')).toBe('\x1b[1;5S');
  });

  it('appends parameter 6 for shift and ctrl held together', () => {
    expect(withBoth('\x1b[A')).toBe('\x1b[1;6A');
    expect(withBoth('\x1bOA')).toBe('\x1b[1;6A');
    expect(withBoth('\x1b[5~')).toBe('\x1b[5;6~');
  });
});

describe('keySequences.scrollSequence', () => {
  it('returns an empty sequence for zero rows', () => {
    expect(
      keySequences.scrollSequence({
        isApplicationCursorKeys: false,
        isMouseTrackingEnabled: false,
        rows: 0,
        x: 0,
        y: 0,
      })
    ).toBe('');
  });

  it('repeats wheel-down events for positive rows when the host tracks the mouse', () => {
    expect(
      keySequences.scrollSequence({
        isApplicationCursorKeys: false,
        isMouseTrackingEnabled: true,
        rows: 2,
        x: 5,
        y: 9,
      })
    ).toBe('\x1b[<65;6;10M\x1b[<65;6;10M');
  });

  it('repeats wheel-up events for negative rows when the host tracks the mouse', () => {
    expect(
      keySequences.scrollSequence({
        isApplicationCursorKeys: false,
        isMouseTrackingEnabled: true,
        rows: -1,
        x: 0,
        y: 0,
      })
    ).toBe('\x1b[<64;1;1M');
  });

  it('falls back to normal-mode arrow keys when the host does not track the mouse', () => {
    expect(
      keySequences.scrollSequence({
        isApplicationCursorKeys: false,
        isMouseTrackingEnabled: false,
        rows: 2,
        x: 0,
        y: 0,
      })
    ).toBe('\x1b[B\x1b[B');
    expect(
      keySequences.scrollSequence({
        isApplicationCursorKeys: false,
        isMouseTrackingEnabled: false,
        rows: -3,
        x: 0,
        y: 0,
      })
    ).toBe('\x1b[A\x1b[A\x1b[A');
  });

  it('falls back to application-mode arrow keys when cursor keys are application mode', () => {
    expect(
      keySequences.scrollSequence({
        isApplicationCursorKeys: true,
        isMouseTrackingEnabled: false,
        rows: 1,
        x: 0,
        y: 0,
      })
    ).toBe('\x1bOB');
  });
});

describe('keySequences.clickSequence', () => {
  const position = { x: 27, xPx: 275.4, y: 5, yPx: 94.6 };

  it('sends the press and the release of a left click as SGR reports on the one-based cell', () => {
    expect(keySequences.clickSequence({ ...position, encoding: 'sgr', isReleaseReported: true })).toBe(
      '\x1b[<0;28;6M\x1b[<0;28;6m'
    );
  });

  it('leaves the release out when the tracking mode reports presses alone', () => {
    expect(keySequences.clickSequence({ ...position, encoding: 'sgr', isReleaseReported: false })).toBe(
      '\x1b[<0;28;6M'
    );
  });

  it('reports whole pixels from the corner instead of the cell for SGR pixel tracking', () => {
    expect(keySequences.clickSequence({ ...position, encoding: 'sgrPixels', isReleaseReported: true })).toBe(
      '\x1b[<0;275;95M\x1b[<0;275;95m'
    );
  });

  it('falls back to the single-byte encoding, with the release as no button', () => {
    expect(keySequences.clickSequence({ ...position, encoding: 'default', isReleaseReported: true })).toBe(
      '\x1b[M <&\x1b[M#<&'
    );
    expect(keySequences.clickSequence({ ...position, encoding: 'default', isReleaseReported: false })).toBe(
      '\x1b[M <&'
    );
  });

  it('reports no click in the single-byte encoding for a cell a byte cannot reach', () => {
    const edge = { x: 222, xPx: 0, y: 0, yPx: 0 };

    expect(keySequences.clickSequence({ ...edge, encoding: 'default', isReleaseReported: true })).toBe(
      '\x1b[M ÿ!\x1b[M#ÿ!'
    );
    expect(keySequences.clickSequence({ ...edge, x: 223, encoding: 'default', isReleaseReported: true })).toBe('');
  });
});
