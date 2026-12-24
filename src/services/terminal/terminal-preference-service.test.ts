import { TerminalPreferenceService } from '@/services/terminal/terminal-preference-service';
import type { TerminalPreferenceStorage } from '@/services/terminal/terminal-preference';

const createStorage = (initialValue: string | null = null) => {
  const state = { value: initialValue };
  const writes: string[] = [];
  const storage: TerminalPreferenceStorage & { getWrites(): string[] } = {
    async readPreference() {
      return state.value;
    },
    async writePreference(params) {
      state.value = params.value;
      writes.push(params.value);
    },
    getWrites() {
      return writes;
    },
  };

  return storage;
};

describe('TerminalPreferenceService', () => {
  const service = new TerminalPreferenceService();

  describe('parsePreference', () => {
    it('parses a persisted preference and drops legacy keys', () => {
      expect(
        service.parsePreference({
          value: '{"fontSize":"l","isSelectionFollowFingerEnabled":true,"isVolumeFontSizeEnabled":false}',
        })
      ).toEqual({
        floatingButtonOpacityPercent: 40,
        fontSize: 'l',
        isFloatingButtonEnabled: true,
        isKeyboardCompatibilityEnabled: false,
        isSelectionFollowFingerEnabled: true,
      });
    });

    it.each([null, '', 'not json', '42', '[]', '"m"'])('falls back to the defaults for %p', (value) => {
      expect(service.parsePreference({ value })).toEqual({
        floatingButtonOpacityPercent: 40,
        fontSize: 'm',
        isFloatingButtonEnabled: true,
        isKeyboardCompatibilityEnabled: false,
        isSelectionFollowFingerEnabled: false,
      });
    });

    it('keeps the relative selection mode when the stored toggle is missing', () => {
      expect(service.parsePreference({ value: '{"fontSize":"s"}' })).toEqual({
        floatingButtonOpacityPercent: 40,
        fontSize: 's',
        isFloatingButtonEnabled: true,
        isKeyboardCompatibilityEnabled: false,
        isSelectionFollowFingerEnabled: false,
      });
    });

    it('falls back to the relative selection mode for a non-boolean toggle', () => {
      expect(service.parsePreference({ value: '{"isSelectionFollowFingerEnabled":"yes"}' })).toEqual({
        floatingButtonOpacityPercent: 40,
        fontSize: 'm',
        isFloatingButtonEnabled: true,
        isKeyboardCompatibilityEnabled: false,
        isSelectionFollowFingerEnabled: false,
      });
    });

    it('parses a stored keyboard compatibility toggle', () => {
      expect(service.parsePreference({ value: '{"isKeyboardCompatibilityEnabled":true}' })).toEqual({
        floatingButtonOpacityPercent: 40,
        fontSize: 'm',
        isFloatingButtonEnabled: true,
        isKeyboardCompatibilityEnabled: true,
        isSelectionFollowFingerEnabled: false,
      });
    });

    it('falls back to the keyboard compatibility default for a non-boolean toggle', () => {
      expect(service.parsePreference({ value: '{"isKeyboardCompatibilityEnabled":"true"}' })).toEqual({
        floatingButtonOpacityPercent: 40,
        fontSize: 'm',
        isFloatingButtonEnabled: true,
        isKeyboardCompatibilityEnabled: false,
        isSelectionFollowFingerEnabled: false,
      });
    });

    it('falls back to the default font size for an unknown option', () => {
      expect(service.parsePreference({ value: '{"fontSize":"huge"}' })).toEqual({
        floatingButtonOpacityPercent: 40,
        fontSize: 'm',
        isFloatingButtonEnabled: true,
        isKeyboardCompatibilityEnabled: false,
        isSelectionFollowFingerEnabled: false,
      });
    });

    it.each([20, 40, 60, 80, 100] as const)('parses a stored floating button opacity of %i', (opacityPercent) => {
      expect(service.parsePreference({ value: `{"floatingButtonOpacityPercent":${opacityPercent}}` })).toEqual({
        floatingButtonOpacityPercent: opacityPercent,
        fontSize: 'm',
        isFloatingButtonEnabled: true,
        isKeyboardCompatibilityEnabled: false,
        isSelectionFollowFingerEnabled: false,
      });
    });

    it.each([0, 55, 101, '80', null])('falls back to the default opacity for %p', (opacityPercent) => {
      expect(
        service.parsePreference({ value: JSON.stringify({ floatingButtonOpacityPercent: opacityPercent }) })
      ).toEqual({
        floatingButtonOpacityPercent: 40,
        fontSize: 'm',
        isFloatingButtonEnabled: true,
        isKeyboardCompatibilityEnabled: false,
        isSelectionFollowFingerEnabled: false,
      });
    });

    it('parses a stored floating button toggle', () => {
      expect(service.parsePreference({ value: '{"isFloatingButtonEnabled":false}' })).toEqual({
        floatingButtonOpacityPercent: 40,
        fontSize: 'm',
        isFloatingButtonEnabled: false,
        isKeyboardCompatibilityEnabled: false,
        isSelectionFollowFingerEnabled: false,
      });
    });

    it('falls back to the enabled default for a non-boolean floating button toggle', () => {
      expect(service.parsePreference({ value: '{"isFloatingButtonEnabled":"false"}' })).toEqual({
        floatingButtonOpacityPercent: 40,
        fontSize: 'm',
        isFloatingButtonEnabled: true,
        isKeyboardCompatibilityEnabled: false,
        isSelectionFollowFingerEnabled: false,
      });
    });
  });

  describe('resolveFontSizePx', () => {
    it.each([
      ['xs', 10],
      ['s', 12],
      ['m', 14],
      ['l', 16],
      ['xl', 18],
      ['xxl', 22],
    ] as const)('resolves %s to %dpx', (option, px) => {
      expect(service.resolveFontSizePx({ option })).toBe(px);
    });
  });

  describe('stepFontSize', () => {
    it('steps up one option', () => {
      expect(service.stepFontSize({ direction: 'up', option: 'm' })).toBe('l');
    });

    it('steps down one option', () => {
      expect(service.stepFontSize({ direction: 'down', option: 'm' })).toBe('s');
    });

    it('clamps at xxl when stepping up from the top', () => {
      expect(service.stepFontSize({ direction: 'up', option: 'xxl' })).toBe('xxl');
    });

    it('clamps at xs when stepping down from the bottom', () => {
      expect(service.stepFontSize({ direction: 'down', option: 'xs' })).toBe('xs');
    });
  });

  describe('serializePreference', () => {
    it('serializes the preference as stored json', () => {
      expect(
        service.serializePreference({
          preference: {
            floatingButtonOpacityPercent: 40,
            fontSize: 'xl',
            isFloatingButtonEnabled: true,
            isKeyboardCompatibilityEnabled: false,
            isSelectionFollowFingerEnabled: true,
          },
        })
      ).toBe(
        '{"floatingButtonOpacityPercent":40,"fontSize":"xl","isFloatingButtonEnabled":true,"isKeyboardCompatibilityEnabled":false,"isSelectionFollowFingerEnabled":true}',
      );
    });

    it('round-trips a stored keyboard compatibility toggle through parse and serialize', () => {
      const parsed = service.parsePreference({ value: '{"isKeyboardCompatibilityEnabled":true}' });

      expect(service.serializePreference({ preference: parsed })).toBe(
        '{"floatingButtonOpacityPercent":40,"fontSize":"m","isFloatingButtonEnabled":true,"isKeyboardCompatibilityEnabled":true,"isSelectionFollowFingerEnabled":false}',
      );
    });

    it('round-trips the floating button settings through parse and serialize', () => {
      const parsed = service.parsePreference({ value: '{"floatingButtonOpacityPercent":80,"isFloatingButtonEnabled":false}' });

      expect(service.serializePreference({ preference: parsed })).toBe(
        '{"floatingButtonOpacityPercent":80,"fontSize":"m","isFloatingButtonEnabled":false,"isKeyboardCompatibilityEnabled":false,"isSelectionFollowFingerEnabled":false}',
      );
    });
  });

  describe('loadPreference', () => {
    it('loads a persisted preference', async () => {
      await expect(
        service.loadPreference({
          storage: createStorage('{"fontSize":"s","isSelectionFollowFingerEnabled":true}'),
        }),
      ).resolves.toEqual({
        floatingButtonOpacityPercent: 40,
        fontSize: 's',
        isFloatingButtonEnabled: true,
        isKeyboardCompatibilityEnabled: false,
        isSelectionFollowFingerEnabled: true,
      });
    });

    it('defaults when nothing is persisted', async () => {
      await expect(service.loadPreference({ storage: createStorage(null) })).resolves.toEqual({
        floatingButtonOpacityPercent: 40,
        fontSize: 'm',
        isFloatingButtonEnabled: true,
        isKeyboardCompatibilityEnabled: false,
        isSelectionFollowFingerEnabled: false,
      });
    });
  });

  describe('savePreference', () => {
    it('writes the serialized preference', async () => {
      const storage = createStorage();

      await service.savePreference({
        preference: {
          floatingButtonOpacityPercent: 40,
          fontSize: 'l',
          isFloatingButtonEnabled: true,
          isKeyboardCompatibilityEnabled: false,
          isSelectionFollowFingerEnabled: false,
        },
        storage,
      });

      expect(storage.getWrites()).toEqual([
        '{"floatingButtonOpacityPercent":40,"fontSize":"l","isFloatingButtonEnabled":true,"isKeyboardCompatibilityEnabled":false,"isSelectionFollowFingerEnabled":false}',
      ]);
    });
  });
});
