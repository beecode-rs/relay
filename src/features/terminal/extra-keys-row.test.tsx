import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { ReactElement } from 'react';

import { constant } from '@/constants/constant';
import {
  EXTRA_KEY_LABELS,
  FUNCTION_KEY_LABELS,
  ExtraKeysRow,
} from '@/features/terminal/extra-keys-row';
import type { ExtraKeysRowProps } from '@/features/terminal/extra-keys-row';
import type { ArmedModifier, ArmedModifiers, TerminalModifierName } from '@/features/terminal/modifier-input';
import type { TerminalSelectionState } from '@/features/terminal/terminal-selection';

const NO_ARMED_MODIFIERS: ArmedModifiers = [];

const oneShot = (modifier: TerminalModifierName): ArmedModifier => {
  return { isSticky: false, modifier };
};

const sticky = (modifier: TerminalModifierName): ArmedModifier => {
  return { isSticky: true, modifier };
};

type SelectionSpies = {
  onSelectionAccept: jest.Mock;
  onSelectionMarkerTap: jest.Mock;
  onSelectionToggle: jest.Mock;
};

type MountedRow = SelectionSpies & {
  onModifierLongPress: jest.Mock;
  onModifierTap: jest.Mock;
  onModifierUsed: jest.Mock;
  onToggleKeyboard: jest.Mock;
  onWrite: jest.Mock;
  rerender(props: Partial<ExtraKeysRowProps>): Promise<void>;
  unmount(): Promise<void>;
};

const buildRow = (
  spies: SelectionSpies & {
    onModifierLongPress: jest.Mock;
    onModifierTap: jest.Mock;
    onModifierUsed: jest.Mock;
    onToggleKeyboard: jest.Mock;
    onWrite: jest.Mock;
  },
  props: Partial<ExtraKeysRowProps>
): ReactElement => {
  return (
    <ExtraKeysRow
      armedModifiers={NO_ARMED_MODIFIERS}
      isSelectionAcceptable
      isApplicationCursorMode={false}
      isConnected
      isKeyboardVisible
      isLandscape={false}
      onModifierLongPress={spies.onModifierLongPress}
      onModifierTap={spies.onModifierTap}
      onModifierUsed={spies.onModifierUsed}
      onSelectionAccept={spies.onSelectionAccept}
      onSelectionMarkerTap={spies.onSelectionMarkerTap}
      onSelectionToggle={spies.onSelectionToggle}
      onToggleKeyboard={spies.onToggleKeyboard}
      onWrite={spies.onWrite}
      selection={null}
      {...props}
    />
  );
};

const renderRow = async (props: Partial<ExtraKeysRowProps> = {}): Promise<MountedRow> => {
  const spies = {
    onModifierLongPress: jest.fn(),
    onModifierTap: jest.fn(),
    onModifierUsed: jest.fn(),
    onSelectionAccept: jest.fn(),
    onSelectionMarkerTap: jest.fn(),
    onSelectionToggle: jest.fn(),
    onToggleKeyboard: jest.fn(),
    onWrite: jest.fn(),
  };
  const view = await render(buildRow(spies, props));
  return {
    ...spies,
    rerender(nextProps: Partial<ExtraKeysRowProps>) {
      return view.rerender(buildRow(spies, nextProps));
    },
    unmount: view.unmount,
  };
};

const activeSelection = (activeMarker: TerminalSelectionState['activeMarker']): TerminalSelectionState => {
  return { activeMarker, from: { col: 0, line: 0 }, to: { col: 4, line: 0 } };
};

const key = (label: string) => {
  return screen.getByRole('button', { name: label });
};

const touchEvent = () => {
  return {
    currentTarget: { measure: jest.fn() },
    nativeEvent: { pageX: 0, pageY: 0, timestamp: Date.now(), touches: [] },
    persist: jest.fn(),
  };
};

const layersButton = () => {
  return screen.getByRole('button', { name: 'Extra key layers' });
};

const flexDirectionOf = (testID: string): unknown => {
  const style = screen.getByTestId(testID).props.style;
  const styles = Array.isArray(style) ? style : [style];
  const directions = styles
    .flatMap((entry) => {
      return typeof entry === 'object' && entry !== null ? entry.flexDirection : undefined;
    })
    .filter((direction) => {
      return direction !== undefined;
    });
  return directions[directions.length - 1];
};

describe('ExtraKeysRow', () => {
  it('renders both Termux rows with all sixteen keys', async () => {
    await renderRow();
    expect(EXTRA_KEY_LABELS).toEqual([
      'ESC',
      'SHIFT',
      '/',
      '-',
      'HOME',
      '↑',
      'END',
      'PGUP',
      'TAB',
      'CTRL',
      'ALT',
      '~',
      '←',
      '↓',
      '→',
      'PGDN',
    ]);
    EXTRA_KEY_LABELS.forEach((label) => {
      expect(key(label)).toBeTruthy();
    });
  });

  it('lays keys out as horizontal rows in portrait', async () => {
    await renderRow();
    expect(flexDirectionOf('extra-keys-bar')).toBe('row');
  });

  it('lays keys out as vertical columns on the right in landscape', async () => {
    await renderRow({ isLandscape: true });
    expect(flexDirectionOf('extra-keys-bar')).toBe('column');
    expect(flexDirectionOf('extra-keys-groups')).toBe('row');
    EXTRA_KEY_LABELS.forEach((label) => {
      expect(key(label)).toBeTruthy();
    });
  });

  it('keeps keys writable from the landscape column', async () => {
    const { onWrite } = await renderRow({ isLandscape: true });
    await fireEvent.press(key('ESC'));
    await fireEvent.press(key('↑'));
    expect(onWrite.mock.calls.map(([sequence]) => { return sequence; })).toEqual(['\x1b', '\x1b[A']);
  });

  it('writes the fixed sequences for esc, tab and paging keys', async () => {
    const { onWrite } = await renderRow();
    await fireEvent.press(key('ESC'));
    await fireEvent.press(key('TAB'));
    await fireEvent.press(key('PGUP'));
    await fireEvent.press(key('PGDN'));
    expect(onWrite.mock.calls.map(([sequence]) => { return sequence; })).toEqual([
      '\x1b',
      '\t',
      '\x1b[5~',
      '\x1b[6~',
    ]);
  });

  it('writes CSI arrows in normal cursor mode', async () => {
    const { onWrite } = await renderRow();
    await fireEvent.press(key('↑'));
    await fireEvent.press(key('↓'));
    await fireEvent.press(key('←'));
    await fireEvent.press(key('→'));
    await fireEvent.press(key('HOME'));
    await fireEvent.press(key('END'));
    expect(onWrite.mock.calls.map(([sequence]) => { return sequence; })).toEqual([
      '\x1b[A',
      '\x1b[B',
      '\x1b[D',
      '\x1b[C',
      '\x1b[H',
      '\x1b[F',
    ]);
  });

  it('writes SS3 arrows in application cursor mode', async () => {
    const { onWrite } = await renderRow({ isApplicationCursorMode: true });
    await fireEvent.press(key('↑'));
    await fireEvent.press(key('END'));
    expect(onWrite.mock.calls.map(([sequence]) => { return sequence; })).toEqual([
      '\x1bOA',
      '\x1bOF',
    ]);
  });

  it('lights up a key of every layer only while it is pressed', async () => {
    await renderRow({ isSelectionAcceptable: false });
    const expectPressFeedback = async (name: string) => {
      expect(activeBackgroundOf(key(name))).toBeNull();
      await fireEvent(key(name), 'responderGrant', touchEvent());
      expect(activeBackgroundOf(key(name))).toBe('#5c5c8a');
      await fireEvent(key(name), 'responderTerminate', touchEvent());
      await waitFor(() => {
        expect(activeBackgroundOf(key(name))).toBeNull();
      });
    };
    await expectPressFeedback('ESC');
    await expectPressFeedback('/');
    await expectPressFeedback('Toggle keyboard');
    await expectPressFeedback('Extra key layers');
    await fireEvent.press(layersButton());
    await expectPressFeedback('F1');
    await fireEvent.press(layersButton());
    await expectPressFeedback('Start selection');
  });

  it('sends tilde from the tilde key', async () => {
    const { onWrite } = await renderRow();
    await fireEvent.press(key('~'));
    expect(onWrite).toHaveBeenLastCalledWith('~');
  });

  it('reports modifier taps and long-press lock requests', async () => {
    const { onModifierLongPress, onModifierTap } = await renderRow();
    await fireEvent.press(key('SHIFT'));
    expect(onModifierTap).toHaveBeenCalledWith('shift');
    await fireEvent(key('SHIFT'), 'longPress');
    expect(onModifierLongPress).toHaveBeenCalledWith('shift');
    await fireEvent.press(key('CTRL'));
    expect(onModifierTap).toHaveBeenCalledWith('ctrl');
    await fireEvent(key('CTRL'), 'longPress');
    expect(onModifierLongPress).toHaveBeenCalledWith('ctrl');
    await fireEvent.press(key('ALT'));
    expect(onModifierTap).toHaveBeenCalledWith('alt');
    await fireEvent(key('ALT'), 'longPress');
    expect(onModifierLongPress).toHaveBeenCalledWith('alt');
  });

  it('composes an armed shift modifier into the character keys and consumes it', async () => {
    const { onModifierUsed, onWrite } = await renderRow({ armedModifiers: [oneShot('shift')] });
    await fireEvent.press(key('/'));
    await fireEvent.press(key('-'));
    await fireEvent.press(key('~'));
    expect(onWrite.mock.calls.map(([sequence]) => { return sequence; })).toEqual(['?', '_', '~']);
    expect(onModifierUsed).toHaveBeenCalledTimes(3);
  });

  it('sends back-tab for shift on the tab key', async () => {
    const { onWrite } = await renderRow({ armedModifiers: [oneShot('shift')] });
    await fireEvent.press(key('TAB'));
    expect(onWrite).toHaveBeenLastCalledWith('\x1b[Z');
  });

  it('sends the shifted arrow sequence for shift on an arrow key', async () => {
    const { onWrite } = await renderRow({
      armedModifiers: [oneShot('shift')],
      isApplicationCursorMode: true,
    });
    await fireEvent.press(key('↑'));
    expect(onWrite).toHaveBeenLastCalledWith('\x1b[1;2A');
  });

  it('sends the shifted function key sequence for shift on a function key', async () => {
    const { onWrite } = await renderRow({ armedModifiers: [oneShot('shift')] });
    await fireEvent.press(layersButton());
    await fireEvent.press(key('F5'));
    await fireEvent.press(key('F1'));
    expect(onWrite.mock.calls.map(([sequence]) => { return sequence; })).toEqual([
      '\x1b[15;2~',
      '\x1b[1;2P',
    ]);
  });

  it('composes an armed ctrl modifier into the next character key and consumes it', async () => {
    const { onModifierUsed, onWrite } = await renderRow({ armedModifiers: [oneShot('ctrl')] });
    await fireEvent.press(key('/'));
    expect(onWrite).toHaveBeenLastCalledWith('\x0f');
    expect(onModifierUsed).toHaveBeenCalledTimes(1);
  });

  it('composes an armed alt modifier into the next special key and consumes it', async () => {
    const { onModifierUsed, onWrite } = await renderRow({ armedModifiers: [oneShot('alt')] });
    await fireEvent.press(key('↑'));
    expect(onWrite).toHaveBeenLastCalledWith('\x1b\x1b[A');
    expect(onModifierUsed).toHaveBeenCalledTimes(1);
  });

  it('composes a sticky ctrl and a one-shot shift into the next arrow', async () => {
    const { onModifierUsed, onWrite } = await renderRow({
      armedModifiers: [sticky('ctrl'), oneShot('shift')],
    });
    await fireEvent.press(key('↑'));
    expect(onWrite).toHaveBeenLastCalledWith('\x1b[1;6A');
    expect(onModifierUsed).toHaveBeenCalledTimes(1);
  });

  it('composes ctrl into an arrow key and reports every use while it stays sticky', async () => {
    const { onModifierUsed, onWrite } = await renderRow({ armedModifiers: [sticky('ctrl')] });
    await fireEvent.press(key('/'));
    await fireEvent.press(key('↑'));
    expect(onWrite.mock.calls.map(([sequence]) => { return sequence; })).toEqual(['\x0f', '\x1b[1;5A']);
    expect(onModifierUsed).toHaveBeenCalledTimes(2);
  });

  it('passes sequences through uncomposed when no modifier is armed', async () => {
    const { onModifierUsed, onWrite } = await renderRow();
    await fireEvent.press(key('/'));
    expect(onWrite).toHaveBeenLastCalledWith('/');
    expect(onModifierUsed).not.toHaveBeenCalled();
  });

  it('disables every key while disconnected', async () => {
    const { onWrite } = await renderRow({ isConnected: false });
    expect(key('↑').props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(key('↑'));
    await fireEvent.press(key('CTRL'));
    expect(onWrite).not.toHaveBeenCalled();
  });

  it('requests a keyboard toggle from the far-right keyboard button', async () => {
    const { onToggleKeyboard } = await renderRow();
    await fireEvent.press(screen.getByRole('button', { name: 'Toggle keyboard' }));
    expect(onToggleKeyboard).toHaveBeenCalledTimes(1);
  });

  it('keeps the keyboard button enabled while disconnected', async () => {
    await renderRow({ isConnected: false });
    expect(screen.getByRole('button', { name: 'Toggle keyboard' }).props.accessibilityState.disabled).not.toBe(true);
  });

  it('exposes the twelve function key labels for the second layer', async () => {
    await renderRow();
    expect(FUNCTION_KEY_LABELS).toEqual([
      'F1',
      'F2',
      'F3',
      'F4',
      'F5',
      'F6',
      'F7',
      'F8',
      'F9',
      'F10',
      'F11',
      'F12',
    ]);
  });

  it('cycles through special keys, function keys and the selection layer', async () => {
    await renderRow();
    await fireEvent.press(layersButton());
    FUNCTION_KEY_LABELS.forEach((label) => {
      expect(key(label)).toBeTruthy();
    });
    expect(screen.queryByRole('button', { name: 'ESC' })).toBeNull();
    await fireEvent.press(layersButton());
    expect(screen.getByRole('button', { name: 'Start selection' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'F1' })).toBeNull();
    await fireEvent.press(layersButton());
    expect(key('ESC')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Start selection' })).toBeNull();
  });

  it('writes the fixed sequences for function keys on the second layer', async () => {
    const { onWrite } = await renderRow();
    await fireEvent.press(layersButton());
    await fireEvent.press(key('F1'));
    await fireEvent.press(key('F5'));
    await fireEvent.press(key('F12'));
    expect(onWrite.mock.calls.map(([sequence]) => { return sequence; })).toEqual([
      '\x1bOP',
      '\x1b[15~',
      '\x1b[24~',
    ]);
  });

  it('composes an armed alt modifier into a function key and consumes it', async () => {
    const { onModifierUsed, onWrite } = await renderRow({ armedModifiers: [oneShot('alt')] });
    await fireEvent.press(layersButton());
    await fireEvent.press(key('F1'));
    expect(onWrite).toHaveBeenLastCalledWith('\x1b\x1bOP');
    expect(onModifierUsed).toHaveBeenCalledTimes(1);
  });

  it('disables function keys while disconnected', async () => {
    const { onWrite } = await renderRow({ isConnected: false });
    await fireEvent.press(layersButton());
    expect(key('F1').props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(key('F1'));
    expect(onWrite).not.toHaveBeenCalled();
  });

  it('keeps the layers button enabled while disconnected', async () => {
    await renderRow({ isConnected: false });
    expect(layersButton().props.accessibilityState.disabled).not.toBe(true);
  });

  it('highlights the armed modifier key', async () => {
    const { rerender } = await renderRow();
    await rerender({ armedModifiers: [oneShot('ctrl')] });
    expect(activeBackgroundOf(key('CTRL'))).toBe('#5c5c8a');
    expect(activeBackgroundOf(key('ALT'))).toBeNull();
    await rerender({ armedModifiers: [oneShot('alt')] });
    expect(activeBackgroundOf(key('ALT'))).toBe('#5c5c8a');
    await rerender({ armedModifiers: NO_ARMED_MODIFIERS });
    expect(activeBackgroundOf(key('CTRL'))).toBeNull();
  });

  it('marks a sticky modifier with a dot, with no press in progress', async () => {
    const { rerender } = await renderRow({ armedModifiers: [sticky('ctrl')] });
    expect(screen.getByTestId('extra-key-sticky-ctrl')).toBeTruthy();
    expect(screen.queryByTestId('extra-key-sticky-shift')).toBeNull();
    expect(screen.queryByTestId('extra-key-sticky-alt')).toBeNull();
    await rerender({ armedModifiers: [sticky('shift')] });
    expect(screen.queryByTestId('extra-key-sticky-ctrl')).toBeNull();
    expect(screen.getByTestId('extra-key-sticky-shift')).toBeTruthy();
    await rerender({ armedModifiers: NO_ARMED_MODIFIERS });
    expect(screen.queryByTestId('extra-key-sticky-shift')).toBeNull();
  });

  it('keeps the dot off a one-shot modifier', async () => {
    const { rerender } = await renderRow({ armedModifiers: [oneShot('alt')] });
    expect(activeBackgroundOf(key('ALT'))).toBe('#5c5c8a');
    expect(screen.queryByTestId('extra-key-sticky-alt')).toBeNull();
    await rerender({ armedModifiers: [sticky('alt')] });
    expect(screen.getByTestId('extra-key-sticky-alt')).toBeTruthy();
    await rerender({ armedModifiers: NO_ARMED_MODIFIERS });
    expect(screen.queryByTestId('extra-key-sticky-alt')).toBeNull();
  });

  it('highlights and dots every sticky modifier, each on its own', async () => {
    await renderRow({ armedModifiers: [sticky('ctrl'), sticky('alt'), oneShot('shift')] });
    expect(activeBackgroundOf(key('SHIFT'))).toBe('#5c5c8a');
    expect(activeBackgroundOf(key('CTRL'))).toBe('#5c5c8a');
    expect(activeBackgroundOf(key('ALT'))).toBe('#5c5c8a');
    expect(screen.queryByTestId('extra-key-sticky-shift')).toBeNull();
    expect(screen.getByTestId('extra-key-sticky-ctrl')).toBeTruthy();
    expect(screen.getByTestId('extra-key-sticky-alt')).toBeTruthy();
  });

  describe('hold-to-repeat', () => {
    const writtenSequences = (onWrite: jest.Mock): string[] => {
      return onWrite.mock.calls.map(([sequence]) => {
        return sequence;
      });
    };

    beforeEach(() => {
      jest.useFakeTimers();
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('sends a tapped arrow once, on touch down', async () => {
      const { onWrite } = await renderRow();
      await fireEvent(key('↑'), 'pressIn');
      await fireEvent(key('↑'), 'pressOut');
      await fireEvent.press(key('↑'));
      expect(writtenSequences(onWrite)).toEqual(['\x1b[A']);
    });

    it('sends an arrow once to a screen-reader press, which has no touch down', async () => {
      const { onWrite } = await renderRow();
      await fireEvent.press(key('↑'));
      await fireEvent.press(key('↑'));
      expect(writtenSequences(onWrite)).toEqual(['\x1b[A', '\x1b[A']);
    });

    it('waits for the initial delay, then repeats a held arrow on the interval', async () => {
      const { onWrite } = await renderRow();
      const { initialDelayMs, intervalMs } = constant.keyboard.repeat;
      await fireEvent(key('→'), 'pressIn');
      await act(async () => {
        jest.advanceTimersByTime(initialDelayMs - 1);
      });
      expect(writtenSequences(onWrite)).toEqual(['\x1b[C']);
      await act(async () => {
        jest.advanceTimersByTime(1);
      });
      expect(writtenSequences(onWrite)).toEqual(['\x1b[C', '\x1b[C']);
      await act(async () => {
        jest.advanceTimersByTime(intervalMs * 2);
      });
      expect(writtenSequences(onWrite)).toEqual(['\x1b[C', '\x1b[C', '\x1b[C', '\x1b[C']);
    });

    it('stops repeating when the arrow is released', async () => {
      const { onWrite } = await renderRow();
      const { initialDelayMs, intervalMs } = constant.keyboard.repeat;
      await fireEvent(key('↓'), 'pressIn');
      await act(async () => {
        jest.advanceTimersByTime(initialDelayMs);
      });
      await fireEvent(key('↓'), 'pressOut');
      await fireEvent.press(key('↓'));
      await act(async () => {
        jest.advanceTimersByTime(intervalMs * 10);
      });
      expect(writtenSequences(onWrite)).toEqual(['\x1b[B', '\x1b[B']);
    });

    it('stops repeating when the row unmounts mid-hold', async () => {
      const { onWrite, unmount } = await renderRow();
      const { initialDelayMs } = constant.keyboard.repeat;
      await fireEvent(key('↑'), 'pressIn');
      await act(async () => {
        jest.advanceTimersByTime(initialDelayMs);
      });
      await unmount();
      await act(async () => {
        jest.advanceTimersByTime(initialDelayMs);
      });
      expect(writtenSequences(onWrite)).toEqual(['\x1b[A', '\x1b[A']);
    });

    it('repeats in the cursor mode of the latest render', async () => {
      const { onWrite, rerender } = await renderRow();
      const { initialDelayMs } = constant.keyboard.repeat;
      await fireEvent(key('↑'), 'pressIn');
      await rerender({ isApplicationCursorMode: true });
      await act(async () => {
        jest.advanceTimersByTime(initialDelayMs);
      });
      expect(writtenSequences(onWrite)).toEqual(['\x1b[A', '\x1bOA']);
    });

    it('composes a one-shot modifier into the first key only', async () => {
      const { onModifierUsed, onWrite, rerender } = await renderRow({ armedModifiers: [oneShot('shift')] });
      const { initialDelayMs } = constant.keyboard.repeat;
      await fireEvent(key('↑'), 'pressIn');
      // The screen disarms a one-shot modifier once its key consumed it.
      await rerender({ armedModifiers: NO_ARMED_MODIFIERS });
      await act(async () => {
        jest.advanceTimersByTime(initialDelayMs);
      });
      expect(writtenSequences(onWrite)).toEqual(['\x1b[1;2A', '\x1b[A']);
      expect(onModifierUsed).toHaveBeenCalledTimes(1);
    });

    it('composes a sticky modifier into every repeat', async () => {
      const { onWrite } = await renderRow({ armedModifiers: [sticky('shift')] });
      const { initialDelayMs, intervalMs } = constant.keyboard.repeat;
      await fireEvent(key('→'), 'pressIn');
      await act(async () => {
        jest.advanceTimersByTime(initialDelayMs + intervalMs);
      });
      expect(writtenSequences(onWrite)).toEqual(['\x1b[1;2C', '\x1b[1;2C', '\x1b[1;2C']);
    });

    it('composes two sticky modifiers into every repeat', async () => {
      const { onWrite } = await renderRow({ armedModifiers: [sticky('ctrl'), sticky('shift')] });
      const { initialDelayMs, intervalMs } = constant.keyboard.repeat;
      await fireEvent(key('↑'), 'pressIn');
      await act(async () => {
        jest.advanceTimersByTime(initialDelayMs + intervalMs);
      });
      expect(writtenSequences(onWrite)).toEqual(['\x1b[1;6A', '\x1b[1;6A', '\x1b[1;6A']);
    });

    it('keeps a sticky modifier in the repeats after a one-shot next to it was consumed', async () => {
      const { onModifierUsed, onWrite, rerender } = await renderRow({
        armedModifiers: [sticky('ctrl'), oneShot('shift')],
      });
      const { initialDelayMs } = constant.keyboard.repeat;
      await fireEvent(key('↑'), 'pressIn');
      // The screen consumes the one-shot shift and keeps the sticky ctrl.
      await rerender({ armedModifiers: [sticky('ctrl')] });
      await act(async () => {
        jest.advanceTimersByTime(initialDelayMs);
      });
      expect(writtenSequences(onWrite)).toEqual(['\x1b[1;6A', '\x1b[1;5A']);
      // Every written key reports its use while a modifier stays armed.
      expect(onModifierUsed).toHaveBeenCalledTimes(2);
    });

    it.each([
      { label: 'ESC', sequence: '\x1b' },
      { label: 'TAB', sequence: '\t' },
      { label: '/', sequence: '/' },
      { label: '-', sequence: '-' },
      { label: '~', sequence: '~' },
      { label: 'HOME', sequence: '\x1b[H' },
      { label: 'END', sequence: '\x1b[F' },
      { label: 'PGUP', sequence: '\x1b[5~' },
      { label: 'PGDN', sequence: '\x1b[6~' },
    ])('repeats a held $label until it is released', async ({ label, sequence }) => {
      const { onWrite } = await renderRow();
      const { initialDelayMs, intervalMs } = constant.keyboard.repeat;
      await fireEvent(key(label), 'pressIn');
      await act(async () => {
        jest.advanceTimersByTime(initialDelayMs + intervalMs);
      });
      await fireEvent(key(label), 'pressOut');
      await fireEvent.press(key(label));
      await act(async () => {
        jest.advanceTimersByTime(intervalMs * 10);
      });
      expect(writtenSequences(onWrite)).toEqual([sequence, sequence, sequence]);
    });

    it('does not repeat a held modifier or function key', async () => {
      const { onWrite } = await renderRow();
      await fireEvent(key('CTRL'), 'pressIn');
      await fireEvent.press(layersButton());
      await fireEvent(key('F1'), 'pressIn');
      await act(async () => {
        jest.advanceTimersByTime(constant.keyboard.repeat.initialDelayMs * 2);
      });
      expect(onWrite).not.toHaveBeenCalled();
    });

    it('stops repeating when the connection drops or the layer changes mid-hold', async () => {
      const { onWrite, rerender } = await renderRow();
      const { initialDelayMs } = constant.keyboard.repeat;
      await fireEvent(key('/'), 'pressIn');
      await rerender({ isConnected: false });
      await act(async () => {
        jest.advanceTimersByTime(initialDelayMs * 2);
      });
      expect(writtenSequences(onWrite)).toEqual(['/']);
      await rerender({ isConnected: true });
      await fireEvent(key('/'), 'pressIn');
      await fireEvent.press(layersButton());
      await act(async () => {
        jest.advanceTimersByTime(initialDelayMs * 2);
      });
      expect(writtenSequences(onWrite)).toEqual(['/', '/']);
    });

    it('sends nothing from a held arrow while disconnected', async () => {
      const { onWrite } = await renderRow({ isConnected: false });
      await fireEvent(key('↑'), 'pressIn');
      await act(async () => {
        jest.advanceTimersByTime(constant.keyboard.repeat.initialDelayMs * 2);
      });
      await fireEvent(key('↑'), 'pressOut');
      expect(onWrite).not.toHaveBeenCalled();
    });
  });

  it('disables the marker and copy keys while no selection is active', async () => {
    await renderRow({ isSelectionAcceptable: false });
    await fireEvent.press(layersButton());
    await fireEvent.press(layersButton());
    expect(screen.getByRole('button', { name: 'Select from marker' }).props.accessibilityState.disabled).toBe(true);
    expect(screen.getByRole('button', { name: 'Select to marker' }).props.accessibilityState.disabled).toBe(true);
    expect(screen.getByRole('button', { name: 'Accept selection' }).props.accessibilityState.disabled).toBe(true);
    expect(screen.getByRole('button', { name: 'Start selection' }).props.accessibilityState.disabled).not.toBe(true);
  });
  it('enables the marker keys with an active selection', async () => {
    await renderRow({ selection: activeSelection('from') });
    await fireEvent.press(layersButton());
    await fireEvent.press(layersButton());
    expect(screen.getByRole('button', { name: 'Select from marker' }).props.accessibilityState.disabled).not.toBe(true);
    expect(screen.getByRole('button', { name: 'Select to marker' }).props.accessibilityState.disabled).not.toBe(true);
  });
  it('reports selection toggles, marker taps and accept presses', async () => {
    const { onSelectionAccept, onSelectionMarkerTap, onSelectionToggle } = await renderRow({
      selection: activeSelection('from'),
    });
    await fireEvent.press(layersButton());
    await fireEvent.press(layersButton());
    await fireEvent.press(screen.getByRole('button', { name: 'Cancel selection' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Select from marker' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Select to marker' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Accept selection' }));
    expect(onSelectionToggle).toHaveBeenCalledTimes(1);
    expect(onSelectionMarkerTap.mock.calls.map(([marker]) => {
      return marker;
    })).toEqual(['from', 'to']);
    expect(onSelectionAccept).toHaveBeenCalledTimes(1);
  });
  it('highlights the active marker key', async () => {
    const { rerender } = await renderRow();
    await fireEvent.press(layersButton());
    await fireEvent.press(layersButton());
    await rerender({ selection: activeSelection('from') });
    expect(activeBackgroundOf(screen.getByRole('button', { name: 'Select from marker' }))).toBe('#5c5c8a');
    expect(activeBackgroundOf(screen.getByRole('button', { name: 'Select to marker' }))).toBeNull();
    await rerender({ selection: activeSelection('to') });
    expect(activeBackgroundOf(screen.getByRole('button', { name: 'Select to marker' }))).toBe('#5c5c8a');
    expect(activeBackgroundOf(screen.getByRole('button', { name: 'Select from marker' }))).toBeNull();
  });
  it('switches the toggle label with the selection mode', async () => {
    const { rerender } = await renderRow();
    await fireEvent.press(layersButton());
    await fireEvent.press(layersButton());
    expect(screen.queryByRole('button', { name: 'Start selection' })).toBeTruthy();
    await rerender({ selection: activeSelection('to') });
    expect(screen.getByRole('button', { name: 'Cancel selection' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Start selection' })).toBeNull();
  });
  it('keeps the selection keys enabled while disconnected', async () => {
    await renderRow({ isConnected: false, selection: activeSelection('from') });
    await fireEvent.press(layersButton());
    await fireEvent.press(layersButton());
    expect(screen.getByRole('button', { name: 'Cancel selection' }).props.accessibilityState.disabled).not.toBe(true);
    expect(screen.getByRole('button', { name: 'Select from marker' }).props.accessibilityState.disabled).not.toBe(true);
    expect(screen.getByRole('button', { name: 'Accept selection' }).props.accessibilityState.disabled).not.toBe(true);
  });

  it('forces the selection layer while a selection is active', async () => {
    const { rerender } = await renderRow();
    expect(screen.getByRole('button', { name: 'ESC' })).toBeTruthy();
    await rerender({ selection: activeSelection('from') });
    expect(screen.getByRole('button', { name: 'Cancel selection' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Select from marker' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'ESC' })).toBeNull();
    await rerender({ selection: null });
    expect(screen.getByRole('button', { name: 'ESC' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Cancel selection' })).toBeNull();
  });

  it('returns to the first layer after the selection ends', async () => {
    const { rerender } = await renderRow();
    await fireEvent.press(layersButton());
    await rerender({ selection: activeSelection('to') });
    expect(screen.getByRole('button', { name: 'Cancel selection' })).toBeTruthy();
    await rerender({ selection: null });
    expect(key('ESC')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'F1' })).toBeNull();
  });

  it('gives every selection key the height of two stacked key rows', async () => {
    const { rerender } = await renderRow();
    // The other layers stack two 40 pixel keys with a 2 pixel gap.
    expect(heightOf(key('ESC'))).toBe(40);
    await fireEvent.press(layersButton());
    await fireEvent.press(layersButton());
    const selectionKeys = () => {
      return [
        screen.getByRole('button', { name: 'Start selection' }),
        screen.getByRole('button', { name: 'Select from marker' }),
        screen.getByRole('button', { name: 'Select to marker' }),
        screen.getByRole('button', { name: 'Accept selection' }),
      ];
    };
    selectionKeys().forEach((selectionKey) => {
      expect(heightOf(selectionKey)).toBe(82);
    });
    await rerender({ isLandscape: true });
    selectionKeys().forEach((selectionKey) => {
      expect(heightOf(selectionKey)).toBe(82);
    });
  });

  it('keeps the keyboard button on the selection layer, above the layers button', async () => {
    const { onToggleKeyboard, rerender } = await renderRow();
    await fireEvent.press(layersButton());
    await fireEvent.press(layersButton());
    expect(screen.getByRole('button', { name: 'Toggle keyboard' })).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Toggle keyboard' }));
    // An active selection forces the same layer, so the button stays there.
    await rerender({ selection: activeSelection('from') });
    expect(screen.getByRole('button', { name: 'Toggle keyboard' })).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Toggle keyboard' }));
    await rerender({ selection: null });
    expect(screen.getByRole('button', { name: 'Toggle keyboard' })).toBeTruthy();
    expect(onToggleKeyboard).toHaveBeenCalledTimes(2);
  });
});

const heightOf = (element: { props: Record<string, any> }): number | undefined => {
  const style = element.props.style as unknown;
  const styles = Array.isArray(style) ? style : [style];
  const heights = styles
    .flatMap((entry) => {
      return typeof entry === 'object' && entry !== null ? entry.height : undefined;
    })
    .filter((height) => {
      return height !== undefined;
    });
  return heights[heights.length - 1];
};

const activeBackgroundOf = (element: { props: Record<string, any> }): string | null => {
  const style = element.props.style as unknown;
  const styles = Array.isArray(style) ? style : [style];
  const matches = styles.filter((style) => {
    return typeof style === 'object' && style !== null && style.backgroundColor === '#5c5c8a';
  });
  return matches.length > 0 ? '#5c5c8a' : null;
};
