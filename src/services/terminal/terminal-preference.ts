export type TerminalFontSizeOption = 'xs' | 's' | 'm' | 'l' | 'xl' | 'xxl';

// How see-through the floating full screen button is, in percent.
export type TerminalFloatingButtonOpacityPercent = 20 | 40 | 60 | 80 | 100;

export type FontSizeStepDirection = 'down' | 'up';

export type TerminalPreference = {
  floatingButtonOpacityPercent: TerminalFloatingButtonOpacityPercent;
  fontSize: TerminalFontSizeOption;
  isFloatingButtonEnabled: boolean;
  isKeyboardCompatibilityEnabled: boolean;
  isSelectionFollowFingerEnabled: boolean;
};

export type TerminalPreferenceStorage = {
  readPreference(): Promise<string | null>;
  writePreference(params: { value: string }): Promise<void>;
};

export const DEFAULT_TERMINAL_PREFERENCE: TerminalPreference = {
  floatingButtonOpacityPercent: 40,
  fontSize: 'm',
  // On, so the full screen toggle is there to be found; turning it off is
  // the user's call and then there is no way into full screen.
  isFloatingButtonEnabled: true,
  isKeyboardCompatibilityEnabled: false,
  isSelectionFollowFingerEnabled: false,
};
