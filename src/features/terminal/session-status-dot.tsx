import { StyleSheet, View } from 'react-native';

import {
  type SessionDotState,
  sessionStatusDotUtil,
} from '@/features/terminal/session-status-dot-util';
import { useBlinkPhase } from '@/features/terminal/use-blink-phase';
import { useReducedMotion } from '@/hooks/use-reduced-motion';
import { useTerminalTheme } from '@/hooks/use-terminal-theme';

const DOT_SIZE = 16;
const RING_WIDTH = 3;
const RING_GAP = 1;
const FILL_SIZE = DOT_SIZE - 2 * (RING_WIDTH + RING_GAP);

export type SessionStatusDotProps = {
  // Only the status booleans are read, so the legend can feed a sample state.
  // Undefined until the first status poll of the server answers; the dot
  // then shows only the grey ring so the row keeps its layout.
  status: SessionDotState | undefined;
  testID?: string;
};

// The ring tells who is attached, the fill what the session is doing; the
// two are independent. Blinking toggles between two fixed colors on a shared
// timer instead of animating, because a looping color animation repaints
// every frame.
export function SessionStatusDot({ status, testID }: SessionStatusDotProps) {
  const { colors } = useTerminalTheme();
  const isReducedMotion = useReducedMotion();
  const fill = status === undefined ? 'empty' : sessionStatusDotUtil.toFill({ session: status });
  const ring = status === undefined ? 'none' : sessionStatusDotUtil.toRing({ session: status });
  const isBlinkOn = useBlinkPhase({ isBlinking: !isReducedMotion && sessionStatusDotUtil.isBlinking({ fill }) });
  const ringColors = sessionStatusDotUtil.toRingColors({ detachedColor: colors.dotRing, ring });
  const fillColor = sessionStatusDotUtil.toFillColor({ fill, isBlinkOn });
  const label = status === undefined ? 'status unknown' : sessionStatusDotUtil.toLabel({ session: status });

  return (
    <View
      accessibilityLabel={label}
      accessible
      style={[
        styles.ring,
        {
          borderBottomColor: ringColors.bottom,
          borderLeftColor: ringColors.left,
          borderRightColor: ringColors.right,
          borderTopColor: ringColors.top,
        },
      ]}
      testID={testID}
    >
      {fillColor !== null ? <View style={[styles.fill, { backgroundColor: fillColor }]} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: {
    borderRadius: FILL_SIZE / 2,
    height: FILL_SIZE,
    width: FILL_SIZE,
  },
  ring: {
    alignItems: 'center',
    borderRadius: DOT_SIZE / 2,
    borderWidth: RING_WIDTH,
    height: DOT_SIZE,
    justifyContent: 'center',
    width: DOT_SIZE,
  },
});
