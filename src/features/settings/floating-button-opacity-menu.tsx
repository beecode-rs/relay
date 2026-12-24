import { type JSX, useState } from 'react';
import { Button, Menu } from 'react-native-paper';

import { useTerminalPreference } from '@/components/terminal-preference-context';
import type { TerminalFloatingButtonOpacityPercent } from '@/services/terminal/terminal-preference';

const FLOATING_BUTTON_OPACITY_OPTIONS: { label: string; value: TerminalFloatingButtonOpacityPercent }[] = [
  { label: '20%', value: 20 },
  { label: '40%', value: 40 },
  { label: '60%', value: 60 },
  { label: '80%', value: 80 },
  { label: '100%', value: 100 },
];

export const FloatingButtonOpacityMenu = (): JSX.Element => {
  const { preference, savePreference } = useTerminalPreference();
  const [isVisible, setIsVisible] = useState(false);

  const resolveLeadingIcon = (params: { isMatch: boolean }): string | undefined => {
    if (params.isMatch) {
      return 'check';
    }

    return undefined;
  };

  const selectOpacityPercent = (opacityPercent: TerminalFloatingButtonOpacityPercent): void => {
    setIsVisible(false);
    void savePreference({ ...preference, floatingButtonOpacityPercent: opacityPercent });
  };

  return (
    <Menu
      anchor={
        <Button
          compact
          mode="outlined"
          onPress={() => {
            setIsVisible(true);
          }}
          testID="floating-button-opacity-menu-anchor"
        >
          {`${String(preference.floatingButtonOpacityPercent)}%`}
        </Button>
      }
      onDismiss={() => {
        setIsVisible(false);
      }}
      visible={isVisible}
    >
      {FLOATING_BUTTON_OPACITY_OPTIONS.map((option) => {
        return (
          <Menu.Item
            key={option.value}
            leadingIcon={resolveLeadingIcon({
              isMatch: preference.floatingButtonOpacityPercent === option.value,
            })}
            onPress={() => {
              selectOpacityPercent(option.value);
            }}
            testID={`floating-button-opacity-option-${option.value}`}
            title={option.label}
          />
        );
      })}
    </Menu>
  );
};
