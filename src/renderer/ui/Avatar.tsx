import type { Persona } from "../ais";

/** An AI's monogram in its own colour. A dot shows that it is working. */
export function Avatar({ of, size = 20, live = false }: { of: Persona; size?: number; live?: boolean }) {
  return <span class={`monogram ${live ? "live" : ""}`} style={{ width: `${size}px`, height: `${size}px`, fontSize: `${Math.round(size * 0.46 * 10) / 10}px`, borderRadius: `${Math.round(size * 0.26)}px`, "--ai": of.color }} aria-hidden="true">{of.mark}</span>;
}
