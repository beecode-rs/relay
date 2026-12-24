import type { ArmedModifier, ArmedModifiers, TerminalModifierName } from '@/features/terminal/modifier-input';
import { modifierInput } from '@/features/terminal/modifier-input';

const oneShot = (modifier: TerminalModifierName): ArmedModifier => {
  return { isSticky: false, modifier };
};

const sticky = (modifier: TerminalModifierName): ArmedModifier => {
  return { isSticky: true, modifier };
};

const composeWith = (modifiers: TerminalModifierName[], sequence: string): string => {
  return modifierInput.composeSequence({ modifiers, sequence });
};

describe('modifierInput.tap', () => {
  it('arms a modifier as one-shot when nothing else is armed', () => {
    expect(modifierInput.tap([], 'ctrl')).toEqual([oneShot('ctrl')]);
  });

  it('disarms a modifier that is armed, one-shot or sticky', () => {
    expect(modifierInput.tap([oneShot('ctrl')], 'ctrl')).toEqual([]);
    expect(modifierInput.tap([sticky('ctrl')], 'ctrl')).toEqual([]);
  });

  it('leaves the other armed modifiers alone', () => {
    expect(modifierInput.tap([sticky('ctrl')], 'alt')).toEqual([sticky('ctrl'), oneShot('alt')]);
    expect(modifierInput.tap([oneShot('shift'), oneShot('alt')], 'alt')).toEqual([oneShot('shift')]);
  });

  it('keeps the order of the row whatever order the taps arrive in', () => {
    expect(modifierInput.tap([oneShot('alt')], 'shift')).toEqual([oneShot('shift'), oneShot('alt')]);
    expect(modifierInput.tap([oneShot('alt'), oneShot('ctrl')], 'shift')).toEqual([
      oneShot('shift'),
      oneShot('ctrl'),
      oneShot('alt'),
    ]);
  });

  it('does not change the state it was given', () => {
    const state: ArmedModifier[] = [oneShot('ctrl')];

    modifierInput.tap(state, 'alt');

    expect(state).toEqual([oneShot('ctrl')]);
  });
});

describe('modifierInput.lock', () => {
  it('arms a modifier as sticky', () => {
    expect(modifierInput.lock([], 'ctrl')).toEqual([sticky('ctrl')]);
  });

  it('upgrades a one-shot of the same modifier and keeps the other modifiers', () => {
    expect(modifierInput.lock([oneShot('shift'), oneShot('ctrl')], 'ctrl')).toEqual([
      oneShot('shift'),
      sticky('ctrl'),
    ]);
    expect(modifierInput.lock([oneShot('shift'), sticky('alt')], 'ctrl')).toEqual([
      oneShot('shift'),
      sticky('ctrl'),
      sticky('alt'),
    ]);
  });

  it('keeps a sticky modifier sticky', () => {
    expect(modifierInput.lock([sticky('ctrl')], 'ctrl')).toEqual([sticky('ctrl')]);
  });

  it('keeps the first sticky modifier when a second one is locked', () => {
    expect(modifierInput.lock(modifierInput.lock([], 'ctrl'), 'shift')).toEqual([
      sticky('shift'),
      sticky('ctrl'),
    ]);
  });

  it('does not change the state it was given', () => {
    const state: ArmedModifier[] = [oneShot('ctrl')];

    modifierInput.lock(state, 'ctrl');

    expect(state).toEqual([oneShot('ctrl')]);
  });
});

describe('modifierInput.consume', () => {
  it('drops every one-shot entry and keeps the sticky ones', () => {
    expect(modifierInput.consume([oneShot('shift'), sticky('ctrl'), oneShot('alt')])).toEqual([
      sticky('ctrl'),
    ]);
    expect(modifierInput.consume([oneShot('alt'), sticky('ctrl'), sticky('shift')])).toEqual([
      sticky('ctrl'),
      sticky('shift'),
    ]);
  });

  it('returns an empty array when only one-shot entries are armed', () => {
    expect(modifierInput.consume([oneShot('shift'), oneShot('ctrl')])).toEqual([]);
    expect(modifierInput.consume([])).toEqual([]);
  });

  it('hands back the same array when there is nothing to spend', () => {
    const stickyOnly: ArmedModifiers = [sticky('ctrl'), sticky('alt')];
    const mixed: ArmedModifiers = [oneShot('shift'), sticky('ctrl')];

    expect(modifierInput.consume(stickyOnly)).toBe(stickyOnly);
    expect(modifierInput.consume(mixed)).not.toBe(mixed);
    expect(modifierInput.consume(mixed)).toEqual([sticky('ctrl')]);
  });

  it('does not change the state it was given', () => {
    const state: ArmedModifier[] = [oneShot('shift'), sticky('ctrl')];

    modifierInput.consume(state);

    expect(state).toEqual([oneShot('shift'), sticky('ctrl')]);
  });
});

describe('modifierInput.armedEntryOf', () => {
  it('gives the armed entry of a modifier, one-shot or sticky', () => {
    const shift = oneShot('shift');
    const ctrl = sticky('ctrl');
    const state: ArmedModifiers = [shift, ctrl];

    expect(modifierInput.armedEntryOf(state, 'shift')).toBe(shift);
    expect(modifierInput.armedEntryOf(state, 'ctrl')).toBe(ctrl);
  });

  it('gives undefined for a modifier that is not armed', () => {
    expect(modifierInput.armedEntryOf([sticky('ctrl')], 'alt')).toBeUndefined();
    expect(modifierInput.armedEntryOf([], 'ctrl')).toBeUndefined();
  });
});

describe('modifierInput.toNames', () => {
  it('lists the armed modifiers in the order of the state', () => {
    expect(modifierInput.toNames([sticky('alt'), oneShot('shift')])).toEqual(['alt', 'shift']);
    expect(modifierInput.toNames([])).toEqual([]);
  });
});

describe('modifierInput.composeSequence', () => {
  const everyOrder: { modifiers: TerminalModifierName[] }[] = [
    { modifiers: ['ctrl', 'shift', 'alt'] },
    { modifiers: ['ctrl', 'alt', 'shift'] },
    { modifiers: ['shift', 'ctrl', 'alt'] },
    { modifiers: ['shift', 'alt', 'ctrl'] },
    { modifiers: ['alt', 'ctrl', 'shift'] },
    { modifiers: ['alt', 'shift', 'ctrl'] },
  ];

  it('passes sequences through when no modifier is armed', () => {
    expect(composeWith([], 'x')).toBe('x');
    expect(composeWith([], '\t')).toBe('\t');
    expect(composeWith([], '\x1b[A')).toBe('\x1b[A');
  });

  it('prefixes alt with escape, whatever the key', () => {
    expect(composeWith(['alt'], 'x')).toBe('\x1bx');
    expect(composeWith(['alt'], '\r')).toBe('\x1b\r');
    expect(composeWith(['alt'], '\x1b[A')).toBe('\x1b\x1b[A');
    expect(composeWith(['alt'], '\x1bOP')).toBe('\x1b\x1bOP');
  });

  it('masks single characters to their control code for ctrl', () => {
    expect(composeWith(['ctrl'], 'c')).toBe('\x03');
    expect(composeWith(['ctrl'], '/')).toBe('\x0f');
  });

  it('gives a CSI or SS3 key the ctrl modifier parameter', () => {
    expect(composeWith(['ctrl'], '\x1b[A')).toBe('\x1b[1;5A');
    expect(composeWith(['ctrl'], '\x1bOA')).toBe('\x1b[1;5A');
    expect(composeWith(['ctrl'], '\x1b[5~')).toBe('\x1b[5;5~');
    expect(composeWith(['ctrl'], '\x1bOP')).toBe('\x1b[1;5P');
  });

  it('leaves every other multi-character sequence uncomposed for ctrl', () => {
    expect(composeWith(['ctrl'], 'ab')).toBe('ab');
    expect(composeWith(['ctrl'], '\x1b')).toBe('\x1b');
    expect(composeWith(['ctrl'], '\x1b[<64;1;1M')).toBe('\x1b[<64;1;1M');
  });

  it('shifts characters and keys for shift', () => {
    expect(composeWith(['shift'], 'a')).toBe('A');
    expect(composeWith(['shift'], '\t')).toBe('\x1b[Z');
    expect(composeWith(['shift'], '\x1b[A')).toBe('\x1b[1;2A');
    expect(composeWith(['shift'], '\x1bOA')).toBe('\x1b[1;2A');
    expect(composeWith(['shift'], '\x1b[5~')).toBe('\x1b[5;2~');
    expect(composeWith(['shift'], '\x1bOP')).toBe('\x1b[1;2P');
  });

  it('lets shift shape the character before ctrl masks it', () => {
    expect(composeWith(['ctrl', 'shift'], 'a')).toBe('\x01');
    expect(composeWith(['ctrl', 'shift'], '/')).toBe('\x1f');
  });

  it('sends back-tab for tab with shift, whatever ctrl adds', () => {
    expect(composeWith(['ctrl', 'shift'], '\t')).toBe('\x1b[Z');
  });

  it('gives a CSI or SS3 key one parameter for ctrl and shift together', () => {
    expect(composeWith(['ctrl', 'shift'], '\x1b[A')).toBe('\x1b[1;6A');
    expect(composeWith(['ctrl', 'shift'], '\x1b[5~')).toBe('\x1b[5;6~');
  });

  it('puts the alt prefix in front of what ctrl and shift made of the key', () => {
    expect(composeWith(['ctrl', 'alt'], 'c')).toBe('\x1b\x03');
    expect(composeWith(['ctrl', 'alt'], '\x1b[A')).toBe('\x1b\x1b[1;5A');
    expect(composeWith(['shift', 'alt'], 'a')).toBe('\x1bA');
    expect(composeWith(['shift', 'alt'], '\t')).toBe('\x1b\x1b[Z');
    expect(composeWith(['shift', 'alt'], '\x1b[A')).toBe('\x1b\x1b[1;2A');
    expect(composeWith(['ctrl', 'shift', 'alt'], 'c')).toBe('\x1b\x03');
    expect(composeWith(['ctrl', 'shift', 'alt'], '\x1b[5~')).toBe('\x1b\x1b[5;6~');
  });

  it.each(everyOrder)('gives the same result for $modifiers whatever order they are listed in', ({ modifiers }) => {
    expect(composeWith(modifiers, 'c')).toBe('\x1b\x03');
    expect(composeWith(modifiers, '/')).toBe('\x1b\x1f');
    expect(composeWith(modifiers, '\x1b[A')).toBe('\x1b\x1b[1;6A');
    expect(composeWith(modifiers, '\t')).toBe('\x1b\x1b[Z');
  });
});
