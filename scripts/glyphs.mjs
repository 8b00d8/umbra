/** Umbra has no icons: everything is a character or a word, as in a terminal. This stands in for the icon package. */
const RENDERER = {
  Plus: "+", X: "×", Minus: "-", Check: "✔", ChevronDown: "▾", ChevronRight: "▸", ChevronLeft: "←", ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→", ArrowDownToLine: "↓", ArrowUpCircle: "↑", CornerDownLeft: "insert",
  LoaderCircle: "✻", Sparkles: "✻", Square: "■", Circle: "●", CircleAlert: "✘", CircleCheck: "✔", Info: "●", Ellipsis: "…", Trash2: "×", Undo2: "undo", History: "undo", Rewind: "↺", RefreshCw: "fetch", RotateCw: "↻", ReplaceAll: "all",
  Copy: "copy", Bookmark: "save", Volume2: "read", VolumeX: "quiet", Pencil: "edit", Play: "run", Search: "search", MessageSquarePlus: "new chat", ExternalLink: "browser", Zap: "live", Laptop: "full", Tablet: "tablet", Smartphone: "phone",
  FilePlus: "+file", FolderPlus: "+folder", ChevronsDownUp: "close all", FileQuestion: "?", CaseSensitive: "Aa", WholeWord: "ab|", Regex: ".*", GitBranch: "⎇", GitCompare: "±", Merge: "→", Cloud: "↓", Cpu: "↓", SquareTerminal: "$", Globe: "◍", Eye: "◉", Files: "▤", Folder: "▸", FolderOpen: "▸",
};
/** On the phone they stand at the start of a line, so each is one character. */
const PHONE = { ...RENDERER, Trash2: "×", Copy: "⧉", Search: "/", Smartphone: "▯", History: "↺", Bell: "●", BellOff: "○", Bot: "◆", Brain: "✻", Cpu: "▣", ShieldCheck: "»", File: "·", LogOut: "×", Palette: "◐", Paperclip: "@", Share: "↑", CornerDownLeft: "↵", ImagePlus: "+", Eye: "≡", Undo2: "↺", FileQuestion: "?" };
export const glyphs = (phone) => ({ name: "glyphs", setup(b) {
  b.onResolve({ filter: /^lucide-preact$/ }, () => ({ path: "glyphs", namespace: "glyphs" }));
  b.onLoad({ filter: /.*/, namespace: "glyphs" }, () => ({ resolveDir: import.meta.dirname, loader: "jsx", contents: `import { h } from "preact";
const glyph = (text) => ({ size = 0, class: name = "" }) => h("i", { class: "gl" + (text.length > 2 ? " word" : "") + (name ? " " + name : ""), "aria-hidden": "true", style: text.length < 3 && size > 17 ? { fontSize: Math.round(size * .95) + "px" } : undefined }, text.length === 1 && text > "\\u2000" ? text + "\\uFE0E" : text);
${Object.entries(phone ? PHONE : RENDERER).map(([k, v]) => `export const ${k} = glyph(${JSON.stringify(v)});`).join("\n")}` }));
} });
