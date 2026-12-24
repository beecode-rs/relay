import { constant } from '@/constants/constant';
import { tmuxPollScheduleUtil } from '@/features/terminal/tmux-poll-schedule-util';
import type { TmuxSessionStatus } from '@/services/terminal/tmux-session-status';

const { pollBackoffAfterUnchangedCount, pollIntervalBackoffMs, pollIntervalClosedMs, pollIntervalMs } =
  constant.tmux.sessionStatus;

const STATUS: TmuxSessionStatus = {
  hasBell: false,
  hasForegroundCommand: false,
  isAttachedByApp: true,
  isAttachedElsewhere: false,
  isBellActive: false,
  isFinished: false,
  isIdle: false,
  isOpen: true,
  isRunning: true,
  isWorking: false,
  lastOutputAtMs: 1,
  name: 'work',
  panePids: [1],
  windows: 1,
};

describe('tmuxPollScheduleUtil', () => {
  it.each([
    [true, false, 0, pollIntervalMs],
    [true, false, pollBackoffAfterUnchangedCount, pollIntervalMs],
    [false, false, pollBackoffAfterUnchangedCount - 1, pollIntervalClosedMs],
    [false, false, pollBackoffAfterUnchangedCount, pollIntervalBackoffMs],
    [false, true, pollBackoffAfterUnchangedCount, pollIntervalClosedMs],
  ])('drawer open %s, working %s, unchanged %s gives %s ms', (isDrawerOpen, isAnyWorking, unchangedCount, expected) => {
    expect(tmuxPollScheduleUtil.toIntervalMs({ isAnyWorking, isDrawerOpen, unchangedCount })).toBe(expected);
  });

  it('is due at once before the first poll and one interval after the last', () => {
    const activity = { isAnyWorking: false, unchangedCount: 0 };

    expect(
      tmuxPollScheduleUtil.toDueAtMs({ activity: { ...activity, lastPolledAtMs: undefined }, isDrawerOpen: false })
    ).toBe(0);
    expect(tmuxPollScheduleUtil.toDueAtMs({ activity: { ...activity, lastPolledAtMs: 100 }, isDrawerOpen: false })).toBe(
      100 + pollIntervalClosedMs
    );
  });

  it('pulls a server due within the window into the same wakeup', () => {
    expect(tmuxPollScheduleUtil.isDueOnWake({ dueAtMs: 1250, nowMs: 1000 })).toBe(true);
    expect(tmuxPollScheduleUtil.isDueOnWake({ dueAtMs: 1251, nowMs: 1000 })).toBe(false);
  });

  it('keeps only the dot fields, so output times and pids are not a change', () => {
    const previous = tmuxPollScheduleUtil.toDotStates({ statuses: [STATUS] });
    const next = tmuxPollScheduleUtil.toDotStates({
      statuses: [{ ...STATUS, lastOutputAtMs: 2, panePids: [2], windows: 3 }],
    });

    expect(Object.keys(previous.work)).toHaveLength(8);
    expect(tmuxPollScheduleUtil.isSameDotStates({ next, previous })).toBe(true);
  });

  it.each([
    'isAttachedByApp',
    'isAttachedElsewhere',
    'isBellActive',
    'isFinished',
    'isIdle',
    'isOpen',
    'isRunning',
    'isWorking',
  ] as const)('sees a flipped %s as a change', (field) => {
    const previous = tmuxPollScheduleUtil.toDotStates({ statuses: [STATUS] });
    const next = tmuxPollScheduleUtil.toDotStates({ statuses: [{ ...STATUS, [field]: !STATUS[field] }] });

    expect(tmuxPollScheduleUtil.isSameDotStates({ next, previous })).toBe(false);
  });

  it('sees added, renamed and first sessions as a change', () => {
    const previous = tmuxPollScheduleUtil.toDotStates({ statuses: [STATUS] });
    const added = tmuxPollScheduleUtil.toDotStates({ statuses: [STATUS, { ...STATUS, name: 'play' }] });
    const renamed = tmuxPollScheduleUtil.toDotStates({ statuses: [{ ...STATUS, name: 'constructor' }] });

    expect(tmuxPollScheduleUtil.isSameDotStates({ next: added, previous })).toBe(false);
    expect(tmuxPollScheduleUtil.isSameDotStates({ next: renamed, previous })).toBe(false);
    expect(tmuxPollScheduleUtil.isSameDotStates({ next: previous, previous: undefined })).toBe(false);
  });
});
