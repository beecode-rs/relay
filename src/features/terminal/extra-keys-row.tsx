import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { constant } from '@/constants/constant';
import { modifierInput } from '@/features/terminal/modifier-input';
import type { ArmedModifier, ArmedModifiers, TerminalModifierName } from '@/features/terminal/modifier-input';
import type { TerminalSelectionMarkerName, TerminalSelectionState } from '@/features/terminal/terminal-selection';
import { keySequences } from '@/services/terminal/key-sequences';
import type { TerminalKeyName } from '@/services/terminal/key-sequences';

type ExtraKeyDefinition =
  | { kind: 'special'; key: TerminalKeyName; label: string }
  | { kind: 'char'; char: string; label: string; longPressChar: string | null }
  | { kind: 'modifier'; label: string; modifier: TerminalModifierName };

const EXTRA_KEY_LAYER_ORDER = ['special', 'function', 'select'] as const;

type ExtraKeyLayerName = (typeof EXTRA_KEY_LAYER_ORDER)[number];

// A held key of this set keeps repeating until the finger lifts.
const REPEATING_KEYS: readonly TerminalKeyName[] = ['down', 'left', 'right', 'up'];

const SPECIAL_KEY_ROWS: ExtraKeyDefinition[][] = [
  [
    { kind: 'special', key: 'escape', label: 'ESC' },
    { kind: 'modifier', label: 'SHIFT', modifier: 'shift' },
    { kind: 'char', char: '/', label: '/', longPressChar: null },
    { kind: 'char', char: '-', label: '-', longPressChar: '|' },
    { kind: 'special', key: 'home', label: 'HOME' },
    { kind: 'special', key: 'up', label: '↑' },
    { kind: 'special', key: 'end', label: 'END' },
    { kind: 'special', key: 'pgup', label: 'PGUP' },
  ],
  [
    { kind: 'special', key: 'tab', label: 'TAB' },
    { kind: 'modifier', label: 'CTRL', modifier: 'ctrl' },
    { kind: 'modifier', label: 'ALT', modifier: 'alt' },
    { kind: 'char', char: '~', label: '~', longPressChar: null },
    { kind: 'special', key: 'left', label: '←' },
    { kind: 'special', key: 'down', label: '↓' },
    { kind: 'special', key: 'right', label: '→' },
    { kind: 'special', key: 'pgdn', label: 'PGDN' },
  ],
];

const FUNCTION_KEY_ROWS: ExtraKeyDefinition[][] = [
  [
    { kind: 'special', key: 'f1', label: 'F1' },
    { kind: 'special', key: 'f2', label: 'F2' },
    { kind: 'special', key: 'f3', label: 'F3' },
    { kind: 'special', key: 'f4', label: 'F4' },
    { kind: 'special', key: 'f5', label: 'F5' },
    { kind: 'special', key: 'f6', label: 'F6' },
  ],
  [
    { kind: 'special', key: 'f7', label: 'F7' },
    { kind: 'special', key: 'f8', label: 'F8' },
    { kind: 'special', key: 'f9', label: 'F9' },
    { kind: 'special', key: 'f10', label: 'F10' },
    { kind: 'special', key: 'f11', label: 'F11' },
    { kind: 'special', key: 'f12', label: 'F12' },
  ],
];

const KEY_ROWS_BY_LAYER: Record<ExtraKeyLayerName, ExtraKeyDefinition[][]> = {
  function: FUNCTION_KEY_ROWS,
  select: [],
  special: SPECIAL_KEY_ROWS,
};

export const EXTRA_KEY_LABELS = SPECIAL_KEY_ROWS.flatMap((row) => {
  return row.map((definition) => {
    return definition.label;
  });
});

export const FUNCTION_KEY_LABELS = FUNCTION_KEY_ROWS.flatMap((row) => {
  return row.map((definition) => {
    return definition.label;
  });
});


export type ExtraKeysRowProps = {
  armedModifiers: ArmedModifiers;
  isSelectionAcceptable: boolean;
  isApplicationCursorMode: boolean;
  isConnected: boolean;
  isKeyboardVisible: boolean;
  isLandscape: boolean;
  onModifierLongPress(modifier: TerminalModifierName): void;
  onModifierTap(modifier: TerminalModifierName): void;
  onModifierUsed(): void;
  onSelectionAccept(): void;
  onSelectionMarkerTap(marker: TerminalSelectionMarkerName): void;
  onSelectionToggle(): void;
  onToggleKeyboard(): void;
  onWrite(sequence: string): void;
  selection: TerminalSelectionState | null;
};

// The armed entry behind a modifier key, or undefined for any other key and
// for a modifier that is not armed.
const armedEntryOfKey = (
  definition: ExtraKeyDefinition,
  armedModifiers: ArmedModifiers
): ArmedModifier | undefined => {
  if (definition.kind !== 'modifier') {
    return undefined;
  }
  return modifierInput.armedEntryOf(armedModifiers, definition.modifier);
};

const isRepeatingKey = (definition: ExtraKeyDefinition): boolean => {
  return definition.kind === 'special' && REPEATING_KEYS.includes(definition.key);
};

const stickyDotTestIdOf = (modifier: TerminalModifierName): string => {
  return `extra-key-sticky-${modifier}`;
};

// The icon shows what a tap will do, not the current keyboard state.
const keyboardIconNameOf = (isKeyboardVisible: boolean): 'keyboard' | 'keyboard-off' => {
  if (isKeyboardVisible) {
    return 'keyboard-off';
  }
  return 'keyboard';
};

const layerIconNameOf = (
  layerName: ExtraKeyLayerName
): 'layers' | 'layers-outline' | 'select-marker' => {
  if (layerName === 'special') {
    return 'layers-outline';
  }
  if (layerName === 'function') {
    return 'layers';
  }
  return 'select-marker';
};

const nextLayerName = (layerName: ExtraKeyLayerName): ExtraKeyLayerName => {
  const currentIndex = EXTRA_KEY_LAYER_ORDER.indexOf(layerName);
  const next = EXTRA_KEY_LAYER_ORDER[(currentIndex + 1) % EXTRA_KEY_LAYER_ORDER.length];
  if (next === undefined) {
    return layerName;
  }
  return next;
};

export function ExtraKeysRow({
  armedModifiers,
  isSelectionAcceptable,
  isApplicationCursorMode,
  isConnected,
  isKeyboardVisible,
  isLandscape,
  onModifierLongPress,
  onModifierTap,
  onModifierUsed,
  onSelectionAccept,
  onSelectionMarkerTap,
  onSelectionToggle,
  onToggleKeyboard,
  onWrite,
  selection,
}: ExtraKeysRowProps) {
  const [layerName, setLayerName] = useState<ExtraKeyLayerName>('special');
  const [wasSelecting, setWasSelecting] = useState(false);
  // Hold-to-repeat state: the wait before the first repeat, the repeat itself,
  // and whether the touch in progress already sent its key on touch down.
  const keyRepeatTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const keyRepeatIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const isKeySentOnPressInRef = useRef(false);

  // An ended selection drops the bar back to the first layer, so accepting a
  // copy or cancelling never strands the user on the selection keys.
  const isSelecting = selection !== null;
  if (wasSelecting !== isSelecting) {
    setWasSelecting(isSelecting);
    if (!isSelecting) {
      setLayerName('special');
    }
  }

  const writeSequence = (sequence: string) => {
    const composed = modifierInput.composeSequence({
      modifiers: modifierInput.toNames(armedModifiers),
      sequence,
    });
    onWrite(composed);
    if (armedModifiers.length > 0) {
      onModifierUsed();
    }
  };

  const sendKey = (definition: ExtraKeyDefinition) => {
    if (definition.kind === 'special') {
      writeSequence(keySequences.sequenceFor({ key: definition.key, isApplicationCursorMode }));
      return;
    }
    if (definition.kind === 'char') {
      writeSequence(definition.char);
    }
  };

  // The repeat timer fires between renders, so it must reach the sender of
  // the latest one: a one-shot modifier consumed by the first key is not
  // composed into the repeats after it.
  const sendKeyRef = useRef(sendKey);
  useEffect(() => {
    sendKeyRef.current = sendKey;
  });

  const stopKeyRepeat = useCallback(() => {
    if (keyRepeatTimeoutRef.current !== null) {
      clearTimeout(keyRepeatTimeoutRef.current);
      keyRepeatTimeoutRef.current = null;
    }
    if (keyRepeatIntervalRef.current !== null) {
      clearInterval(keyRepeatIntervalRef.current);
      keyRepeatIntervalRef.current = null;
    }
  }, []);

  // The caller sends the first key itself; the next one follows after the
  // initial delay, then one on every interval until the repeat is stopped.
  const startKeyRepeat = (definition: ExtraKeyDefinition) => {
    stopKeyRepeat();
    keyRepeatTimeoutRef.current = setTimeout(() => {
      keyRepeatTimeoutRef.current = null;
      sendKeyRef.current(definition);
      keyRepeatIntervalRef.current = setInterval(() => {
        sendKeyRef.current(definition);
      }, constant.keyboard.repeat.intervalMs);
    }, constant.keyboard.repeat.initialDelayMs);
  };

  // A row that unmounts mid-hold must not keep writing to the session.
  useEffect(() => {
    return () => {
      stopKeyRepeat();
    };
  }, [stopKeyRepeat]);

  const handleKeyPressIn = (definition: ExtraKeyDefinition) => {
    if (!isRepeatingKey(definition)) {
      return;
    }
    // The key goes out on touch down so a hold starts right away; the press
    // that follows the release must not send it a second time.
    isKeySentOnPressInRef.current = true;
    sendKey(definition);
    startKeyRepeat(definition);
  };

  const handleKeyPressOut = () => {
    stopKeyRepeat();
  };

  const handleKeyPress = (definition: ExtraKeyDefinition) => {
    if (isRepeatingKey(definition)) {
      // A touch already sent the key on touch down. Only a screen-reader
      // activation arrives as a press without a press-in before it.
      if (isKeySentOnPressInRef.current) {
        isKeySentOnPressInRef.current = false;
        return;
      }
      sendKey(definition);
      return;
    }
    if (definition.kind === 'modifier') {
      onModifierTap(definition.modifier);
      return;
    }
    sendKey(definition);
  };

  const handleKeyLongPress = (definition: ExtraKeyDefinition) => {
    if (definition.kind === 'char' && definition.longPressChar !== null) {
      writeSequence(definition.longPressChar);
      return;
    }
    if (definition.kind === 'modifier') {
      onModifierLongPress(definition.modifier);
    }
  };

  const handleLayerToggle = () => {
    setLayerName(nextLayerName(layerName));
  };

  // An active selection always surfaces its own layer so the marker and copy
  // keys are reachable right after a long-press starts selecting.
  const activeLayerName = isSelecting ? 'select' : layerName;

  return (
    <View style={[styles.bar, isLandscape && styles.barLandscape]} testID="extra-keys-bar">
      <View style={[styles.keyRows, isLandscape && styles.keyRowsLandscape]} testID="extra-keys-groups">
        {activeLayerName === 'select' ? (
          // The only row of its layer: each key takes the height of two
          // stacked keys so the bar keeps the height of the other layers.
          <View style={[styles.keyRow, isLandscape && styles.keyColumn]}>
            <Pressable
              accessibilityLabel={selection === null ? 'Start selection' : 'Cancel selection'}
              accessibilityRole="button"
              onPress={onSelectionToggle}
              style={[styles.key, styles.selectionKey, isLandscape && styles.keyLandscape]}
            >
              <Text style={styles.keyLabel}>{selection === null ? 'SELECT' : 'CANCEL'}</Text>
            </Pressable>
            <Pressable
              accessibilityLabel="Select from marker"
              accessibilityRole="button"
              disabled={selection === null}
              onPress={() => {
                onSelectionMarkerTap('from');
              }}
              style={[
                styles.key,
                styles.selectionKey,
                isLandscape && styles.keyLandscape,
                selection?.activeMarker === 'from' && styles.keyActive,
                selection === null && styles.keyDisabled,
              ]}
            >
              <Text style={styles.keyLabel}>FROM</Text>
            </Pressable>
            <Pressable
              accessibilityLabel="Select to marker"
              accessibilityRole="button"
              disabled={selection === null}
              onPress={() => {
                onSelectionMarkerTap('to');
              }}
              style={[
                styles.key,
                styles.selectionKey,
                isLandscape && styles.keyLandscape,
                selection?.activeMarker === 'to' && styles.keyActive,
                selection === null && styles.keyDisabled,
              ]}
            >
              <Text style={styles.keyLabel}>TO</Text>
            </Pressable>
            <Pressable
              accessibilityLabel="Accept selection"
              accessibilityRole="button"
              disabled={selection === null || !isSelectionAcceptable}
              onPress={onSelectionAccept}
              style={[
                styles.key,
                styles.selectionKey,
                isLandscape && styles.keyLandscape,
                (selection === null || !isSelectionAcceptable) && styles.keyDisabled,
              ]}
            >
              <Text style={styles.keyLabel}>COPY</Text>
            </Pressable>
          </View>
        ) : (
          KEY_ROWS_BY_LAYER[activeLayerName].map((row, rowIndex) => {
            return (
              <View key={rowIndex} style={[styles.keyRow, isLandscape && styles.keyColumn]}>
                {row.map((definition) => {
                  const isRepeating = isRepeatingKey(definition);
                  const armedEntry = armedEntryOfKey(definition, armedModifiers);
                  // The tint alone cannot tell a sticky modifier from a
                  // one-shot one, so a sticky one carries a dot for as long
                  // as it stays armed, pressed or not.
                  const isSticky = armedEntry !== undefined && armedEntry.isSticky;
                  return (
                    <Pressable
                      accessibilityRole="button"
                      disabled={!isConnected}
                      key={definition.label}
                      onLongPress={
                        isRepeating
                          ? undefined
                          : () => {
                              handleKeyLongPress(definition);
                            }
                      }
                      onPress={() => {
                        handleKeyPress(definition);
                      }}
                      onPressIn={() => {
                        handleKeyPressIn(definition);
                      }}
                      onPressOut={handleKeyPressOut}
                      style={[
                        styles.key,
                        isLandscape && styles.keyLandscape,
                        armedEntry !== undefined && styles.keyActive,
                        !isConnected && styles.keyDisabled,
                      ]}
                    >
                      <Text adjustsFontSizeToFit numberOfLines={1} style={styles.keyLabel}>
                        {definition.label}
                      </Text>
                      {isSticky && definition.kind === 'modifier' && (
                        <View
                          style={styles.stickyDot}
                          testID={stickyDotTestIdOf(definition.modifier)}
                        />
                      )}
                    </Pressable>
                  );
                })}
              </View>
            );
          })
        )}
      </View>
      <View style={[styles.utilityColumn, isLandscape && styles.utilityRow]}>
        <Pressable
          accessibilityLabel="Toggle keyboard"
          accessibilityRole="button"
          onPress={onToggleKeyboard}
          style={styles.utilityKey}
        >
          <MaterialCommunityIcons
            color={constant.terminal.fg}
            name={keyboardIconNameOf(isKeyboardVisible)}
            size={18}
          />
        </Pressable>
        <Pressable
          accessibilityLabel="Extra key layers"
          accessibilityRole="button"
          onPress={handleLayerToggle}
          style={styles.utilityKey}
        >
          <MaterialCommunityIcons
            color={constant.terminal.fg}
            name={layerIconNameOf(activeLayerName)}
            size={18}
          />
        </Pressable>
      </View>
    </View>
  );
}

const KEY_HEIGHT = 40;
const KEY_GAP = 2;
// A selection key stands in for two stacked keys, the gap between them
// included. The selection layer has one row (portrait) or four keys per
// column (landscape) where the other layers have two rows or eight keys,
// so this keeps every layer the same height.
const SELECTION_KEY_HEIGHT = KEY_HEIGHT * 2 + KEY_GAP;

const styles = StyleSheet.create({
  bar: {
    backgroundColor: '#111111',
    flexDirection: 'row',
    gap: KEY_GAP,
    paddingBottom: 4,
    paddingHorizontal: 2,
  },
  barLandscape: {
    flexDirection: 'column',
  },
  keyRows: {
    flex: 1,
  },
  keyRowsLandscape: {
    flexDirection: 'row',
    gap: KEY_GAP,
  },
  keyRow: {
    flexDirection: 'row',
    gap: KEY_GAP,
    marginTop: KEY_GAP,
  },
  keyColumn: {
    flex: 1,
    flexDirection: 'column',
  },
  utilityColumn: {
    flexDirection: 'column',
    gap: KEY_GAP,
    marginTop: KEY_GAP,
    width: 52,
  },
  utilityRow: {
    flexDirection: 'row',
    width: '100%',
  },
  utilityKey: {
    alignItems: 'center',
    backgroundColor: '#2b2b2b',
    flex: 1,
    height: KEY_HEIGHT,
    justifyContent: 'center',
  },
  key: {
    alignItems: 'center',
    backgroundColor: '#2b2b2b',
    flex: 1,
    height: KEY_HEIGHT,
    justifyContent: 'center',
  },
  selectionKey: {
    height: SELECTION_KEY_HEIGHT,
  },
  keyLandscape: {
    width: 52,
  },
  keyActive: {
    backgroundColor: '#5c5c8a',
  },
  keyDisabled: {
    opacity: 0.4,
  },
  keyLabel: {
    color: constant.terminal.fg,
    fontSize: 13,
  },
  stickyDot: {
    backgroundColor: constant.terminal.fg,
    borderRadius: 3,
    height: 6,
    position: 'absolute',
    right: 5,
    top: 5,
    width: 6,
  },
});
