import { batch, computed, signal } from "@preact/signals";
import { applyEvent } from "../shared/chat";
import type { PhoneProject, PhoneState, Started } from "../shared/phone";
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
/** The start screen with all projects, or one of them. */
export const place = signal<"home" | "project">(sessionPlace());
function sessionPlace(): "home" | "project" { try { return sessionStorage.getItem("place") === "project" ? "project" : "home"; } catch { return "home"; } }
/** What is being written on the other of the two screens. */
let aside: { text: string; files: Attachment[] } = { text: "", files: [] };
const setPlace = (to: "home" | "project") => { if (to !== place.value) { const now = { text: draft.value, files: attachments.value }; draft.value = aside.text; attachments.value = aside.files; aside = now; } place.value = to; try { sessionStorage.setItem("place", to); } catch { /* private browsing */ } };
/** A project is a page of its own, so that swiping back leaves it. */
export function enter(): void { if (place.value !== "project") { setPlace("project"); history.pushState({ project: true }, ""); } }
export function leave(): void { if (history.state?.project) history.back(); else { setPlace("home"); void look(); } }
addEventListener("popstate", () => { if (!history.state?.project) { setPlace("home"); void look(); } else setPlace("project"); });

/** All projects with their newest chats. What was known last is shown at once when the app opens. */
export const projects = signal<PhoneProject[]>(JSON.parse(remembered("projects", "[]")));
let looking = 0;
export function look(soon = 0): void { clearTimeout(looking); looking = window.setTimeout(() => { if (link.value === "online") call("phone:projects").then((l) => { projects.value = l; remember("projects", JSON.stringify(l.map((p: PhoneProject) => ({ ...p, state: "idle" })))); }, () => { /* the old list stays */ }); }, soon); }
export const forget = () => { for (const k of ["projects", "project", "screen"]) try { localStorage.removeItem(k); } catch { /* nothing was kept */ } projects.value = []; };

/** The work on the current message, for the line that says what the AI does. `more` is an estimate until the model counts it. */
export const work = signal({ since: 0, written: 0, more: 0 });
/** Written while the AI was busy. They are sent one after the other. */
export const queued = signal<string[]>([]);
/** Every line of every step and thought is shown. */
export const all = signal(remembered("all", "") === "1");
export const toggleAll = () => { all.value = !all.value; remember("all", all.value ? "1" : ""); };
export type Tab = "chat" | "files" | "changes" | "terminal";
export const tab = signal<Tab>("chat");
/** What the chat tab shows: the AI in use, all AIs together, or Claude Code. */
export const screen = signal<"ai" | "together" | "claude">(remembered("screen", "ai") as "ai");
export const note = signal<{ text: string; bad?: boolean; go?: string } | null>(null);
export const pending = computed(() => state.value?.changes.filter((c) => c.state === "pending") ?? []);

function remembered(key: string, fallback: string): string { try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; } }
function remember(key: string, value: string): void { try { localStorage.setItem(key, value); } catch { /* private browsing */ } }
export const setScreen = (s: typeof screen.value) => { screen.value = s; tab.value = "chat"; remember("screen", s); };

/** What to do when a project that is being opened is here. */
let wanted: { root: string; then(): Promise<unknown> } | null = null;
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
    if (link.value !== "online") { setTimeout(learn, 0); look(50); }
    if (s.running && (!state.value?.busy || state.value.root !== s.root || !work.value.since)) work.value = { since: Date.now() - s.running.ms, written: s.running.tokens, more: 0 };
    state.value = s; link.value = "online";
    if (s.root) { project = s.root; remember("project", project); }
    activity.value = s.busy ? activity.value || "Working" : "";
    if (screen.value === "claude" && !s.claude) setScreen("ai");
    if (s.root && wanted && wanted.root === s.root) { const w = wanted; wanted = null; void attempt(w.then); } else if (!s.busy) next();
    return;
  }
  const s = state.value;
  if (event === "projects:news") { const n = payload as { root: string; name: string; state: string }; if (n.root !== project || document.hidden) say(n.state === "waiting" ? `${n.name} needs your answer` : `${n.name} is done`, false, n.root); return; }
  if (event === "claude:ended") { say(payload ? `Claude Code stopped: ${payload}` : "Claude Code has ended", !!payload); return; }
  if (!s) return;
  const set = (patch: Partial<PhoneState>) => { state.value = { ...state.value!, ...patch }; };
  const items = () => ({ ...state.value!.view, items: [...state.value!.view.items] });
  switch (event) {
    case "projects:changed": set({ projects: payload as ProjectTab[] }); projects.value = projects.value.map((p) => ({ ...p, state: (payload as ProjectTab[]).find((x) => x.root === p.root)?.state ?? "idle" })); if (place.value === "home") look(300); break;
    case "changes:updated": set({ changes: payload }); break;
    case "group:updated": set({ group: payload }); break;
    case "chats:changed": set({ chats: payload, view: { ...s.view, meta: s.view.meta ? payload.find((c: any) => c.id === s.view.meta!.id) ?? s.view.meta : s.view.items.length ? payload[0] ?? null : null } }); break;
    case "chat:started": {
      const { item } = payload as Started, view = items();
      if (item?.kind === "user" && view.items.some((i) => i.kind === "user" && i.turn === item.turn)) return;
      if (item) view.items.push(item); else if (view.items.at(-1)?.kind === "end") view.items.pop();
      set({ view, busy: true, ...(item && { plan: [] }) }); activity.value = "Thinking"; work.value = { since: Date.now(), written: 0, more: 0 }; break;
    }
    case "ai:event": {
      const e = payload as AgentEvent, view = items();
      applyEvent(view.items, e);
      set({ view });
      if (e.type === "text") activity.value = "Writing";
      if (e.type === "text" || e.type === "thinking") work.value = { ...work.value, more: work.value.more + e.delta.length / 4 };
      if (e.type === "usage") work.value = { ...work.value, written: work.value.written + e.output, more: 0 };
      if (e.type === "thinking" || e.type === "tool-end") activity.value = "Thinking";
      if (e.type === "tool-start") activity.value = e.title;
      if (e.type === "plan") set({ plan: e.steps });
      if (e.type === "approval") set({ approvals: [...state.value!.approvals, e.approval] });
      if (e.type === "approval-closed") set({ approvals: state.value!.approvals.filter((a) => a.id !== e.id) });
      if (e.type === "end") {
        set({ busy: false }); activity.value = "";
        if (e.reason === "done") next(); else if (queued.value.length) { draft.value = [...queued.value, draft.value].filter(Boolean).join("\n"); queued.value = []; }
      }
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
export function goTo(root: string): void { if (root === project && state.value?.root === root) return; project = root; if (place.value === "home") aside = { text: "", files: [] }; else { attachments.value = []; draft.value = ""; } queued.value = []; state.value = null; activity.value = ""; remember("project", root); connect(); }
/** Opens a project, and does something there once it is here. */
export function visit(root: string, then?: () => Promise<unknown>): void {
  wanted = null;
  if (root === project && state.value?.root === root) { enter(); if (then) void attempt(then); return; }
  wanted = then ? { root, then } : null; goTo(root); tab.value = "chat"; enter();
}
export function visitChat(root: string, c: { id: string; provider: string }): void {
  visit(root, async () => {
    tab.value = "chat"; setScreen(c.provider === "together" ? "together" : "ai");
    if (c.provider === "together") { if (state.value!.group.meta?.id !== c.id) await call("group:open", c.id); } else if (state.value!.view.meta?.id !== c.id) await call("chats:open", c.id);
  });
}
export const newChat = async () => { tab.value = "chat"; if (screen.value === "together") await call("group:open", null); else { if (screen.value === "claude") setScreen("ai"); if (state.value!.view.items.length) await call("chats:new"); } };

const turn = () => Math.random().toString(36).slice(2) + Date.now().toString(36);
export async function send(text: string, mode: "agent" | "ask" = "agent"): Promise<void> {
  const s = state.value;
  if (!s || !text.trim()) return;
  if (s.busy) { queued.value = [...queued.value, text]; draft.value = ""; return; }
  const files = attachments.value, own = /^!\s*(\S[\s\S]*)/.exec(text)?.[1];
  draft.value = ""; attachments.value = [];
  try { if (own) await call("ai:shell", own); else await call("ai:send", { text, mode, turn: turn(), attachments: files }); }
  catch (error) { draft.value ||= text; attachments.value = files; say((error as Error).message, true); }
}
let going = false;
function next(): void { const [first, ...rest] = queued.value; if (first === undefined || going) return; going = true; queued.value = rest; setTimeout(() => void send(first).finally(() => { going = false; }), 0); }
/** Switches to an AI. It keeps the chat it had in this project. */
export async function useAi(id: string): Promise<void> { if (state.value?.ai !== id) await call("chats:enter", id); setScreen("ai"); }
