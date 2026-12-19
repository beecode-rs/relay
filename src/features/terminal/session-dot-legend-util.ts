import { constant } from '@/constants/constant';
import type { SessionDotState } from '@/features/terminal/session-status-dot-util';

const MS_PER_MINUTE = 60 * 1000;
const MS_PER_SECOND = 1000;

export type SessionDotLegendItem = {
  key: string;
  label: string;
  // The state the legend dot is drawn from. It goes through the same rules
  // as the dots in the session list, so the legend cannot drift from them.
  state: SessionDotState;
};

export type SessionDotLegendGroup = {
  items: SessionDotLegendItem[];
  title: string;
};

const toBaseState = (state: Partial<SessionDotState> = {}): SessionDotState => {
  return {
    isAttachedByApp: false,
    isAttachedElsewhere: false,
    isBellActive: false,
    isFinished: false,
    isIdle: false,
    isOpen: false,
    isWorking: false,
    ...state,
  };
};

// Ring samples are idle so their fill is empty and only the ring shows.
const RING_ITEMS: SessionDotLegendItem[] = [
  {
    key: 'attached-by-app',
    label: 'Attached in this app',
    state: toBaseState({ isAttachedByApp: true, isIdle: true }),
  },
  {
    key: 'attached-elsewhere',
    label: 'Attached elsewhere',
    state: toBaseState({ isAttachedElsewhere: true, isIdle: true }),
  },
  {
    key: 'attached-both',
    label: 'Attached here and elsewhere',
    state: toBaseState({ isAttachedByApp: true, isAttachedElsewhere: true, isIdle: true }),
  },
  { key: 'not-attached', label: 'Not attached', state: toBaseState({ isIdle: true }) },
];

export const sessionDotLegendUtil = {
  toGroups(): SessionDotLegendGroup[] {
    return [
      { items: RING_ITEMS, title: 'Ring' },
      { items: sessionDotLegendUtil._toDotItems(), title: 'Dot (working and bell blink)' },
    ];
  },

  _toDotItems(): SessionDotLegendItem[] {
    const settings = constant.tmux.sessionStatus;
    const workingSeconds = Math.round(settings.workingMs / MS_PER_SECOND);
    const idleMinutes = Math.round(settings.idleMs / MS_PER_MINUTE);
    const bellSeconds = Math.round(settings.bellPulseMs / MS_PER_SECOND);

    return [
      { key: 'working', label: `Working, output in last ${workingSeconds} s`, state: toBaseState({ isWorking: true }) },
      { key: 'active', label: 'Active or running, not idle', state: toBaseState() },
      { key: 'finished', label: 'Finished, not opened yet', state: toBaseState({ isFinished: true }) },
      {
        key: 'open',
        label: 'The session you are looking at',
        // The session Relay shows is the one Relay is attached to.
        state: toBaseState({ isAttachedByApp: true, isOpen: true }),
      },
      { key: 'idle', label: `Idle, no output for ${idleMinutes} min`, state: toBaseState({ isIdle: true }) },
      { key: 'bell', label: `Bell in the last ${bellSeconds} s`, state: toBaseState({ isBellActive: true }) },
    ];
  },
};
