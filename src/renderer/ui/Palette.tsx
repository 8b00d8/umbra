import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import { Cloud, GitBranch as BranchIcon, Plus } from "lucide-preact";
import type { ChatHit, GitBranch } from "../../shared/types";
import { call, keys } from "../api";
import { memberOf, TOGETHER } from "../chat/group";
import { chats, openChat } from "../chat/store";
import { COMMANDS, run } from "../commands";
import { openFile } from "../editor/tabs";
import { projects } from "../projects";
import { refreshGit, settings } from "../state";
import { attempt, FileBadge, toastError } from "./overlays";
import { palette } from "./palette-state";

interface Item { key: string; text: string; detail?: string; hint?: string; icon?: ComponentChildren; run(): void }

/** Subsequence match; prefers word starts, runs and the file name. Lower is better, null is no match. */
export function fuzzy(query: string, text: string): number | null {
  const q = query.toLowerCase().replace(/\s+/g, ""), t = text.toLowerCase();
  if (!q) return 0;
  const base = t.lastIndexOf("/") + 1;
  const exact = t.indexOf(q, base);
  if (exact >= 0) return (exact - base) + t.length / 1000 - 100;
  let score = 0, last = -1;
  for (const c of q) {
    const at = t.indexOf(c, last + 1);
    if (at < 0) return null;
    score += at === last + 1 ? 0 : /[/\-_. ]/.test(t[at - 1] ?? "/") ? 1 : 3 + Math.min(10, at - last);
    last = at;
  }
  return score + t.length / 1000;
}

export function Palette() {
  const mode = palette.value!;
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const [files, setFiles] = useState<string[] | null>(null);
  const [branches, setBranches] = useState<GitBranch[] | null>(null);
  const [hits, setHits] = useState<ChatHit[] | null>(null);
  const list = useRef<HTMLDivElement>(null), input = useRef<HTMLInputElement>(null);
  const close = () => { palette.value = null; };
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    input.current?.focus();
    return () => previous?.focus?.();
  }, []);
  useEffect(() => {
    if (mode === "files") call("fs:files").then(setFiles, toastError);
    if (mode === "branches") call("git:branches").then(setBranches, toastError);
  }, [mode]);
  useEffect(() => {
    if (mode !== "chats") return;
    if (!query.trim()) { setHits(chats.value.slice(0, 30).map((meta) => ({ meta, snippet: "" }))); return; }
    let live = true; // answers to an older query are dropped
    const timer = setTimeout(() => call("chats:search", query).then((h) => { if (live) { setHits(h); setIndex(0); } }, toastError), 120);
    return () => { live = false; clearTimeout(timer); };
  }, [mode, query]);
  const git = (work: () => Promise<unknown>) => void attempt(async () => { await work(); refreshGit(0); });
  const items = useMemo<Item[]>(() => {
    if (mode === "projects") {
      const open = projects.value.map((p) => ({ key: p.root, text: p.name, detail: p.root, hint: p.active ? "this one" : { idle: "open", working: "working", waiting: "needs you", done: "done" }[p.state], run: () => void attempt(() => call("projects:open", p.root)) }));
      const past = (settings.value?.recents ?? []).filter((x) => !open.some((o) => o.key === x)).map((x) => ({ key: x, text: x.split("/").pop()!, detail: x, run: () => void attempt(() => call("projects:open", x)) }));
      const list = [...open, ...past].map((item) => ({ item, score: fuzzy(query, item.text) })).filter((x) => x.score !== null);
      return [...(query ? list.sort((a, b) => a.score! - b.score!) : list).map((x) => x.item), { key: "+open", text: "Open Folder…", icon: <Plus size={14} />, run: () => run("project.open") }];
    }
    if (mode === "chats") return (hits ?? []).map(({ meta, snippet }) => ({ key: meta.id, text: meta.title, detail: snippet, hint: meta.provider === TOGETHER ? "Together" : memberOf(meta.provider).name, run: () => void attempt(() => openChat(meta.id)) }));
    const all: Item[] = mode === "files"
      ? (files ?? []).map((f) => ({ key: f, text: f, icon: <FileBadge path={f} />, run: () => void openFile(f) }))
      : mode === "commands"
        ? COMMANDS.filter((c) => c.id !== "palette.commands" && (!c.when || c.when())).map((c) => ({ key: c.id, text: c.label, hint: c.key && keys(c.key), run: () => run(c.id) }))
        : (branches ?? []).map((b) => ({ key: (b.remote ? "r:" : "l:") + b.name, text: b.name, detail: b.current ? "current" : b.subject, icon: b.remote ? <Cloud size={14} /> : <BranchIcon size={14} />, run: () => { if (!b.current) git(() => call("git:switch", b.name, b.remote)); } }));
    const found = all.map((item) => ({ item, score: fuzzy(query, item.text) })).filter((x) => x.score !== null)
      .sort((a, b) => query ? a.score! - b.score! : 0).slice(0, 80).map((x) => x.item);
    const name = query.trim();
    if (mode === "branches" && name && !branches?.some((b) => b.name === name)) found.push({ key: "+new", text: `Create branch "${name}"`, icon: <Plus size={14} />, run: () => git(() => call("git:createBranch", name)) });
    return found;
  }, [mode, query, files, branches, hits]);
  useEffect(() => { list.current?.children[index]?.scrollIntoView({ block: "nearest" }); }, [index]);
  const pick = (item?: Item) => { if (item) { close(); item.run(); } };
  const loading = (mode === "files" && !files) || (mode === "branches" && !branches) || (mode === "chats" && !hits);
  return (
    <div class="scrim top" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div class="palette" role="dialog" aria-label="Command palette">
        <input ref={input} value={query} spellcheck={false} placeholder={{ files: "Go to file", commands: "Run a command", branches: "Switch branch, or type a new name", chats: "Search everything said in your chats", projects: "Go to a project" }[mode]}
          onInput={(e) => { setQuery(e.currentTarget.value); setIndex(0); }}
          onKeyDown={(e) => {
            if (e.key === "Escape") close();
            else if (e.key === "Enter") { e.preventDefault(); pick(items[index]); }
            else if (e.key === "ArrowDown") { e.preventDefault(); setIndex(Math.min(items.length - 1, index + 1)); }
            else if (e.key === "ArrowUp") { e.preventDefault(); setIndex(Math.max(0, index - 1)); }
          }} />
        <div class="palette-list" ref={list} role="listbox">
          {items.map((item, i) => (
            <div key={item.key} role="option" aria-selected={i === index} class={`palette-item ${i === index ? "active" : ""}`} onMouseMove={() => i !== index && setIndex(i)} onClick={() => pick(item)}>
              {item.icon}
              {mode === "files" ? <><span>{item.text.split("/").pop()}</span><small>{item.text.split("/").slice(0, -1).join("/")}</small></> : <><span>{item.text}</span>{item.detail && <small>{item.detail}</small>}</>}
              {item.hint && <kbd>{item.hint}</kbd>}
            </div>
          ))}
        </div>
        {!items.length && <div class="palette-empty">{loading ? "Loading…" : "Nothing matches"}</div>}
      </div>
    </div>
  );
}
