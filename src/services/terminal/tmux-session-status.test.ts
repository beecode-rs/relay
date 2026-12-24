import { tmuxSessionStatusUtil } from '@/services/terminal/tmux-session-status';
import type {
  TmuxSessionMemory,
  TmuxSessionStatus,
  TmuxSessionStatusSettings,
} from '@/services/terminal/tmux-session-status';
import type { TmuxSessionFacts } from '@/services/terminal/tmux-status';

const START_AT_MS = 1_700_000_000_000;
const POLL_MS = 2000;
const PANE_PID = 4101;

const SETTINGS: TmuxSessionStatusSettings = {
  bellPulseMs: 15 * 1000,
  idleMs: 5 * 60 * 1000,
  minWorkingMs: 2000,
  workingMs: 60 * 1000,
};

const toFacts = (params: Partial<TmuxSessionFacts> = {}): TmuxSessionFacts => {
  return {
    hasBell: false,
    hasForegroundCommand: false,
    isAttachedByApp: false,
    isAttachedElsewhere: false,
    lastOutputAtMs: START_AT_MS,
    name: 's01',
    panePids: [PANE_PID],
    windows: 1,
    ...params,
  };
};

// Replays polls through the pure rules, carrying the memory like the
// terminal session does.
const createPoller = () => {
  let memoryByName: ReadonlyMap<string, TmuxSessionMemory> = new Map();

  return {
    pollAll(params: {
      atMs: number;
      facts: TmuxSessionFacts[];
      openSessionName?: string;
      parentPids?: number[];
    }): TmuxSessionStatus[] {
      const evaluation = tmuxSessionStatusUtil.evaluate({
        facts: params.facts,
        memoryByName,
        nowMs: params.atMs,
        openSessionName: params.openSessionName ?? null,
        parentPids: new Set(params.parentPids ?? []),
        settings: SETTINGS,
      });
      memoryByName = evaluation.memoryByName;

      return evaluation.statuses;
    },
    poll(params: {
      atMs: number;
      facts?: TmuxSessionFacts;
      openSessionName?: string;
      parentPids?: number[];
    }): TmuxSessionStatus {
      const status = this.pollAll({ ...params, facts: [params.facts ?? toFacts()] })[0];
      if (status === undefined) {
        throw new Error('expected one status');
      }

      return status;
    },
  };
};

describe('tmuxSessionStatusUtil idle and working', () => {
  it('goes idle once the idle timeout passes without new output', () => {
    const poller = createPoller();

    expect(poller.poll({ atMs: START_AT_MS }).isIdle).toBe(false);
    expect(poller.poll({ atMs: START_AT_MS + SETTINGS.idleMs - 1 }).isIdle).toBe(false);
    expect(poller.poll({ atMs: START_AT_MS + SETTINGS.idleMs }).isIdle).toBe(true);
  });

  it('wakes on new output and restarts the idle timeout', () => {
    const poller = createPoller();
    poller.poll({ atMs: START_AT_MS + SETTINGS.idleMs });
    const outputAtMs = START_AT_MS + SETTINGS.idleMs + POLL_MS;

    expect(poller.poll({ atMs: outputAtMs + POLL_MS, facts: toFacts({ lastOutputAtMs: outputAtMs }) }).isIdle).toBe(
      false
    );
    expect(
      poller.poll({ atMs: outputAtMs + SETTINGS.idleMs, facts: toFacts({ lastOutputAtMs: outputAtMs }) }).isIdle
    ).toBe(true);
  });

  it('is working while a process runs and output is fresh, then goes steady', () => {
    const poller = createPoller();
    const parentPids = [PANE_PID];

    expect(poller.poll({ atMs: START_AT_MS, parentPids }).isWorking).toBe(true);
    expect(poller.poll({ atMs: START_AT_MS + SETTINGS.workingMs - 1, parentPids }).isWorking).toBe(true);

    const steady = poller.poll({ atMs: START_AT_MS + SETTINGS.workingMs, parentPids });

    expect(steady.isWorking).toBe(false);
    expect(steady.isIdle).toBe(false);
    expect(steady.isRunning).toBe(true);
  });

  it('is not working on output alone while nothing runs in the session', () => {
    const poller = createPoller();

    expect(poller.poll({ atMs: START_AT_MS }).isWorking).toBe(false);

    // A prompt redrawn when its pane was focused.
    const redrawnAtMs = START_AT_MS + POLL_MS;
    const status = poller.poll({ atMs: redrawnAtMs + POLL_MS, facts: toFacts({ lastOutputAtMs: redrawnAtMs }) });

    expect(status.isRunning).toBe(false);
    expect(status.isWorking).toBe(false);
    expect(status.isFinished).toBe(false);
  });

  it('never lets a server clock that runs ahead hold a session awake', () => {
    const poller = createPoller();
    const aheadFacts = toFacts({ lastOutputAtMs: START_AT_MS + 10 * 60 * 1000 });
    poller.poll({ atMs: START_AT_MS, facts: aheadFacts });

    expect(poller.poll({ atMs: START_AT_MS + SETTINGS.idleMs, facts: aheadFacts }).isIdle).toBe(true);
  });

  it('still sees fresh output from a server clock that runs behind', () => {
    const poller = createPoller();
    const behindMs = 5 * 60 * 1000;
    const parentPids = [PANE_PID];
    const quietFacts = toFacts({ lastOutputAtMs: START_AT_MS - behindMs });
    poller.poll({ atMs: START_AT_MS, facts: quietFacts, parentPids });
    const quietAtMs = START_AT_MS + SETTINGS.workingMs;

    expect(poller.poll({ atMs: quietAtMs, facts: quietFacts, parentPids }).isWorking).toBe(false);

    const status = poller.poll({
      atMs: quietAtMs + POLL_MS,
      parentPids,
      facts: toFacts({ lastOutputAtMs: quietAtMs + POLL_MS - behindMs }),
    });

    expect(status.isWorking).toBe(true);
  });
});

describe('tmuxSessionStatusUtil running', () => {
  it('is running with a child under the pane shell and then never goes idle', () => {
    const poller = createPoller();
    const running = poller.poll({ atMs: START_AT_MS, parentPids: [1, 900, PANE_PID] });

    expect(running.isRunning).toBe(true);

    const silent = poller.poll({ atMs: START_AT_MS + SETTINGS.idleMs + 1, parentPids: [PANE_PID] });

    expect(silent.isIdle).toBe(false);
    expect(silent.isWorking).toBe(false);
  });

  it('is not running when the pane shell has no child', () => {
    const poller = createPoller();

    expect(poller.poll({ atMs: START_AT_MS, parentPids: [1, PANE_PID + 1] }).isRunning).toBe(false);
  });

  it('is running on a program in the foreground of a pane, with no child process', () => {
    const poller = createPoller();
    const status = poller.poll({ atMs: START_AT_MS, facts: toFacts({ hasForegroundCommand: true, panePids: [] }) });

    expect(status.isRunning).toBe(true);
    expect(status.isWorking).toBe(true);
  });
});

describe('tmuxSessionStatusUtil bell', () => {
  it('pulses from the rising edge for the bell pulse time', () => {
    const poller = createPoller();
    poller.poll({ atMs: START_AT_MS });
    const bellAtMs = START_AT_MS + POLL_MS;
    const bellFacts = toFacts({ hasBell: true });

    expect(poller.poll({ atMs: bellAtMs, facts: bellFacts }).isBellActive).toBe(true);
    expect(poller.poll({ atMs: bellAtMs + SETTINGS.bellPulseMs - 1, facts: bellFacts }).isBellActive).toBe(true);
    expect(poller.poll({ atMs: bellAtMs + SETTINGS.bellPulseMs, facts: bellFacts }).isBellActive).toBe(false);
  });

  it('re-arms once the flag clears', () => {
    const poller = createPoller();
    poller.poll({ atMs: START_AT_MS });
    poller.poll({ atMs: START_AT_MS + POLL_MS, facts: toFacts({ hasBell: true }) });

    expect(poller.poll({ atMs: START_AT_MS + 2 * POLL_MS }).isBellActive).toBe(false);
    expect(poller.poll({ atMs: START_AT_MS + 3 * POLL_MS, facts: toFacts({ hasBell: true }) }).isBellActive).toBe(true);
  });

  it('ignores a bell that rang before the first look', () => {
    const poller = createPoller();
    const bellFacts = toFacts({ hasBell: true });

    expect(poller.poll({ atMs: START_AT_MS, facts: bellFacts }).isBellActive).toBe(false);
    expect(poller.poll({ atMs: START_AT_MS + POLL_MS, facts: bellFacts }).isBellActive).toBe(false);
  });

  it('forgets a session that disappeared, so a recreated one starts fresh', () => {
    const poller = createPoller();
    poller.poll({ atMs: START_AT_MS });
    poller.pollAll({ atMs: START_AT_MS + POLL_MS, facts: [] });

    expect(poller.poll({ atMs: START_AT_MS + 2 * POLL_MS, facts: toFacts({ hasBell: true }) }).isBellActive).toBe(
      false
    );
  });
});

describe('tmuxSessionStatusUtil finished', () => {
  it('marks a session that worked and went quiet as finished until it is opened', () => {
    const poller = createPoller();
    const parentPids = [PANE_PID];
    poller.poll({ atMs: START_AT_MS, parentPids });
    const lastOutputAtMs = START_AT_MS + 5 * 1000;
    const facts = toFacts({ lastOutputAtMs });

    expect(poller.poll({ atMs: lastOutputAtMs + 1000, facts, parentPids }).isFinished).toBe(false);

    const finished = poller.poll({ atMs: lastOutputAtMs + SETTINGS.workingMs, facts, parentPids });

    expect(finished.isFinished).toBe(true);
    expect(finished.isWorking).toBe(false);

    // The process is gone by now; the mark stays until the session is opened.
    const muchLater = poller.poll({ atMs: lastOutputAtMs + SETTINGS.workingMs + 60 * 60 * 1000, facts });

    expect(muchLater.isFinished).toBe(true);
    expect(muchLater.isIdle).toBe(true);
    expect(poller.poll({ atMs: lastOutputAtMs + 2 * 60 * 60 * 1000, facts, openSessionName: 's01' }).isFinished).toBe(
      false
    );
    expect(poller.poll({ atMs: lastOutputAtMs + 3 * 60 * 60 * 1000, facts }).isFinished).toBe(false);
  });

  it('does not mark a short burst as finished', () => {
    const poller = createPoller();
    poller.poll({ atMs: START_AT_MS, parentPids: [PANE_PID] });

    expect(poller.poll({ atMs: START_AT_MS + SETTINGS.workingMs }).isFinished).toBe(false);
  });

  it('never marks a session quiet since the first look', () => {
    const poller = createPoller();

    expect(poller.poll({ atMs: START_AT_MS + SETTINGS.workingMs }).isFinished).toBe(false);
    expect(poller.poll({ atMs: START_AT_MS + SETTINGS.workingMs + POLL_MS }).isFinished).toBe(false);
  });

  it('never marks the open session as finished', () => {
    const poller = createPoller();
    const parentPids = [PANE_PID];
    poller.poll({ atMs: START_AT_MS, openSessionName: 's01', parentPids });
    const lastOutputAtMs = START_AT_MS + 5 * 1000;
    const facts = toFacts({ lastOutputAtMs });
    poller.poll({ atMs: lastOutputAtMs + 1000, facts, openSessionName: 's01', parentPids });

    expect(
      poller.poll({ atMs: lastOutputAtMs + SETTINGS.workingMs, facts, openSessionName: 's01', parentPids }).isFinished
    ).toBe(false);
  });

  it('clears on new work and sets again on the next quiet period', () => {
    const poller = createPoller();
    const parentPids = [PANE_PID];
    poller.poll({ atMs: START_AT_MS, parentPids });
    const firstOutputAtMs = START_AT_MS + 5 * 1000;

    const afterFirstQuiet = poller.poll({
      atMs: firstOutputAtMs + SETTINGS.workingMs,
      facts: toFacts({ lastOutputAtMs: firstOutputAtMs }),
      parentPids,
    });

    expect(afterFirstQuiet.isFinished).toBe(true);

    const secondOutputAtMs = firstOutputAtMs + SETTINGS.workingMs + 2000;
    const workingAgain = poller.poll({
      atMs: secondOutputAtMs + 1000,
      facts: toFacts({ lastOutputAtMs: secondOutputAtMs }),
      parentPids,
    });

    expect(workingAgain.isFinished).toBe(false);
    expect(workingAgain.isWorking).toBe(true);

    const thirdOutputAtMs = secondOutputAtMs + 3000;
    poller.poll({ atMs: thirdOutputAtMs + 1000, facts: toFacts({ lastOutputAtMs: thirdOutputAtMs }), parentPids });

    const afterThirdQuiet = poller.poll({
      atMs: thirdOutputAtMs + SETTINGS.workingMs,
      facts: toFacts({ lastOutputAtMs: thirdOutputAtMs }),
      parentPids,
    });

    expect(afterThirdQuiet.isFinished).toBe(true);
  });

  it('marks a session finished as soon as its process ends, until it is opened', () => {
    const poller = createPoller();
    const running = toFacts({ hasForegroundCommand: true, panePids: [] });
    poller.poll({ atMs: START_AT_MS, facts: running });
    const lastOutputAtMs = START_AT_MS + 5000;
    const endedFacts = toFacts({ lastOutputAtMs, panePids: [] });

    const ended = poller.poll({ atMs: lastOutputAtMs, facts: endedFacts });

    expect(ended.isRunning).toBe(false);
    expect(ended.isWorking).toBe(false);
    expect(ended.isFinished).toBe(true);

    const later = toFacts({ lastOutputAtMs, panePids: [] });

    expect(poller.poll({ atMs: lastOutputAtMs + SETTINGS.workingMs, facts: later }).isFinished).toBe(true);
    expect(
      poller.poll({ atMs: lastOutputAtMs + 2 * SETTINGS.workingMs, facts: later, openSessionName: 's01' }).isFinished
    ).toBe(false);
    expect(poller.poll({ atMs: lastOutputAtMs + 3 * SETTINGS.workingMs, facts: later }).isFinished).toBe(false);
  });

  it('marks a process that was quiet, then ended and printed, finished at once', () => {
    const poller = createPoller();
    const quietFacts = toFacts({ lastOutputAtMs: START_AT_MS - 10 * 60 * 1000 });
    poller.poll({ atMs: START_AT_MS, facts: quietFacts });
    poller.poll({ atMs: START_AT_MS + POLL_MS, facts: quietFacts, parentPids: [PANE_PID] });

    const endedAtMs = START_AT_MS + 2 * POLL_MS;
    const status = poller.poll({ atMs: endedAtMs, facts: toFacts({ lastOutputAtMs: endedAtMs }) });

    expect(status.isRunning).toBe(false);
    expect(status.isWorking).toBe(false);
    expect(status.isFinished).toBe(true);
  });

  it('never marks a session finished on prompt redraws spread over time', () => {
    const poller = createPoller();
    poller.poll({ atMs: START_AT_MS });
    const firstRedrawnAtMs = START_AT_MS + 5 * 1000;
    poller.poll({ atMs: firstRedrawnAtMs, facts: toFacts({ lastOutputAtMs: firstRedrawnAtMs }) });
    const secondRedrawnAtMs = firstRedrawnAtMs + SETTINGS.workingMs;
    const facts = toFacts({ lastOutputAtMs: secondRedrawnAtMs });

    expect(poller.poll({ atMs: secondRedrawnAtMs, facts }).isFinished).toBe(false);
    expect(poller.poll({ atMs: secondRedrawnAtMs + SETTINGS.workingMs, facts }).isFinished).toBe(false);
  });
});

describe('tmuxSessionStatusUtil.evaluate', () => {
  it('carries every tmux fact and marks only the named session open', () => {
    const poller = createPoller();
    const work = toFacts({ isAttachedByApp: true, name: 'work' });
    const play = toFacts({ isAttachedElsewhere: true, name: 'play' });

    expect(poller.pollAll({ atMs: START_AT_MS, facts: [work, play], openSessionName: 'work' })).toEqual([
      { ...work, isBellActive: false, isFinished: false, isIdle: false, isOpen: true, isRunning: false, isWorking: false },
      { ...play, isBellActive: false, isFinished: false, isIdle: false, isOpen: false, isRunning: false, isWorking: false },
    ]);
  });
});
