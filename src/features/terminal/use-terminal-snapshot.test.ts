import { act, renderHook } from '@testing-library/react-native';

import { constant } from '@/constants/constant';
import { EMPTY_SNAPSHOT, useTerminalSnapshot } from '@/features/terminal/use-terminal-snapshot';
import type { TerminalSnapshot } from '@/services/terminal/terminal-serializer';

const INTERVAL_MS = constant.terminal.refreshIntervalMs;

type HookParams = Parameters<typeof useTerminalSnapshot>[0];

const createFakeSession = () => {
  const listeners = new Set<() => void>();
  const state = { firstLine: 0 };
  const snapshot = jest.fn((): TerminalSnapshot => {
    return { ...EMPTY_SNAPSHOT, firstLine: state.firstLine };
  });

  return {
    emitOutput(firstLine: number): void {
      state.firstLine = firstLine;
      listeners.forEach((listener) => {
        listener();
      });
    },
    get listenerCount() {
      return listeners.size;
    },
    snapshot,
    subscribeOutput(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
};

const renderSnapshotHook = async (initialProps: HookParams) => {
  return renderHook(
    (props: HookParams) => {
      return useTerminalSnapshot(props);
    },
    { initialProps }
  );
};

const elapse = async (ms: number): Promise<void> => {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
};

describe('useTerminalSnapshot', () => {
  beforeEach(() => {
    // React schedules its own work on these; faking them would count it as the
    // hook's timers.
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'queueMicrotask', 'nextTick'] });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('is empty without a session', async () => {
    const hook = await renderSnapshotHook({ session: null, isVisible: true });

    expect(hook.result.current).toBe(EMPTY_SNAPSHOT);
  });

  it('keeps refreshing after the phone clock is set back', async () => {
    const session = createFakeSession();
    const hook = await renderSnapshotHook({ session, isVisible: true });
    session.emitOutput(1);
    await elapse(INTERVAL_MS);

    jest.setSystemTime(Date.now() - 60_000);
    session.emitOutput(2);
    await elapse(INTERVAL_MS);

    expect(hook.result.current.firstLine).toBe(2);
  });

  it('keeps no timer while there is no output', async () => {
    const session = createFakeSession();
    await renderSnapshotHook({ session, isVisible: true });

    expect(jest.getTimerCount()).toBe(0);
  });

  it('turns a burst of output into one snapshot', async () => {
    const session = createFakeSession();
    const hook = await renderSnapshotHook({ session, isVisible: true });
    session.snapshot.mockClear();

    await act(async () => {
      session.emitOutput(1);
      session.emitOutput(2);
      session.emitOutput(3);
    });
    expect(jest.getTimerCount()).toBe(1);
    await elapse(0);

    expect(session.snapshot).toHaveBeenCalledTimes(1);
    expect(hook.result.current.firstLine).toBe(3);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('refreshes at most once per interval', async () => {
    const session = createFakeSession();
    const hook = await renderSnapshotHook({ session, isVisible: true });
    await act(async () => {
      session.emitOutput(1);
    });
    await elapse(0);

    await act(async () => {
      session.emitOutput(2);
    });
    await elapse(INTERVAL_MS - 1);
    expect(hook.result.current.firstLine).toBe(1);
    await elapse(1);

    expect(hook.result.current.firstLine).toBe(2);
  });

  it('neither listens nor serializes while hidden and catches up once when visible', async () => {
    const session = createFakeSession();
    const hook = await renderSnapshotHook({ session, isVisible: true });
    await act(async () => {
      session.emitOutput(1);
    });

    await hook.rerender({ session, isVisible: false });
    session.snapshot.mockClear();

    expect(session.listenerCount).toBe(0);
    expect(jest.getTimerCount()).toBe(0);
    await act(async () => {
      session.emitOutput(5);
    });
    await elapse(INTERVAL_MS);
    expect(session.snapshot).not.toHaveBeenCalled();

    await hook.rerender({ session, isVisible: true });

    expect(session.snapshot).toHaveBeenCalledTimes(1);
    expect(hook.result.current.firstLine).toBe(5);
    expect(session.listenerCount).toBe(1);
  });

  it('shows the new session at once and drops the old one', async () => {
    const first = createFakeSession();
    const second = createFakeSession();
    second.emitOutput(9);
    const hook = await renderSnapshotHook({ session: first, isVisible: true });
    await act(async () => {
      first.emitOutput(1);
    });

    await hook.rerender({ session: second, isVisible: true });

    expect(hook.result.current.firstLine).toBe(9);
    expect(first.listenerCount).toBe(0);
    expect(second.listenerCount).toBe(1);
    expect(jest.getTimerCount()).toBe(0);

    await hook.rerender({ session: null, isVisible: true });

    expect(hook.result.current).toBe(EMPTY_SNAPSHOT);
    expect(second.listenerCount).toBe(0);
  });

  it('cleans up the timer and the subscription on unmount', async () => {
    const session = createFakeSession();
    const hook = await renderSnapshotHook({ session, isVisible: true });
    await act(async () => {
      session.emitOutput(1);
    });

    await hook.unmount();

    expect(session.listenerCount).toBe(0);
    expect(jest.getTimerCount()).toBe(0);
  });
});
