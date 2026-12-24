import { sessionDotColor, sessionStatusDotUtil } from '@/features/terminal/session-status-dot-util';
import type { SessionDotState } from '@/features/terminal/session-status-dot-util';

const toState = (params: Partial<SessionDotState> = {}): SessionDotState => {
  return {
    isAttachedByApp: false,
    isAttachedElsewhere: false,
    isBellActive: false,
    isFinished: false,
    isIdle: false,
    isOpen: false,
    isRunning: false,
    isWorking: false,
    ...params,
  };
};

describe('sessionStatusDotUtil.toFill', () => {
  it('follows the precedence bell, working, finished, idle, open, active, empty', () => {
    const everything = toState({
      isBellActive: true,
      isFinished: true,
      isIdle: true,
      isOpen: true,
      isRunning: true,
      isWorking: true,
    });

    expect(sessionStatusDotUtil.toFill({ session: everything })).toBe('bell');
    expect(sessionStatusDotUtil.toFill({ session: { ...everything, isBellActive: false } })).toBe('working');
    expect(sessionStatusDotUtil.toFill({ session: toState({ isFinished: true, isIdle: true }) })).toBe('finished');
    expect(sessionStatusDotUtil.toFill({ session: toState({ isIdle: true, isOpen: true, isRunning: true }) })).toBe(
      'empty'
    );
    expect(sessionStatusDotUtil.toFill({ session: toState({ isOpen: true, isRunning: true }) })).toBe('open');
    expect(sessionStatusDotUtil.toFill({ session: toState({ isRunning: true }) })).toBe('active');
  });

  it('keeps the dot of a session without a process empty, whatever it printed lately', () => {
    expect(sessionStatusDotUtil.toFill({ session: toState() })).toBe('empty');
  });

  it('does not show finished for the open session', () => {
    expect(sessionStatusDotUtil.toFill({ session: toState({ isFinished: true, isOpen: true }) })).toBe('open');
  });
});

describe('sessionStatusDotUtil rings', () => {
  it('maps attachments to rings', () => {
    expect(sessionStatusDotUtil.toRing({ session: toState({ isAttachedByApp: true, isAttachedElsewhere: true }) })).toBe(
      'both'
    );
    expect(sessionStatusDotUtil.toRing({ session: toState({ isAttachedByApp: true }) })).toBe('app');
    expect(sessionStatusDotUtil.toRing({ session: toState({ isAttachedElsewhere: true }) })).toBe('elsewhere');
    expect(sessionStatusDotUtil.toRing({ session: toState() })).toBe('none');
  });

  it('splits the shared ring into a green and an orange half', () => {
    expect(sessionStatusDotUtil.toRingColors({ ring: 'both' })).toEqual({
      bottom: sessionDotColor.orange,
      left: sessionDotColor.orange,
      right: sessionDotColor.green,
      top: sessionDotColor.green,
    });
  });

  it('always draws a grey ring so the dot stays visible', () => {
    expect(sessionStatusDotUtil.toRingColors({ ring: 'none' }).top).toBe(sessionDotColor.grey);
  });
});

describe('sessionStatusDotUtil.toFillColor', () => {
  it('toggles working and bell between two fixed colors', () => {
    expect(sessionStatusDotUtil.toFillColor({ fill: 'working', isBlinkOn: false })).toBe(sessionDotColor.lightBlue);
    expect(sessionStatusDotUtil.toFillColor({ fill: 'working', isBlinkOn: true })).toBe(sessionDotColor.paleBlue);
    expect(sessionStatusDotUtil.toFillColor({ fill: 'bell', isBlinkOn: false })).toBe(sessionDotColor.orange);
    expect(sessionStatusDotUtil.toFillColor({ fill: 'bell', isBlinkOn: true })).toBe(sessionDotColor.lighterOrange);
  });

  it('leaves the idle dot empty', () => {
    expect(sessionStatusDotUtil.toFillColor({ fill: 'empty', isBlinkOn: true })).toBeNull();
  });

  it('blinks only working and bell dots', () => {
    expect(sessionStatusDotUtil.isBlinking({ fill: 'working' })).toBe(true);
    expect(sessionStatusDotUtil.isBlinking({ fill: 'bell' })).toBe(true);
    expect(sessionStatusDotUtil.isBlinking({ fill: 'finished' })).toBe(false);
  });
});

describe('sessionStatusDotUtil.toLabel', () => {
  it('describes the ring, the fill and a bell', () => {
    expect(sessionStatusDotUtil.toLabel({ session: toState({ isAttachedByApp: true, isWorking: true }) })).toBe(
      'attached in this app, working'
    );
    expect(sessionStatusDotUtil.toLabel({ session: toState({ isBellActive: true, isIdle: true }) })).toBe('idle, bell');
    expect(sessionStatusDotUtil.toLabel({ session: toState({ isRunning: true }) })).toBe('running');
    expect(sessionStatusDotUtil.toLabel({ session: toState() })).toBe('idle');
  });
});
