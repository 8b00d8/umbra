import { signal } from "@preact/signals";
import { shift } from "./colors";
import type { ThemeName } from "./types";

export const THEME_NAMES: Record<ThemeName, [string, string]> = {
  dark: ["Dark", "Black with violet"], light: ["Light", "White, for bright rooms"],
  "dark-colorblind": ["Dark, for colour blindness", "Blue and orange in place of green and red"], "light-colorblind": ["Light, for colour blindness", "Blue and orange in place of green and red"],
  auto: ["Like the device", "Changes with its light or dark mode"],
};
const system = matchMedia("(prefers-color-scheme: light)");
const read = (): ThemeName => { try { return (localStorage.getItem("theme") as ThemeName) || "dark"; } catch { return "dark"; } };
let chosen = read();
const now = () => ({ light: chosen === "auto" ? system.matches : chosen.startsWith("light"), colorblind: chosen.endsWith("colorblind") });
/** What is shown now, for the parts that do not get their colours from the style sheet. */
export const look = signal(now());
export const colorNow = (color: string): string => { const { light, colorblind } = look.value; return light || colorblind ? shift(color, light, colorblind) : color; };
export const colorsNow = <T extends Record<string, string>>(colors: T): T => Object.fromEntries(Object.entries(colors).map(([k, v]) => [k, colorNow(v)])) as T;
function show(): void {
  const { light, colorblind } = now(), old = look.value;
  document.documentElement.dataset.theme = `${light ? "light" : "dark"}${colorblind ? "-colorblind" : ""}`;
  if (old.light !== light || old.colorblind !== colorblind) look.value = { light, colorblind };
}
export function useTheme(name: ThemeName): void { chosen = name; try { localStorage.setItem("theme", name); } catch { /* private browsing */ } show(); }
system.addEventListener("change", show); show();
