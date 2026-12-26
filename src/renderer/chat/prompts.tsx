import { useState } from "preact/hooks";
import { run } from "../commands";
import { settings, updateSettings } from "../state";
import { prompt, toast } from "../ui/overlays";

/** Keeps a text for later. Without one, it asks for it. */
export async function savePrompt(given?: string): Promise<void> {
  const text = given ?? await prompt("New prompt", { label: "Next", placeholder: "Summarize this in three sentences: ", detail: "What should be written for you?" });
  if (!text) return;
  const name = await prompt("Name this prompt", { label: "Save", placeholder: "summary", detail: "Type / and this name in the message box to use it." });
  if (!name) return;
  const clean = name.replace(/^\/+/, "").trim().replace(/\s+/g, "-").slice(0, 40), old = settings.value!.prompts;
  if (!clean) return;
  if (await updateSettings({ prompts: [...old.filter((p) => p.name.toLowerCase() !== clean.toLowerCase()), { name: clean, text }] })) toast(`Saved as /${clean}`, "ok");
}

/** Things to do in the app from the message box. A saved prompt with the same name comes first. */
const press = (selector: string) => document.querySelector<HTMLElement>(selector)?.click();
const COMMANDS: { name: string; text: string; run(): void }[] = [
  { name: "new", text: "Start a new chat", run: () => void run("ai.new") }, { name: "chats", text: "Find an earlier chat", run: () => void run("palette.chats") },
  { name: "model", text: "Choose the model", run: () => press(".status-bar .model:not(.edits, .think)") }, { name: "permissions", text: "Choose what it may do alone", run: () => press(".status-bar .edits") },
  { name: "claude", text: "Go to Claude Code", run: () => void run("claude.code") }, { name: "projects", text: "Go to another project", run: () => void run("palette.projects") },
  { name: "iphone", text: "Use Umbra from your iPhone", run: () => void run("phone.open") }, { name: "settings", text: "Open Settings", run: () => void run("settings.open") },
];

/** The list that opens when a message starts with "/". */
export function usePrompts(text: string, put: (text: string) => void) {
  const [index, setIndex] = useState(0), [closed, setClosed] = useState<string | null>(null);
  const query = /^\/([^\s/]*)$/.exec(text)?.[1]?.toLowerCase();
  const found = query === undefined || closed === text ? [] : [...(settings.value?.prompts ?? []) as { name: string; text: string; run?(): void }[], ...COMMANDS].filter((p) => p.name.toLowerCase().includes(query)).slice(0, 16);
  const choose = (p: { text: string; run?(): void }) => { if (!p.run) return put(p.text); put(""); setTimeout(p.run, 30); };
  const at = Math.min(index, found.length - 1);
  return {
    menu: found.length > 0 && <div class="mentions" role="listbox" aria-label="Prompts">{found.map((p, i) => <button key={p.name} role="option" aria-selected={i === at} class={i === at ? "active" : ""} onMouseDown={(e) => { e.preventDefault(); choose(p); }}><b>/{p.name}</b><span>{p.text}</span></button>)}</div>,
    onKey(e: KeyboardEvent): boolean {
      if (!found.length) return false;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") setIndex((at + (e.key === "ArrowDown" ? 1 : -1) + found.length) % found.length);
      else if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") { choose(found[at]!); setIndex(0); }
      else if (e.key === "Escape") setClosed(text);
      else return false;
      e.preventDefault(); return true;
    },
  };
}
