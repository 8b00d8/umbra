import type { Persona } from "../ais";

/** An AI's monogram in its own colour. A dot shows that it is working. */
export function Avatar({ of, size = 20, live = false }: { of: Persona; size?: number; live?: boolean }) {
  return <span class={`monogram ${live ? "live" : ""}`} style={{ width: `${size}px`, height: `${size}px`, fontSize: `${Math.round(size * 0.46 * 10) / 10}px`, borderRadius: `${Math.round(size * 0.26)}px`, "--ai": of.color }} aria-hidden="true">{of.mark}</span>;
}

/** Several AIs as one: overlapping discs in the colours of those who take part. */
export function TogetherMark({ colors = ["#e0926e", "var(--violet)", "#66c2dd"], size = 20, live = false }: { colors?: string[]; size?: number; live?: boolean }) {
  const shown = (colors.length > 1 ? colors : [...colors, "var(--violet)"]).slice(0, 4), d = size * 0.56, r = (size - d) / 2;
  return <span class={`together-mark ${live ? "live" : ""}`} style={{ width: `${size}px`, height: `${size}px` }} aria-hidden="true">{shown.map((c, i) => {
    const a = (i / shown.length) * 2 * Math.PI - Math.PI / 2;
    return <i key={i} style={{ width: `${d}px`, height: `${d}px`, left: `${r + r * Math.cos(a)}px`, top: `${r + r * Math.sin(a)}px`, background: c }} />;
  })}</span>;
}
