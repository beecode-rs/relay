export type DrawerScrollRect = { height: number; top: number };

export const drawerScrollUtil = {
  // The offset the session list starts at when the drawer opens. There is
  // nothing to scroll while the content fits the viewport or the row is on
  // the first screen; past that the row is centered, clamped to the content
  // so the list never rests beyond either end of it.
  toOpenOffset(params: { contentHeight: number; row: DrawerScrollRect; viewportHeight: number }): number {
    const { contentHeight, row, viewportHeight } = params;
    const maxOffset = Math.max(0, contentHeight - viewportHeight);
    if (maxOffset === 0) {
      return 0;
    }
    const isRowOnFirstScreen = row.top >= 0 && row.top + row.height <= viewportHeight;
    if (isRowOnFirstScreen) {
      return 0;
    }
    const centeredOffset = row.top + row.height / 2 - viewportHeight / 2;

    return Math.min(Math.max(centeredOffset, 0), maxOffset);
  },
};
