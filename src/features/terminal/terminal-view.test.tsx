import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { ScrollView, StyleSheet } from 'react-native';

import { terminalThemeColors } from '@/components/theme/terminal-theme';
import { ThemePreferenceProvider } from '@/components/theme/theme-context';
import { constant } from '@/constants/constant';
import type { TerminalSelectionPosition, TerminalSelectionState } from '@/features/terminal/terminal-selection';
import { TerminalView } from '@/features/terminal/terminal-view';
import type { TerminalViewProps } from '@/features/terminal/terminal-view';
import { terminalViewUtil } from '@/features/terminal/terminal-view-util';
import type { StyledSegment, TerminalSnapshot } from '@/services/terminal/terminal-serializer';

const FONT = {
  boldFontFamily: 'JetBrainsMono_700Bold',
  fontFamily: 'JetBrainsMono_400Regular',
  fontSize: 14,
  lineHeight: 18,
};

const segment = (overrides: Partial<StyledSegment>): StyledSegment => {
  return { bold: false, inverse: false, italic: false, text: '', underline: false, ...overrides };
};

const buildSnapshot = (cursor: { x: number; y: number }, isAlternateBuffer = false): TerminalSnapshot => {
  return {
    columnCount: 80,
    rows: [
      {
        segments: [
          segment({ text: 'hello ' }),
          segment({ fgColor: '#cd0000', text: 'red' }),
          segment({ text: '!' }),
        ],
      },
      {
        segments: [
          segment({ text: 'plain ' }),
          segment({ bold: true, text: 'u', underline: true }),
        ],
      },
    ],
    cursor,
    firstLine: 0,
    isAlternateBuffer,
    viewportRowCount: 2,
  };
};

const buildScrollbackSnapshot = (): TerminalSnapshot => {
  return {
    columnCount: 80,
    rows: [
      { segments: [segment({ text: 'old-a' })] },
      { segments: [segment({ text: 'old-b' })] },
      { segments: [segment({ text: 'live-a' })] },
      { segments: [segment({ text: 'live-b' })] },
    ],
    cursor: { x: 0, y: 2 },
    firstLine: 0,
    isAlternateBuffer: false,
    viewportRowCount: 2,
  };
};

const buildTallSnapshot = (rowCount: number): TerminalSnapshot => {
  return {
    columnCount: 80,
    rows: Array.from({ length: rowCount }, (_unused, index) => {
      return { segments: [segment({ text: `row-${index}` })] };
    }),
    cursor: { x: 0, y: 0 },
    firstLine: 0,
    isAlternateBuffer: false,
    viewportRowCount: 10,
  };
};

type JsonNode = { children?: unknown[]; props?: { style?: { backgroundColor?: unknown } }; type?: string };

type RemoteSurface = { props: Record<string, unknown> };

// Drives a View's move-should-set responder negotiation the way the native
// system does: the capture-phase handler first folds the touch history into
// the PanResponder's shared gesture state, then the bubble-phase handler asks
// whether the surface claims the gesture. Each call expresses one incremental
// drag step, with strictly increasing timestamps so the gesture state
// accumulates across calls like it does during a real drag.
const remoteClaimDriver = (surface: RemoteSurface, startY = 300) => {
  const onMoveShouldSetResponderCapture = surface.props.onMoveShouldSetResponderCapture as (
    event: unknown
  ) => boolean;
  const onMoveShouldSetResponder = surface.props.onMoveShouldSetResponder as (
    event: unknown
  ) => boolean;
  const state = { previousY: startY, timestamp: 100 };
  return {
    moveBy(deltaPx: number): boolean {
      const currentY = state.previousY + deltaPx;
      const touchHistory = {
        indexOfSingleActiveTouch: 0,
        mostRecentTimeStamp: state.timestamp,
        numberActiveTouches: 1,
        touchBank: [
          {
            currentTimeStamp: state.timestamp,
            currentPageX: 10,
            currentPageY: currentY,
            previousPageX: 10,
            previousPageY: state.previousY,
            touchActive: true,
          },
        ],
      };
      onMoveShouldSetResponderCapture({ touchHistory });
      const claimed = onMoveShouldSetResponder({ touchHistory });
      state.timestamp += 1;
      state.previousY = currentY;
      return claimed;
    },
  };
};

// Drives a View's PanResponder move handler the way the native responder system
// does: each event carries a touch history whose previous/current centroid
// positions express one incremental drag step, with strictly increasing
// timestamps so every event is processed. locationX/locationY ride along as the
// finger's surface-relative position, like native responder move events do.
const panMoveDriver = (surface: RemoteSurface, startLocation = { x: 10, y: 300 }) => {
  const onResponderMove = surface.props.onResponderMove as (event: unknown) => void;
  const touchState = { previousY: 500, timestamp: 100 };
  const location = { ...startLocation };
  const step = (deltaPx: number) => {
    const currentY = touchState.previousY + deltaPx;
    location.y += deltaPx;
    onResponderMove({
      nativeEvent: { locationX: location.x, locationY: location.y },
      touchHistory: {
        indexOfSingleActiveTouch: 0,
        mostRecentTimeStamp: touchState.timestamp,
        numberActiveTouches: 1,
        touchBank: [
          {
            currentTimeStamp: touchState.timestamp,
            currentPageX: 10,
            currentPageY: currentY,
            previousPageX: 10,
            previousPageY: touchState.previousY,
            touchActive: true,
          },
        ],
      },
    });
    touchState.timestamp += 1;
    touchState.previousY = currentY;
  };
  return {
    dragBy(stepPx: number, stepCount: number) {
      Array.from({ length: stepCount }, () => {
        return step(stepPx);
      });
      return this;
    },
    rowsSentBy(onScrollRows: jest.Mock) {
      return onScrollRows.mock.calls.map((call) => {
        return call[0].rows as number;
      });
    },
  };
};

const countTextNodes = (node: unknown): number => {
  if (Array.isArray(node)) {
    return node.reduce((total, child) => {
      return total + countTextNodes(child);
    }, 0);
  }
  if (node === null || typeof node !== 'object') {
    return 0;
  }
  const candidate = node as JsonNode;
  const selfCount = candidate.type === 'Text' ? 1 : 0;
  return selfCount + countTextNodes(candidate.children);
};

// The rendered pieces made of blanks only, in tree order: the padding a
// selection lays past a row's text. Whitespace text cannot be found by a text
// query, which normalizes it away.
const blankPiecesOf = (node: unknown): { backgroundColor: unknown; columnCount: number }[] => {
  if (Array.isArray(node)) {
    return node.flatMap((child) => {
      return blankPiecesOf(child);
    });
  }
  if (node === null || typeof node !== 'object') {
    return [];
  }
  const candidate = node as JsonNode;
  const onlyChild = candidate.children?.length === 1 ? candidate.children[0] : undefined;
  if (candidate.type === 'Text' && typeof onlyChild === 'string' && /^\u00A0+$/.test(onlyChild)) {
    return [{ backgroundColor: candidate.props?.style?.backgroundColor, columnCount: onlyChild.length }];
  }
  return blankPiecesOf(candidate.children);
};

describe('TerminalView', () => {
  it('renders spaces as no-break spaces so span boundaries keep their cell width', async () => {
    // Android collapses spaces at nested-span boundaries during measurement,
    // shifting every following column left (the opencode logo's fragmented
    // rows). The no-break space keeps the same advance and is never trimmed.
    await render(
      <TerminalView
        isCursorVisible={false}
        snapshot={{
          ...buildSnapshot({ x: 0, y: 0 }),
          rows: [{ segments: [segment({ text: '  ▄  rest' })] }],
        }}
        {...FONT}
      />
    );
    expect(screen.getByText('\u00A0\u00A0▄\u00A0\u00A0rest')).toBeTruthy();
  });

  it('renders rows with palette-colored and emphasized segments', async () => {
    const view = await render(
      <TerminalView isCursorVisible={false} snapshot={buildSnapshot({ x: 0, y: 0 })} {...FONT} />
    );
    const red = screen.getByText('red');
    expect(red.props.style.color).toBe('#cd0000');
    expect(red.props.style.backgroundColor).toBe(constant.terminal.bg);
    const emphasized = screen.getByText('u');
    expect(emphasized.props.style.fontFamily).toBe(FONT.boldFontFamily);
    // fontWeight must stay unset: Android mis-measures leading whitespace of
    // spans that carry it, shifting following columns out of the cell grid.
    expect(emphasized.props.style.fontWeight).toBeUndefined();
    expect(emphasized.props.style.textDecorationLine).toBe('underline');
    expect(countTextNodes(view.toJSON())).toBe(7);
  });

  describe('in the light theme', () => {
    const renderLight = async (segments: StyledSegment[]) => {
      const storage = {
        readPreference: async () => {
          return JSON.stringify({ scheme: 'light' });
        },
        writePreference: async () => {
          return;
        },
      };
      await render(
        <ThemePreferenceProvider storage={storage}>
          <TerminalView
            isCursorVisible={false}
            snapshot={{ ...buildSnapshot({ x: 0, y: 0 }), rows: [{ segments }] }}
            {...FONT}
          />
        </ThemePreferenceProvider>
      );
    };
    const styleOf = (text: string) => {
      return screen.getByText(text).props.style;
    };

    it('draws default text dark on a light background', async () => {
      await renderLight([segment({ text: 'plain' })]);
      expect(StyleSheet.flatten(screen.getByTestId('terminal-view').props.style).backgroundColor).toBe('#ffffff');
      expect(styleOf('plain').backgroundColor).toBe('#ffffff');
      expect(styleOf('plain').color).toBe(terminalThemeColors.light.foreground);
    });

    it('darkens a color picked for a dark screen and keeps one that reads well', async () => {
      await renderLight([
        segment({ fgColor: '#cdcd00', text: 'yellow' }),
        segment({ fgColor: '#cd0000', text: 'red' }),
        segment({ bgColor: '#000000', fgColor: '#e5e5e5', text: 'block' }),
      ]);
      expect(styleOf('yellow').color).not.toBe('#cdcd00');
      expect(styleOf('red').color).toBe('#cd0000');
      expect(styleOf('block').color).toBe('#e5e5e5');
      expect(styleOf('block').backgroundColor).toBe('#000000');
    });

    it('keeps the color of shapes a program drew on its own background', async () => {
      await renderLight([segment({ bgColor: '#ffffff', fgColor: '#e5e5e5', text: '▀▄' })]);
      expect(styleOf('▀▄').color).toBe('#e5e5e5');
    });
  });

  it('renders the cursor cell inverse on its row', async () => {
    await render(<TerminalView isCursorVisible snapshot={buildSnapshot({ x: 9, y: 0 })} {...FONT} />);
    const cursorCell = screen.getByText('!');
    expect(cursorCell.props.style.backgroundColor).toBe(constant.terminal.fg);
    expect(cursorCell.props.style.color).toBe(constant.terminal.bg);
    expect(screen.getByText('red').props.style.backgroundColor).toBe(constant.terminal.bg);
  });

  it('previews the composing word underlined at the caret and rides the caret at its end', async () => {
    await render(
      <TerminalView composedText="sta" isCursorVisible snapshot={buildSnapshot({ x: 6, y: 0 })} {...FONT} />
    );
    const composed = screen.getByText('sta');
    expect(composed.props.style.textDecorationLine).toBe('underline');
    // The rest of the line stays intact behind the preview.
    expect(screen.getByText('hello ')).toBeTruthy();
    // The caret moves to the column after the preview, inverting the 'r' that
    // used to sit at the caret column (the caret keeps the segment's own fg).
    expect(screen.getByText('r').props.style.backgroundColor).toBe('#cd0000');
    expect(screen.getByText('r').props.style.color).toBe(constant.terminal.bg);
    expect(screen.getByText('ed').props.style.backgroundColor).toBe(constant.terminal.bg);
  });

  it('previews the composing word while the caret is hidden', async () => {
    await render(
      <TerminalView composedText="sta" isCursorVisible={false} snapshot={buildSnapshot({ x: 6, y: 0 })} {...FONT} />
    );
    expect(screen.getByText('sta').props.style.textDecorationLine).toBe('underline');
    expect(screen.getByText('red').props.style.backgroundColor).toBe(constant.terminal.bg);
  });

  it('drops the composing preview once the text clears', async () => {
    const view = await render(
      <TerminalView composedText="sta" isCursorVisible snapshot={buildSnapshot({ x: 6, y: 0 })} {...FONT} />
    );
    expect(screen.getByText('sta')).toBeTruthy();
    await view.rerender(
      <TerminalView composedText={null} isCursorVisible snapshot={buildSnapshot({ x: 6, y: 0 })} {...FONT} />
    );
    expect(screen.queryByText('sta')).toBeNull();
    // The row returns to its plain caret split at the original column.
    expect(screen.getByText('ed').props.style.backgroundColor).toBe(constant.terminal.bg);
  });

  it('limits the composing preview to the cursor row', async () => {
    await render(
      <TerminalView composedText="sta" isCursorVisible snapshot={buildSnapshot({ x: 6, y: 1 })} {...FONT} />
    );
    // Row 1 is the cursor row: the preview splices in before its trailing 'u'.
    expect(screen.getByText('sta').props.style.textDecorationLine).toBe('underline');
    expect(screen.getByText('plain ')).toBeTruthy();
    // Row 0 is untouched: its 'red' segment is not split by a preview insert.
    expect(screen.getByText('red').props.style.backgroundColor).toBe(constant.terminal.bg);
  });

  it('pads the gap so the cursor block renders on its column beyond the row content', async () => {
    const view = await render(
      <TerminalView isCursorVisible snapshot={buildSnapshot({ x: 15, y: 1 })} {...FONT} />
    );
    expect(screen.getByText('plain ')).toBeTruthy();
    expect(screen.getByText('u').props.style.fontFamily).toBe(FONT.boldFontFamily);
    expect(countTextNodes(view.toJSON())).toBe(9);
  });

  it('leaves cells uninverted when the cursor is hidden', async () => {
    await render(
      <TerminalView isCursorVisible={false} snapshot={buildSnapshot({ x: 9, y: 0 })} {...FONT} />
    );
    const cell = screen.getByText('!');
    expect(cell.props.style.backgroundColor).toBe(constant.terminal.bg);
    expect(cell.props.style.color).toBe(constant.terminal.fg);
  });

  it('forwards presses to the container handler', async () => {
    const onPress = jest.fn();
    await render(
      <TerminalView
        isCursorVisible={false}
        onPress={onPress}
        snapshot={buildSnapshot({ x: 0, y: 0 })}
        {...FONT}
      />
    );
    await fireEvent.press(screen.getByTestId('terminal-view'));
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('leaves the touch responder free for scrolling when no press handler is provided', async () => {
    await render(
      <TerminalView isCursorVisible={false} snapshot={buildSnapshot({ x: 0, y: 0 })} {...FONT} />
    );
    expect(screen.getByTestId('terminal-view').props.onStartShouldSetResponder).toBeUndefined();
  });

  it('bounds the scroll surface height so scrollback content can scroll', async () => {
    await render(
      <TerminalView isCursorVisible={false} snapshot={buildSnapshot({ x: 0, y: 0 })} {...FONT} />
    );
    const scrollView = screen.getByTestId('terminal-scroll');
    expect(StyleSheet.flatten(scrollView.props.style)).toMatchObject({ flex: 1 });
  });

  it('renders the remote scroll surface instead of the local ScrollView on the alternate buffer', async () => {
    await render(
      <TerminalView
        isCursorVisible={false}
        onScrollRows={() => {
          return;
        }}
        snapshot={buildSnapshot({ x: 0, y: 0 }, true)}
        {...FONT}
      />
    );
    expect(screen.queryByTestId('terminal-scroll')).toBeNull();
    expect(screen.getByTestId('terminal-scroll-remote')).toBeTruthy();
    expect(screen.getByText('hello ')).toBeTruthy();
  });

  it('renders the remote scroll surface when the session owns scrolling on the normal buffer', async () => {
    await render(
      <TerminalView
        isCursorVisible={false}
        isRemoteScrollEnabled
        onScrollRows={() => {
          return;
        }}
        snapshot={buildSnapshot({ x: 0, y: 0 })}
        {...FONT}
      />
    );
    expect(screen.queryByTestId('terminal-scroll')).toBeNull();
    expect(screen.getByTestId('terminal-scroll-remote')).toBeTruthy();
    expect(screen.getByText('hello ')).toBeTruthy();
  });

  it('keeps the local ScrollView when the session does not own scrolling on the normal buffer', async () => {
    await render(
      <TerminalView
        isCursorVisible={false}
        onScrollRows={() => {
          return;
        }}
        snapshot={buildSnapshot({ x: 0, y: 0 })}
        {...FONT}
      />
    );
    expect(screen.getByTestId('terminal-scroll')).toBeTruthy();
    expect(screen.queryByTestId('terminal-scroll-remote')).toBeNull();
  });

  it('hides local scrollback rows above the viewport on the remote scroll surface', async () => {
    await render(
      <TerminalView
        isCursorVisible
        isRemoteScrollEnabled
        onScrollRows={() => {
          return;
        }}
        snapshot={buildScrollbackSnapshot()}
        {...FONT}
      />
    );
    expect(screen.queryByTestId('terminal-scroll')).toBeNull();
    expect(screen.queryByText('old-a')).toBeNull();
    expect(screen.queryByText('old-b')).toBeNull();
    expect(screen.getByText('live-b')).toBeTruthy();
    const cursorCell = screen.getByText('l');
    expect(cursorCell.props.style.backgroundColor).toBe(constant.terminal.fg);
    expect(cursorCell.props.style.color).toBe(constant.terminal.bg);
    expect(screen.getByText('ive-a')).toBeTruthy();
  });

  it('scrolls the remote surface one row per line-height of upward drag without accumulating', async () => {
    const onScrollRows = jest.fn();
    await render(
      <TerminalView
        isCursorVisible={false}
        onScrollRows={onScrollRows}
        snapshot={buildSnapshot({ x: 0, y: 0 }, true)}
        {...FONT}
      />
    );
    const move = panMoveDriver(screen.getByTestId('terminal-scroll-remote'));

    // A slow, continuous 120px upward drag (~6-7 line heights) must emit ~6 rows total,
    // not double the row count on every move event.
    const scrolledRows = move.dragBy(-3, 40).rowsSentBy(onScrollRows);
    const totalRows = scrolledRows.reduce((total, rows) => {
      return total + rows;
    }, 0);
    expect(totalRows).toBe(6);
    expect(Math.max(...scrolledRows)).toBe(1);
  });

  it('maps a downward drag on the remote surface to negative rows', async () => {
    const onScrollRows = jest.fn();
    await render(
      <TerminalView
        isCursorVisible={false}
        onScrollRows={onScrollRows}
        snapshot={buildSnapshot({ x: 0, y: 0 }, true)}
        {...FONT}
      />
    );
    const move = panMoveDriver(screen.getByTestId('terminal-scroll-remote'));

    move.dragBy(FONT.lineHeight * 1.5, 1);
    expect(onScrollRows).toHaveBeenCalledTimes(1);
    expect(onScrollRows).toHaveBeenCalledWith({ rows: -1, x: 0, y: 0 });
  });

  it('reports the finger cell with each remote scroll so wheel events land where the finger is', async () => {
    const onScrollRows = jest.fn();
    await render(
      <TerminalView
        charWidthPx={10}
        isCursorVisible={false}
        onScrollRows={onScrollRows}
        snapshot={buildSnapshot({ x: 0, y: 1 }, true)}
        {...FONT}
      />
    );
    const surface = screen.getByTestId('terminal-scroll-remote');
    surface.props.onLayout({
      nativeEvent: { layout: { height: 18 * 12, width: 10 * 40, x: 0, y: 0 } },
    });
    const move = panMoveDriver(surface, { x: 275, y: 18 * 6 + 4 });

    move.dragBy(-FONT.lineHeight, 1);
    expect(onScrollRows).toHaveBeenCalledTimes(1);
    expect(onScrollRows).toHaveBeenCalledWith({ rows: 1, x: 27, y: 5 });
  });
});

describe('rowsScrolledBy', () => {
  it('returns no rows for movements shorter than one line', () => {
    expect(terminalViewUtil.rowsScrolledBy({ deltaPx: FONT.lineHeight - 1, lineHeight: FONT.lineHeight })).toBe(0);
    expect(terminalViewUtil.rowsScrolledBy({ deltaPx: -3, lineHeight: FONT.lineHeight })).toBe(0);
  });

  it('maps an upward swipe to positive rows and a downward swipe to negative rows', () => {
    expect(terminalViewUtil.rowsScrolledBy({ deltaPx: -FONT.lineHeight, lineHeight: FONT.lineHeight })).toBe(1);
    expect(terminalViewUtil.rowsScrolledBy({ deltaPx: -FONT.lineHeight * 2.5, lineHeight: FONT.lineHeight })).toBe(2);
    expect(terminalViewUtil.rowsScrolledBy({ deltaPx: FONT.lineHeight * 1.5, lineHeight: FONT.lineHeight })).toBe(-1);
  });

  it('never divides by a non-positive line height', () => {
    expect(terminalViewUtil.rowsScrolledBy({ deltaPx: -100, lineHeight: 0 })).toBe(0);
  });
});

describe('cellFromPoint', () => {
  const cellOfSurfacePoint = (params: { xPx: number; yPx: number }) => {
    return terminalViewUtil.cellFromPoint({
      charWidthPx: 10,
      lineHeight: 18,
      viewportHeightPx: 18 * 12,
      viewportWidthPx: 10 * 40,
      xPx: params.xPx,
      yPx: params.yPx,
    });
  };

  it('maps a surface point to its zero-based grid cell', () => {
    expect(cellOfSurfacePoint({ xPx: 275, yPx: 94 })).toEqual({ x: 27, y: 5 });
    expect(cellOfSurfacePoint({ xPx: 0, yPx: 0 })).toEqual({ x: 0, y: 0 });
  });

  it('clamps the cell inside the laid-out grid', () => {
    expect(cellOfSurfacePoint({ xPx: 10 * 40, yPx: 18 * 12 })).toEqual({ x: 39, y: 11 });
    expect(cellOfSurfacePoint({ xPx: -30, yPx: -30 })).toEqual({ x: 0, y: 0 });
  });

  it('falls back to the top-left cell without usable metrics', () => {
    expect(
      terminalViewUtil.cellFromPoint({
        charWidthPx: 0,
        lineHeight: 18,
        viewportHeightPx: 216,
        viewportWidthPx: 400,
        xPx: 275,
        yPx: 94,
      })
    ).toEqual({ x: 0, y: 0 });
  });
});

describe('scrollbackCountOf', () => {
  it('keeps every row for local scrolling when the surface is not remote', () => {
    expect(terminalViewUtil.scrollbackCountOf({ isRemoteScroll: false, snapshot: buildScrollbackSnapshot() })).toBe(0);
  });

  it('counts rows above the viewport for remote scrolling on the normal buffer', () => {
    expect(terminalViewUtil.scrollbackCountOf({ isRemoteScroll: true, snapshot: buildScrollbackSnapshot() })).toBe(2);
  });

  it('drops nothing when the snapshot holds only viewport rows', () => {
    expect(terminalViewUtil.scrollbackCountOf({ isRemoteScroll: true, snapshot: buildSnapshot({ x: 0, y: 0 }) })).toBe(0);
  });

  it('never returns a negative count for short snapshots', () => {
    const shortSnapshot = { ...buildSnapshot({ x: 0, y: 0 }), viewportRowCount: 9 };
    expect(terminalViewUtil.scrollbackCountOf({ isRemoteScroll: true, snapshot: shortSnapshot })).toBe(0);
  });
});

describe('autoScrollDirectionOf', () => {
  const directionOf = (params: { markerLine: number; offsetPx?: number; firstLine?: number }) => {
    return terminalViewUtil.autoScrollDirectionOf({
      lineHeight: FONT.lineHeight,
      markerLine: params.markerLine,
      offsetPx: params.offsetPx ?? 0,
      snapshot: { ...buildSnapshot({ x: 0, y: 0 }), firstLine: params.firstLine ?? 0 },
      viewportHeightPx: 180,
    });
  };

  it('returns no direction without a measurable viewport or line height', () => {
    expect(
      terminalViewUtil.autoScrollDirectionOf({
        lineHeight: FONT.lineHeight,
        markerLine: 0,
        offsetPx: 0,
        snapshot: buildSnapshot({ x: 0, y: 0 }),
        viewportHeightPx: 0,
      })
    ).toBe(0);
    expect(
      terminalViewUtil.autoScrollDirectionOf({
        lineHeight: 0,
        markerLine: 0,
        offsetPx: 0,
        snapshot: buildSnapshot({ x: 0, y: 0 }),
        viewportHeightPx: 180,
      })
    ).toBe(0);
  });

  it('points up while the marker row tops the viewport', () => {
    expect(directionOf({ markerLine: 0 })).toBe(-1);
    expect(directionOf({ markerLine: 1 })).toBe(-1);
    expect(directionOf({ markerLine: 2, offsetPx: 2 * FONT.lineHeight + 1 })).toBe(-1);
  });

  it('points down while the marker row meets the bottom edge', () => {
    expect(directionOf({ markerLine: 9 })).toBe(1);
    expect(directionOf({ markerLine: 8 })).toBe(1);
    expect(directionOf({ markerLine: 7 })).toBe(0);
  });

  it('holds still for markers away from either edge', () => {
    expect(directionOf({ markerLine: 2 })).toBe(0);
    expect(directionOf({ markerLine: 5 })).toBe(0);
  });

  it('accounts for the snapshot firstLine and the scroll offset', () => {
    expect(directionOf({ markerLine: 41, firstLine: 40, offsetPx: 36 })).toBe(-1);
    expect(directionOf({ markerLine: 52, firstLine: 40, offsetPx: 36 })).toBe(1);
  });
});

const position = (line: number, col: number): TerminalSelectionPosition => {
  return { col, line };
};

const selectionState = (
  from: TerminalSelectionPosition,
  to: TerminalSelectionPosition,
  activeMarker: TerminalSelectionState['activeMarker'] = 'from'
): TerminalSelectionState => {
  return { activeMarker, from, to };
};

type DraggableSurface = { props: Record<string, any> };

const driveSelectionDrag = (
  overlay: DraggableSurface,
  grant: { x: number; y: number },
  delta: { dx: number; dy: number }
) => {
  overlay.props.onResponderGrant({
    nativeEvent: { locationX: grant.x, locationY: grant.y },
    touchHistory: {
      indexOfSingleActiveTouch: 0,
      mostRecentTimeStamp: 100,
      numberActiveTouches: 1,
      touchBank: [
        {
          currentPageX: grant.x,
          currentPageY: grant.y,
          previousPageX: grant.x,
          previousPageY: grant.y,
          touchActive: true,
        },
      ],
    },
  });
  overlay.props.onResponderMove({
    touchHistory: {
      indexOfSingleActiveTouch: 0,
      mostRecentTimeStamp: 101,
      numberActiveTouches: 1,
      touchBank: [
        {
          currentPageX: grant.x + delta.dx,
          currentPageY: grant.y + delta.dy,
          currentTimeStamp: 101,
          previousPageX: grant.x,
          previousPageY: grant.y,
          touchActive: true,
        },
      ],
    },
  });
};

// Fires one more selection-responder move on top of an existing driveSelectionDrag
// gesture; PanResponder accumulates each event's current-previous step, so the
// previous position must be the finger's actual last sampled page position.
const driveSelectionMoveTo = (
  overlay: DraggableSurface,
  from: { x: number; y: number },
  to: { x: number; y: number }
) => {
  overlay.props.onResponderMove({
    touchHistory: {
      indexOfSingleActiveTouch: 0,
      mostRecentTimeStamp: 102,
      numberActiveTouches: 1,
      touchBank: [
        {
          currentPageX: to.x,
          currentPageY: to.y,
          currentTimeStamp: 102,
          previousPageX: from.x,
          previousPageY: from.y,
          touchActive: true,
        },
      ],
    },
  });
};

// Seeds the local ScrollView's tracked metrics the way native layout, content
// and scroll events would, so edge detection has a real viewport to work with.
const primeScrollViewMetrics = (params: { contentHeightPx: number; viewportHeightPx: number }) => {
  const scrollView = screen.getByTestId('terminal-scroll');
  scrollView.props.onLayout({
    nativeEvent: { layout: { height: params.viewportHeightPx, width: 400 } },
  });
  scrollView.props.onContentSizeChange(400, params.contentHeightPx);
  scrollView.props.onScroll({
    nativeEvent: {
      contentOffset: { y: 0 },
      contentSize: { height: params.contentHeightPx },
      layoutMeasurement: { height: params.viewportHeightPx },
    },
  });
  return scrollView;
};

const touchStartEvent = (x: number, y: number, touchCount = 1) => {
  return {
    nativeEvent: {
      locationX: x,
      locationY: y,
      pageX: x,
      pageY: y,
      touches: Array.from({ length: touchCount }, () => {
        return { pageX: x, pageY: y };
      }),
    },
  };
};

const tapSelectionOverlay = (overlay: DraggableSurface) => {
  overlay.props.onResponderGrant({
    nativeEvent: { locationX: 5, locationY: 5 },
    touchHistory: {
      indexOfSingleActiveTouch: 0,
      mostRecentTimeStamp: 100,
      numberActiveTouches: 1,
      touchBank: [
        {
          currentPageX: 5,
          currentPageY: 5,
          previousPageX: 5,
          previousPageY: 5,
          touchActive: true,
        },
      ],
    },
  });
  overlay.props.onResponderRelease({});
};

const touchMoveEvent = (x: number, y: number) => {
  return {
    nativeEvent: {
      touches: [{ pageX: x, pageY: y }],
    },
  };
};

describe('TerminalView selection rendering', () => {
  it('highlights the selected cells and both markers on the selected row', async () => {
    await render(
      <TerminalView
        isCursorVisible={false}
        selection={selectionState(position(0, 2), position(0, 7))}
        snapshot={buildSnapshot({ x: 0, y: 0 })}
        {...FONT}
      />
    );
    expect(screen.getByText('l').props.style.backgroundColor).toBe(constant.terminal.selection.fromActiveBg);
    expect(screen.getByText('lo ').props.style.backgroundColor).toBe(constant.terminal.selection.bg);
    expect(screen.getByText('r').props.style.backgroundColor).toBe(constant.terminal.selection.bg);
    expect(screen.getByText('e').props.style.backgroundColor).toBe(constant.terminal.selection.toBg);
    expect(screen.getByText('d').props.style.backgroundColor).toBe(constant.terminal.bg);
    expect(screen.getByText('!').props.style.backgroundColor).toBe(constant.terminal.bg);
  });

  it('uses the brighter variant for the active to marker', async () => {
    await render(
      <TerminalView
        isCursorVisible={false}
        selection={selectionState(position(0, 2), position(0, 7), 'to')}
        snapshot={buildSnapshot({ x: 0, y: 0 })}
        {...FONT}
      />
    );
    expect(screen.getByText('e').props.style.backgroundColor).toBe(constant.terminal.selection.toActiveBg);
    expect(screen.getByText('l').props.style.backgroundColor).toBe(constant.terminal.selection.fromBg);
  });

  it('leaves rows outside the selection untouched', async () => {
    await render(
      <TerminalView
        isCursorVisible={false}
        selection={selectionState(position(0, 2), position(0, 7))}
        snapshot={buildSnapshot({ x: 0, y: 0 })}
        {...FONT}
      />
    );
    expect(screen.getByText('plain ').props.style.backgroundColor).toBe(constant.terminal.bg);
    expect(screen.getByText('u').props.style.backgroundColor).toBe(constant.terminal.bg);
  });

  it('covers partial rows across a multi-line selection', async () => {
    await render(
      <TerminalView
        isCursorVisible={false}
        selection={selectionState(position(0, 9), position(1, 5))}
        snapshot={buildSnapshot({ x: 0, y: 0 })}
        {...FONT}
      />
    );
    expect(screen.getByText('!').props.style.backgroundColor).toBe(constant.terminal.selection.fromActiveBg);
    expect(screen.getByText('plain').props.style.backgroundColor).toBe(constant.terminal.selection.bg);
    expect(screen.getByText(' ').props.style.backgroundColor).toBe(constant.terminal.selection.toBg);
  });

  it('shows a marker in the empty space past a short row, at its own column', async () => {
    const view = await render(
      <TerminalView
        isCursorVisible={false}
        selection={selectionState(position(1, 6), position(1, 20))}
        snapshot={buildSnapshot({ x: 0, y: 0 })}
        {...FONT}
      />
    );
    // Row 1 is 'plain u', seven cells wide: the from marker sits on its 'u',
    // and the selection runs on through 13 empty cells to the to marker. Row
    // 0, outside the selection, gains no padding.
    expect(screen.getByText('u').props.style.backgroundColor).toBe(constant.terminal.selection.fromActiveBg);
    expect(blankPiecesOf(view.toJSON())).toEqual([
      { backgroundColor: constant.terminal.selection.bg, columnCount: 13 },
      { backgroundColor: constant.terminal.selection.toBg, columnCount: 1 },
    ]);
  });
});

describe('TerminalView selection gestures', () => {
  it('disables the local ScrollView while selecting', async () => {
    await render(
      <TerminalView
        isCursorVisible={false}
        selection={selectionState(position(0, 0), position(0, 3))}
        snapshot={buildSnapshot({ x: 0, y: 0 })}
        {...FONT}
      />
    );
    expect(screen.getByTestId('terminal-scroll').props.scrollEnabled).toBe(false);
  });

  it('claims touches on the overlay only while selecting', async () => {
    const rerenderView = await render(
      <TerminalView
        isCursorVisible={false}
        snapshot={buildSnapshot({ x: 0, y: 0 })}
        {...FONT}
      />
    );
    expect(screen.getByTestId('terminal-selection-overlay').props.onStartShouldSetResponder).toBeUndefined();
    await rerenderView.rerender(
      <TerminalView
        isCursorVisible={false}
        selection={selectionState(position(0, 0), position(0, 3))}
        snapshot={buildSnapshot({ x: 0, y: 0 })}
        {...FONT}
      />
    );
    expect(screen.getByTestId('terminal-selection-overlay').props.onStartShouldSetResponder()).toBe(true);
  });

  it('strips the remote scroll handlers from the remote surface while selecting', async () => {
    const onScrollRows = jest.fn();
    const rerenderView = await render(
      <TerminalView
        isCursorVisible={false}
        onScrollRows={onScrollRows}
        snapshot={buildSnapshot({ x: 0, y: 0 }, true)}
        {...FONT}
      />
    );
    expect(screen.getByTestId('terminal-scroll-remote').props.onResponderMove).toBeDefined();
    await rerenderView.rerender(
      <TerminalView
        isCursorVisible={false}
        onScrollRows={onScrollRows}
        selection={selectionState(position(0, 0), position(0, 3))}
        snapshot={buildSnapshot({ x: 0, y: 0 }, true)}
        {...FONT}
      />
    );
    expect(screen.getByTestId('terminal-scroll-remote').props.onResponderMove).toBeUndefined();
  });

  it('moves the active marker to the tapped cell and along the drag in follow mode', async () => {
    const onSelectionMove = jest.fn();
    await render(
      <TerminalView
        charWidthPx={10}
        isCursorVisible={false}
        onSelectionMove={onSelectionMove}
        selection={selectionState(position(0, 0), position(0, 3))}
        selectionMoveMode="follow"
        snapshot={buildSnapshot({ x: 0, y: 0 })}
        {...FONT}
      />
    );
    driveSelectionDrag(screen.getByTestId('terminal-selection-overlay'), { x: 25, y: 20 }, { dx: 20, dy: 36 });
    expect(onSelectionMove).toHaveBeenNthCalledWith(1, position(1, 2));
    expect(onSelectionMove).toHaveBeenNthCalledWith(2, position(1, 4));
  });

  it('moves the marker by the swiped cells from its own position in relative mode', async () => {
    const onSelectionMove = jest.fn();
    await render(
      <TerminalView
        charWidthPx={10}
        isCursorVisible={false}
        onSelectionMove={onSelectionMove}
        selection={selectionState(position(0, 0), position(0, 3))}
        snapshot={buildSnapshot({ x: 0, y: 0 })}
        {...FONT}
      />
    );
    driveSelectionDrag(screen.getByTestId('terminal-selection-overlay'), { x: 70, y: 90 }, { dx: 25, dy: 27 });
    expect(onSelectionMove).toHaveBeenCalledTimes(1);
    expect(onSelectionMove).toHaveBeenCalledWith(position(2, 3));
  });

  it('switches the active marker on a double tap', async () => {
    const onSelectionMarkerSwitch = jest.fn();
    await render(
      <TerminalView
        charWidthPx={10}
        isCursorVisible={false}
        onSelectionMarkerSwitch={onSelectionMarkerSwitch}
        selection={selectionState(position(0, 0), position(0, 3))}
        snapshot={buildSnapshot({ x: 0, y: 0 })}
        {...FONT}
      />
    );
    const overlay = screen.getByTestId('terminal-selection-overlay');
    tapSelectionOverlay(overlay);
    expect(onSelectionMarkerSwitch).not.toHaveBeenCalled();
    tapSelectionOverlay(overlay);
    expect(onSelectionMarkerSwitch).toHaveBeenCalledTimes(1);
  });

  it('does not treat the release of a drag as a tap', async () => {
    const onSelectionMarkerSwitch = jest.fn();
    await render(
      <TerminalView
        charWidthPx={10}
        isCursorVisible={false}
        onSelectionMarkerSwitch={onSelectionMarkerSwitch}
        selection={selectionState(position(0, 0), position(0, 3))}
        snapshot={buildSnapshot({ x: 0, y: 0 })}
        {...FONT}
      />
    );
    const overlay = screen.getByTestId('terminal-selection-overlay');
    driveSelectionDrag(overlay, { x: 30, y: 30 }, { dx: 60, dy: 0 });
    overlay.props.onResponderRelease({});
    tapSelectionOverlay(overlay);
    expect(onSelectionMarkerSwitch).not.toHaveBeenCalled();
  });

  it('does not jump the marker when the drag starts in relative mode', async () => {
    const onSelectionMove = jest.fn();
    await render(
      <TerminalView
        charWidthPx={10}
        isCursorVisible={false}
        onSelectionMove={onSelectionMove}
        selection={selectionState(position(0, 6), position(0, 9))}
        snapshot={buildSnapshot({ x: 0, y: 0 })}
        {...FONT}
      />
    );
    screen.getByTestId('terminal-selection-overlay').props.onResponderGrant({
      nativeEvent: { locationX: 2, locationY: 2 },
      touchHistory: {
        indexOfSingleActiveTouch: 0,
        mostRecentTimeStamp: 100,
        numberActiveTouches: 1,
        touchBank: [
          {
            currentPageX: 2,
            currentPageY: 2,
            previousPageX: 2,
            previousPageY: 2,
            touchActive: true,
          },
        ],
      },
    });
    expect(onSelectionMove).not.toHaveBeenCalled();
  });

  it('long-presses map the touched cell into a selection start', async () => {
    jest.useFakeTimers();
    try {
      const onSelectionLongPress = jest.fn();
      await render(
        <TerminalView
          charWidthPx={10}
          isCursorVisible={false}
          onSelectionLongPress={onSelectionLongPress}
          snapshot={buildSnapshot({ x: 0, y: 0 })}
          {...FONT}
        />
      );
      await fireEvent(
        screen.getByTestId('terminal-selection-overlay'),
        'touchStart',
        touchStartEvent(25, 20)
      );
      await act(async () => {
        jest.advanceTimersByTime(constant.terminal.gesture.longPressMs);
      });
      expect(onSelectionLongPress).toHaveBeenCalledWith(position(1, 2));
    } finally {
      jest.useRealTimers();
    }
  });

  it('cancels the long-press when the finger strays past the slop distance', async () => {
    jest.useFakeTimers();
    try {
      const onSelectionLongPress = jest.fn();
      await render(
        <TerminalView
          charWidthPx={10}
          isCursorVisible={false}
          onSelectionLongPress={onSelectionLongPress}
          snapshot={buildSnapshot({ x: 0, y: 0 })}
          {...FONT}
        />
      );
      const overlay = screen.getByTestId('terminal-selection-overlay');
      await fireEvent(overlay, 'touchStart', touchStartEvent(25, 20));
      await fireEvent(overlay, 'touchMove', touchMoveEvent(45, 20));
      await act(async () => {
        jest.advanceTimersByTime(constant.terminal.gesture.longPressMs);
      });
      expect(onSelectionLongPress).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('cancels the long-press when the touch ends or a drag starts', async () => {
    jest.useFakeTimers();
    try {
      const onSelectionLongPress = jest.fn();
      await render(
        <TerminalView
          charWidthPx={10}
          isCursorVisible={false}
          onSelectionLongPress={onSelectionLongPress}
          snapshot={buildSnapshot({ x: 0, y: 0 })}
          {...FONT}
        />
      );
      const overlay = screen.getByTestId('terminal-selection-overlay');
      await fireEvent(overlay, 'touchStart', touchStartEvent(25, 20));
      await fireEvent(overlay, 'touchEnd', {});
      await fireEvent(overlay, 'touchStart', touchStartEvent(25, 20));
      await fireEvent(screen.getByTestId('terminal-scroll'), 'scrollBeginDrag', {});
      await act(async () => {
        jest.advanceTimersByTime(constant.terminal.gesture.longPressMs);
      });
      expect(onSelectionLongPress).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('ignores multi-touch long-presses', async () => {
    jest.useFakeTimers();
    try {
      const onSelectionLongPress = jest.fn();
      await render(
        <TerminalView
          charWidthPx={10}
          isCursorVisible={false}
          onSelectionLongPress={onSelectionLongPress}
          snapshot={buildSnapshot({ x: 0, y: 0 })}
          {...FONT}
        />
      );
      await fireEvent(
        screen.getByTestId('terminal-selection-overlay'),
        'touchStart',
        touchStartEvent(25, 20, 2)
      );
      await act(async () => {
        jest.advanceTimersByTime(constant.terminal.gesture.longPressMs);
      });
      expect(onSelectionLongPress).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('starts a selection from a long-press on the remote scroll surface despite sub-slop jitter', async () => {
    jest.useFakeTimers();
    try {
      const onSelectionLongPress = jest.fn();
      await render(
        <TerminalView
          charWidthPx={10}
          isCursorVisible={false}
          onScrollRows={() => {
            return;
          }}
          onSelectionLongPress={onSelectionLongPress}
          snapshot={buildSnapshot({ x: 0, y: 0 }, true)}
          {...FONT}
        />
      );
      // Real fingers jitter fractions of a pixel while held; the drag
      // responder must leave those moves to the overlay, or its move handler
      // cancels the pending long-press before the timer can fire.
      const claim = remoteClaimDriver(screen.getByTestId('terminal-scroll-remote') as RemoteSurface);
      expect(claim.moveBy(3)).toBe(false);
      expect(claim.moveBy(-2)).toBe(false);
      expect(claim.moveBy(2)).toBe(false);
      await fireEvent(
        screen.getByTestId('terminal-selection-overlay'),
        'touchStart',
        touchStartEvent(25, 20)
      );
      await act(async () => {
        jest.advanceTimersByTime(constant.terminal.gesture.longPressMs);
      });
      expect(onSelectionLongPress).toHaveBeenCalledWith(position(1, 2));
    } finally {
      jest.useRealTimers();
    }
  });

  it('claims the remote drag responder once the drag crosses the long-press slop', async () => {
    const renderClaimDriver = async () => {
      await render(
        <TerminalView
          isCursorVisible={false}
          onScrollRows={() => {
            return;
          }}
          snapshot={buildSnapshot({ x: 0, y: 0 }, true)}
          {...FONT}
        />
      );
      return remoteClaimDriver(screen.getByTestId('terminal-scroll-remote') as RemoteSurface);
    };
    const upward = await renderClaimDriver();
    expect(upward.moveBy(-constant.terminal.gesture.longPressSlopPx + 1)).toBe(false);
    expect(upward.moveBy(-1)).toBe(true);
    const downward = await renderClaimDriver();
    expect(downward.moveBy(constant.terminal.gesture.longPressSlopPx - 1)).toBe(false);
    expect(downward.moveBy(1)).toBe(true);
  });
});

describe('TerminalView tap', () => {
  const layoutRemoteSurface = () => {
    const surface = screen.getByTestId('terminal-scroll-remote');
    surface.props.onLayout({
      nativeEvent: { layout: { height: 18 * 12, width: 10 * 40, x: 0, y: 0 } },
    });

    return surface;
  };

  const renderRemoteSurface = async (props: Partial<TerminalViewProps> = {}) => {
    await render(
      <TerminalView
        charWidthPx={10}
        isCursorVisible={false}
        onScrollRows={jest.fn()}
        snapshot={buildSnapshot({ x: 0, y: 1 }, true)}
        {...FONT}
        {...props}
      />
    );

    return layoutRemoteSurface();
  };

  // What the responder system hands a PanResponder on grant: the touch
  // history its gesture state is folded from.
  const responderGrantAt = (x: number, y: number) => {
    return {
      touchHistory: {
        indexOfSingleActiveTouch: 0,
        mostRecentTimeStamp: 100,
        numberActiveTouches: 1,
        touchBank: [
          {
            currentPageX: x,
            currentPageY: y,
            previousPageX: x,
            previousPageY: y,
            touchActive: true,
          },
        ],
      },
    };
  };

  const touchOverlay = async (eventName: string, event: unknown = {}) => {
    await fireEvent(screen.getByTestId('terminal-selection-overlay'), eventName, event);
  };

  it('reports a tap on the remote surface at the cell under the finger', async () => {
    const onTap = jest.fn();
    await renderRemoteSurface({ onTap });

    await touchOverlay('touchStart', touchStartEvent(275, 20));
    await touchOverlay('touchEnd');

    expect(onTap).toHaveBeenCalledTimes(1);
    expect(onTap).toHaveBeenCalledWith({ x: 27, xPx: 275, y: 1, yPx: 20 });
  });

  it('reports the cell the tap started on despite sub-slop jitter', async () => {
    const onTap = jest.fn();
    await renderRemoteSurface({ onTap });

    await touchOverlay('touchStart', touchStartEvent(275, 20));
    await touchOverlay('touchMove', touchMoveEvent(281, 25));
    await touchOverlay('touchEnd');

    expect(onTap).toHaveBeenCalledWith({ x: 27, xPx: 275, y: 1, yPx: 20 });
  });

  it('does not report a tap once the finger strays past the slop distance', async () => {
    const onTap = jest.fn();
    await renderRemoteSurface({ onTap });

    await touchOverlay('touchStart', touchStartEvent(275, 20));
    await touchOverlay('touchMove', touchMoveEvent(290, 20));
    await touchOverlay('touchEnd');

    expect(onTap).not.toHaveBeenCalled();
  });

  it('does not report a scroll drag as a tap', async () => {
    const onTap = jest.fn();
    const surface = await renderRemoteSurface({ onTap });

    await touchOverlay('touchStart', touchStartEvent(275, 20));
    surface.props.onResponderGrant(responderGrantAt(275, 20));
    panMoveDriver(surface, { x: 275, y: 20 }).dragBy(-FONT.lineHeight, 1);
    await touchOverlay('touchEnd');

    expect(onTap).not.toHaveBeenCalled();
  });

  it('does not report a long-press as a tap', async () => {
    jest.useFakeTimers();
    try {
      const onTap = jest.fn();
      const onSelectionLongPress = jest.fn();
      await renderRemoteSurface({ onSelectionLongPress, onTap });

      await touchOverlay('touchStart', touchStartEvent(275, 20));
      await act(async () => {
        jest.advanceTimersByTime(constant.terminal.gesture.longPressMs);
      });
      await touchOverlay('touchEnd');

      expect(onSelectionLongPress).toHaveBeenCalledWith(position(1, 27));
      expect(onTap).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not report a cancelled touch as a tap', async () => {
    const onTap = jest.fn();
    await renderRemoteSurface({ onTap });

    await touchOverlay('touchStart', touchStartEvent(275, 20));
    await touchOverlay('touchCancel');

    expect(onTap).not.toHaveBeenCalled();
  });

  it('does not report a multi-touch as a tap', async () => {
    const onTap = jest.fn();
    await renderRemoteSurface({ onTap });

    await touchOverlay('touchStart', touchStartEvent(275, 20, 2));
    await touchOverlay('touchEnd');

    expect(onTap).not.toHaveBeenCalled();
  });

  it('does not report a tap on the local scroll surface', async () => {
    const onTap = jest.fn();
    await render(
      <TerminalView
        charWidthPx={10}
        isCursorVisible={false}
        onScrollRows={jest.fn()}
        onTap={onTap}
        snapshot={buildSnapshot({ x: 0, y: 1 })}
        {...FONT}
      />
    );

    await touchOverlay('touchStart', touchStartEvent(275, 20));
    await touchOverlay('touchEnd');

    expect(onTap).not.toHaveBeenCalled();
  });
});

describe('TerminalView selection auto-scroll', () => {
  it('scrolls a row per tick and extends a follow-mode selection at the bottom edge', async () => {
    jest.useFakeTimers();
    try {
      const onSelectionMove = jest.fn();
      await render(
        <TerminalView
          charWidthPx={10}
          isCursorVisible={false}
          onSelectionMove={onSelectionMove}
          selection={selectionState(position(5, 0), position(5, 3))}
          selectionMoveMode="follow"
          snapshot={buildTallSnapshot(40)}
          {...FONT}
        />
      );
      primeScrollViewMetrics({ contentHeightPx: 40 * FONT.lineHeight, viewportHeightPx: 180 });
      driveSelectionDrag(screen.getByTestId('terminal-selection-overlay'), { x: 30, y: 100 }, { dx: 0, dy: 70 });
      expect(onSelectionMove).toHaveBeenNthCalledWith(1, position(5, 3));
      expect(onSelectionMove).toHaveBeenNthCalledWith(2, position(9, 3));

      await act(async () => {
        jest.advanceTimersByTime(constant.terminal.gesture.autoScrollIntervalMs);
      });
      expect(onSelectionMove).toHaveBeenNthCalledWith(3, position(10, 3));
      await act(async () => {
        jest.advanceTimersByTime(constant.terminal.gesture.autoScrollIntervalMs);
      });
      expect(onSelectionMove).toHaveBeenNthCalledWith(4, position(11, 3));
    } finally {
      jest.useRealTimers();
    }
  });

  it('stops auto-scrolling when the drag releases at the edge', async () => {
    jest.useFakeTimers();
    try {
      const onSelectionMove = jest.fn();
      await render(
        <TerminalView
          charWidthPx={10}
          isCursorVisible={false}
          onSelectionMove={onSelectionMove}
          selection={selectionState(position(5, 0), position(5, 3))}
          selectionMoveMode="follow"
          snapshot={buildTallSnapshot(40)}
          {...FONT}
        />
      );
      primeScrollViewMetrics({ contentHeightPx: 40 * FONT.lineHeight, viewportHeightPx: 180 });
      const overlay = screen.getByTestId('terminal-selection-overlay');
      driveSelectionDrag(overlay, { x: 30, y: 100 }, { dx: 0, dy: 70 });
      await act(async () => {
        jest.advanceTimersByTime(constant.terminal.gesture.autoScrollIntervalMs);
      });
      overlay.props.onResponderRelease({});
      const callCountAfterRelease = onSelectionMove.mock.calls.length;

      await act(async () => {
        jest.advanceTimersByTime(constant.terminal.gesture.autoScrollIntervalMs * 6);
      });
      expect(onSelectionMove.mock.calls.length).toBe(callCountAfterRelease);
      expect(onSelectionMove).toHaveBeenLastCalledWith(position(10, 3));
    } finally {
      jest.useRealTimers();
    }
  });

  it('stops auto-scrolling when the marker is dragged back mid-screen', async () => {
    jest.useFakeTimers();
    try {
      const onSelectionMove = jest.fn();
      await render(
        <TerminalView
          charWidthPx={10}
          isCursorVisible={false}
          onSelectionMove={onSelectionMove}
          selection={selectionState(position(5, 0), position(5, 3))}
          selectionMoveMode="follow"
          snapshot={buildTallSnapshot(40)}
          {...FONT}
        />
      );
      primeScrollViewMetrics({ contentHeightPx: 40 * FONT.lineHeight, viewportHeightPx: 180 });
      const overlay = screen.getByTestId('terminal-selection-overlay');
      const grant = { x: 30, y: 100 };
      driveSelectionDrag(overlay, grant, { dx: 0, dy: 70 });
      await act(async () => {
        jest.advanceTimersByTime(constant.terminal.gesture.autoScrollIntervalMs);
      });
      driveSelectionMoveTo(overlay, { x: grant.x, y: grant.y + 70 }, grant);

      await act(async () => {
        jest.advanceTimersByTime(constant.terminal.gesture.autoScrollIntervalMs * 6);
      });
      expect(onSelectionMove).toHaveBeenLastCalledWith(position(6, 3));
      expect(onSelectionMove.mock.calls.length).toBe(4);
    } finally {
      jest.useRealTimers();
    }
  });

  it('stacks the finger delta on the scrolled rows in relative mode', async () => {
    jest.useFakeTimers();
    try {
      const onSelectionMove = jest.fn();
      await render(
        <TerminalView
          charWidthPx={10}
          isCursorVisible={false}
          onSelectionMove={onSelectionMove}
          selection={selectionState(position(8, 0), position(8, 3))}
          snapshot={buildTallSnapshot(40)}
          {...FONT}
        />
      );
      primeScrollViewMetrics({ contentHeightPx: 40 * FONT.lineHeight, viewportHeightPx: 180 });
      const overlay = screen.getByTestId('terminal-selection-overlay');
      const grant = { x: 30, y: 100 };
      driveSelectionDrag(overlay, grant, { dx: 0, dy: FONT.lineHeight });
      expect(onSelectionMove).toHaveBeenNthCalledWith(1, position(9, 0));

      await act(async () => {
        jest.advanceTimersByTime(constant.terminal.gesture.autoScrollIntervalMs);
      });
      expect(onSelectionMove).toHaveBeenNthCalledWith(2, position(10, 0));
      await act(async () => {
        jest.advanceTimersByTime(constant.terminal.gesture.autoScrollIntervalMs);
      });
      expect(onSelectionMove).toHaveBeenNthCalledWith(3, position(11, 0));

      driveSelectionMoveTo(overlay, { x: grant.x, y: grant.y + FONT.lineHeight }, {
        x: grant.x,
        y: grant.y + FONT.lineHeight * 2 + 2,
      });
      expect(onSelectionMove).toHaveBeenNthCalledWith(4, position(12, 0));
    } finally {
      jest.useRealTimers();
    }
  });

  it('stops extending once the bottom of the content is reached', async () => {
    jest.useFakeTimers();
    try {
      const onSelectionMove = jest.fn();
      await render(
        <TerminalView
          charWidthPx={10}
          isCursorVisible={false}
          onSelectionMove={onSelectionMove}
          selection={selectionState(position(5, 0), position(5, 3))}
          selectionMoveMode="follow"
          snapshot={buildTallSnapshot(12)}
          {...FONT}
        />
      );
      primeScrollViewMetrics({ contentHeightPx: 12 * FONT.lineHeight, viewportHeightPx: 180 });
      driveSelectionDrag(screen.getByTestId('terminal-selection-overlay'), { x: 30, y: 100 }, { dx: 0, dy: 70 });

      await act(async () => {
        jest.advanceTimersByTime(constant.terminal.gesture.autoScrollIntervalMs * 3);
      });
      expect(onSelectionMove).toHaveBeenLastCalledWith(position(11, 3));
      const callCountAtContentEnd = onSelectionMove.mock.calls.length;

      await act(async () => {
        jest.advanceTimersByTime(constant.terminal.gesture.autoScrollIntervalMs * 6);
      });
      expect(onSelectionMove.mock.calls.length).toBe(callCountAtContentEnd);
    } finally {
      jest.useRealTimers();
    }
  });

  it('never auto-scrolls the remote surface during selection', async () => {
    jest.useFakeTimers();
    try {
      const onSelectionMove = jest.fn();
      const onScrollRows = jest.fn();
      await render(
        <TerminalView
          charWidthPx={10}
          isCursorVisible={false}
          onScrollRows={onScrollRows}
          onSelectionMove={onSelectionMove}
          selection={selectionState(position(0, 0), position(0, 3))}
          selectionMoveMode="follow"
          snapshot={buildSnapshot({ x: 0, y: 0 }, true)}
          {...FONT}
        />
      );
      driveSelectionDrag(screen.getByTestId('terminal-selection-overlay'), { x: 25, y: 20 }, { dx: 0, dy: 16 });

      await act(async () => {
        jest.advanceTimersByTime(constant.terminal.gesture.autoScrollIntervalMs * 6);
      });
      expect(onSelectionMove).toHaveBeenCalledTimes(2);
      expect(onScrollRows).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('auto-scrolls when the finger holds at the viewport edge of a scrolled surface', async () => {
    jest.useFakeTimers();
    const scrollToSpy = jest.spyOn(ScrollView.prototype, 'scrollTo');
    try {
      const onSelectionMove = jest.fn();
      await render(
        <TerminalView
          charWidthPx={10}
          isCursorVisible={false}
          onSelectionMove={onSelectionMove}
          selection={selectionState(position(25, 0), position(25, 3))}
          snapshot={buildTallSnapshot(40)}
          {...FONT}
        />
      );
      const scrollView = primeScrollViewMetrics({
        contentHeightPx: 40 * FONT.lineHeight,
        viewportHeightPx: 10 * FONT.lineHeight,
      });
      scrollView.props.onScroll({
        nativeEvent: {
          contentOffset: { y: 20 * FONT.lineHeight },
          contentSize: { height: 40 * FONT.lineHeight },
          layoutMeasurement: { height: 10 * FONT.lineHeight },
        },
      });
      // The overlay reports content coordinates: the grant sits on viewport
      // row 5 of a surface scrolled 20 rows down. Relative mode moves the
      // marker only three rows, short of the edge band, while the finger
      // itself reaches the physical top edge.
      driveSelectionDrag(
        screen.getByTestId('terminal-selection-overlay'),
        { x: 30, y: 25 * FONT.lineHeight },
        { dx: 0, dy: -60 }
      );
      expect(onSelectionMove).toHaveBeenLastCalledWith(position(22, 0));
      scrollToSpy.mockClear();

      await act(async () => {
        jest.advanceTimersByTime(constant.terminal.gesture.autoScrollIntervalMs);
      });
      expect(scrollToSpy).toHaveBeenCalledWith({ animated: false, y: 19 * FONT.lineHeight });
      expect(onSelectionMove).toHaveBeenLastCalledWith(position(21, 0));
    } finally {
      scrollToSpy.mockRestore();
      jest.useRealTimers();
    }
  });

  it('keeps a scrolled surface still while the finger rests mid-viewport', async () => {
    jest.useFakeTimers();
    try {
      const onSelectionMove = jest.fn();
      await render(
        <TerminalView
          charWidthPx={10}
          isCursorVisible={false}
          onSelectionMove={onSelectionMove}
          selection={selectionState(position(25, 0), position(25, 3))}
          snapshot={buildTallSnapshot(40)}
          {...FONT}
        />
      );
      const scrollView = primeScrollViewMetrics({
        contentHeightPx: 40 * FONT.lineHeight,
        viewportHeightPx: 10 * FONT.lineHeight,
      });
      scrollView.props.onScroll({
        nativeEvent: {
          contentOffset: { y: 20 * FONT.lineHeight },
          contentSize: { height: 40 * FONT.lineHeight },
          layoutMeasurement: { height: 10 * FONT.lineHeight },
        },
      });
      driveSelectionDrag(
        screen.getByTestId('terminal-selection-overlay'),
        { x: 30, y: 25 * FONT.lineHeight },
        { dx: 0, dy: FONT.lineHeight }
      );

      await act(async () => {
        jest.advanceTimersByTime(constant.terminal.gesture.autoScrollIntervalMs * 4);
      });
      expect(onSelectionMove).toHaveBeenCalledTimes(1);
      expect(onSelectionMove).toHaveBeenLastCalledWith(position(26, 0));
    } finally {
      jest.useRealTimers();
    }
  });

  it('opens a pinned surface on the pinned line instead of the tail', async () => {
    const scrollToSpy = jest.spyOn(ScrollView.prototype, 'scrollTo');
    const scrollToEndSpy = jest.spyOn(ScrollView.prototype, 'scrollToEnd');
    try {
      await render(
        <TerminalView
          charWidthPx={10}
          isCursorVisible={false}
          pinnedTopLine={20}
          selection={selectionState(position(22, 0), position(22, 3))}
          snapshot={buildTallSnapshot(40)}
          {...FONT}
        />
      );
      primeScrollViewMetrics({
        contentHeightPx: 40 * FONT.lineHeight,
        viewportHeightPx: 10 * FONT.lineHeight,
      });
      expect(scrollToSpy).toHaveBeenCalledTimes(1);
      expect(scrollToSpy).toHaveBeenCalledWith({ animated: false, y: 20 * FONT.lineHeight });
      // The prototype spies also see views earlier tests left mounted; only
      // this surface's own calls matter.
      const pinnedScrollView = scrollToSpy.mock.contexts[0];
      expect(scrollToEndSpy.mock.contexts).not.toContain(pinnedScrollView);
    } finally {
      scrollToSpy.mockRestore();
      scrollToEndSpy.mockRestore();
    }
  });

  it('scrolls the surface up to an off-screen relative marker before extending again', async () => {
    jest.useFakeTimers();
    try {
      const onSelectionMove = jest.fn();
      await render(
        <TerminalView
          charWidthPx={10}
          isCursorVisible={false}
          onSelectionMove={onSelectionMove}
          selection={selectionState(position(8, 0), position(8, 3))}
          snapshot={buildTallSnapshot(40)}
          {...FONT}
        />
      );
      primeScrollViewMetrics({ contentHeightPx: 40 * FONT.lineHeight, viewportHeightPx: 180 });
      const overlay = screen.getByTestId('terminal-selection-overlay');
      driveSelectionDrag(overlay, { x: 30, y: 100 }, { dx: 0, dy: 7 * FONT.lineHeight });
      expect(onSelectionMove).toHaveBeenNthCalledWith(1, position(15, 0));

      // The marker sits five rows past the bottom edge band; catch-up ticks
      // scroll without emitting until the marker reaches the edge again.
      await act(async () => {
        jest.advanceTimersByTime(constant.terminal.gesture.autoScrollIntervalMs * 6);
      });
      expect(onSelectionMove).toHaveBeenCalledTimes(1);

      await act(async () => {
        jest.advanceTimersByTime(constant.terminal.gesture.autoScrollIntervalMs);
      });
      expect(onSelectionMove).toHaveBeenNthCalledWith(2, position(16, 0));
    } finally {
      jest.useRealTimers();
    }
  });

  it('scrolls the surface to reveal a switched-to marker outside the viewport', async () => {
    const scrollToSpy = jest.spyOn(ScrollView.prototype, 'scrollTo');
    try {
      const rerenderView = await render(
        <TerminalView
          charWidthPx={10}
          isCursorVisible={false}
          selection={selectionState(position(30, 0), position(5, 3), 'to')}
          snapshot={buildTallSnapshot(40)}
          {...FONT}
        />
      );
      primeScrollViewMetrics({ contentHeightPx: 40 * FONT.lineHeight, viewportHeightPx: 180 });
      await rerenderView.rerender(
        <TerminalView
          charWidthPx={10}
          isCursorVisible={false}
          selection={selectionState(position(30, 0), position(5, 3), 'from')}
          snapshot={buildTallSnapshot(40)}
          {...FONT}
        />
      );
      expect(scrollToSpy).toHaveBeenCalledWith({ animated: true, y: 396 });
    } finally {
      scrollToSpy.mockRestore();
    }
  });

  it('reveals a relative-mode marker flung past the viewport once the drag releases', async () => {
    jest.useFakeTimers();
    const scrollToSpy = jest.spyOn(ScrollView.prototype, 'scrollTo');
    try {
      const onSelectionMove = jest.fn();
      await render(
        <TerminalView
          charWidthPx={10}
          isCursorVisible={false}
          onSelectionMove={onSelectionMove}
          selection={selectionState(position(8, 0), position(8, 3))}
          snapshot={buildTallSnapshot(40)}
          {...FONT}
        />
      );
      primeScrollViewMetrics({ contentHeightPx: 40 * FONT.lineHeight, viewportHeightPx: 180 });
      const overlay = screen.getByTestId('terminal-selection-overlay');
      driveSelectionDrag(overlay, { x: 30, y: 100 }, { dx: 0, dy: 7 * FONT.lineHeight });
      expect(onSelectionMove).toHaveBeenCalledTimes(1);

      overlay.props.onResponderRelease({});
      expect(scrollToSpy).toHaveBeenCalledWith({ animated: true, y: 126 });

      await act(async () => {
        jest.advanceTimersByTime(constant.terminal.gesture.autoScrollIntervalMs * 6);
      });
      expect(onSelectionMove).toHaveBeenCalledTimes(1);
    } finally {
      scrollToSpy.mockRestore();
      jest.useRealTimers();
    }
  });
});

describe('revealScrollOffsetOf', () => {
  const revealOffsetOf = (params: { markerLine: number; offsetPx?: number; contentHeightPx?: number }) => {
    return terminalViewUtil.revealScrollOffsetOf({
      contentHeightPx: params.contentHeightPx ?? 40 * FONT.lineHeight,
      lineHeight: FONT.lineHeight,
      markerLine: params.markerLine,
      offsetPx: params.offsetPx ?? 0,
      snapshot: buildTallSnapshot(40),
      viewportHeightPx: 180,
    });
  };

  it('returns null while the marker row is already on screen', () => {
    expect(revealOffsetOf({ markerLine: 0 })).toBeNull();
    expect(revealOffsetOf({ markerLine: 9 })).toBeNull();
    expect(revealOffsetOf({ markerLine: 0, offsetPx: 10 })).toBeNull();
  });

  it('returns null without a measurable viewport or line height', () => {
    expect(
      terminalViewUtil.revealScrollOffsetOf({
        contentHeightPx: 720,
        lineHeight: FONT.lineHeight,
        markerLine: 30,
        offsetPx: 0,
        snapshot: buildTallSnapshot(40),
        viewportHeightPx: 0,
      })
    ).toBeNull();
    expect(
      terminalViewUtil.revealScrollOffsetOf({
        contentHeightPx: 720,
        lineHeight: 0,
        markerLine: 30,
        offsetPx: 0,
        snapshot: buildTallSnapshot(40),
        viewportHeightPx: 180,
      })
    ).toBeNull();
  });

  it('targets the second row from the top for markers above the window', () => {
    expect(revealOffsetOf({ markerLine: 2, offsetPx: 90 })).toBe(18);
  });

  it('targets the second row from the bottom for markers below the window', () => {
    expect(revealOffsetOf({ markerLine: 25 })).toBe(306);
  });

  it('clamps the target within the scrollable range', () => {
    expect(revealOffsetOf({ markerLine: 39 })).toBe(40 * FONT.lineHeight - 180);
    expect(revealOffsetOf({ markerLine: 0, offsetPx: 54 })).toBe(0);
  });
});

describe('selectionPositionFromPoint', () => {
  it('maps content-space points to rows and columns in local scroll mode', () => {
    expect(
      terminalViewUtil.selectionPositionFromPoint({
        charWidthPx: 10,
        lineHeight: 18,
        pointX: 25,
        pointY: 20,
        scrollbackCount: 0,
        snapshot: buildSnapshot({ x: 0, y: 0 }),
      })
    ).toEqual(position(1, 2));
  });

  it('offsets by the hidden scrollback rows in remote scroll mode', () => {
    expect(
      terminalViewUtil.selectionPositionFromPoint({
        charWidthPx: 10,
        lineHeight: 18,
        pointX: 0,
        pointY: 0,
        scrollbackCount: 2,
        snapshot: buildScrollbackSnapshot(),
      })
    ).toEqual(position(2, 0));
  });

  it('honors an absolute firstLine offset', () => {
    const snapshot = { ...buildSnapshot({ x: 0, y: 0 }), firstLine: 40 };
    expect(
      terminalViewUtil.selectionPositionFromPoint({
        charWidthPx: 10,
        lineHeight: 18,
        pointX: 0,
        pointY: 0,
        scrollbackCount: 0,
        snapshot,
      })
    ).toEqual(position(40, 0));
  });

  it('clamps points beyond the rendered rows onto the last row', () => {
    expect(
      terminalViewUtil.selectionPositionFromPoint({
        charWidthPx: 10,
        lineHeight: 18,
        pointX: 999,
        pointY: 5000,
        scrollbackCount: 0,
        snapshot: buildSnapshot({ x: 0, y: 0 }),
      })
    ).toEqual(position(1, 99));
  });

  it('never divides by a non-positive cell size', () => {
    expect(
      terminalViewUtil.selectionPositionFromPoint({
        charWidthPx: 0,
        lineHeight: 0,
        pointX: 100,
        pointY: 100,
        scrollbackCount: 0,
        snapshot: buildSnapshot({ x: 0, y: 0 }),
      })
    ).toEqual(position(0, 0));
  });
});

describe('splitRowForCursor', () => {
  it('inverts the cell at the cursor column inside the row content', () => {
    const segments = terminalViewUtil.splitRowForCursor({
      cursorColumn: 1,
      row: { segments: [segment({ text: 'abc' })] },
    });
    expect(segments).toEqual([
      segment({ text: 'a' }),
      segment({ inverse: true, text: 'b' }),
      segment({ text: 'c' }),
    ]);
  });

  it('pads trailing blanks so the cursor block lands on its column past the content', () => {
    const segments = terminalViewUtil.splitRowForCursor({
      cursorColumn: 5,
      row: { segments: [segment({ text: 'ab' })] },
    });
    expect(segments).toEqual([
      segment({ text: 'ab' }),
      segment({ text: '   ' }),
      segment({ inverse: true, text: ' ' }),
    ]);
  });

  it('appends the cursor cell directly when it sits at the end of the content', () => {
    const segments = terminalViewUtil.splitRowForCursor({
      cursorColumn: 2,
      row: { segments: [segment({ text: 'ab' })] },
    });
    expect(segments).toEqual([segment({ text: 'ab' }), segment({ inverse: true, text: ' ' })]);
  });
});

describe('splitRowForSelection', () => {
  const rowSelection = (startColumn: number, endColumn: number) => {
    return {
      activeMarker: 'from' as const,
      endColumn,
      fromMarkerColumn: startColumn,
      startColumn,
      toMarkerColumn: endColumn,
    };
  };

  it('splits segments into colored pieces at the selection bounds', () => {
    const pieces = terminalViewUtil.splitRowForSelection({
      selectionColors: constant.terminal.selection,
      segments: [segment({ text: 'hello ' }), segment({ text: 'red' })],
      selection: rowSelection(2, 6),
    });
    expect(pieces.map((piece) => {
      return { backgroundColor: piece.backgroundColor, text: piece.segment.text };
    })).toEqual([
      { backgroundColor: null, text: 'he' },
      { backgroundColor: constant.terminal.selection.fromActiveBg, text: 'l' },
      { backgroundColor: constant.terminal.selection.bg, text: 'lo ' },
      { backgroundColor: constant.terminal.selection.toBg, text: 'r' },
      { backgroundColor: null, text: 'ed' },
    ]);
  });

  it('paints the marker cells on a full-row selection', () => {
    const pieces = terminalViewUtil.splitRowForSelection({
      selectionColors: constant.terminal.selection,
      segments: [segment({ text: 'abc' })],
      selection: rowSelection(0, 2),
    });
    expect(pieces.map((piece) => {
      return { backgroundColor: piece.backgroundColor, text: piece.segment.text };
    })).toEqual([
      { backgroundColor: constant.terminal.selection.fromActiveBg, text: 'a' },
      { backgroundColor: constant.terminal.selection.bg, text: 'b' },
      { backgroundColor: constant.terminal.selection.toBg, text: 'c' },
    ]);
  });

  it('pads blanks up to a marker that sits past the row text', () => {
    const pieces = terminalViewUtil.splitRowForSelection({
      selectionColors: constant.terminal.selection,
      segments: [segment({ text: 'plain u' })],
      selection: { ...rowSelection(6, 12), activeMarker: 'to' },
    });
    expect(pieces.map((piece) => {
      return { backgroundColor: piece.backgroundColor, text: piece.segment.text };
    })).toEqual([
      { backgroundColor: null, text: 'plain ' },
      { backgroundColor: constant.terminal.selection.fromBg, text: 'u' },
      { backgroundColor: constant.terminal.selection.bg, text: '     ' },
      { backgroundColor: constant.terminal.selection.toActiveBg, text: ' ' },
    ]);
  });

  it('pads an empty row up to the marker on it', () => {
    const pieces = terminalViewUtil.splitRowForSelection({
      selectionColors: constant.terminal.selection,
      segments: [],
      selection: { activeMarker: 'from', endColumn: 3, fromMarkerColumn: null, startColumn: 0, toMarkerColumn: 3 },
    });
    expect(pieces.map((piece) => {
      return { backgroundColor: piece.backgroundColor, text: piece.segment.text };
    })).toEqual([
      { backgroundColor: constant.terminal.selection.bg, text: '   ' },
      { backgroundColor: constant.terminal.selection.toBg, text: ' ' },
    ]);
  });
});

describe('edgeDirectionOf', () => {
  const edgeDirectionOf = (params: { pointYpx: number; viewportHeightPx?: number }) => {
    return terminalViewUtil.edgeDirectionOf({
      lineHeight: FONT.lineHeight,
      pointYpx: params.pointYpx,
      viewportHeightPx: params.viewportHeightPx ?? 10 * FONT.lineHeight,
    });
  };

  it('points up while the finger rides the top edge', () => {
    expect(edgeDirectionOf({ pointYpx: 0 })).toBe(-1);
    expect(edgeDirectionOf({ pointYpx: FONT.lineHeight + 1 })).toBe(-1);
    expect(edgeDirectionOf({ pointYpx: 2 * FONT.lineHeight })).toBe(0);
  });

  it('points down while the finger rides the bottom edge', () => {
    expect(edgeDirectionOf({ pointYpx: 10 * FONT.lineHeight - 1 })).toBe(1);
    expect(edgeDirectionOf({ pointYpx: 8 * FONT.lineHeight })).toBe(1);
    expect(edgeDirectionOf({ pointYpx: 7 * FONT.lineHeight })).toBe(0);
  });

  it('returns no direction without usable metrics', () => {
    expect(
      terminalViewUtil.edgeDirectionOf({ lineHeight: 0, pointYpx: 0, viewportHeightPx: 180 })
    ).toBe(0);
    expect(
      terminalViewUtil.edgeDirectionOf({ lineHeight: 18, pointYpx: 0, viewportHeightPx: 0 })
    ).toBe(0);
  });
});

describe('TerminalView row chunks', () => {
  // Deliberately not a multiple of the chunk size, so chunk edges fall inside
  // the rows: lines 1050 and 1100 open new chunks.
  const FIRST_LINE = 1030;

  const buildChunkedRows = (rowCount: number): TerminalSnapshot['rows'] => {
    return Array.from({ length: rowCount }, (_unused, index) => {
      return { segments: [segment({ text: `row-${FIRST_LINE + index}` })] };
    });
  };

  const buildChunkedSnapshot = (params: {
    cursorLine: number;
    cursorX?: number;
    rows: TerminalSnapshot['rows'];
  }): TerminalSnapshot => {
    const { cursorLine, cursorX = 0, rows } = params;
    return {
      columnCount: 80,
      cursor: { x: cursorX, y: cursorLine - FIRST_LINE },
      firstLine: FIRST_LINE,
      isAlternateBuffer: false,
      rows,
      viewportRowCount: 10,
    };
  };

  // A chunk maps over its rows exactly once per render and its comparator does
  // not, so a spy on that map tells which chunks rendered.
  const spyOnChunkRenders = () => {
    const chunkRowsByLine = terminalViewUtil.chunkRowsByLine;
    const renderedFirstLines: number[] = [];
    const spy = jest.spyOn(terminalViewUtil, 'chunkRowsByLine').mockImplementation((params) => {
      return chunkRowsByLine(params).map((chunk) => {
        const rows = [...chunk.rows];
        const map = rows.map.bind(rows);
        rows.map = <T,>(callback: Parameters<typeof map<T>>[0]) => {
          renderedFirstLines.push(chunk.firstLine);
          return map(callback);
        };
        return { ...chunk, rows };
      });
    });
    return {
      restore: () => {
        spy.mockRestore();
      },
      take: (): number[] => {
        return renderedFirstLines.splice(0);
      },
    };
  };

  it('renders every row once and in order across chunk boundaries', async () => {
    const rows = buildChunkedRows(90);
    await render(
      <TerminalView
        isCursorVisible={false}
        snapshot={buildChunkedSnapshot({ cursorLine: 1119, rows })}
        {...FONT}
      />
    );
    const renderedTexts = screen.getAllByText(/^row-/).map((node) => {
      return node.props.children;
    });
    expect(renderedTexts).toEqual(
      rows.map((row) => {
        return row.segments[0]?.text;
      })
    );
  });

  it('draws the cursor on the first row of a later chunk', async () => {
    await render(
      <TerminalView
        isCursorVisible
        snapshot={buildChunkedSnapshot({ cursorLine: 1050, rows: buildChunkedRows(90) })}
        {...FONT}
      />
    );
    expect(screen.getByText('r').props.style.backgroundColor).toBe(constant.terminal.fg);
    expect(screen.getByText('ow-1050')).toBeTruthy();
    expect(screen.getByText('row-1049')).toBeTruthy();
  });

  it('splices the composing word into the last row of a chunk while the caret is hidden', async () => {
    await render(
      <TerminalView
        composedText="zz"
        isCursorVisible={false}
        snapshot={buildChunkedSnapshot({ cursorLine: 1049, cursorX: 4, rows: buildChunkedRows(90) })}
        {...FONT}
      />
    );
    expect(screen.getByText('zz')).toBeTruthy();
    expect(screen.getByText('1049')).toBeTruthy();
    expect(screen.getByText('row-1050')).toBeTruthy();
  });

  it('highlights a selection that spans two chunks', async () => {
    await render(
      <TerminalView
        isCursorVisible={false}
        selection={selectionState(position(1048, 4), position(1051, 1))}
        snapshot={buildChunkedSnapshot({ cursorLine: 1119, rows: buildChunkedRows(90) })}
        {...FONT}
      />
    );
    expect(screen.getByText('row-1047').props.style.backgroundColor).toBe(constant.terminal.bg);
    expect(screen.getByText('048').props.style.backgroundColor).toBe(constant.terminal.selection.bg);
    expect(screen.getByText('row-1049').props.style.backgroundColor).toBe(constant.terminal.selection.bg);
    expect(screen.getByText('row-1050').props.style.backgroundColor).toBe(constant.terminal.selection.bg);
    expect(screen.getByText('w-1051').props.style.backgroundColor).toBe(constant.terminal.bg);
    expect(screen.getByText('row-1052').props.style.backgroundColor).toBe(constant.terminal.bg);
  });

  it('renders only the chunk holding the rebuilt viewport and the cursor', async () => {
    const rows = buildChunkedRows(90);
    const renders = spyOnChunkRenders();
    const view = await render(
      <TerminalView
        isCursorVisible
        snapshot={buildChunkedSnapshot({ cursorLine: 1119, rows })}
        {...FONT}
      />
    );
    expect(renders.take()).toEqual([1030, 1050, 1100]);

    const rebuiltRows = [...rows.slice(0, -10), ...buildChunkedRows(90).slice(-10)];
    await view.rerender(
      <TerminalView
        isCursorVisible
        snapshot={buildChunkedSnapshot({ cursorLine: 1119, rows: rebuiltRows })}
        {...FONT}
      />
    );
    expect(renders.take()).toEqual([1100]);

    await view.rerender(
      <TerminalView
        isCursorVisible={false}
        snapshot={buildChunkedSnapshot({ cursorLine: 1119, rows: rebuiltRows })}
        {...FONT}
      />
    );
    expect(renders.take()).toEqual([1100]);
    renders.restore();
  });

  it('renders only the chunks a selection touches or leaves', async () => {
    const snapshot = buildChunkedSnapshot({ cursorLine: 1119, rows: buildChunkedRows(90) });
    const renders = spyOnChunkRenders();
    const view = await render(
      <TerminalView isCursorVisible={false} snapshot={snapshot} {...FONT} />
    );
    renders.take();

    await view.rerender(
      <TerminalView
        isCursorVisible={false}
        selection={selectionState(position(1048, 0), position(1051, 1))}
        snapshot={snapshot}
        {...FONT}
      />
    );
    expect(renders.take()).toEqual([1030, 1050]);

    await view.rerender(
      <TerminalView
        isCursorVisible={false}
        selection={selectionState(position(1048, 0), position(1049, 1))}
        snapshot={snapshot}
        {...FONT}
      />
    );
    expect(renders.take()).toEqual([1030, 1050]);
    expect(screen.getByText('row-1051').props.style.backgroundColor).toBe(constant.terminal.bg);
    renders.restore();
  });

  it('renders only the first chunk when rows are trimmed from the top', async () => {
    const rows = buildChunkedRows(90);
    const renders = spyOnChunkRenders();
    const view = await render(
      <TerminalView
        isCursorVisible
        snapshot={buildChunkedSnapshot({ cursorLine: 1119, rows })}
        {...FONT}
      />
    );
    renders.take();

    await view.rerender(
      <TerminalView
        isCursorVisible
        snapshot={{
          ...buildChunkedSnapshot({ cursorLine: 1119, rows }),
          cursor: { x: 0, y: 86 },
          firstLine: FIRST_LINE + 3,
          rows: rows.slice(3),
        }}
        {...FONT}
      />
    );
    expect(renders.take()).toEqual([1033]);
    expect(screen.queryByText('row-1032')).toBeNull();
    expect(screen.getByText('row-1033')).toBeTruthy();
    expect(screen.getByText('ow-1119')).toBeTruthy();
    renders.restore();
  });
});
