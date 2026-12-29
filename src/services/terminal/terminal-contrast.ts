type RgbColor = readonly [number, number, number];

const HEX_COLOR_PATTERN = /^#[0-9a-f]{6}$/i;
const BLACK: RgbColor = [0, 0, 0];
const WHITE: RgbColor = [255, 255, 255];
const BLEND_STEP_COUNT = 10;
// Truecolor gradients can produce any number of color pairs, so the cache
// starts over once it is full.
const CACHE_MAX_SIZE = 4096;

const readableColorByPair = new Map<string, string>();

export const terminalContrastUtil = {
  // The color itself when it already reaches the ratio against the
  // background, else the nearest blend toward black or white, whichever
  // stands out more, that does.
  toReadableColor(params: { background: string; color: string; minimumRatio: number }): string {
    const { background, color, minimumRatio } = params;
    const pairKey = `${color}|${background}|${minimumRatio}`;
    const cachedColor = readableColorByPair.get(pairKey);
    if (cachedColor !== undefined) {
      return cachedColor;
    }
    const readableColor = terminalContrastUtil._resolveReadableColor(params);
    if (readableColorByPair.size >= CACHE_MAX_SIZE) {
      readableColorByPair.clear();
    }
    readableColorByPair.set(pairKey, readableColor);

    return readableColor;
  },

  // WCAG contrast ratio, from 1 (same color) to 21 (black on white).
  toContrastRatio(params: { background: string; color: string }): number {
    return terminalContrastUtil._ratioOf(
      terminalContrastUtil._toRgb(params.color),
      terminalContrastUtil._toRgb(params.background)
    );
  },

  _resolveReadableColor(params: { background: string; color: string; minimumRatio: number }): string {
    const { background, color, minimumRatio } = params;
    if (!HEX_COLOR_PATTERN.test(background) || !HEX_COLOR_PATTERN.test(color)) {
      return color;
    }
    const backgroundRgb = terminalContrastUtil._toRgb(background);
    const colorRgb = terminalContrastUtil._toRgb(color);
    if (terminalContrastUtil._ratioOf(colorRgb, backgroundRgb) >= minimumRatio) {
      return color;
    }
    const target =
      terminalContrastUtil._ratioOf(BLACK, backgroundRgb) >= terminalContrastUtil._ratioOf(WHITE, backgroundRgb)
        ? BLACK
        : WHITE;
    const blends = Array.from({ length: BLEND_STEP_COUNT }, (_unused, index) => {
      return terminalContrastUtil._blend(colorRgb, target, (index + 1) / BLEND_STEP_COUNT);
    });
    const readableBlend = blends.find((blend) => {
      return terminalContrastUtil._ratioOf(blend, backgroundRgb) >= minimumRatio;
    });

    return terminalContrastUtil._toHex(readableBlend ?? target);
  },

  _blend(from: RgbColor, to: RgbColor, amount: number): RgbColor {
    const blendChannel = (index: 0 | 1 | 2): number => {
      return Math.round(from[index] + (to[index] - from[index]) * amount);
    };

    return [blendChannel(0), blendChannel(1), blendChannel(2)];
  },

  _luminanceOf(rgb: RgbColor): number {
    const [red, green, blue] = rgb.map((channel) => {
      const ratio = channel / 255;

      return ratio <= 0.03928 ? ratio / 12.92 : ((ratio + 0.055) / 1.055) ** 2.4;
    });

    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  },

  _ratioOf(first: RgbColor, second: RgbColor): number {
    const firstLuminance = terminalContrastUtil._luminanceOf(first);
    const secondLuminance = terminalContrastUtil._luminanceOf(second);

    return (
      (Math.max(firstLuminance, secondLuminance) + 0.05) / (Math.min(firstLuminance, secondLuminance) + 0.05)
    );
  },

  _toHex(rgb: RgbColor): string {
    return `#${rgb
      .map((channel) => {
        return channel.toString(16).padStart(2, '0');
      })
      .join('')}`;
  },

  _toRgb(hex: string): RgbColor {
    return [
      Number.parseInt(hex.slice(1, 3), 16),
      Number.parseInt(hex.slice(3, 5), 16),
      Number.parseInt(hex.slice(5, 7), 16),
    ];
  },
};
