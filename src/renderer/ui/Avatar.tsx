import { Aperture, Box, Gem, Mountain, Route, Server, SquareTerminal } from "lucide-preact";
import type { Persona } from "../ais";

/** Umbra's own symbols, not the companies' logos. */
export function Avatar({ of, size = 26, live = false }: { of: Persona; size?: number; live?: boolean }) {
  const s = Math.round(size * 0.54);
  const icon = of.icon === "claude"
    ? <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 13c2.5-7 5-7 8 0s5.500 7 8 0" /><circle cx="12" cy="4.500" r="1.200" fill="currentColor" /></svg>
    : of.icon === "code" ? <SquareTerminal size={s} /> : of.icon === "aperture" ? <Aperture size={s} /> : of.icon === "gem" ? <Gem size={s} /> : of.icon === "route" ? <Route size={s} />
    : of.icon === "mountain" ? <Mountain size={s} /> : of.icon === "box" ? <Box size={s} /> : <Server size={s} />;
  return <span class={`avatar ${live ? "live" : ""}`} style={{ width: `${size}px`, height: `${size}px`, "--ai": of.color, borderRadius: `${Math.round(size * 0.32)}px` }} aria-hidden="true">{icon}</span>;
}
