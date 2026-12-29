import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useState } from 'react';
import type { ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { terminalThemeUtil } from '@/components/theme/terminal-theme';
import type { TerminalThemeColors } from '@/components/theme/terminal-theme';
import { sessionDotLegendUtil } from '@/features/terminal/session-dot-legend-util';
import type { SessionDotLegendGroup } from '@/features/terminal/session-dot-legend-util';
import { SessionStatusDot } from '@/features/terminal/session-status-dot';
import { useTerminalTheme } from '@/hooks/use-terminal-theme';

// A ScrollView needs a bounded height. The legend is about 340 tall, so this
// only bites on a short screen, where the legend scrolls instead of taking
// the whole drawer.
const LEGEND_MAX_HEIGHT = 360;

// One collapsed line under the session list. A tap expands the legend above
// it and the list gives up the room; a second tap hides it again.
export function SessionDotLegend() {
  const { colors, scheme } = useTerminalTheme();
  const styles = stylesByScheme[scheme];
  const [isExpanded, setIsExpanded] = useState(false);
  const groups = sessionDotLegendUtil.toGroups();

  const renderGroup = (group: SessionDotLegendGroup): ReactNode => {
    return (
      <View key={group.title}>
        <Text style={styles.groupTitle}>{group.title}</Text>
        {group.items.map((item) => {
          return (
            <View key={item.key} style={styles.item} testID={`tmux-dot-legend-item-${item.key}`}>
              <SessionStatusDot status={item.state} />
              <Text numberOfLines={2} style={styles.itemLabel}>
                {item.label}
              </Text>
            </View>
          );
        })}
      </View>
    );
  };

  return (
    <View style={styles.root}>
      {isExpanded ? (
        <ScrollView contentContainerStyle={styles.body} style={styles.bodyScroll} testID="tmux-dot-legend">
          {groups.map((group) => {
            return renderGroup(group);
          })}
        </ScrollView>
      ) : null}
      <Pressable
        accessibilityLabel={isExpanded ? 'Hide the dot legend' : 'Show the dot legend'}
        accessibilityRole="button"
        accessibilityState={{ expanded: isExpanded }}
        onPress={() => {
          setIsExpanded((previous) => {
            return !previous;
          });
        }}
        style={({ pressed }) => {
          return [styles.toggle, pressed ? styles.togglePressed : null];
        }}
        testID="tmux-dot-legend-toggle"
      >
        <MaterialCommunityIcons
          color={colors.muted}
          name={isExpanded ? 'chevron-down' : 'chevron-right'}
          size={20}
        />
        <Text style={styles.toggleText}>Dot legend</Text>
      </Pressable>
    </View>
  );
}

const createStyles = (colors: TerminalThemeColors) => {
  return StyleSheet.create({
    body: {
      paddingHorizontal: 14,
      paddingBottom: 6,
    },
    bodyScroll: {
      maxHeight: LEGEND_MAX_HEIGHT,
    },
    groupTitle: {
      color: colors.subtle,
      fontSize: 11,
      fontWeight: '700',
      letterSpacing: 0.5,
      paddingBottom: 2,
      paddingTop: 10,
    },
    item: {
      alignItems: 'center',
      flexDirection: 'row',
      gap: 10,
      minHeight: 28,
    },
    itemLabel: {
      color: colors.foreground,
      flex: 1,
      fontFamily: 'monospace',
      fontSize: 12,
    },
    root: {
      borderTopColor: colors.border,
      borderTopWidth: 1,
    },
    toggle: {
      alignItems: 'center',
      flexDirection: 'row',
      gap: 6,
      paddingHorizontal: 8,
      paddingVertical: 10,
    },
    togglePressed: {
      backgroundColor: colors.pressedBackground,
    },
    toggleText: {
      color: colors.muted,
      fontFamily: 'monospace',
      fontSize: 13,
    },
  });
};

const stylesByScheme = terminalThemeUtil.createStylesByScheme(createStyles);
