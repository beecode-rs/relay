import { drawerScrollUtil } from '@/features/terminal/drawer-scroll-util';
import type { DrawerScrollRect } from '@/features/terminal/drawer-scroll-util';

const VIEWPORT_HEIGHT = 600;

const toOpenOffset = (row: DrawerScrollRect, contentHeight = 1500) => {
  return drawerScrollUtil.toOpenOffset({ contentHeight, row, viewportHeight: VIEWPORT_HEIGHT });
};

describe('drawerScrollUtil.toOpenOffset', () => {
  it('stays at the top while the content fits the viewport', () => {
    expect(toOpenOffset({ height: 40, top: 300 }, 400)).toBe(0);
  });

  it('stays at the top while the row is on the first screen', () => {
    expect(toOpenOffset({ height: 40, top: 100 })).toBe(0);
    // The row ends exactly on the bottom edge of the first screen.
    expect(toOpenOffset({ height: 40, top: 560 })).toBe(0);
  });

  it('centers a row that sits below the first screen', () => {
    expect(toOpenOffset({ height: 40, top: 1000 })).toBe(720);
  });

  it('clamps to the end of the content for the last rows', () => {
    expect(toOpenOffset({ height: 40, top: 1440 })).toBe(900);
  });

  it('centers a row taller than the viewport', () => {
    expect(toOpenOffset({ height: 1000, top: 500 }, 2000)).toBe(700);
  });

  it('never scrolls above the start of the content', () => {
    expect(toOpenOffset({ height: 40, top: -20 })).toBe(0);
  });
});
