import type { TmuxSessionFacts } from '@/services/terminal/tmux-status';

export type TmuxSessionStatusSettings = {
  bellPulseMs: number;
  idleMs: number;
  minWorkingMs: number;
  workingMs: number;
};

// What is remembered about one session between polls, on the phone.
export type TmuxSessionMemory = {
  bellAtMs: number | undefined;
  hasBell: boolean;
  hasRecentOutput: boolean;
  isFinished: boolean;
  isOpen: boolean;
  isRunning: boolean;
  outputChangedAtMs: number;
  outputReportedAtMs: number;
  polledAtMs: number;
  workingSinceAtMs: number | undefined;
};

export type TmuxSessionStatus = TmuxSessionFacts & {
  isBellActive: boolean;
  isFinished: boolean;
  isIdle: boolean;
  isOpen: boolean;
  isRunning: boolean;
  isWorking: boolean;
};

export type TmuxSessionStatusEvaluation = {
  memoryByName: Map<string, TmuxSessionMemory>;
  statuses: TmuxSessionStatus[];
};

// Pure status rules: every call takes the previous memory and returns the
// next one, so thresholds are re-evaluated on each poll and a transition
// (working to steady, bell pulse over) shows up as a changed status without
// any timer of its own. Sessions that disappeared drop out of the returned
// memory, so a recreated session is looked at afresh.
//
// Light blue needs a process. Output alone is not work: a shell redraws its
// prompt when its pane is focused or resized, so output only decides whether
// a running session blinks.
export const tmuxSessionStatusUtil = {
  // Something runs in the session: a program is in the foreground of one of
  // its panes, or the shell of a pane has a child process (a background job,
  // or a shell script, which reads as its interpreter).
  isRunning(params: { facts: TmuxSessionFacts; parentPids: ReadonlySet<number> }): boolean {
    const { facts, parentPids } = params;
    if (facts.hasForegroundCommand) {
      return true;
    }

    return facts.panePids.some((panePid) => {
      return parentPids.has(panePid);
    });
  },

  evaluate(params: {
    facts: TmuxSessionFacts[];
    memoryByName: ReadonlyMap<string, TmuxSessionMemory>;
    nowMs: number;
    openSessionName: string | null;
    parentPids: ReadonlySet<number>;
    settings: TmuxSessionStatusSettings;
  }): TmuxSessionStatusEvaluation {
    const memoryByName = new Map<string, TmuxSessionMemory>();
    const statuses = params.facts.map((facts) => {
      const isOpen = facts.name === params.openSessionName;
      const isRunning = tmuxSessionStatusUtil.isRunning({ facts, parentPids: params.parentPids });
      const memory = tmuxSessionStatusUtil._toMemory({
        facts,
        isOpen,
        isRunning,
        nowMs: params.nowMs,
        previous: params.memoryByName.get(facts.name),
        settings: params.settings,
      });
      memoryByName.set(facts.name, memory);

      return {
        ...facts,
        isBellActive: memory.bellAtMs !== undefined && params.nowMs - memory.bellAtMs < params.settings.bellPulseMs,
        isFinished: memory.isFinished,
        isIdle: !isRunning && params.nowMs - memory.outputChangedAtMs >= params.settings.idleMs,
        isOpen,
        isRunning,
        isWorking: isRunning && memory.hasRecentOutput,
      };
    });

    return { memoryByName, statuses };
  },

  _toMemory(params: {
    facts: TmuxSessionFacts;
    isOpen: boolean;
    isRunning: boolean;
    nowMs: number;
    previous: TmuxSessionMemory | undefined;
    settings: TmuxSessionStatusSettings;
  }): TmuxSessionMemory {
    const { facts, isOpen, isRunning, nowMs, previous, settings } = params;
    const outputChangedAtMs = tmuxSessionStatusUtil._toOutputChangedAtMs({ facts, nowMs, previous });
    const hasRecentOutput = nowMs - outputChangedAtMs < settings.workingMs;

    return {
      bellAtMs: tmuxSessionStatusUtil._toBellAtMs({ facts, nowMs, previous }),
      hasBell: facts.hasBell,
      hasRecentOutput,
      isFinished: tmuxSessionStatusUtil._toIsFinished({
        hasRecentOutput,
        isOpen,
        isRunning,
        minWorkingMs: settings.minWorkingMs,
        outputChangedAtMs,
        previous,
      }),
      isOpen,
      isRunning,
      outputChangedAtMs,
      outputReportedAtMs: facts.lastOutputAtMs,
      polledAtMs: nowMs,
      workingSinceAtMs: tmuxSessionStatusUtil._toWorkingSinceAtMs({ hasRecentOutput, outputChangedAtMs, previous }),
    };
  },

  // The phone and the server clocks are not synchronized, so the server's
  // output time is only a hint: a change seen now happened after the
  // previous poll and no later than now, and the hint is clamped into that
  // window. A server clock that runs ahead or behind can then neither hold a
  // session awake nor hide fresh output; after a long gap between polls the
  // window is wide and the hint is used nearly as reported.
  _toOutputChangedAtMs(params: {
    facts: TmuxSessionFacts;
    nowMs: number;
    previous: TmuxSessionMemory | undefined;
  }): number {
    const { facts, nowMs, previous } = params;
    if (previous === undefined) {
      return Math.min(nowMs, facts.lastOutputAtMs);
    }
    if (previous.outputReportedAtMs === facts.lastOutputAtMs) {
      return previous.outputChangedAtMs;
    }

    return Math.min(nowMs, Math.max(previous.polledAtMs, facts.lastOutputAtMs));
  },

  // A bell that rang before the first look is never reported, and the flag
  // stays up until the window is selected, so only its rising edge counts.
  _toBellAtMs(params: {
    facts: TmuxSessionFacts;
    nowMs: number;
    previous: TmuxSessionMemory | undefined;
  }): number | undefined {
    const { facts, nowMs, previous } = params;
    if (!facts.hasBell || previous === undefined) {
      return undefined;
    }
    if (previous.hasBell) {
      return previous.bellAtMs;
    }

    return nowMs;
  },

  _toWorkingSinceAtMs(params: {
    hasRecentOutput: boolean;
    outputChangedAtMs: number;
    previous: TmuxSessionMemory | undefined;
  }): number | undefined {
    const { hasRecentOutput, outputChangedAtMs, previous } = params;
    if (!hasRecentOutput) {
      return undefined;
    }
    if (previous?.hasRecentOutput === true && previous.workingSinceAtMs !== undefined) {
      return previous.workingSinceAtMs;
    }

    return outputChangedAtMs;
  },

  // Finished: something ran, the session worked for at least the minimum time,
  // then went quiet or the process stopped, and the session has not been
  // opened since. It shows at once when the process stops, outlives the idle
  // timeout and clears once the session is opened or works again. Output
  // where no process was ever seen, a prompt redrawn on focus or resize,
  // never marks a session finished.
  _toIsFinished(params: {
    hasRecentOutput: boolean;
    isOpen: boolean;
    isRunning: boolean;
    minWorkingMs: number;
    outputChangedAtMs: number;
    previous: TmuxSessionMemory | undefined;
  }): boolean {
    const { hasRecentOutput, isOpen, isRunning, minWorkingMs, outputChangedAtMs, previous } = params;
    if (isOpen || (isRunning && hasRecentOutput)) {
      return false;
    }
    const isProcessEnded = previous?.isRunning === true && !isRunning;

    // Output without a process on either poll is not work.
    if (!isRunning && !isProcessEnded) {
      return previous?.isFinished ?? false;
    }
    // Nothing printed on either poll: a process that ended quietly leaves
    // the mark as it was.
    if (!hasRecentOutput && previous?.hasRecentOutput !== true) {
      return previous?.isFinished ?? false;
    }
    // A process that was quiet and then ended printed since, its prompt at
    // least. Output the user was watching does not count.
    if (isProcessEnded && previous?.hasRecentOutput !== true) {
      return previous?.isOpen !== true;
    }

    return outputChangedAtMs - (previous?.workingSinceAtMs ?? outputChangedAtMs) >= minWorkingMs;
  },
};
