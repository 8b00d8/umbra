import type { Persona } from "../ais";

/** An AI's sign: a dot in its own colour, which blinks while it works. */
export function Avatar({ of, live = false }: { of: Persona; size?: number; live?: boolean }) {
  return <span class={`monogram ${live ? "live" : ""}`} style={{ "--ai": of.color }} aria-hidden="true">●</span>;
}

/** Several AIs as one. */
export function TogetherMark({ live = false }: { colors?: string[]; size?: number; live?: boolean }) {
  return <span class={`monogram ${live ? "live" : ""}`} style={{ "--ai": "var(--violet)" }} aria-hidden="true">✻{"\uFE0E"}</span>;
}
