/** The dark theme is written by hand. The others are worked out from it, so that they stay complete when something new is added. */
export const LIGHT_AI = 62;
const lin = (c: number) => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4, gam = (c: number) => c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055;
type Lch = [number, number, number];
function toLch(hex: string): Lch {
  const [r, g, b] = [0, 2, 4].map((i) => lin(parseInt(hex.slice(i, i + 2), 16) / 255)) as [number, number, number];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b), s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, z = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, Math.hypot(a, z), (Math.atan2(z, a) * 180 / Math.PI + 360) % 360];
}
function rgb([L, C, h]: Lch): number[] {
  const a = C * Math.cos(h * Math.PI / 180), b = C * Math.sin(h * Math.PI / 180), l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3, m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3, s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
}
function toHex([L, C, h]: Lch): string {
  let c = C; // less colour until the screen can show it
  while (c > 0 && rgb([L, c, h]).some((x) => x < -0.0005 || x > 1.0005)) c = Math.max(0, c - 0.004);
  return rgb([L, c, h]).map((x) => Math.round(gam(Math.min(1, Math.max(0, x))) * 255).toString(16).padStart(2, "0")).join("");
}
/** Turns light and dark around. Backgrounds stay close together, and text keeps its contrast. */
const POINTS: [number, number][] = [[0, 1], [0.35, 0.885], [0.5, 0.58], [0.72, 0.45], [1, 0.16]];
function turned(L: number): number { const at = POINTS.findIndex(([x]) => x >= L), [x1, y1] = POINTS[at]!, [x0, y0] = POINTS[Math.max(0, at - 1)]!; return x1 === x0 ? y1 : y0 + (L - x0) / (x1 - x0) * (y1 - y0); }

/** A colour of the dark theme (#rgb, #rgba, #rrggbb or #rrggbbaa) in another one. */
export function shift(color: string, light: boolean, colorblind: boolean): string {
  let hex = color.slice(1).toLowerCase(); if (hex.length < 5) hex = [...hex].map((c) => c + c).join("");
  let [L, C, h] = toLch(hex);
  // Red and green look the same to many people. Orange and blue do not.
  if (colorblind && C > 0.03) { if (h >= 125 && h <= 175) h = 250; else if (h <= 40 || h >= 350) { h = 62; C *= 1.1; } }
  if (light) L = turned(Math.min(1, L));
  return `#${toHex([L, C, h])}${hex.slice(6)}`;
}
