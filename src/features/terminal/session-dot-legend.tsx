import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useState } from 'react';
import type { ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { constant } from '@/constants/constant';
import { sessionDotLegendUtil } from '@/features/terminal/session-dot-legend-util';
import type { SessionDotLegendGroup } from '@/features/terminal/session-dot-legend-util';
import { SessionStatusDot } from '@/features/terminal/session-status-dot';

const MUTED_COLOR = '#9e9e9e';
const TITLE_COLOR = '#757575';
const ROW_PRESSED_BG = '#222222';
// A ScrollView needs a bounded height. The legend is about 340 tall, so this
// only bites on a short screen, where the legend scrolls instead of taking
// the whole drawer.
const LEGEND_MAX_HEIGHT = 360;

// One collapsed line under the session list. A tap expands the legend above
// it and the list gives up the room; a second tap hides it again.
export function SessionDotLegend() {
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
          color={MUTED_COLOR}
          name={isExpanded ? 'chevron-down' : 'chevron-right'}
          size={20}
        />
        <Text style={styles.toggleText}>Dot legend</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  body: {
    paddingHorizontal: 14,
    paddingBottom: 6,
  },
  bodyScroll: {
    maxHeight: LEGEND_MAX_HEIGHT,
  },
  groupTitle: {
    color: TITLE_COLOR,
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
    color: constant.terminal.fg,
    flex: 1,
    fontFamily: 'monospace',
    fontSize: 12,
  },
  root: {
    borderTopColor: '#222222',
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
    backgroundColor: ROW_PRESSED_BG,
  },
  toggleText: {
    color: MUTED_COLOR,
    fontFamily: 'monospace',
    fontSize: 13,
  },
});
