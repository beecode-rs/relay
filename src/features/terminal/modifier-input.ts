import { keySequences } from '@/services/terminal/key-sequences';

export type TerminalModifierName = 'ctrl' | 'alt' | 'shift';

// A sticky entry was armed by a long-press and stays until its key is tapped
// again; a one-shot entry was armed by a tap and lasts for one key.
export type ArmedModifier = { isSticky: boolean; modifier: TerminalModifierName };

// The armed modifiers in row order; empty when nothing is armed.
export type ArmedModifiers = readonly ArmedModifier[];

// Every transition keeps this order, so the same taps leave the same array
// whatever order they arrived in.
const ROW_ORDER: readonly TerminalModifierName[] = ['shift', 'ctrl', 'alt'];
// Tab is a single character too, but shift and ctrl treat it as a key.
const TAB_SEQUENCE = '\t';

const inRowOrder = (entries: readonly ArmedModifier[]): ArmedModifiers => {
  return [...entries].sort((left, right) => {
    return ROW_ORDER.indexOf(left.modifier) - ROW_ORDER.indexOf(right.modifier);
  });
};

const withoutModifier = (state: ArmedModifiers, modifier: TerminalModifierName): ArmedModifier[] => {
  return state.filter((entry) => {
    return entry.modifier !== modifier;
  });
};

const shiftedSequenceOf = (params: { isShift: boolean; sequence: string }): string => {
  if (!params.isShift) {
    return params.sequence;
  }
  return keySequences.shiftMapped(params.sequence);
};

// Shift and ctrl shape the key itself, in a fixed order: a CSI or SS3 key
// takes the modifier parameter, shift turns tab into back-tab whatever ctrl
// adds, ctrl masks a single character after shift has shaped it, and what is
// left only shifts. Alt is left out: it only prefixes the result.
const sequenceWithKeyModifiersOf = (params: {
  isCtrl: boolean;
  isShift: boolean;
  sequence: string;
}): string => {
  const { isCtrl, isShift, sequence } = params;
  const withParameter = keySequences.withModifierParameter({ isCtrl, isShift, sequence });
  if (withParameter !== null) {
    return withParameter;
  }
  if (isShift && sequence === TAB_SEQUENCE) {
    return keySequences.shiftMapped(sequence);
  }
  if (!isCtrl && !isShift) {
    return sequence;
  }
  const shifted = shiftedSequenceOf({ isShift, sequence });
  if (isCtrl && sequence.length === 1) {
    return keySequences.ctrlChar(shifted);
  }
  return shifted;
};

export const modifierInput = {
  // The armed entry of a modifier, or undefined when it is not armed.
  armedEntryOf(state: ArmedModifiers, modifier: TerminalModifierName): ArmedModifier | undefined {
    return state.find((entry) => {
      return entry.modifier === modifier;
    });
  },

  composeSequence(params: { modifiers: readonly TerminalModifierName[]; sequence: string }): string {
    const { modifiers, sequence } = params;
    const composed = sequenceWithKeyModifiersOf({
      isCtrl: modifiers.includes('ctrl'),
      isShift: modifiers.includes('shift'),
      sequence,
    });
    if (modifiers.includes('alt')) {
      return keySequences.altPrefixed(composed);
    }
    return composed;
  },

  // Called once a key has used the armed modifiers: a one-shot entry is
  // spent, a sticky one stays for the next key. With nothing to spend it
  // hands back the same array, so a caller's state update bails out instead
  // of storing a fresh one on every key.
  consume(state: ArmedModifiers): ArmedModifiers {
    const hasOneShot = state.some((entry) => {
      return !entry.isSticky;
    });
    if (!hasOneShot) {
      return state;
    }
    return state.filter((entry) => {
      return entry.isSticky;
    });
  },

  // A long-press makes the modifier sticky, whether or not it was armed
  // already.
  lock(state: ArmedModifiers, modifier: TerminalModifierName): ArmedModifiers {
    return inRowOrder([...withoutModifier(state, modifier), { isSticky: true, modifier }]);
  },

  // A tap toggles: it arms the modifier for one key, or disarms it when it is
  // armed, sticky or not.
  tap(state: ArmedModifiers, modifier: TerminalModifierName): ArmedModifiers {
    if (this.armedEntryOf(state, modifier) !== undefined) {
      return withoutModifier(state, modifier);
    }
    return inRowOrder([...state, { isSticky: false, modifier }]);
  },

  toNames(state: ArmedModifiers): TerminalModifierName[] {
    return state.map((entry) => {
      return entry.modifier;
    });
  },
};
