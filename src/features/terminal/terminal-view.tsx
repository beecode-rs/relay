import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { PanResponder, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type {
  GestureResponderEvent,
  GestureResponderHandlers,
  LayoutChangeEvent,
  NativeScrollEvent,
  NativeSyntheticEvent,
  TextStyle,
} from 'react-native';

import { terminalThemeUtil } from '@/components/theme/terminal-theme';
import type { TerminalThemeColors } from '@/components/theme/terminal-theme';
import { constant } from '@/constants/constant';
import { orderedRangeOf, rowSelectionOf, rowWidthOf } from '@/features/terminal/terminal-selection';
import type {
  TerminalSelectionPosition,
  TerminalSelectionState,
  TerminalRowSelection,
} from '@/features/terminal/terminal-selection';
import { terminalViewUtil } from '@/features/terminal/terminal-view-util';
import type { TerminalRowPiece } from '@/features/terminal/terminal-view-util';
import { useTerminalTheme } from '@/hooks/use-terminal-theme';
import type { TerminalMousePosition } from '@/services/terminal/key-sequences';
import { terminalContrastUtil } from '@/services/terminal/terminal-contrast';
import { terminalUnicodeWidthUtil } from '@/services/terminal/terminal-unicode-provider';
import type { StyledRow, StyledSegment, TerminalSnapshot } from '@/services/terminal/terminal-serializer';

export type TerminalFontProps = {
  boldFontFamily: string;
  fontFamily: string;
  fontSize: number;
  lineHeight: number;
};

export type TerminalSelectionMoveMode = 'follow' | 'relative';

export type TerminalViewProps = TerminalFontProps & {
  charWidthPx?: number;
  composedText?: string | null;
  followRequestCount?: number;
  isCursorVisible: boolean;
  isRemoteScrollEnabled?: boolean;
  onPress?(): void;
  onScrollRows?(params: { rows: number; x?: number; y?: number }): void;
  onSelectionLongPress?(position: TerminalSelectionPosition): void;
  onSelectionMarkerSwitch?(): void;
  onSelectionMove?(position: TerminalSelectionPosition): void;
  onSurfaceLayout?(size: { heightPx: number; widthPx: number }): void;
  // A tap on the remote surface, a touch that ended without drifting past the
  // slop, dragging or holding into a long-press, at the cell under the finger.
  onTap?(position: TerminalMousePosition): void;
  // Scrolls the local surface once so this line sits at the top, instead of
  // following the tail: a selection document opens on the window the live
  // screen showed.
  pinnedTopLine?: number;
  selection?: TerminalSelectionState | null;
  selectionMoveMode?: TerminalSelectionMoveMode;
  snapshot: TerminalSnapshot;
};

type TerminalRowTheme = TerminalFontProps & { colors: TerminalThemeColors };

type TerminalRowProps = TerminalRowTheme & {
  composedColumn: number | null;
  composedText: string | null;
  cursorColumn: number | null;
  row: StyledRow;
  selection: TerminalRowSelection | null;
};

type TerminalRowChunkProps = TerminalRowTheme & {
  columnCount: number;
  composedColumn: number | null;
  composedText: string | null;
  cursorColumn: number | null;
  cursorLine: number | null;
  firstLine: number;
  rows: StyledRow[];
  selection: TerminalSelectionState | null;
};

// Block and powerline glyphs paint shapes, not text: where a program set the
// background as well, shifting their color would break the shape apart.
const SHAPE_GLYPHS_PATTERN = /^[\s\u2580-\u259f\ue0b0-\ue0d4]+$/;

const toTextColor = (params: {
  background: string;
  color: string;
  colors: TerminalThemeColors;
  segment: StyledSegment;
}): string => {
  const { background, color, colors, segment } = params;
  if (colors.minimumContrastRatio === null) {
    return color;
  }
  if (segment.bgColor !== undefined && SHAPE_GLYPHS_PATTERN.test(segment.text)) {
    return color;
  }

  return terminalContrastUtil.toReadableColor({ background, color, minimumRatio: colors.minimumContrastRatio });
};

const pieceStyleOf = (piece: TerminalRowPiece, theme: TerminalRowTheme): TextStyle => {
  const { colors } = theme;
  const { segment } = piece;
  const foreground = segment.fgColor ?? colors.foreground;
  const background = segment.bgColor ?? colors.background;
  const backgroundColor = piece.backgroundColor ?? (segment.inverse ? foreground : background);
  return {
    backgroundColor,
    color: toTextColor({
      background: backgroundColor,
      color: segment.inverse ? background : foreground,
      colors,
      segment,
    }),
    // Bold comes from swapping to the 700 family only: also setting
    // fontWeight '700' makes Android measure the span's leading whitespace
    // with the fallback font's advance, shifting every following column left
    // (the opencode logo's fragmented rows). Italic is likewise not applied:
    // synthesizing it triggers the same collapse, so italic segments render
    // upright until an italic font cut is bundled.
    fontFamily: segment.bold ? theme.boldFontFamily : theme.fontFamily,
    textDecorationLine: segment.underline ? 'underline' : 'none',
  };
};

const isSameSegment = (a: StyledSegment, b: StyledSegment): boolean => {
  return (
    a.text === b.text &&
    a.fgColor === b.fgColor &&
    a.bgColor === b.bgColor &&
    a.bold === b.bold &&
    a.italic === b.italic &&
    a.underline === b.underline &&
    a.inverse === b.inverse
  );
};

const isSameRowSelection = (a: TerminalRowSelection | null, b: TerminalRowSelection | null): boolean => {
  if (a === b) {
    return true;
  }
  if (a === null || b === null) {
    return false;
  }
  return (
    a.activeMarker === b.activeMarker &&
    a.startColumn === b.startColumn &&
    a.endColumn === b.endColumn &&
    a.fromMarkerColumn === b.fromMarkerColumn &&
    a.toMarkerColumn === b.toMarkerColumn
  );
};

const isSameRowTheme = (a: TerminalRowTheme, b: TerminalRowTheme): boolean => {
  return (
    a.colors === b.colors &&
    a.fontFamily === b.fontFamily &&
    a.boldFontFamily === b.boldFontFamily &&
    a.fontSize === b.fontSize &&
    a.lineHeight === b.lineHeight
  );
};

const areTerminalRowPropsEqual = (previous: TerminalRowProps, next: TerminalRowProps): boolean => {
  if (
    !isSameRowTheme(previous, next) ||
    previous.cursorColumn !== next.cursorColumn ||
    previous.composedColumn !== next.composedColumn ||
    previous.composedText !== next.composedText ||
    !isSameRowSelection(previous.selection, next.selection)
  ) {
    return false;
  }
  // Cached scrollback rows keep their reference across snapshots, so most rows
  // never need the field by field walk below.
  if (previous.row === next.row) {
    return true;
  }
  if (previous.row.segments.length !== next.row.segments.length) {
    return false;
  }
  return previous.row.segments.every((segment, index) => {
    return isSameSegment(segment, next.row.segments[index]);
  });
};

const TerminalRow = memo(function TerminalRow({
  composedColumn,
  composedText,
  cursorColumn,
  row,
  selection,
  ...theme
}: TerminalRowProps) {
  // The composing word is preview-only: splice it in underlined at the caret
  // column so the buffered text shows where the flushed keystrokes will land.
  const isComposing = composedColumn !== null && composedText !== null && composedText.length > 0;
  const composedRow: StyledRow = isComposing
    ? {
        ...row,
        segments: terminalViewUtil.splitRowForComposition({
          column: composedColumn,
          row,
          text: composedText,
        }),
      }
    : row;
  // While composing, the caret rides the end of the preview, where the next
  // key would land.
  const caretColumn =
    cursorColumn === null
      ? null
      : isComposing
        ? cursorColumn + terminalUnicodeWidthUtil.widthOf(composedText ?? '')
        : cursorColumn;
  const cursorSegments =
    caretColumn === null
      ? composedRow.segments
      : terminalViewUtil.splitRowForCursor({ cursorColumn: caretColumn, row: composedRow });
  const pieces =
    selection === null
      ? cursorSegments.map((segment) => {
          return { backgroundColor: null, segment };
        })
      : terminalViewUtil.splitRowForSelection({
          selection,
          selectionColors: theme.colors.selection,
          segments: cursorSegments,
        });
  return (
    <Text
      allowFontScaling={false}
      numberOfLines={1}
      style={[
        styles.row,
        {
          color: theme.colors.foreground,
          fontFamily: theme.fontFamily,
          fontSize: theme.fontSize,
          lineHeight: theme.lineHeight,
        },
      ]}
    >
      {pieces.map((piece, index) => {
        return (
          <Text key={index} style={pieceStyleOf(piece, theme)}>
            {terminalViewUtil.toDisplayText(piece.segment.text)}
          </Text>
        );
      })}
    </Text>
  );
},
areTerminalRowPropsEqual);

// Rows are compared by reference only: a rebuilt row with equal content costs
// one chunk render, and the row comparator then still skips it.
const areTerminalRowChunkPropsEqual = (
  previous: TerminalRowChunkProps,
  next: TerminalRowChunkProps
): boolean => {
  return (
    previous.columnCount === next.columnCount &&
    previous.firstLine === next.firstLine &&
    previous.rows.length === next.rows.length &&
    isSameRowTheme(previous, next) &&
    previous.cursorLine === next.cursorLine &&
    previous.cursorColumn === next.cursorColumn &&
    previous.composedColumn === next.composedColumn &&
    previous.composedText === next.composedText &&
    previous.selection === next.selection &&
    previous.rows.every((row, index) => {
      return row === next.rows[index];
    })
  );
};

// A Fragment rather than a wrapper View, so layout, content height and scroll
// geometry are those of a flat list of rows.
const TerminalRowChunk = memo(function TerminalRowChunk({
  columnCount,
  composedColumn,
  composedText,
  cursorColumn,
  cursorLine,
  firstLine,
  rows,
  selection,
  ...theme
}: TerminalRowChunkProps) {
  return (
    <>
      {rows.map((row, index) => {
        const line = firstLine + index;
        const isCursorRow = line === cursorLine;
        const rowSelection =
          selection === null
            ? null
            : rowSelectionOf(selection, line, { columnCount, rowLength: rowWidthOf(row) });
        return (
          <TerminalRow
            {...theme}
            composedColumn={isCursorRow ? composedColumn : null}
            composedText={isCursorRow ? composedText : null}
            cursorColumn={isCursorRow ? cursorColumn : null}
            key={line}
            row={row}
            selection={rowSelection}
          />
        );
      })}
    </>
  );
},
areTerminalRowChunkPropsEqual);

export function TerminalView({
  boldFontFamily,
  charWidthPx,
  composedText = null,
  followRequestCount = 0,
  fontFamily,
  fontSize,
  isCursorVisible,
  isRemoteScrollEnabled = false,
  lineHeight,
  onPress,
  onScrollRows,
  onSelectionLongPress,
  onSelectionMarkerSwitch,
  onSelectionMove,
  onSurfaceLayout,
  onTap,
  pinnedTopLine,
  selection = null,
  selectionMoveMode = 'relative',
  snapshot,
}: TerminalViewProps) {
  const { colors, scheme } = useTerminalTheme();
  const containerStyle = containerStylesByScheme[scheme].container;
  const scrollRef = useRef<ScrollView>(null);
  const isDraggingRef = useRef(false);
  const isFollowingTailRef = useRef(true);
  const consumedDyRef = useRef(0);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressStartRef = useRef<{
    locationX: number;
    locationY: number;
    pageX: number;
    pageY: number;
  } | null>(null);
  const selectionGrantPointRef = useRef<{ x: number; y: number } | null>(null);
  // The overlay reports content coordinates on the scrolled surface; edge
  // proximity needs the finger's height within the viewport instead.
  const selectionGrantViewportYRef = useRef(0);
  const selectionGestureMarkerRef = useRef<TerminalSelectionPosition | null>(null);
  const selectionGestureDeltaRef = useRef({ dx: 0, dy: 0 });
  const selectionLastTapAtRef = useRef(0);
  const scrollOffsetPxRef = useRef(0);
  const contentHeightPxRef = useRef(0);
  const viewportHeightPxRef = useRef(0);
  const viewportWidthPxRef = useRef(0);
  const selectionAutoScrollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const selectionAutoScrollTickRef = useRef<() => void>(() => {
    return;
  });
  const pendingPinnedTopLineRef = useRef<number | null>(null);

  // tmux stays on the normal buffer, so the alternate-buffer flag alone never
  // routes its swipes to the remote scroll handler - the session reports that
  // the remote owns scrolling instead.
  const isRemoteScroll =
    onScrollRows !== undefined && (snapshot.isAlternateBuffer || isRemoteScrollEnabled);

  const isSelecting = selection !== null;

  const [remotePanHandlers, setRemotePanHandlers] = useState<GestureResponderHandlers>({});
  const [selectionPanHandlers, setSelectionPanHandlers] = useState<GestureResponderHandlers>({});

  const scrollbackCount = terminalViewUtil.scrollbackCountOf({ isRemoteScroll, snapshot });

  const activeMarkerPosition = selection === null ? null : selection[selection.activeMarker];

  // The overlay stretches over the scrolled content (or the remote viewport),
  // so touch coordinates are already row-space and no scroll offset bookkeeping
  // is needed. The ref lets the selection responder stay built once while the
  // 32ms output tick keeps producing new snapshots.
  const selectionMappingRef = useRef({
    activeMarkerPosition,
    charWidthPx: charWidthPx ?? 0,
    isRemoteScroll,
    lineHeight,
    scrollbackCount,
    selectionMoveMode,
    snapshot,
  });

  // A layout effect so the refresh lands before the pin effect below reads
  // the mapping in the same commit.
  useLayoutEffect(() => {
    selectionMappingRef.current = {
      activeMarkerPosition,
      charWidthPx: charWidthPx ?? 0,
      isRemoteScroll,
      lineHeight,
      scrollbackCount,
      selectionMoveMode,
      snapshot,
    };
  });

  const cancelLongPress = useCallback(() => {
    if (longPressTimerRef.current !== null) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    longPressStartRef.current = null;
  }, []);

  const positionFromOverlayPoint = (pointX: number, pointY: number): TerminalSelectionPosition => {
    return terminalViewUtil.selectionPositionFromPoint({
      charWidthPx: charWidthPx ?? 0,
      lineHeight,
      pointX,
      pointY,
      scrollbackCount,
      snapshot,
    });
  };

  const selectionPositionFromMappingPoint = useCallback(
    (pointX: number, pointY: number): TerminalSelectionPosition => {
      const mapping = selectionMappingRef.current;
      return terminalViewUtil.selectionPositionFromPoint({
        charWidthPx: mapping.charWidthPx,
        lineHeight: mapping.lineHeight,
        pointX,
        pointY,
        scrollbackCount: mapping.scrollbackCount,
        snapshot: mapping.snapshot,
      });
    },
    []
  );

  const selectionDragMarkerPosition = useCallback(
    (): TerminalSelectionPosition | null => {
      const mapping = selectionMappingRef.current;
      const gestureDelta = selectionGestureDeltaRef.current;
      if (mapping.selectionMoveMode === 'follow') {
        const dragPoint = selectionGrantPointRef.current;
        if (dragPoint === null) {
          return null;
        }
        return selectionPositionFromMappingPoint(
          dragPoint.x + gestureDelta.dx,
          dragPoint.y + gestureDelta.dy
        );
      }
      const markerStart = selectionGestureMarkerRef.current;
      if (markerStart === null) {
        return null;
      }
      const deltaLine = mapping.lineHeight > 0 ? gestureDelta.dy / mapping.lineHeight : 0;
      const deltaCol = mapping.charWidthPx > 0 ? gestureDelta.dx / mapping.charWidthPx : 0;
      return {
        col: markerStart.col + Math.round(deltaCol),
        line: markerStart.line + Math.round(deltaLine),
      };
    },
    [selectionPositionFromMappingPoint]
  );

  // Stretches the gesture base a row toward an edge so the marker keeps
  // extending while auto-scroll moves the content under it instead of the
  // finger.
  const extendSelectionGestureBase = useCallback((direction: number) => {
    const mapping = selectionMappingRef.current;
    if (mapping.selectionMoveMode === 'follow') {
      const dragPoint = selectionGrantPointRef.current;
      if (dragPoint !== null) {
        dragPoint.y += direction * mapping.lineHeight;
      }
      return;
    }
    const markerStart = selectionGestureMarkerRef.current;
    if (markerStart !== null) {
      markerStart.line += direction;
    }
  }, []);

  // The finger's edge proximity outranks the marker row: while a drag is
  // active, holding the finger at the physical edge scrolls even when the
  // relative-mode marker could not travel that far. Without a live gesture
  // (or with the finger mid-screen) the marker row decides, which also keeps
  // the flung-marker catch-up working.
  const resolveSelectionAutoScrollDirection = useCallback(
    (markerLine: number): number => {
      const mapping = selectionMappingRef.current;
      if (selectionGrantPointRef.current !== null) {
        const fingerDirection = terminalViewUtil.edgeDirectionOf({
          lineHeight: mapping.lineHeight,
          pointYpx: selectionGrantViewportYRef.current + selectionGestureDeltaRef.current.dy,
          viewportHeightPx: viewportHeightPxRef.current,
        });
        if (fingerDirection !== 0) {
          return fingerDirection;
        }
      }
      return terminalViewUtil.autoScrollDirectionOf({
        lineHeight: mapping.lineHeight,
        markerLine,
        offsetPx: scrollOffsetPxRef.current,
        snapshot: mapping.snapshot,
        viewportHeightPx: viewportHeightPxRef.current,
      });
    },
    []
  );

  const stopSelectionAutoScroll = useCallback(() => {
    if (selectionAutoScrollTimerRef.current === null) {
      return;
    }
    clearInterval(selectionAutoScrollTimerRef.current);
    selectionAutoScrollTimerRef.current = null;
  }, []);

  // Lands a pending pin once both the content and the viewport are measured.
  // Returns true while a pin is pending or just landed, so callers skip the
  // tail-follow that would otherwise override it.
  const applyPendingPin = useCallback((): boolean => {
    const pinnedLine = pendingPinnedTopLineRef.current;
    if (pinnedLine === null) {
      return false;
    }
    const contentHeightPx = contentHeightPxRef.current;
    const viewportHeightPx = viewportHeightPxRef.current;
    if (contentHeightPx <= 0 || viewportHeightPx <= 0) {
      return true;
    }
    pendingPinnedTopLineRef.current = null;
    const mapping = selectionMappingRef.current;
    const maxOffsetPx = Math.max(0, contentHeightPx - viewportHeightPx);
    const targetOffsetPx = Math.min(
      Math.max((pinnedLine - mapping.snapshot.firstLine) * mapping.lineHeight, 0),
      maxOffsetPx
    );
    scrollOffsetPxRef.current = targetOffsetPx;
    isFollowingTailRef.current = false;
    scrollRef.current?.scrollTo({ animated: false, y: targetOffsetPx });
    return true;
  }, []);

  // Scrolls the surface just enough to bring an off-screen marker row into
  // view, one row inside the nearest edge. Only the local ScrollView can
  // reveal content; the remote surface shows just the remote viewport.
  const revealSelectionMarker = useCallback((markerLine: number) => {
    const mapping = selectionMappingRef.current;
    if (
      mapping.isRemoteScroll ||
      mapping.activeMarkerPosition === null ||
      pendingPinnedTopLineRef.current !== null
    ) {
      return;
    }
    const targetOffsetPx = terminalViewUtil.revealScrollOffsetOf({
      contentHeightPx: contentHeightPxRef.current,
      lineHeight: mapping.lineHeight,
      markerLine,
      offsetPx: scrollOffsetPxRef.current,
      snapshot: mapping.snapshot,
      viewportHeightPx: viewportHeightPxRef.current,
    });
    if (targetOffsetPx === null || targetOffsetPx === scrollOffsetPxRef.current) {
      return;
    }
    const maxOffsetPx = Math.max(0, contentHeightPxRef.current - viewportHeightPxRef.current);
    scrollOffsetPxRef.current = targetOffsetPx;
    isFollowingTailRef.current = maxOffsetPx - targetOffsetPx <= mapping.lineHeight / 2;
    scrollRef.current?.scrollTo({ animated: true, y: targetOffsetPx });
  }, []);

  // Auto-scroll only applies to the local ScrollView surface: the remote
  // surface shows just the remote viewport, so there is no local content to
  // reveal while the marker rides the screen edge. tmux selections reach it
  // through their pane document, which renders on the local surface.
  const updateSelectionAutoScroll = useCallback(
    (markerLine: number) => {
      const mapping = selectionMappingRef.current;
      if (mapping.isRemoteScroll) {
        stopSelectionAutoScroll();
        return;
      }
      const direction = resolveSelectionAutoScrollDirection(markerLine);
      if (direction === 0) {
        stopSelectionAutoScroll();
        return;
      }
      if (selectionAutoScrollTimerRef.current === null) {
        selectionAutoScrollTimerRef.current = setInterval(() => {
          selectionAutoScrollTickRef.current();
        }, constant.terminal.gesture.autoScrollIntervalMs);
      }
    },
    [resolveSelectionAutoScrollDirection, stopSelectionAutoScroll]
  );

  const emitSelectionPosition = useCallback(
    (position: TerminalSelectionPosition) => {
      onSelectionMove?.(position);
      updateSelectionAutoScroll(position.line);
    },
    [onSelectionMove, updateSelectionAutoScroll]
  );

  // One tick scrolls the surface by a row toward the marker. While the marker
  // rides the screen edge the gesture base stretches by the same row, so the
  // selection keeps extending; while the marker sits beyond the edge (a fast
  // relative fling) the view catches up without moving the marker.
  const runSelectionAutoScrollTick = useCallback(() => {
    const mapping = selectionMappingRef.current;
    const markerPosition = selectionDragMarkerPosition();
    if (markerPosition === null) {
      stopSelectionAutoScroll();
      return;
    }
    const direction = resolveSelectionAutoScrollDirection(markerPosition.line);
    if (direction === 0) {
      stopSelectionAutoScroll();
      return;
    }
    const markerTopPx =
      (markerPosition.line - mapping.snapshot.firstLine) * mapping.lineHeight -
      scrollOffsetPxRef.current;
    const isMarkerRowVisible =
      markerTopPx + mapping.lineHeight > 0 && markerTopPx < viewportHeightPxRef.current;
    const isCatchUpOnly = mapping.selectionMoveMode !== 'follow' && !isMarkerRowVisible;
    const maxOffsetPx = Math.max(0, contentHeightPxRef.current - viewportHeightPxRef.current);
    const nextOffsetPx = Math.min(
      Math.max(scrollOffsetPxRef.current + direction * mapping.lineHeight, 0),
      maxOffsetPx
    );
    const isOffsetChanged = nextOffsetPx !== scrollOffsetPxRef.current;
    if (isOffsetChanged) {
      scrollOffsetPxRef.current = nextOffsetPx;
      isFollowingTailRef.current = maxOffsetPx - nextOffsetPx <= mapping.lineHeight / 2;
      scrollRef.current?.scrollTo({ animated: false, y: nextOffsetPx });
    }
    if (!isCatchUpOnly) {
      extendSelectionGestureBase(direction);
      const extendedPosition = selectionDragMarkerPosition();
      if (extendedPosition !== null) {
        emitSelectionPosition(extendedPosition);
      }
    }
    if (!isOffsetChanged) {
      stopSelectionAutoScroll();
    }
  }, [emitSelectionPosition, extendSelectionGestureBase, resolveSelectionAutoScrollDirection, selectionDragMarkerPosition, stopSelectionAutoScroll]);

  useEffect(() => {
    selectionAutoScrollTickRef.current = runSelectionAutoScrollTick;
  });

  useEffect(() => {
    if (!isSelecting) {
      stopSelectionAutoScroll();
    }
    return () => {
      stopSelectionAutoScroll();
    };
  }, [isSelecting, stopSelectionAutoScroll]);

  // A surface switch (a selection document opening or closing) remounts the
  // rows: a drag in flight lost its responder, and the measured content height
  // belongs to the other surface. Layout effects run before the new surface
  // reports any native layout, so its first measurement is never clobbered.
  useLayoutEffect(() => {
    selectionGrantPointRef.current = null;
    selectionGestureMarkerRef.current = null;
    selectionGestureDeltaRef.current = { dx: 0, dy: 0 };
    stopSelectionAutoScroll();
    contentHeightPxRef.current = 0;
  }, [isRemoteScroll, stopSelectionAutoScroll]);

  const wasPinnedRef = useRef(false);

  // Declared before the reveal effect: a pending pin holds the reveal off, so
  // the markers re-anchored onto a fresh document do not scroll it first.
  useLayoutEffect(() => {
    if (pinnedTopLine === undefined) {
      pendingPinnedTopLineRef.current = null;
      if (wasPinnedRef.current) {
        wasPinnedRef.current = false;
        isFollowingTailRef.current = true;
      }
      return;
    }
    wasPinnedRef.current = true;
    pendingPinnedTopLineRef.current = pinnedTopLine;
    applyPendingPin();
  }, [applyPendingPin, pinnedTopLine]);

  // Switching the active marker (double tap, marker keys) can land on a row
  // outside the visible window; during drags the gesture owns scrolling, so
  // the reveal only runs between gestures.
  useEffect(() => {
    if (activeMarkerPosition === null || selectionGrantPointRef.current !== null) {
      return;
    }
    revealSelectionMarker(activeMarkerPosition.line);
  }, [activeMarkerPosition, revealSelectionMarker]);

  useEffect(() => {
    // The wheel events synthesized from this gesture carry the cell under the
    // finger, not the cursor's cell: mouse-tracking TUIs (opencode, tmux with
    // mouse on) route wheel events to the component under the reported
    // coordinates, and the cursor sits on the input box that never scrolls.
    const wheelCellFromEvent = (event: GestureResponderEvent): { x: number; y: number } | null => {
      const { locationX, locationY } = event.nativeEvent;
      if (locationX === null || locationY === null || locationX === undefined || locationY === undefined) {
        return null;
      }
      return terminalViewUtil.cellFromPoint({
        charWidthPx: charWidthPx ?? 0,
        lineHeight,
        viewportHeightPx: viewportHeightPxRef.current,
        viewportWidthPx: viewportWidthPxRef.current,
        xPx: locationX,
        yPx: locationY,
      });
    };
    const responder = PanResponder.create({
      // A held finger jitters vertically by fractions of a pixel; claiming on
      // any dy at all hands the gesture to onPanResponderMove, which cancels
      // the pending long-press, so a held finger could never start a
      // selection. Claim only once the drag crosses the long-press slop, the
      // same distance at which the overlay itself abandons the press.
      onMoveShouldSetPanResponder: (_event, gestureState) => {
        return Math.abs(gestureState.dy) >= constant.terminal.gesture.longPressSlopPx;
      },
      // A claimed drag is no tap either: dropping the pending press here keeps
      // the release from clicking, whatever the overlay's own move handler saw.
      onPanResponderGrant: () => {
        cancelLongPress();
      },
      onPanResponderMove: (event, gestureState) => {
        cancelLongPress();
        const rows = terminalViewUtil.rowsScrolledBy({
          deltaPx: gestureState.dy - consumedDyRef.current,
          lineHeight,
        });
        if (rows === 0) {
          return;
        }
        consumedDyRef.current -= rows * lineHeight;
        const wheelCell = wheelCellFromEvent(event);
        onScrollRows?.({
          rows,
          x: wheelCell?.x,
          y: wheelCell?.y,
        });
      },
      onPanResponderRelease: () => {
        consumedDyRef.current = 0;
      },
      onPanResponderTerminate: () => {
        consumedDyRef.current = 0;
      },
    });
    setRemotePanHandlers(responder.panHandlers);
  }, [cancelLongPress, charWidthPx, lineHeight, onScrollRows]);

  useEffect(() => {
    const responder = PanResponder.create({
      onPanResponderGrant: (event: GestureResponderEvent) => {
        selectionGrantPointRef.current = {
          x: event.nativeEvent.locationX,
          y: event.nativeEvent.locationY,
        };
        selectionGestureDeltaRef.current = { dx: 0, dy: 0 };
        const mapping = selectionMappingRef.current;
        selectionGrantViewportYRef.current =
          event.nativeEvent.locationY - (mapping.isRemoteScroll ? 0 : scrollOffsetPxRef.current);
        if (mapping.selectionMoveMode === 'follow') {
          const markerPosition = selectionDragMarkerPosition();
          if (markerPosition !== null) {
            emitSelectionPosition(markerPosition);
          }
          return;
        }
        selectionGestureMarkerRef.current = mapping.activeMarkerPosition;
      },
      onPanResponderMove: (_event: GestureResponderEvent, gestureState) => {
        const start = selectionGrantPointRef.current;
        if (start === null) {
          return;
        }
        selectionGestureDeltaRef.current = { dx: gestureState.dx, dy: gestureState.dy };
        const markerPosition = selectionDragMarkerPosition();
        if (markerPosition !== null) {
          emitSelectionPosition(markerPosition);
        }
      },
      onPanResponderRelease: (_event: GestureResponderEvent, gestureState) => {
        const releasePosition = selectionDragMarkerPosition();
        selectionGrantPointRef.current = null;
        selectionGestureMarkerRef.current = null;
        selectionGestureDeltaRef.current = { dx: 0, dy: 0 };
        stopSelectionAutoScroll();
        if (releasePosition !== null) {
          revealSelectionMarker(releasePosition.line);
        }
        const isTap =
          Math.abs(gestureState.dx) < constant.terminal.gesture.doubleTapSlopPx &&
          Math.abs(gestureState.dy) < constant.terminal.gesture.doubleTapSlopPx;
        if (!isTap) {
          return;
        }
        const tappedAt = Date.now();
        if (tappedAt - selectionLastTapAtRef.current <= constant.terminal.gesture.doubleTapMs) {
          selectionLastTapAtRef.current = 0;
          onSelectionMarkerSwitch?.();
          return;
        }
        selectionLastTapAtRef.current = tappedAt;
      },
      onPanResponderTerminate: () => {
        const terminatePosition = selectionDragMarkerPosition();
        selectionGrantPointRef.current = null;
        selectionGestureMarkerRef.current = null;
        selectionGestureDeltaRef.current = { dx: 0, dy: 0 };
        stopSelectionAutoScroll();
        if (terminatePosition !== null) {
          revealSelectionMarker(terminatePosition.line);
        }
      },
      onStartShouldSetPanResponder: () => {
        return true;
      },
    });
    setSelectionPanHandlers(responder.panHandlers);
  }, [
    emitSelectionPosition,
    onSelectionMarkerSwitch,
    revealSelectionMarker,
    selectionDragMarkerPosition,
    stopSelectionAutoScroll,
  ]);

  const distanceFromTailOf = (event: NativeSyntheticEvent<NativeScrollEvent>): number => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    return contentSize.height - layoutMeasurement.height - contentOffset.y;
  };

  const updateTailFollow = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    isFollowingTailRef.current = distanceFromTailOf(event) <= lineHeight / 2;
  };

  const handleScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    scrollOffsetPxRef.current = event.nativeEvent.contentOffset.y;
    if (!isDraggingRef.current) {
      return;
    }
    updateTailFollow(event);
  };

  const handleContentSizeChange = (contentWidthPx: number, contentHeightPx: number): void => {
    contentHeightPxRef.current = contentHeightPx;
    if (applyPendingPin()) {
      return;
    }
    scrollTowardTail();
  };

  const handleScrollEndDrag = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    isDraggingRef.current = false;
    updateTailFollow(event);
  };

  const handleMomentumScrollEnd = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    updateTailFollow(event);
  };

  const scrollTowardTail = () => {
    if (
      isDraggingRef.current ||
      !isFollowingTailRef.current ||
      pendingPinnedTopLineRef.current !== null
    ) {
      return;
    }
    scrollRef.current?.scrollToEnd({ animated: false });
  };

  useEffect(() => {
    isFollowingTailRef.current = true;
    scrollTowardTail();
  }, [followRequestCount]);

  const handleOverlayTouchStart = (event: GestureResponderEvent): void => {
    cancelLongPress();
    if (isSelecting || event.nativeEvent.touches.length !== 1) {
      return;
    }
    const { locationX, locationY, pageX, pageY } = event.nativeEvent;
    longPressStartRef.current = { locationX, locationY, pageX, pageY };
    longPressTimerRef.current = setTimeout(() => {
      longPressTimerRef.current = null;
      const start = longPressStartRef.current;
      longPressStartRef.current = null;
      if (start === null) {
        return;
      }
      onSelectionLongPress?.(positionFromOverlayPoint(start.locationX, start.locationY));
    }, constant.terminal.gesture.longPressMs);
  };

  const handleOverlayTouchMove = (event: GestureResponderEvent): void => {
    const start = longPressStartRef.current;
    if (start === null) {
      return;
    }
    const touch = event.nativeEvent.touches[0];
    if (touch === undefined) {
      return;
    }
    const deltaX = touch.pageX - start.pageX;
    const deltaY = touch.pageY - start.pageY;
    if (
      deltaX * deltaX + deltaY * deltaY >=
      constant.terminal.gesture.longPressSlopPx * constant.terminal.gesture.longPressSlopPx
    ) {
      cancelLongPress();
    }
  };

  // The press is still pending when the touch ends only if the finger never
  // strayed past the slop, never dragged and never held into a long-press:
  // what is left is a tap, which reports the cell it started on.
  const handleOverlayTouchEnd = (): void => {
    const start = longPressStartRef.current;
    cancelLongPress();
    if (start === null || onTap === undefined || !isRemoteScroll) {
      return;
    }
    const cell = terminalViewUtil.cellFromPoint({
      charWidthPx: charWidthPx ?? 0,
      lineHeight,
      viewportHeightPx: viewportHeightPxRef.current,
      viewportWidthPx: viewportWidthPxRef.current,
      xPx: start.locationX,
      yPx: start.locationY,
    });
    onTap({ x: cell.x, xPx: start.locationX, y: cell.y, yPx: start.locationY });
  };

  // The system took the touch away (a notification swipe, an edge gesture):
  // the finger never chose to lift, so it is no tap.
  const handleOverlayTouchCancel = (): void => {
    cancelLongPress();
  };

  const rowChunks = terminalViewUtil.chunkRowsByLine({
    firstLine: snapshot.firstLine + scrollbackCount,
    rows: snapshot.rows.slice(scrollbackCount),
  });
  const cursorLine = snapshot.firstLine + snapshot.cursor.y;
  const selectionRange = selection === null ? null : orderedRangeOf(selection);

  // A chunk receives the cursor, composition and selection only when they touch
  // its lines, so a blinking cursor or a marker drag leaves the other chunks
  // equal to their previous render.
  const terminalRows = rowChunks.map((chunk) => {
    const hasCursor = terminalViewUtil.isChunkOverlappingLines({
      chunk,
      fromLine: cursorLine,
      toLine: cursorLine,
    });
    const isSelected =
      selectionRange !== null &&
      terminalViewUtil.isChunkOverlappingLines({
        chunk,
        fromLine: selectionRange.start.line,
        toLine: selectionRange.end.line,
      });
    // The preview belongs on the cursor row even while the caret itself is
    // hidden: the buffered word still sits at the caret column.
    const chunkComposedText = hasCursor ? composedText : null;
    return (
      <TerminalRowChunk
        boldFontFamily={boldFontFamily}
        colors={colors}
        columnCount={snapshot.columnCount}
        composedColumn={chunkComposedText === null ? null : snapshot.cursor.x}
        composedText={chunkComposedText}
        cursorColumn={hasCursor && isCursorVisible ? snapshot.cursor.x : null}
        cursorLine={hasCursor ? cursorLine : null}
        firstLine={chunk.firstLine}
        fontFamily={fontFamily}
        fontSize={fontSize}
        key={chunk.chunkIndex}
        lineHeight={lineHeight}
        rows={chunk.rows}
        selection={isSelected ? selection : null}
      />
    );
  });

  const handleSurfaceLayout = (event: LayoutChangeEvent): void => {
    const { height, width } = event.nativeEvent.layout;
    viewportHeightPxRef.current = height;
    viewportWidthPxRef.current = width;
    onSurfaceLayout?.({ heightPx: height, widthPx: width });
    if (applyPendingPin()) {
      return;
    }
    scrollTowardTail();
  };

  // The overlay rides on top of the rows: passive while idle so scrolling and
  // the long-press timer coexist, claiming every touch once a selection is
  // active so drags move the marker instead of scrolling.
  const selectionOverlay = (
    <View
      onTouchCancel={handleOverlayTouchCancel}
      onTouchEnd={handleOverlayTouchEnd}
      onTouchMove={handleOverlayTouchMove}
      onTouchStart={handleOverlayTouchStart}
      style={styles.selectionOverlay}
      testID="terminal-selection-overlay"
      {...(isSelecting ? selectionPanHandlers : {})}
    />
  );

  const terminalSurface = isRemoteScroll ? (
    <View
      onLayout={handleSurfaceLayout}
      style={styles.scrollView}
      testID="terminal-scroll-remote"
      {...(isSelecting ? {} : remotePanHandlers)}
    >
      {terminalRows}
      {selectionOverlay}
    </View>
  ) : (
    <ScrollView
      contentContainerStyle={styles.rows}
      keyboardShouldPersistTaps="always"
      onContentSizeChange={handleContentSizeChange}
      onLayout={handleSurfaceLayout}
      onMomentumScrollEnd={handleMomentumScrollEnd}
      onScroll={handleScroll}
      onScrollBeginDrag={() => {
        isDraggingRef.current = true;
        cancelLongPress();
      }}
      onScrollEndDrag={handleScrollEndDrag}
      ref={scrollRef}
      scrollEnabled={!isSelecting}
      scrollEventThrottle={16}
      style={styles.scrollView}
      testID="terminal-scroll"
    >
      {terminalRows}
      {selectionOverlay}
    </ScrollView>
  );

  if (onPress === undefined) {
    return (
      <View style={containerStyle} testID="terminal-view">
        {terminalSurface}
      </View>
    );
  }

  return (
    <Pressable onPress={onPress} style={containerStyle} testID="terminal-view">
      {terminalSurface}
    </Pressable>
  );
}

const containerStylesByScheme = terminalThemeUtil.createStylesByScheme((colors) => {
  return StyleSheet.create({
    container: {
      backgroundColor: colors.background,
      flex: 1,
    },
  });
});

const styles = StyleSheet.create({
  rows: {
    flexGrow: 1,
  },
  scrollView: {
    flex: 1,
  },
  row: {
    flexGrow: 1,
  },
  selectionOverlay: {
    bottom: 0,
    left: 0,
    position: 'absolute',
    right: 0,
    top: 0,
  },
});
