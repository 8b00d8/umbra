import { painter } from "./colors";
import { ACCENTS, hintOf, nameOf, PALETTES, type AccentName, type PaletteName } from "./palettes";
import { look } from "./theme";

/** A theme as a small terminal, in its own colours. */
export function ThemeCard({ name, on, tag, pick }: { name: PaletteName; on: boolean; tag?: string; pick(): void }) {
  const c = painter(name), base = PALETTES[name];
  return <button class={`theme-card ${on ? "on" : ""}`} role="radio" aria-checked={on} aria-label={nameOf(name)} title={hintOf(name)} onClick={pick}>
    <span class="mini" aria-hidden="true" style={{ background: base.bg, color: base.fg, borderColor: c("#292933") }}>
      <span style={{ background: c("#1c1c22") }}><i style={{ color: c("#6e6e7e") }}>&gt; </i>make a page</span>
      <span><i style={{ color: c("#6fcf8b") }}>● </i><b>Write</b><i style={{ color: c("#9898a8") }}>(page.html)</i></span>
      <span style={{ background: c("#451a20"), color: c("#ffd6d8") }}>  - Hello</span><span style={{ background: c("#12361f"), color: c("#d3f7dc") }}>  + Hello you</span>
      <span style={{ color: c("#a78bfa") }}>✻ Working<i style={{ background: c("#a78bfa"), color: c("#a78bfa"), marginLeft: ".5ch" }}>_</i></span>
    </span>
    <span class="theme-name"><b>{nameOf(name)}</b>{tag && <small>{tag}</small>}</span></button>;
}
/** The theme's own accent colour, or one in its place. */
export function Accents({ value, pick }: { value: AccentName; pick(a: AccentName): void }) {
  const name = look.value.name;
  return <div class="accents" role="radiogroup" aria-label="Accent colour">{(["", ...Object.keys(ACCENTS)] as AccentName[]).map((a) => <button key={a} role="radio" aria-checked={a === value} class={a === value ? "on" : ""} aria-label={a ? a.replace(/^./, (c) => c.toUpperCase()) : "The theme's own"} title={a || "the theme's own"} style={{ "--swatch": painter(name, a)("#a78bfa") }} onClick={() => pick(a)}><i />{a === "" && <span>own</span>}</button>)}</div>;
}
