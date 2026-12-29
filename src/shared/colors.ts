import { ACCENTS, PALETTES, type AccentName, type Palette, type PaletteName } from "./palettes";

/** The style sheets hold the dark theme in plain colours. This gives each of them its place in another theme. */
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
const split = (color: string): [Lch, string] => { let hex = color.slice(1).toLowerCase(); if (hex.length < 5) hex = [...hex].map((c) => c + c).join(""); return [toLch(hex), hex.slice(6)]; };
const luminance = (hex: string) => { const [r, g, b] = [1, 3, 5].map((i) => lin(parseInt(hex.slice(i, i + 2), 16) / 255)) as [number, number, number]; return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
/** How well two colours can be told apart, from 1 to 21. Text needs 4.5. */
export const contrast = (a: string, b: string): number => { const x = luminance(a), y = luminance(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
export const isLight = (p: Palette): boolean => split(p.bg)[0][0] > 0.6;

/** The families of colours the dark theme uses, by hue, and what stands for each of them there. */
const FAMILIES = [["red", 45], ["amber", 115], ["green", 185], ["cyan", 235], ["blue", 280], ["accent", 325], ["pink", 365]] as const;
type Family = (typeof FAMILIES)[number][0];
const BASE: Record<Family, Lch> = { red: split("#f0717a")[0], amber: split("#e5b96a")[0], green: split("#6fcf8b")[0], cyan: split("#6cc7dc")[0], blue: split("#7aa2f7")[0], accent: split("#a78bfa")[0], pink: split("#ff6fb5")[0] };
const familyOf = (h: number): Family => FAMILIES.find(([, to]) => (h < 5 ? h + 360 : h) < to)![0];

/** How far each shade of the dark theme is on the way from the background to the text. Pure black has room for more steps than a grey or a white. */
const DARK: [number, number][] = [[0, 0], [0.15, 0.035], [0.18, 0.07], [0.21, 0.1], [0.23, 0.13], [0.285, 0.2], [0.42, 0.36], [0.55, 0.56], [0.69, 0.76], [0.9, 1], [1, 1.1]];
const LIGHT: [number, number][] = [[0, 0], [0.15, 0.025], [0.18, 0.045], [0.21, 0.07], [0.23, 0.11], [0.285, 0.19], [0.42, 0.42], [0.55, 0.66], [0.69, 0.8], [0.9, 1], [1, 1.12]];
const along = (points: [number, number][], x: number): number => { const at = Math.max(1, points.findIndex(([p]) => p >= x)), [x1, y1] = points[at]!, [x0, y0] = points[at - 1]!; return y0 + (x - x0) / (x1 - x0) * (y1 - y0); };

/** Gives the function that turns a colour of the dark theme into the one of this theme. */
export function painter(name: PaletteName, accent: AccentName = ""): (color: string) => string {
  if (name === "dark" && !accent) return (color) => color;
  const p: Palette = PALETTES[name], light = isLight(p), [bg] = split(p.bg), [fg] = split(p.fg);
  // Every colour that carries meaning can be read on the background of its theme.
  const readable = (c: Lch): Lch => { let [L, C, h] = c; for (let i = 0; i < 60 && contrast(`#${toHex([L, C, h])}`, p.bg) < 4.75; i++) L += light ? -0.01 : 0.01; return [Math.min(1, L), C, h]; };
  const own = split(p.accent)[0], tone: Lch = accent ? [light ? Math.min(own[0], 0.55) : Math.max(own[0], 0.7), ACCENTS[accent][1], ACCENTS[accent][0]] : own;
  const other = (f: Family): Lch => [light ? 0.52 : BASE[f][0], BASE[f][1], BASE[f][2]];
  const to: Record<Family, Lch> = { accent: readable(tone), red: readable(split(p.red)[0]), green: readable(split(p.green)[0]), amber: readable(split(p.amber)[0]), cyan: readable(other("cyan")), blue: readable(other("blue")), pink: readable(other("pink")) };
  const step = (L: number): number => { if (light) return along(LIGHT, L); const soft = Math.min(1, bg[0] / 0.13); return along(DARK, L) * soft + L / 0.9 * (1 - soft); };
  const neutral = (L: number): Lch => { // straight from the background to the text, with the tint of both
    const t = step(L), k = Math.min(1, t), xy = ([, C, h]: Lch) => [C * Math.cos(h * Math.PI / 180), C * Math.sin(h * Math.PI / 180)] as const, [a0, b0] = xy(bg), [a1, b1] = xy(fg), a = a0 + (a1 - a0) * k, b = b0 + (b1 - b0) * k;
    return [Math.min(1, Math.max(0, bg[0] + (fg[0] - bg[0]) * t)), Math.hypot(a, b), (Math.atan2(b, a) * 180 / Math.PI + 360) % 360];
  };
  const made = new Map<string, string>();
  return (color) => {
    let out = made.get(color);
    if (out === undefined) {
      const [[L, C, h], alpha] = split(color);
      if (C < (L < 0.3 ? 0.022 : 0.045)) { const n = neutral(Math.min(1, L)); out = `#${toHex(L > 0.65 && L < 0.75 ? readable(n) : n)}${alpha}`; }
      else {
        const f = familyOf(h), base = BASE[f], goal = to[f], turn = Math.max(-12, Math.min(12, (h - base[2] + 540) % 360 - 180)), chroma = goal[1] * Math.min(1.3, C / base[1]);
        let l = L >= 0.5 ? Math.min(0.99, Math.max(light ? 0.2 : bg[0], goal[0] + (L - base[0]) * (light ? -0.8 : 0.8))) : bg[0] + (neutral(L)[0] - bg[0]) * (light || bg[0] < 0.05 ? 1 : 0.75);
        const make = () => `#${toHex([l, chroma, (goal[2] + turn + 360) % 360])}`;
        // text stands on the dark tints: they go back towards the background until it can be read
        if (L < 0.35) for (let i = 0; i < 12 && contrast(p.fg, make()) < 6.4; i++) l += (bg[0] - l) * 0.15;
        if (L > 0.85 && !light) while (l < 0.97 && contrast(p.bg, make()) < 9) l += 0.01; // text on such a tint
        out = `${make()}${alpha}`;
      }
      made.set(color, out);
    }
    return out;
  };
}
