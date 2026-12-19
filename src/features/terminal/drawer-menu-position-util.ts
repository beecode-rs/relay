export type DrawerMenuRect = { height: number; width: number; x: number; y: number };

export type DrawerMenuSize = { height: number; width: number };

export type DrawerMenuPosition = { left: number; top: number };

export const drawerMenuPositionUtil = {
  // Drops the menu down from the anchor with its right edge on the anchor's
  // right edge, the way a dropdown opens from a three-dot button. When there
  // is no room below, it opens upward; when there is no room either way, it
  // is clamped inside the container.
  toPosition(params: {
    anchor: DrawerMenuRect;
    bottomInset: number;
    container: DrawerMenuSize;
    margin: number;
    menu: DrawerMenuSize;
    topInset: number;
  }): DrawerMenuPosition {
    const { anchor, bottomInset, container, margin, menu, topInset } = params;
    const minTop = topInset + margin;
    const maxTop = container.height - bottomInset - margin - menu.height;
    const belowTop = anchor.y + anchor.height;
    const aboveTop = anchor.y - menu.height;

    return {
      left: drawerMenuPositionUtil._clamp({
        max: container.width - margin - menu.width,
        min: margin,
        value: anchor.x + anchor.width - menu.width,
      }),
      top: drawerMenuPositionUtil._toTop({ aboveTop, belowTop, maxTop, minTop }),
    };
  },

  _toTop(params: { aboveTop: number; belowTop: number; maxTop: number; minTop: number }): number {
    const { aboveTop, belowTop, maxTop, minTop } = params;
    if (belowTop <= maxTop) {
      return Math.max(belowTop, minTop);
    }
    if (aboveTop >= minTop) {
      return aboveTop;
    }

    return drawerMenuPositionUtil._clamp({ max: maxTop, min: minTop, value: belowTop });
  },

  // The minimum wins when the range is empty, so the menu's top-left corner
  // stays on screen.
  _clamp(params: { max: number; min: number; value: number }): number {
    return Math.max(params.min, Math.min(params.value, params.max));
  },
};
