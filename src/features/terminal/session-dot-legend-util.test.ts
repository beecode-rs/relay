import { constant } from '@/constants/constant';
import { sessionDotLegendUtil } from '@/features/terminal/session-dot-legend-util';
import { sessionStatusDotUtil } from '@/features/terminal/session-status-dot-util';

const toRings = () => {
  return sessionDotLegendUtil
    .toGroups()[0]
    .items.map((item) => {
      return sessionStatusDotUtil.toRing({ session: item.state });
    });
};

const toDotFills = () => {
  return sessionDotLegendUtil
    .toGroups()[1]
    .items.map((item) => {
      return sessionStatusDotUtil.toFill({ session: item.state });
    });
};

describe('sessionDotLegendUtil.toGroups', () => {
  it('shows every ring with an empty fill, so only the ring is explained', () => {
    const ring = sessionDotLegendUtil.toGroups()[0];

    expect(ring.title).toBe('Ring');
    expect(toRings()).toEqual(['app', 'elsewhere', 'both', 'none']);
    ring.items.forEach((item) => {
      expect(sessionStatusDotUtil.toFill({ session: item.state })).toBe('empty');
    });
  });

  it('shows the dot fills in their precedence order', () => {
    expect(sessionDotLegendUtil.toGroups()[1].title).toBe('Dot (working and bell blink)');
    expect(toDotFills()).toEqual(['working', 'active', 'finished', 'open', 'empty', 'bell']);
  });

  it('blinks exactly the working and bell samples', () => {
    const dot = sessionDotLegendUtil.toGroups()[1];
    const blinkingKeys = dot.items
      .filter((item) => {
        return sessionStatusDotUtil.isBlinking({ fill: sessionStatusDotUtil.toFill({ session: item.state }) });
      })
      .map((item) => {
        return item.key;
      });

    expect(blinkingKeys).toEqual(['working', 'bell']);
  });

  it('names the thresholds from the session status constants', () => {
    const settings = constant.tmux.sessionStatus;
    const labels = sessionDotLegendUtil
      .toGroups()[1]
      .items.map((item) => {
        return item.label;
      });

    expect(labels).toContain(`Working, output in last ${settings.workingMs / 1000} s`);
    expect(labels).toContain(`Idle, no output for ${settings.idleMs / 60000} min`);
    expect(labels).toContain(`Bell in the last ${settings.bellPulseMs / 1000} s`);
  });

  it('gives every item its own key', () => {
    const keys = sessionDotLegendUtil
      .toGroups()
      .flatMap((group) => {
        return group.items.map((item) => {
          return item.key;
        });
      });

    expect(new Set(keys).size).toBe(keys.length);
  });
});
