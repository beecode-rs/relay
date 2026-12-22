import { terminalViewUtil } from '@/features/terminal/terminal-view-util';
import type { StyledRow } from '@/services/terminal/terminal-serializer';

const buildRows = (rowCount: number): StyledRow[] => {
  return Array.from({ length: rowCount }, () => {
    return { segments: [] };
  });
};

const summaryOf = (params: { firstLine: number; rows: StyledRow[] }) => {
  return terminalViewUtil.chunkRowsByLine(params).map((chunk) => {
    return { chunkIndex: chunk.chunkIndex, firstLine: chunk.firstLine, rowCount: chunk.rows.length };
  });
};

describe('chunkRowsByLine', () => {
  it('returns no chunks for no rows', () => {
    expect(terminalViewUtil.chunkRowsByLine({ firstLine: 1030, rows: [] })).toEqual([]);
  });

  it('cuts on absolute lines when the first line is inside a chunk', () => {
    expect(summaryOf({ firstLine: 1030, rows: buildRows(90) })).toEqual([
      { chunkIndex: 20, firstLine: 1030, rowCount: 20 },
      { chunkIndex: 21, firstLine: 1050, rowCount: 50 },
      { chunkIndex: 22, firstLine: 1100, rowCount: 20 },
    ]);
  });

  it('keeps the chunk of a line when rows are trimmed from the top', () => {
    expect(summaryOf({ firstLine: 1049, rows: buildRows(2) })).toEqual([
      { chunkIndex: 20, firstLine: 1049, rowCount: 1 },
      { chunkIndex: 21, firstLine: 1050, rowCount: 1 },
    ]);
  });

  it('keeps the row references in order', () => {
    const rows = buildRows(60);
    const chunkedRows = terminalViewUtil.chunkRowsByLine({ firstLine: 7, rows }).flatMap((chunk) => {
      return chunk.rows;
    });
    expect(chunkedRows).toHaveLength(rows.length);
    chunkedRows.forEach((row, index) => {
      expect(row).toBe(rows[index]);
    });
  });
});

describe('isChunkOverlappingLines', () => {
  const chunk = { chunkIndex: 21, firstLine: 1050, rows: buildRows(50) };

  it.each([
    { expected: false, fromLine: 1000, toLine: 1049 },
    { expected: true, fromLine: 1000, toLine: 1050 },
    { expected: true, fromLine: 1099, toLine: 1200 },
    { expected: false, fromLine: 1100, toLine: 1200 },
    { expected: true, fromLine: 1000, toLine: 1200 },
  ])('answers $expected for lines $fromLine to $toLine', ({ expected, fromLine, toLine }) => {
    expect(terminalViewUtil.isChunkOverlappingLines({ chunk, fromLine, toLine })).toBe(expected);
  });
});
