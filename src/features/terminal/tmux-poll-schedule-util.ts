import { constant } from '@/constants/constant';
import type { SessionDotState } from '@/features/terminal/session-status-dot-util';
import type { TmuxSessionStatus } from '@/services/terminal/tmux-session-status';

export type TmuxDotStatesByName = Record<string, SessionDotState>;

// What the schedule remembers about one connected server.
export type TmuxPollActivity = {
  isAnyWorking: boolean;
  // Undefined until the first poll of a server that should be polled at once.
  lastPolledAtMs: number | undefined;
  unchangedCount: number;
};

export const tmuxPollScheduleUtil = {
  toIntervalMs(params: { isAnyWorking: boolean; isDrawerOpen: boolean; unchangedCount: number }): number {
    const { isAnyWorking, isDrawerOpen, unchangedCount } = params;
    const settings = constant.tmux.sessionStatus;
    if (isDrawerOpen) {
      return settings.pollIntervalMs;
    }
    if (!isAnyWorking && unchangedCount >= settings.pollBackoffAfterUnchangedCount) {
      return settings.pollIntervalBackoffMs;
    }

    return settings.pollIntervalClosedMs;
  },

  // Derived from the last poll rather than stored, so a shorter interval
  // brings the next poll forward by itself.
  toDueAtMs(params: { activity: TmuxPollActivity; isDrawerOpen: boolean }): number {
    const { activity, isDrawerOpen } = params;
    if (activity.lastPolledAtMs === undefined) {
      return 0;
    }
    const { isAnyWorking, unchangedCount } = activity;

    return activity.lastPolledAtMs + tmuxPollScheduleUtil.toIntervalMs({ isAnyWorking, isDrawerOpen, unchangedCount });
  },

  isDueOnWake(params: { dueAtMs: number; nowMs: number }): boolean {
    const { dueAtMs, nowMs } = params;

    return dueAtMs <= nowMs + constant.tmux.sessionStatus.pollCoalesceMs;
  },

  // Keeps only what a dot shows: output times, pids and window counts move on
  // nearly every poll and must not count as a change.
  toDotStates(params: { statuses: TmuxSessionStatus[] }): TmuxDotStatesByName {
    const { statuses } = params;

    return Object.fromEntries(
      statuses.map((status) => {
        const dotState: SessionDotState = {
          isAttachedByApp: status.isAttachedByApp,
          isAttachedElsewhere: status.isAttachedElsewhere,
          isBellActive: status.isBellActive,
          isFinished: status.isFinished,
          isIdle: status.isIdle,
          isOpen: status.isOpen,
          isRunning: status.isRunning,
          isWorking: status.isWorking,
        };

        return [status.name, dotState];
      })
    );
  },

  isSameDotStates(params: { next: TmuxDotStatesByName; previous: TmuxDotStatesByName | undefined }): boolean {
    const { next, previous } = params;
    if (previous === undefined) {
      return false;
    }
    const names = Object.keys(next);
    if (names.length !== Object.keys(previous).length) {
      return false;
    }

    return names.every((name) => {
      const before = previous[name];
      const after = next[name];

      return (
        before !== undefined &&
        before.isAttachedByApp === after.isAttachedByApp &&
        before.isAttachedElsewhere === after.isAttachedElsewhere &&
        before.isBellActive === after.isBellActive &&
        before.isFinished === after.isFinished &&
        before.isIdle === after.isIdle &&
        before.isOpen === after.isOpen &&
        before.isRunning === after.isRunning &&
        before.isWorking === after.isWorking
      );
    });
  },
};
