import { constant } from '@/constants/constant';
import type { EffectiveThemeScheme } from '@/services/theme/theme-preference';

export type TerminalSelectionColors = {
  bg: string;
  fromActiveBg: string;
  fromBg: string;
  toActiveBg: string;
  toBg: string;
};

export type TerminalThemeColors = {
  background: string;
  barBackground: string;
  border: string;
  cardBackground: string;
  currentServerBackground: string;
  currentSessionBackground: string;
  currentSessionBorder: string;
  dotRing: string;
  error: string;
  foreground: string;
  inputBackground: string;
  keyActiveBackground: string;
  keyBackground: string;
  menuIconBlue: string;
  menuIconGreen: string;
  menuIconPurple: string;
  // Remote programs mostly pick text colors for a dark screen. Where this is
  // set, a text color below the ratio against its background is shifted until
  // it is readable; null draws every color exactly as sent.
  minimumContrastRatio: number | null;
  muted: string;
  pressedBackground: string;
  selection: TerminalSelectionColors;
  subtle: string;
};

export const terminalThemeColors: Record<EffectiveThemeScheme, TerminalThemeColors> = {
  dark: {
    background: constant.terminal.bg,
    barBackground: '#111111',
    border: '#222222',
    cardBackground: '#1c1c1c',
    currentServerBackground: '#191919',
    currentSessionBackground: '#1a241a',
    currentSessionBorder: '#00cd00',
    dotRing: '#44444a',
    error: '#ff8a80',
    foreground: constant.terminal.fg,
    inputBackground: '#000000',
    keyActiveBackground: '#5c5c8a',
    keyBackground: '#2b2b2b',
    menuIconBlue: '#81d4fa',
    menuIconGreen: '#66bb6a',
    menuIconPurple: '#ce93d8',
    minimumContrastRatio: null,
    muted: '#9e9e9e',
    pressedBackground: '#222222',
    selection: constant.terminal.selection,
    subtle: '#757575',
  },
  light: {
    background: '#ffffff',
    barBackground: '#f3f3f5',
    border: '#dcdde2',
    cardBackground: '#ffffff',
    currentServerBackground: '#e9eaee',
    currentSessionBackground: '#dcefdc',
    currentSessionBorder: '#1b8a1b',
    dotRing: '#c0c1c8',
    error: '#ba1a1a',
    foreground: '#1c1c1c',
    inputBackground: '#f0f0f3',
    keyActiveBackground: '#a9b0e0',
    keyBackground: '#dcdde2',
    menuIconBlue: '#0277bd',
    menuIconGreen: '#2e7d32',
    menuIconPurple: '#7b1fa2',
    minimumContrastRatio: 4.5,
    muted: '#60646c',
    pressedBackground: '#e0e1e6',
    selection: {
      bg: '#b5d3f5',
      fromActiveBg: '#57d95c',
      fromBg: '#a5d6a7',
      toActiveBg: '#e8945a',
      toBg: '#f0c2a2',
    },
    subtle: '#6b6b6b',
  },
};

export const terminalThemeUtil = {
  // Both style sheets are built once at module load, so a theme switch only
  // picks the other one.
  createStylesByScheme<TStyles>(
    createStyles: (colors: TerminalThemeColors) => TStyles
  ): Record<EffectiveThemeScheme, TStyles> {
    return {
      dark: createStyles(terminalThemeColors.dark),
      light: createStyles(terminalThemeColors.light),
    };
  },
};
