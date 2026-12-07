// The loop's easing curves, as the engine has them (engine/trackxen/control/loop.py): a cubic Bézier from
// (0,0) to (1,1), like an editing program's keyframes. `amount` is how strong the easing is (0.1..0.8).
export type Easing = "linear" | "ease_in" | "ease_out" | "ease_in_out";

export const EASINGS: { id: Easing; label: string; help: string }[] = [
  { id: "linear", label: "Linear", help: "Even speed all the way; starts and stops at once" },
  { id: "ease_in", label: "Ease in", help: "Starts slowly, speeds up, stops at once" },
  { id: "ease_out", label: "Ease out", help: "Starts at speed, slows down into the shot" },
  { id: "ease_in_out", label: "Ease in-out", help: "Starts slowly and slows down into the shot (smoothest)" },
];

function bezier(x1: number, y1: number, x2: number, y2: number, u: number): number {
  let lo = 0, hi = 1;
  for (let k = 0; k < 40; k++) {
    const t = (lo + hi) / 2;
    const x = 3 * (1 - t) ** 2 * t * x1 + 3 * (1 - t) * t * t * x2 + t ** 3;
    if (x < u) lo = t; else hi = t;
  }
  const t = (lo + hi) / 2;
  return 3 * (1 - t) ** 2 * t * y1 + 3 * (1 - t) * t * t * y2 + t ** 3;
}

/** The share of the way done at the share of the time `u` (both 0..1). */
export function ease(kind: Easing, amount: number, u: number): number {
  u = Math.min(1, Math.max(0, u));
  if (kind === "linear" || u === 0 || u === 1) return u;
  const i = Math.min(0.8, Math.max(0.1, amount));
  if (kind === "ease_in") return bezier(i, 0, 1, 1, u);
  if (kind === "ease_out") return bezier(0, 0, 1 - i, 1, u);
  return bezier(i, 0, 1 - i, 1, u);
}

/** An SVG path of the curve in a w x h box (y up), from (x0, the bottom) to (x0 + w, the top), or reversed. */
export function curvePath(kind: Easing, amount: number, x0: number, y0: number, w: number, h: number, down = false,
                          points = 40): string {
  let d = "";
  for (let k = 0; k <= points; k++) {
    const u = k / points;
    const s = ease(kind, amount, u);
    const y = down ? y0 - h + s * h : y0 - s * h;
    d += `${k ? "L" : "M"}${(x0 + u * w).toFixed(1)},${y.toFixed(1)}`;
  }
  return d;
}
