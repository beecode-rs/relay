import { terminalContrastUtil } from '@/services/terminal/terminal-contrast';

const MINIMUM_RATIO = 4.5;

describe('terminalContrastUtil', () => {
  it('measures black on white as the maximum ratio', () => {
    expect(terminalContrastUtil.toContrastRatio({ background: '#ffffff', color: '#000000' })).toBeCloseTo(21);
  });

  it('keeps a color that is already readable', () => {
    expect(
      terminalContrastUtil.toReadableColor({ background: '#ffffff', color: '#cd0000', minimumRatio: MINIMUM_RATIO })
    ).toBe('#cd0000');
  });

  it.each([
    { background: '#ffffff', color: '#cdcd00' },
    { background: '#ffffff', color: '#e5e5e5' },
    { background: '#ffffff', color: '#ffffff' },
    { background: '#303030', color: '#1c1c1c' },
    { background: '#000000', color: '#1c1c1c' },
  ])('shifts $color on $background until it is readable', ({ background, color }) => {
    const readableColor = terminalContrastUtil.toReadableColor({ background, color, minimumRatio: MINIMUM_RATIO });

    expect(readableColor).not.toBe(color);
    expect(terminalContrastUtil.toContrastRatio({ background, color: readableColor })).toBeGreaterThanOrEqual(
      MINIMUM_RATIO
    );
  });

  it('leaves a color it cannot parse alone', () => {
    expect(
      terminalContrastUtil.toReadableColor({ background: '#ffffff', color: 'red', minimumRatio: MINIMUM_RATIO })
    ).toBe('red');
  });
});
