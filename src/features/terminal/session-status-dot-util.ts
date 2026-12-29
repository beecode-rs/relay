import type { TmuxSessionStatus } from '@/services/terminal/tmux-session-status';

export type SessionDotState = Pick<
  TmuxSessionStatus,
  | 'isAttachedByApp'
  | 'isAttachedElsewhere'
  | 'isBellActive'
  | 'isFinished'
  | 'isIdle'
  | 'isOpen'
  | 'isRunning'
  | 'isWorking'
>;

export type SessionDotFill = 'active' | 'bell' | 'empty' | 'finished' | 'open' | 'working';

export type SessionDotRing = 'app' | 'both' | 'elsewhere' | 'none';

export type SessionDotRingColors = { bottom: string; left: string; right: string; top: string };

export const sessionDotColor = {
  green: '#5fbf87',
  grey: '#44444a',
  lightBlue: '#8fc5f0',
  lighterOrange: '#ffc27a',
  orange: '#e9a04a',
  paleBlue: '#e4f3fd',
  yellow: '#e5cf6e',
} as const;

export const sessionStatusDotUtil = {
  // First match wins. Working beats open on purpose: a script printing in
  // the open session shows as working. Light blue needs a running process: a
  // session that only printed, a prompt redrawn on focus or resize, stays
  // empty.
  toFill(params: { session: SessionDotState }): SessionDotFill {
    const { session } = params;
    if (session.isBellActive) {
      return 'bell';
    }
    if (session.isWorking) {
      return 'working';
    }
    if (session.isFinished && !session.isOpen) {
      return 'finished';
    }
    if (session.isIdle) {
      return 'empty';
    }
    if (session.isOpen) {
      return 'open';
    }
    if (session.isRunning) {
      return 'active';
    }

    return 'empty';
  },

  toRing(params: { session: SessionDotState }): SessionDotRing {
    const { isAttachedByApp, isAttachedElsewhere } = params.session;
    if (isAttachedByApp && isAttachedElsewhere) {
      return 'both';
    }
    if (isAttachedByApp) {
      return 'app';
    }
    if (isAttachedElsewhere) {
      return 'elsewhere';
    }

    return 'none';
  },

  isBlinking(params: { fill: SessionDotFill }): boolean {
    return params.fill === 'bell' || params.fill === 'working';
  },

  toFillColor(params: { fill: SessionDotFill; isBlinkOn: boolean }): string | null {
    switch (params.fill) {
      case 'active':
        return sessionDotColor.lightBlue;
      case 'bell':
        return params.isBlinkOn ? sessionDotColor.lighterOrange : sessionDotColor.orange;
      case 'empty':
        return null;
      case 'finished':
        return sessionDotColor.yellow;
      case 'open':
        return sessionDotColor.green;
      case 'working':
        return params.isBlinkOn ? sessionDotColor.paleBlue : sessionDotColor.lightBlue;
      default:
        throw new Error(`Unsupported session dot fill: ${String(params.fill)}`);
    }
  },

  // A round border with per-side colors splits along the diagonals, so the
  // top and right sides against the bottom and left give a half-and-half ring.
  // detachedColor: the ring of a session nobody is attached to, which has to
  // stay faint on the theme it is drawn on.
  toRingColors(params: { detachedColor?: string; ring: SessionDotRing }): SessionDotRingColors {
    switch (params.ring) {
      case 'app':
        return sessionStatusDotUtil._toUniformRing(sessionDotColor.green);
      case 'both':
        return {
          bottom: sessionDotColor.orange,
          left: sessionDotColor.orange,
          right: sessionDotColor.green,
          top: sessionDotColor.green,
        };
      case 'elsewhere':
        return sessionStatusDotUtil._toUniformRing(sessionDotColor.orange);
      case 'none':
        return sessionStatusDotUtil._toUniformRing(params.detachedColor ?? sessionDotColor.grey);
      default:
        throw new Error(`Unsupported session dot ring: ${String(params.ring)}`);
    }
  },

  toLabel(params: { session: SessionDotState }): string {
    const { session } = params;
    const parts = [
      sessionStatusDotUtil._toRingLabel(sessionStatusDotUtil.toRing({ session })),
      sessionStatusDotUtil._toFillLabel({ session }),
      session.isBellActive ? 'bell' : '',
    ];

    return parts
      .filter((part) => {
        return part !== '';
      })
      .join(', ');
  },

  _toFillLabel(params: { session: SessionDotState }): string {
    const { session } = params;
    if (session.isWorking) {
      return 'working';
    }
    if (session.isFinished && !session.isOpen) {
      return 'finished';
    }
    if (session.isIdle) {
      return 'idle';
    }
    if (session.isOpen) {
      return 'open in this app';
    }
    if (session.isRunning) {
      return 'running';
    }

    return 'idle';
  },

  _toRingLabel(ring: SessionDotRing): string {
    switch (ring) {
      case 'app':
        return 'attached in this app';
      case 'both':
        return 'attached in this app and elsewhere';
      case 'elsewhere':
        return 'attached elsewhere';
      default:
        return '';
    }
  },

  _toUniformRing(color: string): SessionDotRingColors {
    return { bottom: color, left: color, right: color, top: color };
  },
};
