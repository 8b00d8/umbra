import { batch, computed, signal } from "@preact/signals";
import { applyEvent } from "../../shared/chat";
import type { Intent } from "../../shared/guide";
import { known, unfold } from "../../shared/paste";
import type { JobInfo, AgentEvent, Approval, Attachment, Change, ChatItem, ChatMeta, ChatMode, ChatView, PlanStep } from "../../shared/types";
import { call, on } from "../api";
import { layout, refreshGit, settings, workspace } from "../state";
import { monaco, uriOf } from "../editor/monaco";
import { activeTab, dirty, saveAll, selection } from "../editor/tabs";
import { checkClaude, loadGroup, openGroup, TOGETHER } from "./group";
import { attempt, choose, confirm, prompt, toast, toastError, type MenuItem } from "../ui/overlays";

export type Item = ChatItem;

export const items = signal<Item[]>([]);
/** The saved chat that is open; null for a new one. */
export const chat = signal<ChatMeta | null>(null);
export const chats = signal<ChatMeta[]>([]);
export const busy = signal(false);
export const activity = signal("");
export const plan = signal<PlanStep[]>([]);
export const approvals = signal<Approval[]>([]);
export const changes = signal<Change[]>([]);
export const pending = computed(() => changes.value.filter((c) => c.state === "pending"));
/** Written while the AI was busy. They are sent one after the other. */
export const queued = signal<string[]>([]);
export const usage = signal({ input: 0, output: 0 });
/** The work on the current message: when it began, and how much was written. `more` is an estimate until the model counts it. */
export const work = signal({ since: 0, written: 0, more: 0 });
/** How full a local model's memory is. */
export const memory = signal<{ used: number; room: number } | null>(null);
/** A list to choose from, in the place of the message box. */
export interface Pick { title: string; detail?: string; empty?: string; options: { label: string; hint?: string; on?: boolean; run(): void }[]; /** Text to read above the options. */ text?: string }
export const picker = signal<Pick | null>(null);
const begin = () => { suggestion.value = ""; work.value = { since: Date.now(), written: 0, more: 0 }; };
export const mode = signal<ChatMode>("agent");
/** Commands in the background, and whether one is running that could go there. */
export const jobs = signal<{ waiting: boolean; jobs: JobInfo[] }>({ waiting: false, jobs: [] });
on("jobs:changed", (j) => { jobs.value = j; });
/** What the user may want to say next. Tab puts it into the box. */
export const suggestion = signal("");
async function suggest(): Promise<void> { const mine = items.value; const text = await call("ai:suggest").catch(() => null); if (text && !busy.value && items.value === mine) suggestion.value = text; }
export const attachments = signal<Attachment[]>([]);
export const draft = signal("");
/** Incremented to move focus into the message box. */
export const focusRequest = signal(0);

// Tokens arrive far faster than the screen refreshes, so events are applied once per frame.
let queue: AgentEvent[] = [];
let frame = 0;
function enqueue(event: AgentEvent) {
  queue.push(event);
  // A hidden window gets no animation frames; fall back to a timer.
  frame ||= document.hidden ? window.setTimeout(flush, 50) : requestAnimationFrame(flush);
}
function flush() {
  frame = 0;
  const events = queue; queue = [];
  batch(() => {
    const list = [...items.value];
    for (const e of events) apply(list, e);
    items.value = list;
  });
}
function apply(list: Item[], e: AgentEvent): void {
  applyEvent(list, e);
  switch (e.type) {
    case "text": case "thinking": activity.value = e.type === "text" ? "Writing" : "Thinking"; work.value = { ...work.value, more: work.value.more + e.delta.length / 4 }; break;
    case "tool-start": activity.value = e.name === "run_command" ? `Running ${e.title}` : e.title; break;
    case "tool-end": activity.value = "Thinking"; break;
    case "plan": plan.value = e.steps; break;
    case "approval": approvals.value = [...approvals.value, e.approval]; activity.value = "Waiting for you"; layout.chat.value = true; break;
    case "approval-closed": approvals.value = approvals.value.filter((a) => a.id !== e.id); break;
    case "mode": mode.value = e.mode; break;
    case "usage": usage.value = { input: usage.value.input + e.input, output: usage.value.output + e.output }; work.value = { ...work.value, written: work.value.written + e.output, more: 0 };
      if (e.room) memory.value = { used: e.input + e.output, room: e.room };
      break;
    case "end":
      // What waited is sent now. After a stop or an error it goes back to the message box instead.
      if (queued.value.length) {
        const [next, ...rest] = queued.value;
        if (e.reason === "done") { queued.value = rest; setTimeout(() => void send(next!), 0); }
        else { draft.value = [...queued.value, draft.value].filter(Boolean).join("\n"); queued.value = []; }
      }
      busy.value = false; activity.value = ""; approvals.value = []; refreshGit();
      if (!queued.value.length && settings.value?.suggestions) setTimeout(() => void suggest(), 0);
      break;
  }
}
on("ai:event", enqueue);
// Sent from a phone: this window follows. What it sent itself is already here.
on("chat:started", ({ item }) => {
  if (item?.kind === "user" && item.turn && items.value.some((i) => i.kind === "user" && i.turn === item.turn)) return;
  if (!item && busy.value) return;
  flush();
  batch(() => { items.value = item ? [...items.value, item] : items.value.filter((i, n, all) => !(i.kind === "end" && n === all.length - 1)); if (item) plan.value = []; busy.value = true; activity.value = "Thinking"; begin(); });
});
on("chat:opened", ({ view, ai }) => {
  const { chat: shown, screen } = layout, was = [shown.value, screen.value] as const;
  entered = ai; display(view); shown.value = was[0]; screen.value = was[1];
  void call("settings:get").then((s) => { settings.value = s; });
});
on("changes:updated", (list) => { changes.value = list; });

function problemsFor(path: string): string[] {
  return monaco.editor.getModelMarkers({ resource: uriOf(path) }).filter((m) => m.severity >= monaco.MarkerSeverity.Warning).map((m) => `${path}:${m.startLineNumber}: ${m.message}`);
}

export async function send(typed: string, as: ChatMode = mode.value, extra: Attachment[] = attachments.value, intent?: Intent): Promise<boolean> {
  const text = unfold(typed), shown = text === typed ? undefined : typed;
  if (busy.value || !text.trim()) return false;
  if (/^!\s*\S/.test(text)) return shell(text.replace(/^!\s*/, ""));
  if (!workspace.value) { toast("Open a folder first"); return false; }
  if (dirty.value.size && as === "agent") {
    const choice = await choose("Save before the AI works?", `The AI works with saved files. Unsaved: ${[...dirty.value].join(", ")}`, [{ label: "Save All and Send", value: "save", kind: "primary" }, { label: "Send Without Saving", value: "send" }]);
    if (!choice || (choice === "save" && !await saveAll())) return false;
  }
  const file = activeTab.value?.kind === "file" ? activeTab.value.path : undefined;
  const turn = crypto.randomUUID();
  batch(() => {
    items.value = [...items.value, { kind: "user", text, shown, attachments: extra, turn, at: Date.now(), model: settings.value?.providers.find((p) => p.id === settings.value!.activeProvider)?.model }];
    busy.value = true; activity.value = "Thinking"; begin(); attachments.value = []; layout.chat.value = true; layout.screen.value = "chat"; mode.value = as;
    plan.value = [];
  });
  try { await call("ai:send", { text, mode: as, activeFile: file, attachments: extra, problems: file ? problemsFor(file) : [], turn, intent, shown }); return true; }
  catch (error) { batch(() => { busy.value = false; activity.value = ""; items.value = [...items.value, { kind: "end", reason: "error", message: (error as Error).message }]; }); return true; }
}
/** A command the user typed with "!". It runs at once, and the AI sees what came of it. */
async function shell(command: string): Promise<boolean> {
  if (!workspace.value) { toast("Open a folder first"); return false; }
  layout.chat.value = true; layout.screen.value = "chat";
  try { await call("ai:shell", command); return true; } catch (error) { toastError(error); return false; }
}
/** The user says what a message was about: it is asked again that way, and Umbra's own model remembers it. */
export async function correct(item: Extract<Item, { kind: "user" }>, intent: Intent): Promise<void> {
  if (busy.value) { queued.value = []; await call("ai:cancel"); for (let i = 0; busy.value && i < 100; i++) await new Promise((r) => setTimeout(r, 50)); }
  await send(item.text, mode.value, [], intent);
}
export async function resume(): Promise<void> {
  if (busy.value) return;
  batch(() => { busy.value = true; activity.value = "Thinking"; begin(); items.value = items.value.filter((i, n, all) => !(i.kind === "end" && n === all.length - 1)); });
  await call("ai:continue");
}
export const cancel = () => void call("ai:cancel").catch(toastError);

function display(view: ChatView): void {
  clearChat();
  batch(() => { chat.value = view.meta; items.value = view.items; layout.chat.value = true; layout.screen.value = "chat"; });
}
/** Asks before stopping an AI that is working. False means the user wants it to go on. */
async function mayLeave(): Promise<boolean> {
  if (!busy.value) return true;
  if (!await confirm("Stop the AI?", "It is still working. The chat so far is saved, and edits you have not reviewed stay in the list.", "Stop")) return false;
  await call("ai:cancel");
  for (let i = 0; busy.value && i < 100; i++) await new Promise((r) => setTimeout(r, 50));
  return !busy.value;
}
export async function newChat(): Promise<void> {
  if (!await mayLeave()) return;
  display(await call("chats:new"));
  focusRequest.value++;
}
export async function openChat(id: string): Promise<void> {
  if (chats.value.find((c) => c.id === id)?.provider === TOGETHER) return openGroup(id);
  if (chat.value?.id === id) { layout.screen.value = "chat"; layout.chat.value = true; return; }
  if (!await mayLeave()) return;
  const view = await call("chats:open", id);
  settings.value = await call("settings:get"); // the chat may belong to another AI
  entered = settings.value.activeProvider;
  display(view);
}
/** Switches to an AI's own space, where its last chat is waiting. */
export async function enterAi(provider: string): Promise<void> {
  if (entered === provider && workspace.value) { layout.screen.value = "chat"; layout.chat.value = true; focusRequest.value++; return; }
  if (!workspace.value) { settings.value = await call("settings:set", { activeProvider: provider }); return; }
  if (!await mayLeave()) return;
  const view = await call("chats:enter", provider);
  settings.value = await call("settings:get"); entered = provider;
  display(view); focusRequest.value++;
}
/** The AI whose space is open in this folder; null until one is. */
let entered: string | null = null;
/** Called when a folder opens: brings back the chats that belong to it. */
export async function enterProject(): Promise<void> {
  entered = null;
  const screen = layout.screen.value;
  chats.value = await call("chats:list");
  void call("jobs:list").then((j) => { jobs.value = j; }, () => {});
  void checkClaude(); await loadGroup();
  const provider = settings.value!.activeProvider, view = await call("chats:enter", provider);
  display(view); layout.screen.value = screen; entered = provider;
}
export async function deleteChat(meta: ChatMeta): Promise<void> {
  if (!await confirm("Delete this chat?", `"${meta.title}" is deleted for good. Your files are not affected.`, "Delete", true)) return;
  const current = chat.value?.id === meta.id;
  await call("chats:delete", meta.id);
  if (current) display({ meta: null, items: [] });
}
/** What can be done with a saved chat, for its menu. */
export const chatMenu = (meta: ChatMeta): MenuItem[] => [
  { label: "Rename…", run: () => void attempt(async () => { const title = await prompt("Rename chat", { value: meta.title, label: "Rename" }); if (title) await call("chats:rename", meta.id, title); }) },
  { label: "Export…", run: () => void attempt(async () => { if (await call("chats:export", meta.id)) toast("Chat exported", "ok"); }) },
  "-", { label: "Delete…", danger: true, run: () => void attempt(() => deleteChat(meta)) }];
on("chats:changed", (list) => {
  chats.value = list;
  if (chat.value) chat.value = list.find((c) => c.id === chat.value!.id) ?? chat.value;
  if (!chat.value && items.value.length) chat.value = list[0] ?? null; // the new chat was just saved for the first time
});
export function clearChat(): void {
  queue = [];
  batch(() => { items.value = []; chat.value = null; plan.value = []; approvals.value = []; attachments.value = []; queued.value = []; busy.value = false; activity.value = ""; usage.value = { input: 0, output: 0 }; memory.value = null; picker.value = null; suggestion.value = ""; });
}

export async function resolveChanges(action: "apply" | "reject" | "undo", ids: string[]): Promise<void> {
  if (!ids.length) return;
  const results = action === "undo" ? [await call("changes:undo", ids[0]!)] : await call(action === "apply" ? "changes:apply" : "changes:reject", ids);
  const failed = results.filter((c) => c.error);
  if (failed.length) toast(`${failed.length} of ${results.length} not ${action === "undo" ? "undone" : "written"}: ${failed[0]!.error}`, "error");
  refreshGit();
}

/** The edits made since a message, newest first. Only those of the open chat are known. */
export function editsSince(turn: string | undefined): Change[] {
  if (!turn) return [];
  const turns = items.value.flatMap((i) => i.kind === "user" && i.turn ? [i.turn] : []), later = new Set(turns.slice(turns.indexOf(turn)));
  return turns.includes(turn) ? changes.value.filter((c) => c.turn && later.has(c.turn) && (c.state === "applied" || c.state === "pending")).reverse() : [];
}
/** What the user wrote, as it goes back into the box. */
export const asTyped = (i: Extract<Item, { kind: "user" }>): string => i.shown && known(i.shown) ? i.shown : i.text;
/** Takes back a message and all that came after it. The message returns to the box, to be said differently. */
export async function backTo(turn: string): Promise<void> {
  const item = items.value.find((i) => i.kind === "user" && i.turn === turn);
  if (busy.value || item?.kind !== "user") return;
  display(await call("chats:back", turn));
  draft.value = asTyped(item); attachments.value = item.attachments.filter((a) => !a.startLine); focusRequest.value++;
}
/** Puts the files back as they were before a message. Stops at the first file that cannot be restored, and says so. True when all are back. */
export async function rewind(turn: string, sure = false): Promise<boolean> {
  const edits = editsSince(turn), applied = edits.filter((c) => c.state === "applied"), waiting = edits.filter((c) => c.state === "pending");
  const files = [...new Set(edits.map((c) => c.path))];
  if (busy.value || !files.length) return false;
  if (!sure && !await confirm("Undo everything since this message?", `${files.length === 1 ? "This file goes" : "These files go"} back to how ${files.length === 1 ? "it was" : "they were"} before it:\n${files.join("\n")}\n\nThe chat stays. Things done by commands are not undone.`, "Undo Edits", true)) return false;
  if (waiting.length) await call("changes:reject", waiting.map((c) => c.id));
  let done = 0;
  for (const c of applied) {
    const result = await call("changes:undo", c.id);
    if (result.state !== "undone") { refreshGit(); toast(`Stopped after ${done} of ${applied.length} edits. ${result.error ?? `${c.path} could not be restored`}`, "error"); return false; }
    done++;
  }
  refreshGit(); toast(files.length === 1 ? `${files[0]} is back as it was` : `${files.length} files are back as they were`, "ok"); return true;
}

/** Sends a preset request about the selection (or whole file), or just attaches it when no text is given. */
export async function askAbout(text?: string, as?: ChatMode): Promise<void> {
  const chosen = selection();
  const file = activeTab.value?.kind === "file" ? activeTab.value.path : null;
  const about: Attachment[] = chosen ? [chosen] : text && file ? [{ path: file }] : [];
  layout.chat.value = true; layout.screen.value = "chat";
  if (text) { if (busy.value) { toast("The AI is still working"); return; } await send(text, as, about); return; }
  attachments.value = [...attachments.value, ...about];
  focusRequest.value++;
}
