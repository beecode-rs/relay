import { act, renderHook } from '@testing-library/react-native';

import { constant } from '@/constants/constant';
import { useTmuxStatusPolling } from '@/features/terminal/use-tmux-status-polling';
import type { TmuxPollRegistry, TmuxPollSession } from '@/features/terminal/use-tmux-status-polling';
import type { TerminalSessionState } from '@/services/terminal/terminal-session';
import type { TmuxSessionStatus } from '@/services/terminal/tmux-session-status';

const { pollIntervalBackoffMs, pollIntervalClosedMs, pollIntervalMs } = constant.tmux.sessionStatus;

const statusOf = (overrides: Partial<TmuxSessionStatus> = {}): TmuxSessionStatus => {
  return {
    hasBell: false,
    hasForegroundCommand: false,
    isAttachedByApp: true,
    isAttachedElsewhere: false,
    isBellActive: false,
    isFinished: false,
    isIdle: false,
    isOpen: true,
    isRunning: false,
    isWorking: false,
    lastOutputAtMs: 1,
    name: 'work',
    panePids: [1],
    windows: 1,
    ...overrides,
  };
};

const createFakeSession = (initialStatus: TmuxPollSession['status'] = 'connected') => {
  const listeners = new Set<Parameters<TmuxPollSession['subscribe']>[0]>();
  const session = {
    calls: [] as { atMs: number; isDisplayed: boolean }[],
    listeners,
    async pollTmuxSessionStatuses(params: { isDisplayed: boolean }): Promise<TmuxSessionStatus[] | null> {
      session.calls.push({ atMs: Date.now() - START_MS, isDisplayed: params.isDisplayed });

      return session.respond();
    },
    respond: async (): Promise<TmuxSessionStatus[] | null> => {
      return session.statuses;
    },
    setStatus(status: TmuxPollSession['status']) {
      session.status = status;
      listeners.forEach((listener) => {
        listener({ status } as TerminalSessionState);
      });
    },
    status: initialStatus,
    statuses: [statusOf()] as TmuxSessionStatus[] | null,
    subscribe(listener: Parameters<TmuxPollSession['subscribe']>[0]) {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    times() {
      return session.calls.map((call) => {
        return call.atMs;
      });
    },
  };

  return session;
};

type FakeSession = ReturnType<typeof createFakeSession>;

const createFakeRegistry = (sessions: Record<string, FakeSession>) => {
  const listeners = new Set<() => void>();
  const entries = new Map(Object.entries(sessions));
  const notify = () => {
    listeners.forEach((listener) => {
      listener();
    });
  };
  const registry: TmuxPollRegistry = {
    list() {
      return [...entries].map(([profileId, session]) => {
        return { profileId, session };
      });
    },
    subscribe(listener) {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
  };

  return {
    add(profileId: string, session: FakeSession) {
      entries.set(profileId, session);
      notify();
    },
    listeners,
    registry,
    remove(profileId: string) {
      entries.delete(profileId);
      notify();
    },
  };
};

const START_MS = 1_000_000;

const renderPolling = async (
  sessions: Record<string, FakeSession>,
  inputs: { displayedProfileId?: string | null; isAppActive?: boolean; isDrawerOpen?: boolean } = {}
) => {
  const fake = createFakeRegistry(sessions);
  const initialProps = { displayedProfileId: 'a', isAppActive: true, isDrawerOpen: false, ...inputs };
  const hook = await renderHook(
    (props: typeof initialProps) => {
      return useTmuxStatusPolling({ registry: fake.registry, ...props });
    },
    { initialProps }
  );
  let props = initialProps;

  return {
    fake,
    hook,
    async update(next: Partial<typeof initialProps>) {
      props = { ...props, ...next };
      await hook.rerender(props);
    },
  };
};

const advance = async (ms: number) => {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
};

// Four polls: the first one is a change, the next three are not.
const BACKED_OFF_AT_MS = pollIntervalClosedMs * 4;

describe('useTmuxStatusPolling', () => {
  beforeEach(() => {
    // Only timeouts are faked beside the clock, so the timer count is not
    // inflated by React's own immediates and microtasks.
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'], now: START_MS });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('polls first after one closed interval and stores only the dot fields', async () => {
    const session = createFakeSession();
    const { hook } = await renderPolling({ a: session });

    await advance(pollIntervalClosedMs - 1);
    expect(session.calls).toEqual([]);
    await advance(1);

    expect(session.calls).toEqual([{ atMs: pollIntervalClosedMs, isDisplayed: true }]);
    expect(hook.result.current.statusesByProfileId.a.work).toEqual({
      isAttachedByApp: true,
      isAttachedElsewhere: false,
      isBellActive: false,
      isFinished: false,
      isIdle: false,
      isOpen: true,
      isRunning: false,
      isWorking: false,
    });
  });

  it('polls at the open rate while the drawer is open, even over a quiet server', async () => {
    const session = createFakeSession();
    await renderPolling({ a: session }, { isDrawerOpen: true });

    await advance(pollIntervalMs * 6);

    expect(session.times()).toEqual(
      [1, 2, 3, 4, 5, 6].map((pollNumber) => {
        return pollNumber * pollIntervalMs;
      })
    );
  });

  it('backs off after three unchanged polls', async () => {
    const session = createFakeSession();
    await renderPolling({ a: session });

    await advance(BACKED_OFF_AT_MS + pollIntervalBackoffMs);

    expect(session.times()).toEqual([5000, 10000, 15000, 20000, 20000 + pollIntervalBackoffMs]);
  });

  it('does not back off while a session is working', async () => {
    const session = createFakeSession();
    session.statuses = [statusOf({ isWorking: true })];
    await renderPolling({ a: session });

    await advance(pollIntervalClosedMs * 8);

    expect(session.calls).toHaveLength(8);
  });

  it('keeps the same state object when only unshown fields change', async () => {
    const session = createFakeSession();
    const { hook } = await renderPolling({ a: session });
    await advance(pollIntervalClosedMs);
    const first = hook.result.current.statusesByProfileId;

    session.statuses = [
      statusOf({ hasForegroundCommand: true, isIdle: false, lastOutputAtMs: 99, panePids: [2], windows: 4 }),
    ];
    await advance(pollIntervalClosedMs);

    expect(session.calls).toHaveLength(2);
    expect(hook.result.current.statusesByProfileId).toBe(first);
  });

  it('publishes when a process starts in a session', async () => {
    const session = createFakeSession();
    const { hook } = await renderPolling({ a: session });
    await advance(pollIntervalClosedMs);
    const first = hook.result.current.statusesByProfileId;

    // Steady light blue with a running process that printed nothing lately.
    session.statuses = [statusOf({ isRunning: true, isWorking: false })];
    await advance(pollIntervalClosedMs);

    expect(session.calls).toHaveLength(2);
    expect(hook.result.current.statusesByProfileId).not.toBe(first);
    expect(hook.result.current.statusesByProfileId.a.work).toEqual({ ...first.a.work, isRunning: true });
  });

  it('returns to the closed rate when a dot changes', async () => {
    const session = createFakeSession();
    await renderPolling({ a: session });
    await advance(BACKED_OFF_AT_MS);

    session.statuses = [statusOf({ isBellActive: true })];
    await advance(pollIntervalBackoffMs + pollIntervalClosedMs);

    expect(session.times().slice(4)).toEqual([35000, 40000]);
  });

  it('brings the next poll forward on user input without polling at once', async () => {
    const session = createFakeSession();
    const { hook } = await renderPolling({ a: session });
    await advance(BACKED_OFF_AT_MS + 1000);
    const notify = hook.result.current.notifyUserInput;

    notify();
    expect(session.calls).toHaveLength(4);
    await advance(2000);
    notify();
    await advance(2000);

    expect(session.times().slice(4)).toEqual([BACKED_OFF_AT_MS + pollIntervalClosedMs]);
    expect(hook.result.current.notifyUserInput).toBe(notify);
  });

  it('applies user input to the displayed server only', async () => {
    const first = createFakeSession();
    const second = createFakeSession();
    const { hook } = await renderPolling({ a: first, b: second });
    await advance(BACKED_OFF_AT_MS);

    hook.result.current.notifyUserInput();
    await advance(pollIntervalClosedMs);

    expect(first.calls).toHaveLength(5);
    expect(second.calls).toHaveLength(4);
    expect(second.calls[0].isDisplayed).toBe(false);
  });

  it('polls every server at once when the drawer opens and returns to the closed rate on close', async () => {
    const first = createFakeSession();
    const second = createFakeSession();
    const { update } = await renderPolling({ a: first, b: second });
    await advance(BACKED_OFF_AT_MS + 1000);

    await update({ isDrawerOpen: true });
    expect(first.times().slice(4)).toEqual([21000]);
    expect(second.times().slice(4)).toEqual([21000]);

    await update({ isDrawerOpen: false });
    await advance(pollIntervalClosedMs);
    expect(first.times().slice(5)).toEqual([26000]);
  });

  it('runs no timer while inactive and polls every server on resume', async () => {
    const session = createFakeSession();
    const { update } = await renderPolling({ a: session });
    await advance(BACKED_OFF_AT_MS);

    await update({ isAppActive: false });
    expect(jest.getTimerCount()).toBe(0);
    await advance(pollIntervalBackoffMs * 2);
    expect(session.calls).toHaveLength(4);

    await update({ isAppActive: true });
    expect(session.calls).toHaveLength(5);
    await advance(pollIntervalClosedMs);
    expect(session.calls).toHaveLength(6);
  });

  it('runs no timer without a connected server', async () => {
    const session = createFakeSession('connecting');
    await renderPolling({ a: session });

    expect(jest.getTimerCount()).toBe(0);
  });

  it('polls a server promptly once it connects after mount', async () => {
    const session = createFakeSession('connecting');
    const late = createFakeSession('connecting');
    const { fake } = await renderPolling({ a: session });

    await advance(1000);
    await act(async () => {
      session.setStatus('connected');
    });
    await advance(0);
    await act(async () => {
      fake.add('b', late);
      late.setStatus('connected');
    });
    await advance(0);

    expect(session.times()).toEqual([1000]);
    expect(late.times()).toEqual([1000]);
  });

  it('coalesces servers due close together and keeps their rates independent', async () => {
    const quiet = createFakeSession();
    const busy = createFakeSession('connecting');
    busy.statuses = [statusOf({ isWorking: true })];
    await renderPolling({ a: quiet, b: busy });
    await advance(200);
    await act(async () => {
      busy.setStatus('connected');
    });

    await advance(pollIntervalClosedMs * 8 - 200);

    // busy would be due at 5200, inside the window of quiet's wakeup at 5000,
    // so they share it from then on.
    expect(quiet.calls).toHaveLength(4 + 1);
    expect(busy.calls).toHaveLength(9);
    expect(busy.times().slice(1, 3)).toEqual([5000, 10000]);
  });

  it('clears the dots of a server that disconnects or is removed', async () => {
    const first = createFakeSession();
    const second = createFakeSession();
    const { fake, hook } = await renderPolling({ a: first, b: second });
    await advance(pollIntervalClosedMs);

    await act(async () => {
      first.setStatus('error');
    });
    expect(Object.keys(hook.result.current.statusesByProfileId)).toEqual(['b']);
    await act(async () => {
      fake.remove('b');
    });

    expect(hook.result.current.statusesByProfileId).toEqual({});
    expect(second.listeners.size).toBe(0);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('keeps the dots on a null result and counts it neither way', async () => {
    const session = createFakeSession();
    const { hook } = await renderPolling({ a: session });
    await advance(pollIntervalClosedMs * 3);
    const before = hook.result.current.statusesByProfileId;

    session.statuses = null;
    await advance(pollIntervalClosedMs * 2);
    expect(hook.result.current.statusesByProfileId).toBe(before);
    session.statuses = [statusOf()];
    await advance(pollIntervalClosedMs + pollIntervalBackoffMs);

    expect(session.times().slice(3)).toEqual([20000, 25000, 30000, 30000 + pollIntervalBackoffMs]);
  });

  it('ignores a result that arrives after its connection dropped', async () => {
    const session = createFakeSession();
    let resolve: (statuses: TmuxSessionStatus[]) => void = () => {
      return;
    };
    session.respond = () => {
      return new Promise((done) => {
        resolve = done;
      });
    };
    const { hook } = await renderPolling({ a: session });
    await advance(pollIntervalClosedMs);

    await act(async () => {
      session.setStatus('connecting');
      session.setStatus('connected');
      resolve([statusOf()]);
    });

    expect(hook.result.current.statusesByProfileId).toEqual({});
  });

  it('unsubscribes and ignores a result that arrives after unmount', async () => {
    const session = createFakeSession();
    let resolve: (statuses: TmuxSessionStatus[]) => void = () => {
      return;
    };
    session.respond = () => {
      return new Promise((done) => {
        resolve = done;
      });
    };
    const { fake, hook } = await renderPolling({ a: session });
    await advance(pollIntervalClosedMs);

    await hook.unmount();
    await act(async () => {
      resolve([statusOf()]);
    });

    expect(fake.listeners.size).toBe(0);
    expect(session.listeners.size).toBe(0);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('keeps polling after the phone clock is set back', async () => {
    const session = createFakeSession();
    await renderPolling({ a: session });
    await act(async () => {
      jest.advanceTimersByTime(pollIntervalClosedMs);
    });
    const callsBefore = session.calls.length;

    jest.setSystemTime(Date.now() - 600_000);
    await act(async () => {
      jest.advanceTimersByTime(pollIntervalClosedMs);
    });
    await act(async () => {
      jest.advanceTimersByTime(pollIntervalClosedMs);
    });

    expect(session.calls.length).toBeGreaterThanOrEqual(callsBefore + 2);
  });
});
