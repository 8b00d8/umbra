import { effect, signal } from "@preact/signals";
import { colorsNow, look } from "../../shared/theme";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { call, isMac, on } from "../api";
import { layout, settings, workspace } from "../state";
import { attempt, confirm } from "../ui/overlays";
import { previewUrl } from "./preview-store";

export interface Session { id: string; title: string; term: Terminal; fit: FitAddon; element: HTMLDivElement; exited: boolean }
export const sessions = signal<Session[]>([]);
export const activeSession = signal<string | null>(null);

const THEME = {
  background: "#0b0b0e", foreground: "#d0d0dc", cursor: "#a78bfa", cursorAccent: "#0b0b0e", selectionBackground: "#6d4bd066",
  black: "#1a1a22", red: "#f0717a", green: "#7fd08c", yellow: "#e5c07b", blue: "#7aa2f7", magenta: "#b794f6", cyan: "#6cc7dc", white: "#d0d0dc",
  brightBlack: "#62627a", brightRed: "#ff8f97", brightGreen: "#9fe3aa", brightYellow: "#f3d79b", brightBlue: "#9dbcff", brightMagenta: "#cdb2ff", brightCyan: "#94def0", brightWhite: "#ffffff",
};

const claudeTheme = () => colorsNow({ ...THEME, background: "#000000", cursorAccent: "#000000" });
/** Programs choose colours for a dark terminal. On white they are made strong enough to read. */
const contrast = () => look.value.light ? 4.5 : 1;

let creating: Promise<Session> | null = null;
export function newTerminal(): Promise<Session> { return creating ??= create().finally(() => { creating = null; }); }

// Output can arrive before create() returns, so it waits here until the session exists.
const early = new Map<string, string>();

async function create(): Promise<Session> {
  const session = await open((cols, rows) => call("term:create", cols, rows));
  sessions.value = [...sessions.value, session];
  activeSession.value = session.id;
  return session;
}

/** Claude Code's own session, shown in the AI area and not among the terminals. */
export const claudeSession = signal<Session | null>(null);
effect(() => { void look.value; const paint = (s: Session, theme: typeof THEME) => { s.term.options.theme = theme; s.term.options.minimumContrastRatio = contrast(); }; for (const s of sessions.peek()) paint(s, colorsNow(THEME)); const c = claudeSession.peek(); if (c) paint(c, claudeTheme()); });
export async function startClaude(resume: boolean | string): Promise<void> {
  if (typeof resume === "string" && claudeSession.value) {
    if (!await confirm("End the open Claude Code session?", "Claude Code is already running. It ends first, and this conversation opens in its place. You can return to the old one with /resume.", "End and Open")) return;
    stopClaude();
  }
  stopClaude();
  const session = await open(async (cols, rows) => ({ ...await call("claude:start", cols, rows, resume), shell: "Claude Code" }));
  session.term.options.theme = claudeTheme(); // it sits on the black, not in a panel
  claudeSession.value = session;
}
export function stopClaude(): void {
  const s = claudeSession.value;
  if (!s) return;
  claudeSession.value = null;
  if (!s.exited) void call("term:kill", s.id);
  s.exited = true; s.term.dispose(); s.element.remove();
}
const find = (id: string) => sessions.value.find((x) => x.id === id) ?? (claudeSession.value?.id === id ? claudeSession.value : undefined);

async function open(start: (cols: number, rows: number) => Promise<{ id: string; shell: string }>): Promise<Session> {
  const term = new Terminal({ theme: colorsNow(THEME), minimumContrastRatio: contrast(), fontFamily: '"JetBrains Mono Variable", Menlo, monospace', fontSize: Math.max(10, (settings.value?.fontSize ?? 13) - 1), lineHeight: 1.25, cursorBlink: true, cursorStyle: "bar", scrollback: 10000, macOptionIsMeta: false, allowProposedApi: false });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new WebLinksAddon((_e, url) => /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0)/.test(url) ? previewUrl(url.replace("0.0.0.0", "localhost")) : void attempt(() => call("preview:external", url))));
  const { id, shell } = await start(80, 24);
  const element = document.createElement("div");
  element.className = "term";
  const session: Session = { id, title: shell, term, fit, element, exited: false };
  term.onData((data) => { if (!session.exited) void call("term:write", id, data); });
  term.onResize(({ cols, rows }) => { if (!session.exited) void call("term:resize", id, cols, rows); });
  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== "keydown") return true;
    if (isMac && e.metaKey && e.key === "k") { term.clear(); return false; }
    // Ctrl+C must reach the program, so copy uses Ctrl+Shift+C outside macOS.
    if (!isMac && e.ctrlKey && e.shiftKey && e.code === "KeyC") { void navigator.clipboard.writeText(term.getSelection()); e.preventDefault(); return false; }
    return true;
  });
  const waiting = early.get(id);
  if (waiting) { term.write(waiting); early.delete(id); }
  return session;
}
on("term:data", ({ id, data }) => {
  const s = find(id);
  if (s) s.term.write(data); else early.set(id, (early.get(id) ?? "") + data);
});
/** Terminals that are open on a phone, with its size. */
export const held = signal<Set<string>>(new Set());
on("term:held", (h) => {
  const next = new Set(held.value), s = find(h.id);
  if (h.cols === null) next.delete(h.id); else { next.add(h.id); s?.term.resize(h.cols, h.rows); }
  held.value = next;
});
// Started on a phone: it is the same terminal, so it appears here too.
on("term:opened", ({ id, title, claude }) => void attempt(async () => {
  const old = claude ? claudeSession.value : null;
  const session = await open(async () => ({ id, shell: title }));
  if (!claude) { sessions.value = [...sessions.value, session]; activeSession.value ??= id; return; }
  if (old) { old.exited = true; old.term.dispose(); old.element.remove(); }
  session.term.options.theme = claudeTheme();
  claudeSession.value = session;
}));
on("term:exit", ({ id, code }) => {
  const s = find(id);
  if (!s) return;
  s.exited = true;
  if (s === claudeSession.value) {
    if (code === 0) { stopClaude(); return; }
    s.term.write(`\r\n\x1b[31mClaude Code stopped with code ${code}.\x1b[0m\r\n`);
    claudeSession.value = { ...s };
    return;
  }
  if (code === 0) { closeTerminal(id); return; }
  s.term.write(`\r\n\x1b[31mThe shell exited with code ${code}.\x1b[0m\r\n`);
  sessions.value = [...sessions.value];
});
export function closeTerminal(id: string): void {
  const s = sessions.value.find((x) => x.id === id);
  if (!s) return;
  if (!s.exited) void call("term:kill", id);
  s.exited = true;
  s.term.dispose(); s.element.remove();
  sessions.value = sessions.value.filter((x) => x.id !== id);
  if (activeSession.value === id) activeSession.value = sessions.value.at(-1)?.id ?? null;
  if (!sessions.value.length) layout.bottom.value = false;
}
export function disposeTerminals(): void {
  stopClaude();
  for (const s of sessions.value) { s.exited = true; s.term.dispose(); s.element.remove(); }
  sessions.value = []; activeSession.value = null; early.clear();
}
export function showTerminal(): void { layout.bottom.value = true; layout.stage.value = true; }
/** Types a command into the terminal and, unless told otherwise, runs it. */
export async function runInTerminal(command: string, enter = true, forAi?: { quiet: boolean }): Promise<void> {
  if (!workspace.value) return;
  if (!forAi?.quiet) showTerminal();
  let current = sessions.value.find((s) => s.id === activeSession.value && !s.exited);
  // A server that runs there would swallow the command.
  if (forAi && current && await call("term:busy", current.id)) current = undefined;
  const s = current ?? await newTerminal();
  // A shell that is still starting would show the command before its prompt.
  if (!current) for (let i = 0; i < 20 && !terminalText(1); i++) await new Promise((r) => setTimeout(r, 100));
  await call("term:write", s.id, command + (enter ? "\r" : ""));
  if (!forAi) s.term.focus(); // an AI must not take the user away from what they are typing
}
/** What the terminal in front shows, without the empty lines at its end. */
export function terminalText(lines: number): string {
  const buffer = sessions.value.find((s) => s.id === activeSession.value)?.term.buffer.active;
  if (!buffer) return "";
  const out: string[] = [];
  for (let i = 0; i < buffer.length; i++) {
    const line = buffer.getLine(i);
    if (!line) continue;
    if (line.isWrapped && out.length) out[out.length - 1] += line.translateToString(true); else out.push(line.translateToString(true));
  }
  while (out.length && !out.at(-1)!.trim()) out.pop();
  return out.slice(-lines).join("\n");
}
