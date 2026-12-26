import type { Persona } from "../ais";

/** Every AI is an eclipse: a dark disc with a corona in its own colour and at its own angle. The corona turns while it works. */
export function Avatar({ of, size = 16, live = false }: { of: Persona; size?: number; live?: boolean }) {
  return <span class={`eclipse ${live ? "live" : ""} ${size > 40 ? "big" : ""}`} style={{ width: `${size}px`, height: `${size}px`, "--ai": of.color, "--turn": `${of.turn}deg` }} aria-hidden="true"><i /></span>;
}
