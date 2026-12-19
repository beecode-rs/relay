import { drawerMenuPositionUtil } from '@/features/terminal/drawer-menu-position-util';
import type { DrawerMenuRect } from '@/features/terminal/drawer-menu-position-util';

const CONTAINER = { height: 800, width: 400 };
const MENU = { height: 150, width: 180 };

const toPosition = (anchor: DrawerMenuRect) => {
  return drawerMenuPositionUtil.toPosition({
    anchor,
    bottomInset: 20,
    container: CONTAINER,
    margin: 8,
    menu: MENU,
    topInset: 30,
  });
};

describe('drawerMenuPositionUtil.toPosition', () => {
  it('opens below the anchor, right-aligned to it', () => {
    expect(toPosition({ height: 32, width: 32, x: 240, y: 100 })).toEqual({ left: 92, top: 132 });
  });

  it('opens above the anchor when there is no room below', () => {
    expect(toPosition({ height: 32, width: 32, x: 240, y: 700 })).toEqual({ left: 92, top: 550 });
  });

  it('clamps inside the container when there is no room above or below', () => {
    const position = drawerMenuPositionUtil.toPosition({
      anchor: { height: 32, width: 32, x: 240, y: 100 },
      bottomInset: 0,
      container: { height: 260, width: 400 },
      margin: 8,
      menu: MENU,
      topInset: 0,
    });

    expect(position).toEqual({ left: 92, top: 102 });
  });

  it('keeps the menu inside the left and right edges', () => {
    expect(toPosition({ height: 32, width: 32, x: 10, y: 100 }).left).toBe(8);
    expect(toPosition({ height: 32, width: 32, x: 390, y: 100 }).left).toBe(212);
  });

  it('never opens under the top inset', () => {
    expect(toPosition({ height: 32, width: 32, x: 240, y: -20 }).top).toBe(38);
  });
});
