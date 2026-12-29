import { signal } from "@preact/signals";
import { isLight, painter } from "./colors";
import { isAccent, isTheme, PALETTES, type Looks, type PaletteName } from "./palettes";

/** Every colour in the style sheets, collected by the build. */
declare const COLORS: string[];
export { hintOf, nameOf } from "./palettes";

const system = matchMedia("(prefers-color-scheme: light)");
const read = (): Looks => {
  const none: Looks = { theme: "terminal", day: "light", night: "terminal", accent: "" };
  try { const raw = localStorage.getItem("theme") ?? "", l = (raw.startsWith("{") ? JSON.parse(raw) : { theme: raw }) as Record<keyof Looks, unknown>;
    return { theme: isTheme(l.theme) ? l.theme : "terminal", day: isTheme(l.day) && l.day !== "auto" ? l.day : "light", night: isTheme(l.night) && l.night !== "auto" ? l.night : "terminal", accent: isAccent(l.accent) ? l.accent : "" }; } catch { return none; }
};
let chosen = read();
const now = () => { const name: PaletteName = chosen.theme !== "auto" ? chosen.theme : system.matches ? chosen.day : chosen.night; return { name, accent: chosen.accent, light: isLight(PALETTES[name]), paint: painter(name, chosen.accent) }; };
/** What is shown now, for the parts that do not get their colours from the style sheet. */
export const look = signal(now());
export const colorNow = (color: string): string => look.value.paint(color);
export const colorsNow = <T extends Record<string, string>>(colors: T): T => Object.fromEntries(Object.entries(colors).map(([k, v]) => [k, colorNow(v)])) as T;
const sheet = new CSSStyleSheet(); document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
function show(): void {
  const next = now(), old = look.value, root = document.documentElement;
  sheet.replaceSync(`:root{${COLORS.map((c) => `--c${c.slice(1)}:${next.paint(c)}`).join(";")}}`);
  root.dataset.theme = next.name; root.toggleAttribute("data-light", next.light);
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", next.paint("#000000"));
  if (old.name !== next.name || old.accent !== next.accent) look.value = next;
}
export function useTheme({ theme, day, night, accent }: Looks): void {
  if (chosen.theme === theme && chosen.day === day && chosen.night === night && chosen.accent === accent) return;
  chosen = { theme, day, night, accent }; try { localStorage.setItem("theme", JSON.stringify(chosen)); } catch { /* private browsing */ } show();
}
system.addEventListener("change", show); show();
