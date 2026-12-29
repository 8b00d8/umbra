/** A theme is a handful of colours. Every other colour of the app is worked out from them, so a theme is always complete. */
export interface Palette { name: string; hint: string; bg: string; fg: string; accent: string; red: string; green: string; amber: string }
const p = (name: string, hint: string, bg: string, fg: string, accent: string, red: string, green: string, amber: string): Palette => ({ name, hint, bg: `#${bg}`, fg: `#${fg}`, accent: `#${accent}`, red: `#${red}`, green: `#${green}`, amber: `#${amber}` });
export const PALETTES = {
  terminal: p("Terminal", "Like Claude Code: charcoal with orange", "161615", "e8e6df", "d97757", "f07a72", "7fbf7f", "e2b45c"),
  dark: p("Dark", "Black with violet", "000000", "dcdce4", "a78bfa", "f0717a", "6fcf8b", "e5b96a"),
  midnight: p("Midnight", "Deep blue night sky", "0b1020", "d6def5", "7aa2ff", "ff7a90", "6fd6a8", "f2c572"),
  graphite: p("Graphite", "Grey, almost no colour", "151617", "dedfe2", "ced3dc", "f07f7f", "8ccf95", "e3bd78"),
  ember: p("Ember", "Warm black with orange", "140d0a", "f0e0d4", "ff8a4c", "ff6b6b", "a3c97a", "f5c451"),
  forest: p("Forest", "Dark green, easy on the eyes", "0b1410", "d9e8dc", "5fd3a2", "f07b72", "93d46f", "e0c26c"),
  ocean: p("Ocean", "Deep water with turquoise", "061820", "d3e8ee", "35c9d6", "ff7f7f", "6fd3a0", "eec46e"),
  rose: p("Rose", "Dark plum with pink", "170d13", "f3dfe8", "ff7eb3", "ff6b70", "8fd0a0", "edc078"),
  coffee: p("Coffee", "Roasted brown with caramel", "1c1613", "e9dccb", "d9a066", "e8796b", "a5bd7d", "e8c36b"),
  neon: p("Neon", "Purple night with hot pink", "130a24", "f0e6ff", "ff4fd8", "ff5c7a", "3df0b0", "ffd166"),
  phosphor: p("Phosphor", "The green screen of old computers", "030a04", "a8f0b0", "39ff6a", "ff6b57", "39ff6a", "e8e04a"),
  crt: p("Amber screen", "The orange screen of old computers", "0c0700", "ffca73", "ffa31a", "ff6a4a", "c3d054", "ffd24a"),
  contrast: p("High contrast", "Pure black and white with yellow", "000000", "ffffff", "ffd60a", "ff6961", "4cff7a", "ffb340"),
  dracula: p("Dracula", "The well-known purple", "282a36", "f8f8f2", "bd93f9", "ff5555", "50fa7b", "ffb86c"),
  tokyo: p("Tokyo Night", "City lights in blue", "1a1b26", "c0caf5", "7aa2f7", "f7768e", "9ece6a", "e0af68"),
  mocha: p("Catppuccin Mocha", "Soft pastels", "1e1e2e", "cdd6f4", "cba6f7", "f38ba8", "a6e3a1", "f9e2af"),
  nord: p("Nord", "Cold and calm", "2e3440", "d8dee9", "88c0d0", "bf616a", "a3be8c", "ebcb8b"),
  gruvbox: p("Gruvbox", "Retro and warm", "282828", "ebdbb2", "fe8019", "fb4934", "b8bb26", "fabd2f"),
  solarized: p("Solarized Dark", "Deep teal with blue", "002b36", "d5d3c5", "268bd2", "dc322f", "859900", "b58900"),
  onedark: p("One Dark", "Balanced grey and blue", "282c34", "c5cad3", "61afef", "e06c75", "98c379", "e5c07b"),
  rosepine: p("Rosé Pine", "Muted rose and iris", "191724", "e0def4", "c4a7e7", "eb6f92", "9ccfd8", "f6c177"),
  everforest: p("Everforest", "Gentle green", "2d353b", "d3c6aa", "a7c080", "e67e80", "83c092", "dbbc7f"),
  kanagawa: p("Kanagawa", "Ink and old paper", "1f1f28", "dcd7ba", "7e9cd8", "e46876", "98bb6c", "e6c384"),
  monokai: p("Monokai", "Vivid on olive black", "272822", "f8f8f2", "f9529a", "ff6188", "a6e22e", "e6db74"),
  light: p("Light", "White, for bright rooms", "ffffff", "232329", "6b3fd6", "c4323f", "1f7a44", "8a5a00"),
  paper: p("Paper", "Warm like a book page", "f7f1e3", "3b3228", "b0502a", "b23b35", "50722f", "8d6100"),
  mist: p("Mist", "Cool grey with blue", "eef1f5", "26303c", "2f6fde", "c5394a", "2a7a4d", "8c5f0a"),
  mint: p("Mint", "Fresh green", "f1f8f3", "20352a", "1c8a5c", "c2433d", "2e7d32", "8a6400"),
  sakura: p("Sakura", "Cherry blossom", "fdf2f5", "3d2630", "cf3f7c", "c2343a", "3c7a4c", "91600a"),
  lavender: p("Lavender", "Pale violet", "f5f2fd", "2b2540", "7446d8", "c13a50", "2d7a50", "8a5d0c"),
  latte: p("Catppuccin Latte", "Soft pastels on light grey", "eff1f5", "4c4f69", "8839ef", "d20f39", "40a02b", "df8e1d"),
  "solarized-light": p("Solarized Light", "Cream with blue", "fdf6e3", "44555c", "268bd2", "dc322f", "859900", "b58900"),
  "gruvbox-light": p("Gruvbox Light", "Retro on cream", "fbf1c7", "3c3836", "af3a03", "9d0006", "79740e", "b57614"),
  dawn: p("Rosé Pine Dawn", "Morning light", "faf4ed", "4a4568", "907aa9", "b4637a", "286983", "ea9d34"),
  "dark-colorblind": p("Dark, for colour blindness", "Blue and orange in place of green and red", "000000", "dcdce4", "a78bfa", "f28c38", "6cb6ff", "e5cf6a"),
  "light-colorblind": p("Light, for colour blindness", "Blue and orange in place of green and red", "ffffff", "232329", "6b3fd6", "b35300", "1261b5", "7a6200"),
} satisfies Record<string, Palette>;
export type PaletteName = keyof typeof PALETTES;
export type ThemeName = PaletteName | "auto";
export const NAMES = Object.keys(PALETTES) as PaletteName[];
/** "auto" changes between two of them with the device. */
export const THEMES: ThemeName[] = ["auto", "dark", "light", ...NAMES.filter((n) => n !== "dark" && n !== "light")];
/** Accent colours that can take the place of a theme's own: where they are on the colour circle, and how strong. */
export const ACCENTS = { violet: [293, 0.16], blue: [262, 0.15], cyan: [212, 0.11], green: [152, 0.14], lime: [125, 0.17], yellow: [92, 0.15], orange: [55, 0.15], red: [24, 0.17], pink: [354, 0.17], grey: [285, 0.012] } as const;
export type AccentName = keyof typeof ACCENTS | "";
/** What the user chose. */
export interface Looks { theme: ThemeName; day: PaletteName; night: PaletteName; accent: AccentName }
export const isTheme = (x: unknown): x is ThemeName => THEMES.includes(x as ThemeName);
export const isAccent = (x: unknown): x is AccentName => x === "" || Object.hasOwn(ACCENTS, String(x));
export const nameOf = (t: ThemeName): string => t === "auto" ? "Like the device" : PALETTES[t].name;
export const hintOf = (t: ThemeName): string => t === "auto" ? "Changes with its light or dark mode" : PALETTES[t].hint;
