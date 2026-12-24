import { createTerminalEmulator } from '@/services/terminal/terminal-emulator';
import type { TerminalEmulator } from '@/services/terminal/terminal-emulator';

const writeAndProcess = async (emulator: TerminalEmulator, data: string): Promise<void> => {
  await new Promise<void>((resolve) => {
    emulator.write(data, () => {
      resolve();
    });
  });
};

describe('createTerminalEmulator', () => {
  it('starts at the requested dimensions', () => {
    const emulator = createTerminalEmulator({ cols: 100, rows: 30 });
    expect(emulator.cols).toBe(100);
    expect(emulator.rows).toBe(30);
    expect(emulator.snapshotRows().rows).toHaveLength(30);
  });

  it('parses written output into the serialized buffer', async () => {
    const emulator = createTerminalEmulator({ cols: 80, rows: 24 });
    await writeAndProcess(emulator, 'hi');
    const snapshot = emulator.snapshotRows();
    expect(snapshot.rows[0]?.segments[0]?.text).toBe('hi');
    expect(snapshot.cursor).toEqual({ x: 2, y: 0 });
  });

  it('resizes the viewport and reports the new dimensions', async () => {
    const emulator = createTerminalEmulator({ cols: 80, rows: 24 });
    await writeAndProcess(emulator, 'wide');
    emulator.resize(120, 40);
    expect(emulator.cols).toBe(120);
    expect(emulator.rows).toBe(40);
    const snapshot = emulator.snapshotRows();
    expect(snapshot.rows).toHaveLength(40);
    expect(snapshot.rows[0]?.segments[0]?.text).toBe('wide');
  });

  it.each([
    ['erased scrollback', '\x1b[3J'],
    ['a full reset', '\x1bc'],
  ])('drops cached history after %s that outgrew it before the next snapshot', async (_name, erase) => {
    const emulator = createTerminalEmulator({ cols: 80, rows: 2 });
    const linesOf = (prefix: string, count: number): string => {
      return Array.from({ length: count }, (_value, index) => {
        return `${prefix}${String(index)}`;
      }).join('\r\n');
    };
    await writeAndProcess(emulator, linesOf('old', 10));
    emulator.snapshotRows();

    await writeAndProcess(emulator, `${erase}\x1b[2J\x1b[H${linesOf('new', 30)}`);

    const texts = emulator.snapshotRows().rows.map((row) => {
      return row.segments[0]?.text;
    });
    expect(texts).not.toContain('old0');
    expect(texts).toContain('new0');
    expect(texts).toHaveLength(30);
  });

  it('resets the buffer content', async () => {
    const emulator = createTerminalEmulator({ cols: 80, rows: 24 });
    await writeAndProcess(emulator, 'goodbye');
    emulator.reset();
    const snapshot = emulator.snapshotRows();
    expect(snapshot.rows[0]?.segments).toEqual([]);
    expect(snapshot.cursor).toEqual({ x: 0, y: 0 });
  });

  it('reports the alternate buffer while a full-screen program owns it', async () => {
    const emulator = createTerminalEmulator({ cols: 80, rows: 24 });
    await writeAndProcess(emulator, '\x1b[?1049h');
    expect(emulator.isAlternateBuffer).toBe(true);
    await writeAndProcess(emulator, '\x1b[?1049l');
    expect(emulator.isAlternateBuffer).toBe(false);
  });

  it('reports no mouse tracking until the host asks for it', () => {
    const emulator = createTerminalEmulator({ cols: 80, rows: 24 });
    expect(emulator.isMouseTrackingEnabled).toBe(false);
    expect(emulator.mouseTracking).toBeNull();
  });

  it('reports SGR tracking while the host asked for it, and none after it stopped', async () => {
    const emulator = createTerminalEmulator({ cols: 80, rows: 24 });
    await writeAndProcess(emulator, '\x1b[?1002h\x1b[?1006h');
    expect(emulator.isMouseTrackingEnabled).toBe(true);
    expect(emulator.mouseTracking).toEqual({ encoding: 'sgr', isReleaseReported: true });
    await writeAndProcess(emulator, '\x1b[?1002l\x1b[?1006l');
    expect(emulator.isMouseTrackingEnabled).toBe(false);
    expect(emulator.mouseTracking).toBeNull();
  });

  it('keeps the single-byte encoding for a host that tracks the mouse without SGR', async () => {
    const emulator = createTerminalEmulator({ cols: 80, rows: 24 });
    await writeAndProcess(emulator, '\x1b[?1000h');
    expect(emulator.mouseTracking).toEqual({ encoding: 'default', isReleaseReported: true });
  });

  it('reports pixels for a host that asked for SGR pixel tracking', async () => {
    const emulator = createTerminalEmulator({ cols: 80, rows: 24 });
    await writeAndProcess(emulator, '\x1b[?1003h\x1b[?1016h');
    expect(emulator.mouseTracking).toEqual({ encoding: 'sgrPixels', isReleaseReported: true });
  });

  it('leaves the release out for X10 tracking', async () => {
    const emulator = createTerminalEmulator({ cols: 80, rows: 24 });
    await writeAndProcess(emulator, '\x1b[?9h');
    expect(emulator.mouseTracking).toEqual({ encoding: 'default', isReleaseReported: false });
  });

  it('keeps scrollback beyond the viewport', async () => {
    const emulator = createTerminalEmulator({ cols: 80, rows: 2 });
    await writeAndProcess(emulator, 'one\r\ntwo\r\nthree');
    const snapshot = emulator.snapshotRows();
    expect(snapshot.rows).toHaveLength(3);
    expect(snapshot.rows[0]?.segments[0]?.text).toBe('one');
    expect(snapshot.rows[2]?.segments[0]?.text).toBe('three');
  });

  it('retains a bounded history while streaming past the scrollback cap', async () => {
    const emulator = createTerminalEmulator({ cols: 80, rows: 30 });
    const chunkCount = 40;
    await Array.from({ length: chunkCount }).reduce(async (previous, _element, chunk) => {
      await previous;
      const lines = Array.from({ length: 50 }, (_value, index) => {
        return `chunk-${chunk}-line-${index}`;
      });
      await writeAndProcess(emulator, `${lines.join('\r\n')}\r\n`);
      emulator.snapshotRows();
    }, Promise.resolve());
    const snapshot = emulator.snapshotRows();
    expect(snapshot.rows).toHaveLength(1030);
    expect(snapshot.rows[0]?.segments[0]?.text).toBe('chunk-19-line-21');
    expect(snapshot.rows[1029]?.segments[0]?.text).toBeUndefined();
    expect(snapshot.firstLine).toBeGreaterThan(0);
  });
});
