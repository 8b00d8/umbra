import { signal } from "@preact/signals";
import { useState } from "preact/hooks";
import { version } from "../../../package.json";
import { NEXT_THINK, THINKS } from "../../shared/chat";
import type { Settings } from "../../shared/types";
import { activeProvider, personaOf, statusOf } from "../ais";
import { call } from "../api";
import { run } from "../commands";
import { openChange } from "../editor/tabs";
import { layout, openView, settings, updateSettings, workspace } from "../state";
import { projects } from "../projects";
import { attempt, prompt, toast } from "../ui/overlays";
import { copy } from "./actions";
import { chooseModel, findLocalModels, isLocal, modelLists } from "./models";
import { chat, chats, changes, deleteChat, editsSince, enterAi, items, memory, mode, openChat, pending, picker, resolveChanges, rewind, usage, type Pick } from "./store";

/** The list of keys under the message box. */
export const help = signal(false);

// ---- what the AI may do -----------------------------------------------------
export type Power = "own" | "auto" | "review" | "ask";
const POWERS: Record<Power, [string, string]> = {
  own: ["on its own", "Runs commands without asking, except dangerous ones"], auto: ["smart", "Edits files, and asks before most commands"],
  review: ["asks first", "You accept every edit and command"], ask: ["read only", "Answers and reads, changes nothing"],
};
export const NEXT: Record<Power, Power> = { own: "auto", auto: "review", review: "ask", ask: "own" };
export function powerNow(s: Settings | null = settings.value): Power { return mode.value === "ask" ? "ask" : s?.editMode !== "auto" ? "review" : s.smartCommands && s.trust ? "own" : "auto"; }
export const powerName = (p: Power) => POWERS[p][0];
export function setPower(to: Power): void { mode.value = to === "ask" ? "ask" : "agent"; if (to !== "ask") void updateSettings({ editMode: to === "review" ? "review" : "auto", smartCommands: to !== "review", trust: to === "own" }); }

const show = (p: Pick) => { picker.value = p; };
export const pickPower = () => show({ title: "What may it do by itself?", options: (Object.keys(POWERS) as Power[]).map((p) => ({ label: POWERS[p][0].replace(/^./, (c) => c.toUpperCase()), hint: POWERS[p][1], on: p === powerNow(), run: () => setPower(p) })) });
export async function pickModel(): Promise<void> {
  show({ title: "Select model", empty: "Looking for models…", options: [] }); const mine = picker.value;
  await findLocalModels().catch(() => {});
  if (picker.value !== mine) return; // closed while looking
  const s = settings.value!, options = s.providers.flatMap((x) => {
    const found = isLocal(x) ? modelLists.value[x.id]?.models ?? [] : [], list = !x.model || found.some((m) => m.id === x.model) ? found : [{ id: x.model, loaded: false }, ...found];
    return list.slice(0, 60).map((m) => ({ label: m.id, hint: `${personaOf(x).name}${m.loaded ? " · loaded" : ""}`, on: x.id === s.activeProvider && m.id === x.model, run: () => void chooseModel(x.id, m.id, true) }));
  });
  show({ title: "Select model", detail: "The AI that answers in this folder.", options: [...options, { label: "Download or add models…", hint: "Settings", run: () => run("models.open") }] });
}
export const pickAi = () => show({ title: "Which AI?", options: [
  ...(settings.value?.providers ?? []).map((x) => ({ label: personaOf(x).name, hint: statusOf(x).ready ? x.model : statusOf(x).text, on: layout.screen.value === "chat" && x.id === activeProvider.value?.id, run: () => void attempt(() => enterAi(x.id)) })),
  { label: "Claude Code", hint: "Your Claude account", run: () => run("claude.code") }, { label: "Together", hint: "All of them answer at once", run: () => run("together") }] });
const day = (t: number) => new Date(t).toDateString() === new Date().toDateString() ? new Date(t).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }) : new Date(t).toLocaleDateString(undefined, { day: "numeric", month: "short" });
export const when = day;
export const pickChat = () => show({ title: "Resume a chat", empty: "There are no earlier chats in this folder.", options: chats.value.filter((c) => c.provider !== "together").map((c) => ({ label: c.title, hint: day(c.updated), on: c.id === chat.value?.id, run: () => void attempt(() => openChat(c.id)) })) });
const pickThink = () => { const p = activeProvider.value; if (!p || !isLocal(p)) { toast("Only local models can be told how to think"); return; } show({ title: "How should it think?", options: (Object.keys(THINKS) as (keyof typeof THINKS)[]).map((t) => ({ label: THINKS[t][0], hint: THINKS[t][1], on: (p.think ?? "auto") === t, run: () => setThink(t) })) }); };
const setThink = (t: keyof typeof THINKS) => void updateSettings({ providers: settings.value!.providers.map((x) => x.id === activeProvider.value!.id ? { ...x, think: t } : x) });
export const nextThink = () => setThink(NEXT_THINK[activeProvider.value?.think ?? "auto"]);
const pickProject = () => { const open = projects.value, past = (settings.value?.recents ?? []).filter((r) => !open.some((p) => p.root === r));
  show({ title: "Go to a project", options: [...open.map((p) => ({ label: p.name, hint: { idle: p.root, working: "working", waiting: "needs your answer", done: "done" }[p.state], on: p.active, run: () => void attempt(() => call("projects:open", p.root)) })), ...past.map((r) => ({ label: r.split("/").pop()!, hint: r, run: () => void attempt(() => call("projects:open", r)) })), { label: "Open another folder…", run: () => run("folder.open") }] }); };
const pickRewind = () => show({ title: "Rewind", detail: "Puts the files back as they were before a message. The chat stays.", empty: "Nothing was edited in this chat.",
  options: items.value.flatMap((i) => i.kind === "user" && i.turn && editsSince(i.turn).length ? [{ label: i.text.split("\n")[0]!, hint: `${editsSince(i.turn).length} edits since then`, run: () => void attempt(() => rewind(i.turn!)) }] : []).reverse() });
export const pickEdits = () => { const list = changes.value.filter((c) => c.state === "applied" || c.state === "pending").reverse();
  show({ title: "Edits by the AI", detail: list.length ? "Choose one to look at it. It can be undone there." : undefined, empty: "Nothing was edited yet.", options: [
    ...(pending.value.length ? [{ label: "Accept all that wait", hint: `${pending.value.length}`, run: () => void attempt(() => resolveChanges("apply", pending.value.map((c) => c.id))) }] : []),
    ...list.map((c) => ({ label: c.path, hint: `+${c.additions} -${c.deletions}${c.state === "pending" ? " · waits for you" : ""}`, run: () => openChange(c.id, c.path) }))] }); };
const aboutUse = () => { const m = memory.value, u = usage.value, p = activeProvider.value;
  show({ title: "Status", options: [], empty: [`Umbra ${version}`, `Folder   ${workspace.value?.root ?? ""}`, `AI       ${p ? personaOf(p).name : ""}`, `Model    ${p?.model || "none chosen"}`, `May      ${POWERS[powerNow()][1].toLowerCase()}`, m ? `Memory   ${Math.round(m.used / m.room * 100)}% of ${m.room.toLocaleString()} tokens in use` : "", `Used     ${u.input.toLocaleString()} tokens read, ${u.output.toLocaleString()} written in this chat`].filter(Boolean).join("\n") }); };
const lastAnswer = () => { const t = items.value.findLast((i) => i.kind === "text"); if (t?.kind === "text") copy(t.text); else toast("There is no answer yet"); };
const thisChat = (what: (c: NonNullable<typeof chat.value>) => Promise<unknown>) => { const c = chat.value; if (c) void attempt(() => what(c)); else toast("This chat is still empty"); };

/** Everything that can be done from the message box by typing "/". */
export const COMMANDS: { name: string; also?: string; text: string; run(): void }[] = [
  { name: "help", text: "Show keys and what you can do", run: () => { help.value = true; } },
  { name: "new", also: "clear", text: "Start a new chat", run: () => run("ai.new") },
  { name: "resume", also: "chats", text: "Go on with an earlier chat", run: pickChat },
  { name: "search", text: "Search everything said in your chats", run: () => run("palette.chats") },
  { name: "model", text: "Choose the model", run: () => void pickModel() },
  { name: "ai", text: "Switch to another AI", run: pickAi },
  { name: "permissions", text: "Choose what it may do by itself", run: pickPower },
  { name: "think", text: "Choose how much it thinks first", run: pickThink },
  { name: "projects", text: "Go to another project", run: pickProject },
  { name: "open", text: "Open a folder", run: () => run("folder.open") },
  { name: "files", text: "Show the files", run: () => openView("explorer") },
  { name: "edits", also: "diff changes", text: "Look at what the AI edited", run: pickEdits },
  { name: "rewind", also: "undo", text: "Put files back as they were before a message", run: pickRewind },
  { name: "terminal", text: "Show the terminal", run: () => run("view.terminal") },
  { name: "browser", also: "preview web", text: "Show the web page", run: () => run("view.preview") },
  { name: "editor", text: "Switch to the code editor", run: () => run("view.layout") },
  { name: "tasks", text: "Things the AI does at a time", run: () => run("tasks.open") },
  { name: "models", text: "Download and manage local models", run: () => run("models.open") },
  { name: "claude", text: "Go to Claude Code", run: () => run("claude.code") },
  { name: "together", text: "Ask all AIs at once", run: () => run("together") },
  { name: "iphone", text: "Use Umbra from your iPhone", run: () => run("phone.open") },
  { name: "copy", text: "Copy the last answer", run: lastAnswer },
  { name: "rename", text: "Rename this chat", run: () => thisChat(async (c) => { const t = await prompt("Rename chat", { value: c.title, label: "Rename" }); if (t) await call("chats:rename", c.id, t); }) },
  { name: "export", text: "Save this chat as a document", run: () => thisChat(async (c) => { if (await call("chats:export", c.id)) toast("Chat exported", "ok"); }) },
  { name: "delete", text: "Delete this chat", run: () => thisChat(deleteChat) },
  { name: "status", also: "context usage", text: "Folder, model, memory and tokens", run: aboutUse },
  { name: "settings", also: "config", text: "Open Settings", run: () => run("settings.open") },
];


/** The list that opens when a message starts with "/". */
export function useCommands(text: string, put: (text: string) => void) {
  const [index, setIndex] = useState(0), [closed, setClosed] = useState<string | null>(null);
  const query = /^\/([^\s/]*)$/.exec(text)?.[1]?.toLowerCase();
  const all: { name: string; also?: string; text: string; run?(): void }[] = [...(settings.value?.prompts ?? []), ...COMMANDS];
  const rank = (c: (typeof all)[number]) => { const n = c.name.toLowerCase(); return n === query ? 0 : n.startsWith(query!) ? 1 : c.also?.split(" ").some((a) => a.startsWith(query!)) ? 2 : n.includes(query!) ? 3 : 9; };
  const found = query === undefined || closed === text ? [] : all.map((c, i) => [c, rank(c), i] as const).filter((x) => x[1] < 9).sort((a, b) => a[1] - b[1] || a[2] - b[2]).map((x) => x[0]);
  const choose = (p: (typeof all)[number]) => { setIndex(0); if (!p.run) return put(p.text); put(""); setTimeout(p.run, 30); };
  const at = Math.min(index, found.length - 1), from = Math.max(0, Math.min(at - 4, found.length - 9));
  return {
    menu: found.length > 0 && <div class="mentions" role="listbox" aria-label="Commands">{found.slice(from, from + 9).map((p) => <button key={p.name} role="option" aria-selected={p === found[at]} class={p === found[at] ? "active" : ""} onMouseDown={(e) => { e.preventDefault(); choose(p); }}><b>/{p.name}</b><span>{p.text}</span></button>)}{found.length > 9 && <small>↑↓ {at + 1} of {found.length}</small>}</div>,
    onKey(e: KeyboardEvent): boolean {
      if (!found.length) return false;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") setIndex((at + (e.key === "ArrowDown" ? 1 : -1) + found.length) % found.length);
      else if ((e.key === "Enter" && !e.shiftKey) || (e.key === "Tab" && !e.shiftKey)) choose(found[at]!);
      else if (e.key === "Escape") setClosed(text);
      else return false;
      e.preventDefault(); return true;
    },
  };
}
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
