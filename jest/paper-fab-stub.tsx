import { type JSX } from 'react';
import { type StyleProp, Pressable, Text, type ViewStyle } from 'react-native';

type PaperModule = typeof import('react-native-paper');

interface FabStubProps {
  accessibilityLabel?: string;
  icon?: string;
  onPress?: () => void;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

// One Pressable carrying the props the screen tests assert on. The real FAB
// spreads them over an animated Surface and an inner ripple, none of which
// changes how the screen wires the button.
const FabStub = ({ accessibilityLabel, icon, onPress, style, testID }: FabStubProps): JSX.Element => {
  return (
    <Pressable
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="button"
      onPress={onPress}
      style={style}
      testID={testID}
    >
      <Text>{icon}</Text>
    </Pressable>
  );
};

export const createPaperModuleWithFabStub = (): PaperModule => {
  const actual = jest.requireActual<PaperModule>('react-native-paper');

  return { ...actual, FAB: FabStub as unknown as PaperModule['FAB'] };
};
