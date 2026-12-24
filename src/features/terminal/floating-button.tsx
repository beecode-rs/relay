import { type JSX } from 'react';
import { StyleSheet } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { FAB } from 'react-native-paper';

import type { TerminalFloatingButtonOpacityPercent } from '@/services/terminal/terminal-preference';

const EDGE_OFFSET_PX = 8;
const SIDE_MARGIN_PX = 16;

export type FloatingButtonProps = {
  isFullscreen: boolean;
  onToggle(): void;
  opacityPercent: TerminalFloatingButtonOpacityPercent;
};

// Toggles the terminal's full screen. It rides on the terminal surface, so it
// never lands on the extra keys strip that stands beside the terminal in
// landscape.
export function FloatingButton({ isFullscreen, onToggle, opacityPercent }: FloatingButtonProps): JSX.Element {
  const safeAreaInsets = useSafeAreaInsets();
  // Full screen runs the terminal under the status bar and the camera cutout.
  // The button steps below and beside them so it is never hidden by the cutout.
  const cutoutInsets = isFullscreen ? safeAreaInsets : { right: 0, top: 0 };

  return (
    <FAB
      accessibilityLabel={isFullscreen ? 'Exit full screen' : 'Enter full screen'}
      icon={isFullscreen ? 'arrow-collapse' : 'arrow-expand'}
      mode="flat"
      onPress={onToggle}
      size="small"
      style={[
        styles.floatingButton,
        {
          opacity: opacityPercent / 100,
          right: cutoutInsets.right + SIDE_MARGIN_PX,
          top: cutoutInsets.top + EDGE_OFFSET_PX,
        },
      ]}
      testID="terminal-floating-button"
    />
  );
}

const styles = StyleSheet.create({
  floatingButton: {
    position: 'absolute',
    zIndex: 1,
  },
});
