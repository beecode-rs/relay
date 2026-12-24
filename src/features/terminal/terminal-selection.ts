import type { StyledRow, TerminalSnapshot } from '@/services/terminal/terminal-serializer';
import type { TerminalGrapheme } from '@/services/terminal/terminal-unicode-provider';
import { terminalUnicodeWidthUtil } from '@/services/terminal/terminal-unicode-provider';

export type TerminalSelectionMarkerName = 'from' | 'to';

export type TerminalSelectionPosition = {
  col: number;
  line: number;
};

export type TerminalSelectionState = {
  activeMarker: TerminalSelectionMarkerName;
  from: TerminalSelectionPosition;
  to: TerminalSelectionPosition;
};

export type TerminalSelectionRange = {
  end: TerminalSelectionPosition;
  start: TerminalSelectionPosition;
};

export type TerminalRowSelection = {
  activeMarker: TerminalSelectionMarkerName;
  endColumn: number;
  fromMarkerColumn: number | null;
  startColumn: number;
  toMarkerColumn: number | null;
};

export const rowTextOf = (row: StyledRow): string => {
  return row.segments.reduce((text, segment) => {
    return text + segment.text;
  }, '');
};

/** Grid columns a row occupies under the unicode provider's widths. */
export const rowWidthOf = (row: StyledRow): number => {
  return terminalUnicodeWidthUtil.widthOf(rowTextOf(row));
};

export const comparePositions = (
  a: TerminalSelectionPosition,
  b: TerminalSelectionPosition
): number => {
  if (a.line !== b.line) {
    return a.line - b.line;
  }
  return a.col - b.col;
};

export const orderedRangeOf = (state: TerminalSelectionState): TerminalSelectionRange => {
  if (comparePositions(state.from, state.to) <= 0) {
    return { end: state.to, start: state.from };
  }
  return { end: state.from, start: state.to };
};

const isWordChar = (char: string): boolean => {
  return /\S/.test(char);
};

const wordStartCol = (text: string, col: number): number => {
  if (col > 0 && isWordChar(text[col - 1] as string)) {
    return wordStartCol(text, col - 1);
  }

  return col;
};

const wordEndCol = (text: string, col: number): number => {
  if (col < text.length - 1 && isWordChar(text[col + 1] as string)) {
    return wordEndCol(text, col + 1);
  }

  return col;
};

export const lastWordRange = (snapshot: TerminalSnapshot): TerminalSelectionRange | null => {
  const lastMatch = snapshot.rows.reduce<{ endCol: number; index: number; startCol: number } | null>(
    (found, row, index) => {
      const text = rowTextOf(row as StyledRow);
      const match = text.match(/\S+$/);
      if (match !== null && match.index !== undefined) {
        return {
          endCol: terminalUnicodeWidthUtil.columnOfTextIndex(text, match.index + match[0].length - 1),
          index,
          startCol: terminalUnicodeWidthUtil.columnOfTextIndex(text, match.index),
        };
      }

      return found;
    },
    null
  );
  if (lastMatch === null) {
    return null;
  }
  const line = snapshot.firstLine + lastMatch.index;

  return { end: { col: lastMatch.endCol, line }, start: { col: lastMatch.startCol, line } };
};

export const wordRangeAt = (
  snapshot: TerminalSnapshot,
  position: TerminalSelectionPosition
): TerminalSelectionRange => {
  if (snapshot.rows.length === 0) {
    return { end: { col: 0, line: snapshot.firstLine }, start: { col: 0, line: snapshot.firstLine } };
  }
  const lastRowIndex = snapshot.rows.length - 1;
  const rowIndex = Math.min(Math.max(position.line - snapshot.firstLine, 0), lastRowIndex);
  const line = snapshot.firstLine + rowIndex;
  const row = snapshot.rows[rowIndex] as StyledRow;
  const text = rowTextOf(row);
  const rowWidth = rowWidthOf(row);
  if (rowWidth === 0) {
    return { end: { col: 0, line }, start: { col: 0, line } };
  }
  const col = Math.min(Math.max(position.col, 0), rowWidth - 1);
  // Columns are grid cells; word walking happens over the text, so map in
  // and back out through the provider's grapheme widths.
  const textIndex = terminalUnicodeWidthUtil.textIndexOfColumn(text, col);
  if (textIndex >= text.length || !isWordChar(text.charAt(textIndex))) {
    return { end: { col, line }, start: { col, line } };
  }

  return {
    end: {
      col: terminalUnicodeWidthUtil.columnOfTextIndex(text, wordEndCol(text, textIndex)),
      line,
    },
    start: {
      col: terminalUnicodeWidthUtil.columnOfTextIndex(text, wordStartCol(text, textIndex)),
      line,
    },
  };
};

const flipMarker = (marker: TerminalSelectionMarkerName): TerminalSelectionMarkerName => {
  if (marker === 'from') {
    return 'to';
  }
  return 'from';
};

export const moveActiveMarker = (
  state: TerminalSelectionState,
  position: TerminalSelectionPosition
): TerminalSelectionState => {
  const moved = { ...state };
  if (state.activeMarker === 'from') {
    moved.from = position;
  } else {
    moved.to = position;
  }
  if (comparePositions(moved.from, moved.to) <= 0) {
    return moved;
  }
  return {
    activeMarker: flipMarker(state.activeMarker),
    from: moved.to,
    to: moved.from,
  };
};

// A marker roams the full grid width, on through the empty cells past a
// short line's text, so moving it up or down over shorter lines never loses
// its column. Only the copy stops at the text (see extractSelectedText).
const lastColumnOf = (snapshot: TerminalSnapshot): number => {
  return Math.max(0, snapshot.columnCount - 1);
};

const clampPosition = (
  position: TerminalSelectionPosition,
  snapshot: TerminalSnapshot
): TerminalSelectionPosition => {
  const firstLine = snapshot.firstLine;
  const lastLine = snapshot.firstLine + snapshot.rows.length - 1;
  const line = Math.min(Math.max(position.line, firstLine), Math.max(firstLine, lastLine));
  const col = Math.min(Math.max(position.col, 0), lastColumnOf(snapshot));
  if (line === position.line && col === position.col) {
    return position;
  }
  return { col, line };
};

export const clampSelection = (
  state: TerminalSelectionState,
  snapshot: TerminalSnapshot
): TerminalSelectionState => {
  const from = clampPosition(state.from, snapshot);
  const to = clampPosition(state.to, snapshot);
  if (from === state.from && to === state.to) {
    return state;
  }
  return { ...state, from, to };
};

// A frozen, scrollable copy of content the live snapshot cannot hold (a tmux
// pane with its history). Live screen row r is document line
// `screenTopLine + r`; live column c is document column `c - colOffset`.
export type TerminalSelectionDocument = {
  colOffset: number;
  screenTopLine: number;
  snapshot: TerminalSnapshot;
};

// The first line the live screen shows: remote surfaces render only the
// viewport tail of the snapshot.
const screenTopLineOf = (snapshot: TerminalSnapshot): number => {
  return snapshot.firstLine + Math.max(0, snapshot.rows.length - snapshot.viewportRowCount);
};

/** Re-anchors a selection made over the live screen onto a document. */
export const selectionInDocument = (
  state: TerminalSelectionState,
  params: { document: TerminalSelectionDocument; liveSnapshot: TerminalSnapshot }
): TerminalSelectionState => {
  const { document, liveSnapshot } = params;
  const lineShift = document.screenTopLine - screenTopLineOf(liveSnapshot);
  const toDocumentPosition = (position: TerminalSelectionPosition): TerminalSelectionPosition => {
    return { col: Math.max(0, position.col - document.colOffset), line: position.line + lineShift };
  };
  return clampSelection(
    { ...state, from: toDocumentPosition(state.from), to: toDocumentPosition(state.to) },
    document.snapshot
  );
};

export const extractSelectedText = (
  snapshot: TerminalSnapshot,
  state: TerminalSelectionState
): string => {
  const range = orderedRangeOf(state);
  const lineCount = range.end.line - range.start.line + 1;
  const lines = Array.from({ length: lineCount }, (_unused, index) => {
    const line = range.start.line + index;
    const row = snapshot.rows[line - snapshot.firstLine];
    if (row === undefined) {
      return '';
    }
    const text = rowTextOf(row);
    const isFirstLine = index === 0;
    const isLastLine = index === lineCount - 1;
    if (!isFirstLine && !isLastLine) {
      return text;
    }
    // Selection columns are grid cells; convert them to text indexes over
    // whole graphemes so wide clusters are never cut in half. A column past
    // the text finds no grapheme: the row then copies nothing from a start
    // there and everything up to an end there, so the empty space a marker
    // was dragged through stays out of the copy.
    const graphemes = terminalUnicodeWidthUtil.toGraphemes(text);
    const graphemeAtColumn = (column: number): TerminalGrapheme | undefined => {
      return graphemes.find((grapheme) => {
        return column < grapheme.column + grapheme.width;
      });
    };
    const sliceStart = isFirstLine ? (graphemeAtColumn(range.start.col)?.start ?? text.length) : 0;
    const sliceEnd = isLastLine
      ? (graphemeAtColumn(range.end.col)?.end ?? text.length)
      : text.length;
    return text.slice(sliceStart, sliceEnd);
  });
  return lines.join('\n');
};

// One row's share of a selection, for the view to color. Marker columns are
// kept as they are, also past the row's text: the view pads the row with
// blanks up to them so a marker shows where it sits, in empty space too.
export const rowSelectionOf = (
  state: TerminalSelectionState,
  line: number,
  params: { columnCount: number; rowLength: number }
): TerminalRowSelection | null => {
  const { columnCount, rowLength } = params;
  const range = orderedRangeOf(state);
  if (line < range.start.line || line > range.end.line) {
    return null;
  }
  // A row without text has nothing to highlight, unless a marker sits on it.
  const isMarkerRow = line === range.start.line || line === range.end.line;
  if (rowLength <= 0 && !isMarkerRow) {
    return null;
  }
  const lastColumn = Math.max(0, columnCount - 1);
  const clampColumn = (col: number): number => {
    return Math.min(Math.max(col, 0), lastColumn);
  };
  return {
    activeMarker: state.activeMarker,
    endColumn: line === range.end.line ? clampColumn(range.end.col) : rowLength - 1,
    fromMarkerColumn: state.from.line === line ? clampColumn(state.from.col) : null,
    startColumn: line === range.start.line ? clampColumn(range.start.col) : 0,
    toMarkerColumn: state.to.line === line ? clampColumn(state.to.col) : null,
  };
};
