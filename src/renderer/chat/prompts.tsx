import { useState } from "preact/hooks";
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

/** The list that opens when a message starts with "/". */
export function usePrompts(text: string, put: (text: string) => void) {
  const [index, setIndex] = useState(0), [closed, setClosed] = useState<string | null>(null);
  const query = /^\/([^\s/]*)$/.exec(text)?.[1]?.toLowerCase();
  const found = query === undefined || closed === text ? [] : (settings.value?.prompts ?? []).filter((p) => p.name.toLowerCase().includes(query)).slice(0, 8);
  const at = Math.min(index, found.length - 1);
  return {
    menu: found.length > 0 && <div class="mentions" role="listbox" aria-label="Prompts">{found.map((p, i) => <button key={p.name} role="option" aria-selected={i === at} class={i === at ? "active" : ""} onMouseDown={(e) => { e.preventDefault(); put(p.text); }}><b>/{p.name}</b><span>{p.text}</span></button>)}</div>,
    onKey(e: KeyboardEvent): boolean {
      if (!found.length) return false;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") setIndex((at + (e.key === "ArrowDown" ? 1 : -1) + found.length) % found.length);
      else if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") { put(found[at]!.text); setIndex(0); }
      else if (e.key === "Escape") setClosed(text);
      else return false;
      e.preventDefault(); return true;
    },
  };
}
