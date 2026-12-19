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
  isFinished: boolean;
  isWorking: boolean;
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
export const tmuxSessionStatusUtil = {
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
      const memory = tmuxSessionStatusUtil._toMemory({
        facts,
        isOpen,
        nowMs: params.nowMs,
        previous: params.memoryByName.get(facts.name),
        settings: params.settings,
      });
      memoryByName.set(facts.name, memory);
      const isRunning = facts.panePids.some((panePid) => {
        return params.parentPids.has(panePid);
      });

      return {
        ...facts,
        isBellActive: memory.bellAtMs !== undefined && params.nowMs - memory.bellAtMs < params.settings.bellPulseMs,
        isFinished: memory.isFinished,
        isIdle: !isRunning && params.nowMs - memory.outputChangedAtMs >= params.settings.idleMs,
        isOpen,
        isRunning,
        isWorking: memory.isWorking,
      };
    });

    return { memoryByName, statuses };
  },

  _toMemory(params: {
    facts: TmuxSessionFacts;
    isOpen: boolean;
    nowMs: number;
    previous: TmuxSessionMemory | undefined;
    settings: TmuxSessionStatusSettings;
  }): TmuxSessionMemory {
    const { facts, isOpen, nowMs, previous, settings } = params;
    const outputChangedAtMs = tmuxSessionStatusUtil._toOutputChangedAtMs({ facts, nowMs, previous });
    const isWorking = nowMs - outputChangedAtMs < settings.workingMs;

    return {
      bellAtMs: tmuxSessionStatusUtil._toBellAtMs({ facts, nowMs, previous }),
      hasBell: facts.hasBell,
      isFinished: tmuxSessionStatusUtil._toIsFinished({
        isOpen,
        isWorking,
        minWorkingMs: settings.minWorkingMs,
        outputChangedAtMs,
        previous,
      }),
      isWorking,
      outputChangedAtMs,
      outputReportedAtMs: facts.lastOutputAtMs,
      polledAtMs: nowMs,
      workingSinceAtMs: tmuxSessionStatusUtil._toWorkingSinceAtMs({ isWorking, outputChangedAtMs, previous }),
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
    isWorking: boolean;
    outputChangedAtMs: number;
    previous: TmuxSessionMemory | undefined;
  }): number | undefined {
    const { isWorking, outputChangedAtMs, previous } = params;
    if (!isWorking) {
      return undefined;
    }
    if (previous?.isWorking === true && previous.workingSinceAtMs !== undefined) {
      return previous.workingSinceAtMs;
    }

    return outputChangedAtMs;
  },

  // Finished: worked for at least the minimum time, then went quiet, and has
  // not been opened since. It outlives the idle timeout and clears once the
  // session is opened or works again.
  _toIsFinished(params: {
    isOpen: boolean;
    isWorking: boolean;
    minWorkingMs: number;
    outputChangedAtMs: number;
    previous: TmuxSessionMemory | undefined;
  }): boolean {
    const { isOpen, isWorking, minWorkingMs, outputChangedAtMs, previous } = params;
    if (isOpen || isWorking) {
      return false;
    }
    if (previous?.isWorking !== true) {
      return previous?.isFinished ?? false;
    }

    return outputChangedAtMs - (previous.workingSinceAtMs ?? outputChangedAtMs) >= minWorkingMs;
  },
};
