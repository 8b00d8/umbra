import { batch, computed, signal } from "@preact/signals";
import { applyEvent } from "../shared/chat";
import type { PhoneState, Started } from "../shared/phone";
import { keep, near, setAtHome } from "./near";
import { listen, type Stream } from "./stream";
import type { AgentEvent, Attachment, ProjectTab } from "../shared/types";

export type Link = "starting" | "unpaired" | "online" | "offline";
export const link = signal<Link>("starting");
export const state = signal<PhoneState | null>(null);
export const activity = signal("");
export const draft = signal(kept());
/** What was being typed when the page started again with a new version. */
function kept(): string { try { const t = sessionStorage.getItem("draft") ?? ""; sessionStorage.removeItem("draft"); return t; } catch { return ""; } }
export const attachments = signal<Attachment[]>([]);
export type Tab = "chat" | "files" | "changes" | "terminal";
export const tab = signal<Tab>("chat");
/** What the chat tab shows: the AI in use, all AIs together, or Claude Code. */
export const screen = signal<"ai" | "together" | "claude">(remembered("screen", "ai") as "ai");
export const note = signal<{ text: string; bad?: boolean; go?: string } | null>(null);
export const pending = computed(() => state.value?.changes.filter((c) => c.state === "pending") ?? []);

function remembered(key: string, fallback: string): string { try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; } }
function remember(key: string, value: string): void { try { localStorage.setItem(key, value); } catch { /* private browsing */ } }
export const setScreen = (s: typeof screen.value) => { screen.value = s; tab.value = "chat"; remember("screen", s); };

let project = remembered("project", ""), source: Stream | null = null, timer = 0;
export const currentProject = () => project;

let hide = 0;
export function say(text: string, bad = false, go?: string): void { note.value = { text, bad, go }; clearTimeout(hide); hide = window.setTimeout(() => { note.value = null; }, bad || go ? 7000 : 2500); }
export const attempt = async <T,>(run: () => Promise<T>): Promise<T | undefined> => { try { return await run(); } catch (error) { say((error as Error).message, true); return undefined; } };

export async function call(channel: string, ...args: unknown[]): Promise<any> {
  let res: Response;
  try { res = await fetch("/api/call", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ project, channel, args }) }); }
  catch { throw new Error("Your Mac cannot be reached right now"); }
  if (res.status === 401) { link.value = "unpaired"; throw new Error("This phone is not connected to Umbra"); }
  const reply = await res.json().catch(() => { throw new Error("Your Mac cannot be reached right now"); });
  if (!reply.ok) throw new Error(reply.error);
  return reply.value;
}

// Tokens arrive faster than the screen refreshes, so events are applied once per frame, in their order.
let queue: [string, any][] = [], frame = 0;
function receive(message: [string, any]): void { queue.push(message); frame ||= document.hidden ? window.setTimeout(flush, 60) : requestAnimationFrame(flush); }
function flush(): void {
  frame = 0;
  const all = queue; queue = [];
  batch(() => { for (const [event, payload] of all) apply(event, payload); });
}
function apply(event: string, payload: any): void {
  if (event === "sync") {
    const s = payload as PhoneState;
    if (link.value !== "online") learn();
    state.value = s; link.value = "online";
    if (s.root) { project = s.root; remember("project", project); }
    activity.value = s.busy ? activity.value || "Working" : "";
    if (screen.value === "claude" && !s.claude) setScreen("ai");
    return;
  }
  const s = state.value;
  if (event === "projects:news") { const n = payload as { root: string; name: string; state: string }; if (n.root !== project || document.hidden) say(n.state === "waiting" ? `${n.name} needs your answer` : `${n.name} is done`, false, n.root); return; }
  if (event === "claude:ended") { say(payload ? `Claude Code stopped: ${payload}` : "Claude Code has ended", !!payload); return; }
  if (!s) return;
  const set = (patch: Partial<PhoneState>) => { state.value = { ...state.value!, ...patch }; };
  const items = () => ({ ...state.value!.view, items: [...state.value!.view.items] });
  switch (event) {
    case "projects:changed": set({ projects: payload as ProjectTab[] }); break;
    case "changes:updated": set({ changes: payload }); break;
    case "group:updated": set({ group: payload }); break;
    case "chats:changed": set({ chats: payload, view: { ...s.view, meta: s.view.meta ? payload.find((c: any) => c.id === s.view.meta!.id) ?? s.view.meta : s.view.items.length ? payload[0] ?? null : null } }); break;
    case "chat:started": {
      const { item } = payload as Started, view = items();
      if (item?.kind === "user" && view.items.some((i) => i.kind === "user" && i.turn === item.turn)) return;
      if (item) view.items.push(item); else if (view.items.at(-1)?.kind === "end") view.items.pop();
      set({ view, busy: true, ...(item && { plan: [] }) }); activity.value = "Thinking"; break;
    }
    case "ai:event": {
      const e = payload as AgentEvent, view = items();
      applyEvent(view.items, e);
      set({ view });
      if (e.type === "text") activity.value = "Writing";
      if (e.type === "thinking" || e.type === "tool-end") activity.value = "Thinking";
      if (e.type === "tool-start") activity.value = e.title;
      if (e.type === "plan") set({ plan: e.steps });
      if (e.type === "approval") set({ approvals: [...state.value!.approvals, e.approval] });
      if (e.type === "approval-closed") set({ approvals: state.value!.approvals.filter((a) => a.id !== e.id) });
      if (e.type === "end") { set({ busy: false }); activity.value = ""; }
    }
  }
}

/** Through the website: keep up to date how to find the Mac at home, for when there is no internet. */
function learn(): void {
  if (!isSecureContext || location.hostname.endsWith(".ts.net")) return;
  void call("phone:near").then((n) => { if (n.at.length || !near.value) keep(n); }, () => { /* not through the website, or an older Umbra */ });
}
export function connect(): void {
  source?.close(); clearTimeout(timer); queue = [];
  if (document.hidden) return; // it connects when it is looked at
  const mine: Stream = source = listen(`/api/events?project=${encodeURIComponent(project)}`, (m) => { if (mine === source) receive(m); }, () => {
    if (mine !== source) return;
    if (link.value === "online" || link.value === "starting") link.value = "offline";
    // The browser does not say why it failed: ask once whether this phone is still allowed in.
    void fetch("/api/hello").then((r) => { if (mine === source && r.status === 401) link.value = "unpaired"; else retry(); }, retry);
  });
}
const retry = () => { clearTimeout(timer); if (link.value !== "unpaired") timer = window.setTimeout(connect, 1500); };
// Out of sight it hangs up, so that the Mac knows to send notifications. Coming back starts again from the current state.
document.addEventListener("visibilitychange", () => {
  if (link.value === "unpaired") return;
  if (document.hidden) { source?.close(); source = null; clearTimeout(timer); } else connect();
});
addEventListener("online", () => { if (link.value !== "unpaired") connect(); });

/** Lets this phone in, with the code from the Mac or the pass that the Home Screen app was installed with. */
export async function pair(by: { code: string } | { pass: string } | { near: string }): Promise<void> {
  const name = /iPhone/.test(navigator.userAgent) ? "iPhone" : /iPad/.test(navigator.userAgent) ? "iPad" : /Android/.test(navigator.userAgent) ? "Android phone" : "Browser";
  const res = await fetch("/api/pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...by, name }) }).catch(() => { throw new Error("Your Mac cannot be reached right now"); });
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? "Your Mac cannot be reached right now");
  if ("near" in by) setAtHome();
  // The page starts again, so that adding it to the Home Screen brings the sign-in along.
  location.replace("/");
}
export function goTo(root: string): void { if (root === project && state.value?.root === root) return; project = root; attachments.value = []; draft.value = ""; state.value = null; activity.value = ""; remember("project", root); connect(); }

export async function send(text: string, mode: "agent" | "ask" = "agent"): Promise<void> {
  const s = state.value;
  if (!s || s.busy || !text.trim()) return;
  const files = attachments.value;
  draft.value = ""; attachments.value = [];
  try { await call("ai:send", { text, mode, turn: Math.random().toString(36).slice(2) + Date.now().toString(36), attachments: files }); }
  catch (error) { draft.value ||= text; attachments.value = files; say((error as Error).message, true); }
}
/** Switches to an AI. It keeps the chat it had in this project. */
export async function useAi(id: string): Promise<void> { if (state.value?.ai !== id) await call("chats:enter", id); setScreen("ai"); }
