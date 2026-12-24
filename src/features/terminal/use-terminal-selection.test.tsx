import { act, renderHook } from '@testing-library/react-native';

import type { TerminalSelectionDocument } from '@/features/terminal/terminal-selection';
import { useTerminalSelection } from '@/features/terminal/use-terminal-selection';
import type { StyledRow, TerminalSnapshot } from '@/services/terminal/terminal-serializer';

const rowOf = (...texts: string[]): StyledRow => {
  return {
    segments: texts.map((text) => {
      return { bold: false, inverse: false, italic: false, text, underline: false };
    }),
  };
};

const snapshotOf = (
  rows: StyledRow[],
  options: { firstLine?: number; isAlternateBuffer?: boolean } = {}
): TerminalSnapshot => {
  return {
    columnCount: 80,
    cursor: { x: 0, y: 0 },
    firstLine: options.firstLine ?? 0,
    isAlternateBuffer: options.isAlternateBuffer ?? false,
    rows,
    viewportRowCount: rows.length,
  };
};

type HookResult = ReturnType<typeof useTerminalSelection>;

const renderSelectionHook = async (
  snapshot: TerminalSnapshot = snapshotOf([rowOf('hello world')])
): Promise<{ current: () => HookResult; onCopyText: jest.Mock; rerender(next: TerminalSnapshot): void }> => {
  const onCopyText = jest.fn();
  const hook = await renderHook(
    (next: TerminalSnapshot) => {
      return useTerminalSelection({ onCopyText, snapshot: next });
    },
    { initialProps: snapshot }
  );
  return {
    current: () => {
      return hook.result.current;
    },
    onCopyText,
    rerender(next: TerminalSnapshot) {
      hook.rerender(next);
    },
  };
};

describe('useTerminalSelection', () => {
  it('starts with the last word selected and from active', async () => {
    const { current } = await renderSelectionHook();
    await act(async () => {
      current().startFromLastWord();
    });
    expect(current().selection).toEqual({
      activeMarker: 'from',
      from: { col: 6, line: 0 },
      to: { col: 10, line: 0 },
    });
    expect(current().isAcceptable).toBe(true);
  });

  it('collapses onto the last line when the buffer has no words', async () => {
    const { current } = await renderSelectionHook(snapshotOf([rowOf(' '), rowOf('')]));
    await act(async () => {
      current().startFromLastWord();
    });
    expect(current().selection).toEqual({
      activeMarker: 'from',
      from: { col: 0, line: 1 },
      to: { col: 0, line: 1 },
    });
    expect(current().isAcceptable).toBe(false);
  });

  it('starts at a long-pressed word with to active', async () => {
    const { current } = await renderSelectionHook();
    await act(async () => {
      current().startAtPosition({ col: 1, line: 0 });
    });
    expect(current().selection).toEqual({
      activeMarker: 'to',
      from: { col: 0, line: 0 },
      to: { col: 4, line: 0 },
    });
  });

  it('switches the active marker from the toolbar', async () => {
    const { current } = await renderSelectionHook();
    await act(async () => {
      current().startFromLastWord();
    });
    await act(async () => {
      current().setActiveMarker('to');
    });
    expect(current().selection?.activeMarker).toBe('to');
  });

  it('toggles the active marker back and forth on double taps', async () => {
    const { current } = await renderSelectionHook();
    await act(async () => {
      current().startFromLastWord();
    });
    await act(async () => {
      current().switchActiveMarker();
    });
    expect(current().selection?.activeMarker).toBe('to');
    await act(async () => {
      current().switchActiveMarker();
    });
    expect(current().selection?.activeMarker).toBe('from');
  });

  it('ignores marker switches while idle', async () => {
    const { current } = await renderSelectionHook();
    await act(async () => {
      current().switchActiveMarker();
    });
    expect(current().selection).toBeNull();
  });

  it('moves the active marker and swaps roles on crossing', async () => {
    const { current } = await renderSelectionHook();
    await act(async () => {
      current().startFromLastWord();
    });
    await act(async () => {
      current().moveActiveMarkerTo({ col: 12, line: 0 });
    });
    // Column 12 lies past the row's text: the marker stays there rather than
    // snapping back onto the last character.
    expect(current().selection).toEqual({
      activeMarker: 'to',
      from: { col: 10, line: 0 },
      to: { col: 12, line: 0 },
    });
  });

  it('keeps the marker column while it moves over a shorter row', async () => {
    const { current } = await renderSelectionHook(
      snapshotOf([rowOf('short'), rowOf('a much longer line of text'), rowOf('short')])
    );
    await act(async () => {
      current().startAtPosition({ col: 0, line: 0 });
    });
    await act(async () => {
      current().moveActiveMarkerTo({ col: 26, line: 1 });
    });
    expect(current().selection?.to).toEqual({ col: 26, line: 1 });
    // The marker the view reports is the base of the next drag, so moving down
    // over the short row must not pull it onto that row's last character.
    await act(async () => {
      current().moveActiveMarkerTo({ col: 26, line: 2 });
    });
    expect(current().selection?.to).toEqual({ col: 26, line: 2 });
    await act(async () => {
      current().moveActiveMarkerTo({ col: 26, line: 1 });
    });
    expect(current().selection?.to).toEqual({ col: 26, line: 1 });
  });

  it('copies the text without the empty space the selection runs through', async () => {
    const { current, onCopyText } = await renderSelectionHook(
      snapshotOf([rowOf('short'), rowOf('a much longer line of text')])
    );
    await act(async () => {
      current().startAtPosition({ col: 2, line: 0 });
    });
    await act(async () => {
      current().switchActiveMarker();
    });
    await act(async () => {
      current().moveActiveMarkerTo({ col: 2, line: 0 });
    });
    await act(async () => {
      current().switchActiveMarker();
    });
    // Column 60 lies far past the 27 cells of the second row.
    await act(async () => {
      current().moveActiveMarkerTo({ col: 60, line: 1 });
    });
    expect(current().selection).toEqual({
      activeMarker: 'to',
      from: { col: 2, line: 0 },
      to: { col: 60, line: 1 },
    });
    expect(current().isAcceptable).toBe(true);
    await act(async () => {
      current().accept();
    });
    expect(onCopyText).toHaveBeenCalledWith('ort\na much longer line of text');
  });

  it('refuses to copy a selection that lies only in empty space', async () => {
    const { current, onCopyText } = await renderSelectionHook(snapshotOf([rowOf('hi')]));
    await act(async () => {
      current().startAtPosition({ col: 0, line: 0 });
    });
    await act(async () => {
      current().moveActiveMarkerTo({ col: 6, line: 0 });
    });
    await act(async () => {
      current().switchActiveMarker();
    });
    await act(async () => {
      current().moveActiveMarkerTo({ col: 7, line: 0 });
    });
    expect(current().selection).toEqual({
      activeMarker: 'to',
      from: { col: 6, line: 0 },
      to: { col: 7, line: 0 },
    });
    expect(current().isAcceptable).toBe(false);
    await act(async () => {
      current().accept();
    });
    expect(onCopyText).not.toHaveBeenCalled();
    expect(current().selection).not.toBeNull();
  });

  it('clamps the markers to a grid that narrows below their column', async () => {
    const rows = [rowOf('abcdef')];
    const { current, onCopyText, rerender } = await renderSelectionHook(snapshotOf(rows));
    await act(async () => {
      current().startAtPosition({ col: 0, line: 0 });
    });
    expect(current().selection?.to).toEqual({ col: 5, line: 0 });
    await act(async () => {
      rerender({ ...snapshotOf(rows), columnCount: 4 });
    });
    expect(current().selection?.to).toEqual({ col: 3, line: 0 });
    await act(async () => {
      current().accept();
    });
    expect(onCopyText).toHaveBeenCalledWith('abcd');
  });

  it('ignores marker moves while idle', async () => {
    const { current } = await renderSelectionHook();
    await act(async () => {
      current().moveActiveMarkerTo({ col: 1, line: 0 });
    });
    expect(current().selection).toBeNull();
  });

  it('cancels an active selection', async () => {
    const { current } = await renderSelectionHook();
    await act(async () => {
      current().startFromLastWord();
    });
    await act(async () => {
      current().cancel();
    });
    expect(current().selection).toBeNull();
  });

  it('accepts by copying the selected text and clearing the selection', async () => {
    const { current, onCopyText } = await renderSelectionHook();
    await act(async () => {
      current().startFromLastWord();
    });
    await act(async () => {
      current().accept();
    });
    expect(onCopyText).toHaveBeenCalledWith('world');
    expect(current().selection).toBeNull();
  });

  it('skips accepting when there is nothing selected', async () => {
    const { current, onCopyText } = await renderSelectionHook();
    await act(async () => {
      current().accept();
    });
    expect(onCopyText).not.toHaveBeenCalled();
  });

  it('skips accepting a whitespace-only selection', async () => {
    const { current, onCopyText } = await renderSelectionHook(snapshotOf([rowOf('   x  ')]));
    await act(async () => {
      current().startAtPosition({ col: 1, line: 0 });
    });
    expect(current().isAcceptable).toBe(false);
    await act(async () => {
      current().accept();
    });
    expect(onCopyText).not.toHaveBeenCalled();
    expect(current().selection).not.toBeNull();
  });

  it('clamps the selection when the snapshot shrinks', async () => {
    const { current, rerender } = await renderSelectionHook(
      snapshotOf([rowOf('first'), rowOf('second'), rowOf('third')])
    );
    await act(async () => {
      current().startAtPosition({ col: 0, line: 2 });
    });
    await act(async () => {
      rerender(snapshotOf([rowOf('only')], { firstLine: 2 }));
    });
    expect(current().selection).toEqual({
      activeMarker: 'to',
      from: { col: 0, line: 2 },
      to: { col: 4, line: 2 },
    });
  });

  it('cancels the selection when the buffer kind flips', async () => {
    const { current, rerender } = await renderSelectionHook();
    await act(async () => {
      current().startFromLastWord();
    });
    await act(async () => {
      rerender(snapshotOf([rowOf('vim')], { isAlternateBuffer: true }));
    });
    expect(current().selection).toBeNull();
  });
});

describe('useTerminalSelection documents', () => {
  const documentRows = Array.from({ length: 40 }, (_unused, index) => {
    return rowOf(`doc-${index} text`);
  });
  const document: TerminalSelectionDocument = {
    colOffset: 0,
    screenTopLine: 30,
    snapshot: snapshotOf(documentRows),
  };

  const deferred = () => {
    const box: { resolve: (value: TerminalSelectionDocument | null) => void } = {
      resolve: () => {
        return;
      },
    };
    const promise = new Promise<TerminalSelectionDocument | null>((resolve) => {
      box.resolve = resolve;
    });
    return { promise, resolve: (value: TerminalSelectionDocument | null) => box.resolve(value) };
  };

  const renderDocumentHook = async (loadDocument: () => Promise<TerminalSelectionDocument | null>) => {
    const onCopyText = jest.fn();
    const liveSnapshot = snapshotOf([rowOf('live-0 text'), rowOf('live-1 text')]);
    const hook = await renderHook(() => {
      return useTerminalSelection({ loadDocument, onCopyText, snapshot: liveSnapshot });
    });
    return {
      current: () => {
        return hook.result.current;
      },
      onCopyText,
    };
  };

  it('starts on the live screen, then moves the selection onto the loaded document', async () => {
    const load = deferred();
    const { current } = await renderDocumentHook(() => {
      return load.promise;
    });
    await act(async () => {
      current().startAtPosition({ col: 1, line: 1 });
    });
    expect(current().document).toBeNull();
    expect(current().selection?.to).toEqual({ col: 5, line: 1 });

    await act(async () => {
      load.resolve(document);
    });
    expect(current().document).toBe(document);
    expect(current().selection).toEqual({
      activeMarker: 'to',
      from: { col: 0, line: 31 },
      to: { col: 5, line: 31 },
    });
  });

  it('moves markers anywhere in the document and copies across many screens', async () => {
    const { current, onCopyText } = await renderDocumentHook(() => {
      return Promise.resolve(document);
    });
    await act(async () => {
      current().startAtPosition({ col: 0, line: 1 });
    });
    await act(async () => {
      current().switchActiveMarker();
    });
    await act(async () => {
      current().moveActiveMarkerTo({ col: 0, line: 2 });
    });
    expect(current().selection?.from).toEqual({ col: 0, line: 2 });

    await act(async () => {
      current().accept();
    });
    const copied = onCopyText.mock.calls[0][0] as string;
    expect(copied.split('\n')).toHaveLength(30);
    expect(copied.startsWith('doc-2 text')).toBe(true);
    expect(copied.endsWith('doc-31')).toBe(true);
    expect(current().document).toBeNull();
  });

  it('drops a document that lands after the selection was cancelled', async () => {
    const load = deferred();
    const { current } = await renderDocumentHook(() => {
      return load.promise;
    });
    await act(async () => {
      current().startFromLastWord();
    });
    await act(async () => {
      current().cancel();
    });
    await act(async () => {
      load.resolve(document);
    });
    expect(current().document).toBeNull();
    expect(current().selection).toBeNull();
  });

  it('keeps selecting on the live screen when no document loads', async () => {
    const { current } = await renderDocumentHook(() => {
      return Promise.resolve(null);
    });
    await act(async () => {
      current().startAtPosition({ col: 1, line: 0 });
    });
    expect(current().document).toBeNull();
    expect(current().selection?.from).toEqual({ col: 0, line: 0 });
  });
});
