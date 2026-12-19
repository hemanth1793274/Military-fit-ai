export interface HudPosition {
  x: number;
  y: number;
}

export interface ViewportBounds {
  viewportW: number;
  viewportH: number;
  cardW: number;
  cardH: number;
  margin?: number;
}

/**
 * Computes the default viewport-relative margin based on screen width.
 */
export function getHudEdgeMargin(viewportW: number): number {
  return viewportW < 640 ? 12 : 16;
}

/**
 * Computes the default bottom-left anchor position (clear of the desktop sidebar).
 */
export function computeDefaultHudPosition(bounds: ViewportBounds): HudPosition {
  const margin = bounds.margin ?? getHudEdgeMargin(bounds.viewportW);
  const defaultLeft = bounds.viewportW >= 1024 ? 268 : margin;
  const defaultTop = bounds.viewportH - bounds.cardH - (bounds.viewportW < 640 ? 16 : 20);
  return clampHudPosition(defaultLeft, defaultTop, { ...bounds, margin });
}

/**
 * Strictly clamps the floating HUD card coordinates inside the visible viewport.
 */
export function clampHudPosition(
  x: number,
  y: number,
  bounds: ViewportBounds
): HudPosition {
  const margin = bounds.margin ?? getHudEdgeMargin(bounds.viewportW);
  const maxX = Math.max(margin, bounds.viewportW - bounds.cardW - margin);
  const maxY = Math.max(margin, bounds.viewportH - bounds.cardH - margin);
  return {
    x: Math.round(Math.min(maxX, Math.max(margin, x))),
    y: Math.round(Math.min(maxY, Math.max(margin, y))),
  };
}

/**
 * Clamps and magnetically snaps the HUD card flush to any viewport edge
 * (left, right, top, or bottom) if released within `snapThreshold` pixels.
 */
export function snapHudToNearEdge(
  x: number,
  y: number,
  bounds: ViewportBounds,
  snapThreshold = 28
): HudPosition {
  const margin = bounds.margin ?? getHudEdgeMargin(bounds.viewportW);
  const clamped = clampHudPosition(x, y, { ...bounds, margin });
  const maxX = Math.max(margin, bounds.viewportW - bounds.cardW - margin);
  const maxY = Math.max(margin, bounds.viewportH - bounds.cardH - margin);

  let nextX = clamped.x;
  let nextY = clamped.y;

  if (nextX - margin <= snapThreshold) {
    nextX = margin;
  } else if (maxX - nextX <= snapThreshold) {
    nextX = maxX;
  }

  if (nextY - margin <= snapThreshold) {
    nextY = margin;
  } else if (maxY - nextY <= snapThreshold) {
    nextY = maxY;
  }

  return { x: Math.round(nextX), y: Math.round(nextY) };
}
