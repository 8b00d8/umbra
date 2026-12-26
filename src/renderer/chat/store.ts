import { batch, computed, signal } from "@preact/signals";
import type { AgentEvent, Approval, Attachment, Change, ChatMode, PlanStep, StopReason, ToolStatus } from "../../shared/types";
import { call, on } from "../api";
import { layout, refreshGit, workspace } from "../state";
import { monaco, uriOf } from "../editor/monaco";
import { activeTab, dirty, openFile, saveAll, selection } from "../editor/tabs";
import { choose, confirm, toast, toastError } from "../ui/overlays";

export type Item =
  | { kind: "user"; text: string; attachments: Attachment[] }
  | { kind: "text"; text: string }
  | { kind: "thinking"; text: string }
  | { kind: "notice"; text: string }
  | { kind: "tool"; id: string; name: string; title: string; status: ToolStatus; summary: string; output: string }
  | { kind: "end"; reason: Exclude<StopReason, "done">; message?: string };

export const items = signal<Item[]>([]);
export const busy = signal(false);
export const activity = signal("");
export const plan = signal<PlanStep[]>([]);
export const approvals = signal<Approval[]>([]);
export const changes = signal<Change[]>([]);
export const pending = computed(() => changes.value.filter((c) => c.state === "pending"));
export const usage = signal({ input: 0, output: 0 });
export const mode = signal<ChatMode>("agent");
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
  const last = list.at(-1);
  const patchTool = (id: string, patch: (t: Extract<Item, { kind: "tool" }>) => Partial<Item>) => {
    const at = list.findLastIndex((i) => i.kind === "tool" && i.id === id);
    if (at >= 0) list[at] = { ...list[at], ...patch(list[at] as Extract<Item, { kind: "tool" }>) } as Item;
  };
  switch (e.type) {
    case "text": case "thinking":
      if (last?.kind === e.type) list[list.length - 1] = { ...last, text: last.text + e.delta } as Item;
      else list.push({ kind: e.type, text: e.delta });
      activity.value = e.type === "text" ? "Writing" : "Thinking";
      break;
    case "notice": list.push({ kind: "notice", text: e.text }); break;
    case "tool-start":
      list.push({ kind: "tool", id: e.id, name: e.name, title: e.title, status: "running", summary: "", output: "" });
      activity.value = e.name === "run_command" ? `Running ${e.title}` : e.title;
      break;
    case "tool-output": patchTool(e.id, (t) => ({ output: (t.output + e.chunk).slice(-20000) })); break;
    case "tool-end": patchTool(e.id, () => ({ status: e.status, title: e.title, summary: e.summary })); activity.value = "Thinking"; break;
    case "open-file": void openFile(e.path, e.line ? { lineNumber: e.line, column: 1 } : undefined); break;
    case "plan": plan.value = e.steps; break;
    case "approval": approvals.value = [...approvals.value, e.approval]; activity.value = "Waiting for you"; layout.chat.value = true; break;
    case "approval-closed": approvals.value = approvals.value.filter((a) => a.id !== e.id); break;
    case "usage": usage.value = { input: usage.value.input + e.input, output: usage.value.output + e.output }; break;
    case "end":
      busy.value = false; activity.value = ""; approvals.value = [];
      for (let i = 0; i < list.length; i++) { const t = list[i]!; if (t.kind === "tool" && t.status === "running") list[i] = { ...t, status: "cancelled", summary: "Cancelled" }; }
      if (e.reason !== "done") list.push({ kind: "end", reason: e.reason, message: e.message });
      refreshGit();
      break;
  }
}
on("ai:event", enqueue);
on("changes:updated", (list) => { changes.value = list; });

function problemsFor(path: string): string[] {
  return monaco.editor.getModelMarkers({ resource: uriOf(path) }).filter((m) => m.severity >= monaco.MarkerSeverity.Warning).map((m) => `${path}:${m.startLineNumber}: ${m.message}`);
}

export async function send(text: string, as: ChatMode = mode.value, extra: Attachment[] = attachments.value): Promise<boolean> {
  if (busy.value || !text.trim()) return false;
  if (!workspace.value) { toast("Open a folder first"); return false; }
  if (dirty.value.size && as === "agent") {
    const choice = await choose("Save before the assistant works?", `The assistant works with saved files. Unsaved: ${[...dirty.value].join(", ")}`, [{ label: "Save All and Send", value: "save", kind: "primary" }, { label: "Send Without Saving", value: "send" }]);
    if (!choice || (choice === "save" && !await saveAll())) return false;
  }
  const file = activeTab.value?.kind === "file" ? activeTab.value.path : undefined;
  batch(() => {
    items.value = [...items.value, { kind: "user", text, attachments: extra }];
    busy.value = true; activity.value = "Thinking"; attachments.value = []; layout.chat.value = true; mode.value = as;
    if (plan.value.every((s) => s.status === "completed")) plan.value = [];
  });
  try { await call("ai:send", { text, mode: as, activeFile: file, attachments: extra, problems: file ? problemsFor(file) : [] }); return true; }
  catch (error) { batch(() => { busy.value = false; activity.value = ""; items.value = [...items.value, { kind: "end", reason: "error", message: (error as Error).message }]; }); return true; }
}
export async function resume(): Promise<void> {
  if (busy.value) return;
  batch(() => { busy.value = true; activity.value = "Thinking"; items.value = items.value.filter((i, n, all) => !(i.kind === "end" && n === all.length - 1)); });
  await call("ai:continue");
}
export const cancel = () => void call("ai:cancel").catch(toastError);

export async function newChat(): Promise<void> {
  if (busy.value && !await confirm("Stop and start a new chat?", "The assistant is still working. Pending edits are kept for review.", "New Chat")) return;
  await call("ai:reset");
  clearChat();
  layout.chat.value = true; focusRequest.value++;
}
export function clearChat(): void {
  queue = [];
  batch(() => { items.value = []; plan.value = []; approvals.value = []; attachments.value = []; busy.value = false; activity.value = ""; usage.value = { input: 0, output: 0 }; });
}

export async function resolveChanges(action: "apply" | "reject" | "undo", ids: string[]): Promise<void> {
  if (!ids.length) return;
  const results = action === "undo" ? [await call("changes:undo", ids[0]!)] : await call(action === "apply" ? "changes:apply" : "changes:reject", ids);
  const failed = results.filter((c) => c.error);
  if (failed.length) toast(`${failed.length} of ${results.length} not ${action === "undo" ? "undone" : "written"}: ${failed[0]!.error}`, "error");
  refreshGit();
}

/** Sends a preset request about the selection (or whole file), or just attaches it when no text is given. */
export async function askAbout(text?: string, as?: ChatMode): Promise<void> {
  const chosen = selection();
  const file = activeTab.value?.kind === "file" ? activeTab.value.path : null;
  const about: Attachment[] = chosen ? [chosen] : text && file ? [{ path: file }] : [];
  layout.chat.value = true;
  if (text) { if (busy.value) { toast("The assistant is still working"); return; } await send(text, as, about); return; }
  attachments.value = [...attachments.value, ...about];
  focusRequest.value++;
}
