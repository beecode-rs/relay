import { terminalThemeColors } from '@/components/theme/terminal-theme';
import type { TerminalThemeColors } from '@/components/theme/terminal-theme';
import { useOptionalThemePreference } from '@/components/theme/theme-context';
import type { EffectiveThemeScheme } from '@/services/theme/theme-preference';

export type TerminalTheme = { colors: TerminalThemeColors; scheme: EffectiveThemeScheme };

// The terminal follows the theme picked in Settings; without a provider it
// keeps the classic dark look.
export function useTerminalTheme(): TerminalTheme {
  const scheme = useOptionalThemePreference()?.effectiveScheme ?? 'dark';

  return { colors: terminalThemeColors[scheme], scheme };
}
