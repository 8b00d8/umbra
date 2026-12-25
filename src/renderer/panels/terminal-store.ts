import { signal } from "@preact/signals";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { call, isMac, on } from "../api";
import { layout, settings, workspace } from "../state";
import { attempt } from "../ui/overlays";
import { previewUrl } from "./preview-store";

export interface Session { id: string; title: string; term: Terminal; fit: FitAddon; element: HTMLDivElement; exited: boolean }
export const sessions = signal<Session[]>([]);
export const activeSession = signal<string | null>(null);

const theme = {
  background: "#08080a", foreground: "#d0d0dc", cursor: "#a78bfa", cursorAccent: "#08080a", selectionBackground: "#6d4bd066",
  black: "#1a1a22", red: "#f0717a", green: "#7fd08c", yellow: "#e5c07b", blue: "#7aa2f7", magenta: "#b794f6", cyan: "#6cc7dc", white: "#d0d0dc",
  brightBlack: "#62627a", brightRed: "#ff8f97", brightGreen: "#9fe3aa", brightYellow: "#f3d79b", brightBlue: "#9dbcff", brightMagenta: "#cdb2ff", brightCyan: "#94def0", brightWhite: "#ffffff",
};

let creating: Promise<Session> | null = null;
export function newTerminal(): Promise<Session> { return creating ??= create().finally(() => { creating = null; }); }

// Output can arrive before create() returns, so it waits here until the session exists.
const early = new Map<string, string>();

async function create(): Promise<Session> {
  const term = new Terminal({ theme, fontFamily: '"JetBrains Mono Variable", Menlo, monospace', fontSize: Math.max(10, (settings.value?.fontSize ?? 13) - 1), lineHeight: 1.25, cursorBlink: true, cursorStyle: "bar", scrollback: 10000, macOptionIsMeta: false, allowProposedApi: false });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new WebLinksAddon((_e, url) => /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0)/.test(url) ? previewUrl(url.replace("0.0.0.0", "localhost")) : void attempt(() => call("preview:external", url))));
  const { id, shell } = await call("term:create", 80, 24);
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
  sessions.value = [...sessions.value, session];
  activeSession.value = id;
  const waiting = early.get(id);
  if (waiting) { term.write(waiting); early.delete(id); }
  return session;
}
on("term:data", ({ id, data }) => {
  const s = sessions.value.find((x) => x.id === id);
  if (s) s.term.write(data); else early.set(id, (early.get(id) ?? "") + data);
});
on("term:exit", ({ id, code }) => {
  const s = sessions.value.find((x) => x.id === id);
  if (!s) return;
  s.exited = true;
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
  for (const s of sessions.value) { s.exited = true; s.term.dispose(); s.element.remove(); }
  sessions.value = []; activeSession.value = null; early.clear();
}
export async function runInTerminal(command: string): Promise<void> {
  if (!workspace.value) return;
  layout.bottom.value = true;
  const current = sessions.value.find((s) => s.id === activeSession.value && !s.exited);
  const s = current ?? await newTerminal();
  await call("term:write", s.id, command + "\r");
  s.term.focus();
}
