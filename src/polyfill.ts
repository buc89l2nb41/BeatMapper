/**
 * roundRect() is missing on older phone browsers (iOS Safari before 16, older Android WebViews).
 * Without it every frame that draws a note or pad throws, so the notes never show.
 * This fallback draws the same shape with arcs; radii may be a number or a 1-4 item list.
 */
type Radii = number | DOMPointInit | (number | DOMPointInit)[];

function addRoundRect(proto: { roundRect?: unknown } & CanvasPath): void {
  if (typeof proto.roundRect === 'function') return;
  proto.roundRect = function (this: CanvasPath, x: number, y: number, w: number, h: number, radii: Radii = 0): void {
    const list = (Array.isArray(radii) ? radii : [radii]).map((r) => (typeof r === 'number' ? r : r.x ?? 0));
    const [tl, tr, br, bl] =
      list.length === 1 ? [list[0], list[0], list[0], list[0]]
      : list.length === 2 ? [list[0], list[1], list[0], list[1]]
      : list.length === 3 ? [list[0], list[1], list[2], list[1]]
      : [list[0], list[1], list[2], list[3]];
    if (w < 0) { x += w; w = -w; }
    if (h < 0) { y += h; h = -h; }
    const k = Math.min(1, w / Math.max(1e-6, tl + tr, bl + br), h / Math.max(1e-6, tl + bl, tr + br));
    const a = tl * k, b = tr * k, c = br * k, d = bl * k;
    this.moveTo(x + a, y);
    this.arcTo(x + w, y, x + w, y + h, b);
    this.arcTo(x + w, y + h, x, y + h, c);
    this.arcTo(x, y + h, x, y, d);
    this.arcTo(x, y, x + w, y, a);
    this.closePath();
  };
}

addRoundRect(CanvasRenderingContext2D.prototype as unknown as { roundRect?: unknown } & CanvasPath);
if (typeof Path2D !== 'undefined') addRoundRect(Path2D.prototype as unknown as { roundRect?: unknown } & CanvasPath);
