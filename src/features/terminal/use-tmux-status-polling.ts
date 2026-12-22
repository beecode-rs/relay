import { useEffect, useState, useSyncExternalStore } from 'react';

import { tmuxPollScheduleUtil } from '@/features/terminal/tmux-poll-schedule-util';
import type { TmuxDotStatesByName, TmuxPollActivity } from '@/features/terminal/tmux-poll-schedule-util';
import type { TerminalSession } from '@/services/terminal/terminal-session';

export type TmuxPollSession = Pick<TerminalSession, 'pollTmuxSessionStatuses' | 'status' | 'subscribe'>;

export type TmuxPollRegistry = {
  list(): { profileId: string; session: TmuxPollSession }[];
  subscribe(listener: () => void): () => void;
};

type PollerInputs = {
  displayedProfileId: string | null;
  isAppActive: boolean;
  isDrawerOpen: boolean;
};

type PolledServer = {
  // Present only while connected. A reconnect gets a new object, which is how
  // a late result of the old connection is recognized.
  connection: TmuxPollActivity | undefined;
  session: TmuxPollSession;
  unsubscribe(): void;
};

// Lives outside React state: timers, unchanged counts and keystrokes must not
// re-render the screen. Only a change a dot can show reaches the listeners.
class TmuxStatusPoller {
  private readonly listeners = new Set<() => void>();
  private registry: TmuxPollRegistry | undefined;
  private readonly servers = new Map<string, PolledServer>();
  private statusesByProfileId: Record<string, TmuxDotStatesByName> = {};
  private timer: { id: ReturnType<typeof setTimeout>; wakeAtMs: number } | undefined;

  constructor(private inputs: PollerInputs) {}

  readonly getStatuses = (): Record<string, TmuxDotStatesByName> => {
    return this.statusesByProfileId;
  };

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);

    return () => {
      this.listeners.delete(listener);
    };
  };

  // Runs on every keystroke: constant time, and it only ever moves the pending
  // wakeup earlier.
  readonly notifyUserInput = (): void => {
    const { displayedProfileId } = this.inputs;
    if (displayedProfileId === null) {
      return;
    }
    const connection = this.servers.get(displayedProfileId)?.connection;
    if (connection === undefined || connection.unchangedCount === 0) {
      return;
    }
    connection.unchangedCount = 0;
    const dueAtMs = tmuxPollScheduleUtil.toDueAtMs({ activity: connection, isDrawerOpen: this.inputs.isDrawerOpen });
    if (this.timer !== undefined && dueAtMs < this.timer.wakeAtMs) {
      this.setTimer(dueAtMs);
    }
  };

  attach(registry: TmuxPollRegistry): () => void {
    this.registry = registry;
    const unsubscribe = registry.subscribe(() => {
      this.sync({ isPolledPromptly: true });
    });
    this.sync({ isPolledPromptly: false });

    return () => {
      unsubscribe();
      this.registry = undefined;
      [...this.servers.keys()].forEach((profileId) => {
        this.drop(profileId);
      });
      this.clearTimer();
    };
  }

  configure(inputs: PollerInputs): void {
    const previous = this.inputs;
    this.inputs = inputs;
    const isResumed = !previous.isAppActive;
    const isDrawerOpened = inputs.isDrawerOpen && !previous.isDrawerOpen;
    if (inputs.isAppActive && (isResumed || isDrawerOpened)) {
      this.servers.forEach((server, profileId) => {
        if (server.connection === undefined) {
          return;
        }
        server.connection.unchangedCount = 0;
        this.poll({ connection: server.connection, profileId, server });
      });
    }
    this.schedule();
  }

  // The registry only reports added and removed entries, so each session is
  // watched as well to learn when it connects or drops.
  private sync(params: { isPolledPromptly: boolean }): void {
    const { isPolledPromptly } = params;
    const entries = this.registry?.list() ?? [];
    this.servers.forEach((server, profileId) => {
      const isListed = entries.some((entry) => {
        return entry.profileId === profileId && entry.session === server.session;
      });
      if (!isListed) {
        this.drop(profileId);
      }
    });
    entries.forEach((entry) => {
      const server = this.servers.get(entry.profileId) ?? this.watch(entry);
      if (entry.session.status !== 'connected') {
        server.connection = undefined;
        this.clearStatuses(entry.profileId);
        return;
      }
      server.connection ??= {
        isAnyWorking: false,
        lastPolledAtMs: isPolledPromptly ? undefined : Date.now(),
        unchangedCount: 0,
      };
    });
    this.schedule();
  }

  private watch(entry: { profileId: string; session: TmuxPollSession }): PolledServer {
    const server: PolledServer = {
      connection: undefined,
      session: entry.session,
      unsubscribe: entry.session.subscribe(() => {
        this.sync({ isPolledPromptly: true });
      }),
    };
    this.servers.set(entry.profileId, server);

    return server;
  }

  private drop(profileId: string): void {
    const server = this.servers.get(profileId);
    if (server === undefined) {
      return;
    }
    server.unsubscribe();
    server.connection = undefined;
    this.servers.delete(profileId);
    this.clearStatuses(profileId);
  }

  // One timeout for the earliest due server; none while there is nothing to
  // poll or the app is not in front.
  private schedule(): void {
    this.clearTimer();
    if (!this.inputs.isAppActive) {
      return;
    }
    this.forgetFuturePolls();
    const dueTimes = [...this.servers.values()].flatMap(({ connection }) => {
      if (connection === undefined) {
        return [];
      }

      return [tmuxPollScheduleUtil.toDueAtMs({ activity: connection, isDrawerOpen: this.inputs.isDrawerOpen })];
    });
    if (dueTimes.length > 0) {
      this.setTimer(Math.min(...dueTimes));
    }
  }

  private setTimer(dueAtMs: number): void {
    this.clearTimer();
    const nowMs = Date.now();
    const wakeAtMs = Math.max(nowMs, dueAtMs);
    const id = setTimeout(() => {
      this.wake();
    }, wakeAtMs - nowMs);
    this.timer = { id, wakeAtMs };
  }

  private clearTimer(): void {
    if (this.timer === undefined) {
      return;
    }
    clearTimeout(this.timer.id);
    this.timer = undefined;
  }

  // A last poll in the future means the phone clock was set back; such a
  // server is due now instead of after the clock has caught up.
  private forgetFuturePolls(): void {
    const nowMs = Date.now();
    this.servers.forEach(({ connection }) => {
      if (connection?.lastPolledAtMs !== undefined && connection.lastPolledAtMs > nowMs) {
        connection.lastPolledAtMs = undefined;
      }
    });
  }

  private wake(): void {
    this.forgetFuturePolls();
    const nowMs = Date.now();
    this.servers.forEach((server, profileId) => {
      const { connection } = server;
      if (connection === undefined) {
        return;
      }
      const dueAtMs = tmuxPollScheduleUtil.toDueAtMs({ activity: connection, isDrawerOpen: this.inputs.isDrawerOpen });
      if (tmuxPollScheduleUtil.isDueOnWake({ dueAtMs, nowMs })) {
        this.poll({ connection, profileId, server });
      }
    });
    this.schedule();
  }

  private poll(params: { connection: TmuxPollActivity; profileId: string; server: PolledServer }): void {
    const { connection, profileId, server } = params;
    connection.lastPolledAtMs = Date.now();
    const isDisplayed = this.inputs.displayedProfileId === profileId;
    void server.session.pollTmuxSessionStatuses({ isDisplayed }).then((statuses) => {
      // A skipped or failed poll keeps the last known dots and says nothing
      // about change; a result that outlived its connection is dropped.
      if (statuses === null || server.connection !== connection) {
        return;
      }
      this.apply({ connection, profileId, states: tmuxPollScheduleUtil.toDotStates({ statuses }) });
    });
  }

  private apply(params: { connection: TmuxPollActivity; profileId: string; states: TmuxDotStatesByName }): void {
    const { connection, profileId, states } = params;
    const previous = this.statusesByProfileId[profileId];
    const isUnchanged = tmuxPollScheduleUtil.isSameDotStates({ next: states, previous });
    connection.unchangedCount = isUnchanged ? connection.unchangedCount + 1 : 0;
    connection.isAnyWorking = Object.values(states).some((state) => {
      return state.isWorking;
    });
    if (!isUnchanged) {
      this.publish({ ...this.statusesByProfileId, [profileId]: states });
    }
    // The result can move this server to a slower or faster rate.
    this.schedule();
  }

  private clearStatuses(profileId: string): void {
    if (this.statusesByProfileId[profileId] === undefined) {
      return;
    }
    const { [profileId]: _dropped, ...rest } = this.statusesByProfileId;
    this.publish(rest);
  }

  private publish(statusesByProfileId: Record<string, TmuxDotStatesByName>): void {
    this.statusesByProfileId = statusesByProfileId;
    this.listeners.forEach((listener) => {
      listener();
    });
  }
}

export const useTmuxStatusPolling = (params: {
  registry: TmuxPollRegistry;
  displayedProfileId: string | null;
  isAppActive: boolean;
  isDrawerOpen: boolean;
}): { statusesByProfileId: Record<string, TmuxDotStatesByName>; notifyUserInput(): void } => {
  const { displayedProfileId, isAppActive, isDrawerOpen, registry } = params;
  const [poller] = useState(() => {
    return new TmuxStatusPoller({ displayedProfileId, isAppActive, isDrawerOpen });
  });

  // Before attach, so that the first schedule already sees the current inputs.
  useEffect(() => {
    poller.configure({ displayedProfileId, isAppActive, isDrawerOpen });
  }, [displayedProfileId, isAppActive, isDrawerOpen, poller]);

  useEffect(() => {
    return poller.attach(registry);
  }, [poller, registry]);

  const statusesByProfileId = useSyncExternalStore(poller.subscribe, poller.getStatuses);

  return { notifyUserInput: poller.notifyUserInput, statusesByProfileId };
};
