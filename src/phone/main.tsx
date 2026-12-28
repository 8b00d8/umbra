import "@fontsource-variable/jetbrains-mono";
import "@xterm/xterm/css/xterm.css";
import "./styles.css";
import { render, type ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { signal } from "@preact/signals";
import { ArrowUp, ArrowUpCircle, Bell, BellOff, Check, ChevronDown, ChevronLeft, ChevronRight, Circle, CircleDot, File, Folder, GitCompare, LoaderCircle, LogOut, MessageSquare, Paperclip, Plus, Share, SquareTerminal, Square, Trash2, X } from "lucide-preact";
import { NEXT_THINK, THINKS, callOf, changeOf, sizeOf } from "../shared/chat";
import { diff, type Row } from "../shared/diff";
import { CHOICES, INTENTS, type Intent } from "../shared/guide";
import { markdown } from "../shared/markdown";
import { CLAUDE_CODE, personaOf, type Persona } from "../shared/personas";
import type { Approval, ApprovalDecision, Change, ChatItem, Entry, FileData, GroupAnswer, ModelInfo } from "../shared/types";
import { apple, installed, notify, start, turnOff, turnOn } from "./device";
import { atHome, doors, keep, near } from "./near";
import { PhotoButton } from "./PhotoButton";
import { Term } from "./Term";
import { UpdateBar, Updates, updateText, updating } from "./Update";
import { activity, attachments, attempt, call, connect, draft, goTo, link, note, pair, pending, say, screen, send, setScreen, state, tab, useAi, type Tab } from "./store";

const copy = (text: string) => { // the modern way needs https, which a home network does not have
  const t = document.createElement("textarea"); t.value = text; t.style.position = "fixed"; t.style.opacity = "0"; document.body.append(t); t.select();
  say(document.execCommand("copy") ? "Copied" : "Copying is not possible here"); t.remove();
};
const FILE = /^([\w@.\-/ ]+\.\w{1,10})(?::(\d+)(?:-\d+)?)?$/;
const openPath = signal<string | null>(null);
const showFile = (path: string) => { openPath.value = path; tab.value = "files"; };
const Markdown = markdown({
  Code: ({ text }) => { const m = FILE.exec(text); return m && m[1]!.includes("/") ? <code class="to" onClick={() => showFile(m[1]!)}>{text}</code> : <code>{text}</code>; },
  Link: ({ url, children }) => /^https?:\/\//.test(url) ? <a href={url} target="_blank" rel="noreferrer noopener">{children}</a> : <span>{children}</span>,
  CodeBlock: ({ code, language }) => <div class="codeblock"><header><span>{language || "text"}</span><button onClick={() => copy(code)}>Copy</button></header><pre>{code}</pre></div>,
});
const Avatar = ({ of, size = 24 }: { of: Persona; size?: number }) => <span class="mark" style={{ width: `${size}px`, height: `${size}px`, fontSize: `${size * 0.44}px`, "--ai": of.color }} aria-hidden="true">{of.mark}</span>;
const TOGETHER: Persona = { name: "Together", color: "#a78bfa", mark: "∞", about: "Every AI answers the same question.", starters: [] };

// ---- sheets ----------------------------------------------------------------
const sheet = signal<{ title: string; body: () => ComponentChildren } | null>(null);
const close = () => { sheet.value = null; };
function Sheet() {
  const s = sheet.value;
  useEffect(() => { if (s) (document.activeElement as HTMLElement | null)?.blur(); }, [s]);
  if (!s) return null;
  return <div class="shade" onClick={(e) => { if (e.target === e.currentTarget) close(); }}><div class="sheet" role="dialog" aria-label={s.title}><header><b>{s.title}</b><button class="icon" aria-label="Close" onClick={close}><X size={18} /></button></header><div class="scroll">{s.body()}</div></div></div>;
}
const Line = ({ icon, title, detail, on, end, run }: { icon?: ComponentChildren; title: string; detail?: string; on?: boolean; end?: ComponentChildren; run(): void }) =>
  <button class={`line-row ${on ? "on" : ""}`} onClick={run}>{icon}<span><b>{title}</b>{detail && <small>{detail}</small>}</span>{end ?? (on && <Check size={17} />)}</button>;

/** What reached Downloads while the Mac sat in the back is found now. */
const showUpdates = () => { sheet.value = { title: "Update Umbra", body: () => <Updates /> }; void call("phone:look").catch(() => {}); };
const STATES = { idle: "", working: "Working", waiting: "Needs your answer", done: "Done" };
function Projects() {
  const s = state.value;
  if (!s) return null;
  const other = s.recents.filter((r) => !s.projects.some((p) => p.root === r));
  const go = (root: string) => { close(); goTo(root); };
  return <>
    {s.projects.map((p) => <Line key={p.root} icon={<i class={`dot ${p.state}`} />} title={p.name} detail={STATES[p.state] || p.root} on={p.root === s.root} run={() => go(p.root)} />)}
    {other.length > 0 && <h3>Recent</h3>}
    {other.map((r) => <Line key={r} icon={<Folder size={16} />} title={r.split("/").pop()!} detail={r} run={() => go(r)} />)}
    <h3>Without a project</h3>
    <Line icon={<Folder size={16} />} title="Umbra folder" detail="For chatting about anything" run={() => void attempt(async () => { const root = await call("phone:home"); if (root) go(root); })} />
    <h3>This phone</h3>
    <Notifications />
    <Line icon={<ArrowUpCircle size={16} />} title="Update Umbra" detail={updateText()} run={showUpdates} />
    <Line icon={<LogOut size={16} />} title="Disconnect this phone" detail={location.host} run={() => { if (confirm("Disconnect this phone? You need a new code from your Mac to come back.")) void attempt(async () => { await call("phone:leave"); keep(null); close(); link.value = "unpaired"; }); }} />
  </>;
}
const WHY = { "needs-https": "They need your Cloudflare website. On your Mac: Settings, iPhone, Anywhere: Cloudflare.", "needs-install": "Add Umbra to the Home Screen first: tap Share, then Add to Home Screen.", blocked: "Blocked. Allow them in the iPhone's Settings, Notifications, Umbra.", unsupported: "This browser cannot show them." };
function Notifications() {
  const n = notify.value, on = n === "on", can = on || n === "off";
  return <Line icon={on ? <Bell size={16} /> : <BellOff size={16} />} title="Notifications" detail={can ? "When an AI is done or needs your answer" : WHY[n]} end={can ? <i class={`switch ${on ? "on" : ""}`} aria-label={on ? "On" : "Off"} /> : <span />} run={() => { if (can) void attempt(on ? turnOff : turnOn); }} />;
}
let hidden = false; try { hidden = !!localStorage.getItem("tip"); } catch { /* private browsing */ }
const noTip = signal(hidden);
/** One suggestion at a time, on the empty first screen, until it is followed or put away. */
function Tip() {
  if (atHome) return null; // the app is on the Home Screen already
  const install = apple && !installed, ask = !install && notify.value === "off";
  if (noTip.value || !(install || ask)) return null;
  return <div class="tip">{install ? <Share size={17} /> : <Bell size={17} />}<p>{install ? <><b>Make it an app</b>Tap Share, then Add to Home Screen.</> : <><b>Know when it is done</b>Get a notification when an AI finishes or needs you.</>}</p>
    {ask && <button class="btn primary" onClick={() => void attempt(turnOn)}>Turn on</button>}<button class="icon" aria-label="Not now" onClick={() => { noTip.value = true; try { localStorage.setItem("tip", "1"); } catch { /* private browsing */ } }}><X size={16} /></button></div>;
}
function Ais() {
  const s = state.value;
  if (!s) return null;
  const pick = (run: () => unknown) => { close(); void attempt(async () => { await run(); }); };
  const ready = s.ais.filter((a) => a.ready || a.local), rest = s.ais.filter((a) => !a.ready && !a.local);
  return <>
    {s.claude && <Line icon={<Avatar of={CLAUDE_CODE} />} title="Claude Code" detail="Your Claude account" on={screen.value === "claude"} run={() => pick(() => setScreen("claude"))} />}
    <Line icon={<Avatar of={TOGETHER} />} title="Together" detail="Ask all of them at once" on={screen.value === "together"} run={() => pick(() => setScreen("together"))} />
    {ready.map((a) => <Line key={a.id} icon={<Avatar of={personaOf(a)} />} title={personaOf(a).name} detail={a.model || "Choose a model"} on={screen.value === "ai" && s.ai === a.id} run={() => pick(() => useAi(a.id))}
      end={screen.value === "ai" && s.ai === a.id ? <span class="more" onClick={(e) => { e.stopPropagation(); models(a.id); }}>Model</span> : undefined} />)}
    {rest.length > 0 && <p class="hint">Not set up on your Mac: {rest.map((a) => personaOf(a).name).join(", ")}</p>}
  </>;
}
function models(id: string): void {
  const Models = () => {
    const [list, setList] = useState<ModelInfo[] | null>(null), [error, setError] = useState(""), a = state.value?.ais.find((x) => x.id === id);
    useEffect(() => { call("ai:models", id).then(setList, (e) => setError((e as Error).message)); }, []);
    if (error) return <p class="hint bad">{error}</p>;
    if (!list) return <p class="hint">Looking…</p>;
    return <>{[...list].sort((x, y) => Number(!!y.loaded) - Number(!!x.loaded)).slice(0, 200).map((m) => <Line key={m.id} title={m.id} detail={m.loaded ? "Loaded, ready to answer" : undefined} on={m.id === a?.model} run={() => { close(); void attempt(() => call("phone:model", id, m.id)); }} />)}</>;
  };
  sheet.value = { title: "Model", body: () => <Models /> };
}
function Chats() {
  const s = state.value;
  if (!s) return null;
  const mine = s.chats.filter((c) => screen.value === "together" ? c.provider === "together" : c.provider === s.ai);
  const open = (id: string) => { close(); void attempt(() => call(screen.value === "together" ? "group:open" : "chats:open", id)); };
  return <>
    <Line icon={<Plus size={17} />} title="New chat" run={() => { close(); void attempt(() => screen.value === "together" ? call("group:open", null) : call("chats:new")); }} />
    {mine.map((c) => <Line key={c.id} title={c.title} detail={new Date(c.updated).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })} on={c.id === (screen.value === "together" ? s.group.meta?.id : s.view.meta?.id)} run={() => open(c.id)}
      end={<span class="more" role="button" aria-label={`Delete ${c.title}`} onClick={(e) => { e.stopPropagation(); if (confirm(`Delete "${c.title}"? Your files are not affected.`)) void attempt(() => call("chats:delete", c.id)); }}><Trash2 size={15} /></span>} />)}
    {!mine.length && <p class="hint">No saved chats here yet.</p>}
  </>;
}
function Power() {
  const s = state.value;
  if (!s) return null;
  const pick = (v: string) => { close(); void attempt(() => call("phone:power", v)); };
  return <><Line title="On its own" detail="Runs commands without asking, except dangerous ones" on={s.power === "own"} run={() => pick("own")} /><Line title="Smart" detail="Asks before most commands" on={s.power === "smart"} run={() => pick("smart")} /><Line title="Asks first" detail="You accept every edit and command" on={s.power === "review"} run={() => pick("review")} /></>;
}

// ---- conversation -----------------------------------------------------------
const Diff = ({ rows }: { rows: Row[] }) => <pre class="diff">{rows.map((r, i) => <span key={i} class={r.kind}>{r.kind === "gap" ? "⋯" : `${r.kind === "add" ? "+" : r.kind === "del" ? "−" : " "} ${r.text}`}</span>)}</pre>;
/** Seconds since the AI began. */
function Clock() {
  const [start] = useState(Date.now), [, tick] = useState(0), s = Math.round((Date.now() - start) / 1000);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, []);
  return s < 1 ? null : <small>{s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`}</small>;
}
type ToolItem = Extract<ChatItem, { kind: "tool" }>;
function Tool({ item }: { item: ToolItem }) {
  const [open, setOpen] = useState(false);
  const [what, given] = callOf(item), change = changeOf(item, state.value!.view.items, state.value!.changes), [rows, setRows] = useState<Row[]>([]);
  useEffect(() => { if (change && change.kind !== "delete") call("changes:content", change.id).then((c) => setRows(diff(c.before, c.after)), () => {}); }, [change?.id, change?.additions, change?.deletions]);
  const lines = item.output.replace(/\n+$/, "").split("\n"), more = Math.max(rows.length - 12, item.output ? lines.length - 4 : 0), all = open || more < 2;
  const text = change ? sizeOf(change) : item.status === "running" || item.summary === "Done" || (item.output && item.summary === "Exit code 0") ? "" : item.summary;
  return <div class={`tool ${item.status}`}><b>{what}{given && <em>({given})</em>}</b>{text && <small>{text}</small>}
    {item.output && <pre>{(all ? lines : item.status === "running" ? lines.slice(-4) : lines.slice(0, 4)).join("\n")}</pre>}{rows.length > 0 && <Diff rows={all ? rows : rows.slice(0, 12)} />}
    {more > 1 && <button onClick={() => setOpen(!open)}>{open ? "Show less" : `… ${more} more lines`}</button>}</div>;
}
function Picture({ path, caption }: { path: string; caption?: string }) {
  const [src, setSrc] = useState(""), [error, setError] = useState("");
  useEffect(() => { call("fs:image", path).then(setSrc, (e) => setError((e as Error).message)); }, [path]);
  return error ? <p class="note">{error}</p> : <figure>{src && <img src={src} alt={caption || path} />}<figcaption>{caption || path}</figcaption></figure>;
}
/** How Umbra's own model read the message. A tap corrects it. */
function Understood({ item }: { item: Extract<ChatItem, { kind: "user" }> }) {
  const u = item.understood!, newest = state.value?.view.items.findLast((i) => i.kind === "user") === item;
  if (!newest) return null;
  const pick = (intent: Intent) => { close(); void attempt(() => call("ai:send", { text: item.text, mode: "agent", attachments: [], turn: crypto.randomUUID?.() ?? String(Math.random()), intent })); };
  return <button class="understood" disabled={state.value?.busy} onClick={() => { sheet.value = { title: "What did you mean?", body: () => <>{CHOICES.map((c) => <Line key={c} title={INTENTS[c]} on={c === u.intent} run={() => pick(c)} />)}</> }; }}>{u.sure ? INTENTS[u.intent] : `Not sure: ${INTENTS[u.intent].toLowerCase()}?`}</button>;
}
function Item({ item, last }: { item: ChatItem; last: boolean }) {
  switch (item.kind) {
    case "user": return <><div class="user">{item.attachments.map((a) => <small key={a.path}>{a.path}</small>)}{item.text}</div>{item.understood && <Understood item={item} />}</>;
    case "text": return <div class="reply"><Markdown text={item.text} /></div>;
    case "thinking": return null;
    case "notice": return /^Done: |: done\.( Now starting on: |$)/.test(item.text) ? <div class="reply">{item.text}</div> : <p class="note">{item.text}</p>;
    case "image": return <Picture path={item.path} caption={item.caption} />;
    case "tool": return item.name === "update_plan" ? null : <Tool item={item} />;
    case "end": return <div class={`end ${item.reason}`}><p>{item.message ?? (item.reason === "cancelled" ? "Stopped" : "Ended")}</p>{last && !state.value?.busy && ["error", "step-limit", "truncated"].includes(item.reason) && <button class="btn" onClick={() => void attempt(() => call("ai:continue"))}>{item.reason === "error" ? "Try again" : "Continue"}</button>}</div>;
  }
}
function Question({ a }: { a: Approval }) {
  const s = state.value!, decide = (d: ApprovalDecision) => void attempt(() => call("ai:approve", a.id, d)), many = pending.value.length, claude = a.reason?.startsWith("Claude Code");
  return <div class="question"><b>{a.kind === "command" ? "Run this?" : a.kind === "read-secret" ? "Let it read this file? It may hold secrets." : a.kind === "task" ? "Set up this task?" : a.kind === "folder" ? "Let it use this place outside the project?" : `Send this to ${personaOf(s.ais.find((x) => x.id === a.target) ?? { id: "", name: a.target === "claude-code" ? "Claude Code" : "another AI" }).name}?`}</b>
    {a.reason && <p>{a.reason}</p>}<pre>{a.detail}</pre>
    <div class="answers">{([[a.kind === "command" ? many && !claude ? "Accept edits and run" : "Run" : "Allow", a.kind === "command" && many && !claude ? "apply-and-allow" : "allow"], ...(a.kind === "command" && !claude ? [[a.risky ? "Always allow this command in this chat" : "Yes, and don't ask again in this chat", "allow-session"]] : []), ...(a.kind === "folder" && !a.risky ? [["Always allow this folder", "allow-session"]] : []), ["Don't allow", "deny"]] as [string, ApprovalDecision][]).map(([label, d], i) => <button key={d} onClick={() => decide(d)}><i aria-hidden="true">{i + 1}.</i>{label}</button>)}</div></div>;
}
const Questions = () => <>{state.value?.approvals.map((a) => <Question key={a.id} a={a} />)}</>;

function Composer({ hint, busy, photos, onSend, onStop, children }: { hint: string; busy: boolean; photos?: boolean; onSend(text: string): void; onStop(): void; children?: ComponentChildren }) {
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { const el = box.current!; el.style.height = "0"; el.style.height = `${Math.min(150, el.scrollHeight)}px`; }, [draft.value]);
  const warm = useRef(""), key = `${state.value?.root}${state.value?.ai}`;
  const go = () => { const t = draft.value.trim(); if (t && !busy) onSend(t); };
  return <div class="composer">
    {attachments.value.length > 0 && <div class="chips">{attachments.value.map((a) => <button key={a.path} onClick={() => { attachments.value = attachments.value.filter((x) => x !== a); }}><Paperclip size={12} />{a.path.split("/").pop()}<X size={12} /></button>)}</div>}
    <div class="box">{photos ? <PhotoButton onPhoto={(path) => { attachments.value = [...attachments.value, { path }]; }} /> : <span>›</span>}<textarea ref={box} rows={1} aria-label="Message" placeholder={hint} value={draft.value} enterkeyhint="enter" onInput={(e) => { draft.value = e.currentTarget.value; if (warm.current !== key && !busy) { warm.current = key; void call("ai:warm").catch(() => {}); } }} />
      {busy ? <button class="send stop" aria-label="Stop" onClick={onStop}><Square size={13} fill="currentColor" /></button> : <button class="send" aria-label="Send" disabled={!draft.value.trim()} onClick={go}><ArrowUp size={19} /></button>}</div>
    {children && <div class="options">{children}</div>}
  </div>;
}
/** Keeps the newest line in view until the user scrolls up. */
function Scroll({ deps, children }: { deps: unknown[]; children: ComponentChildren }) {
  const el = useRef<HTMLDivElement>(null), pinned = useRef(true), top = useRef(0);
  useEffect(() => { if (pinned.current && el.current) el.current.scrollTop = 1e9; }, deps);
  useEffect(() => { const w = new ResizeObserver(() => { if (pinned.current && el.current) el.current.scrollTop = 1e9; }); w.observe(el.current!); return () => w.disconnect(); }, []);
  return <div class="messages" ref={el} onScroll={(e) => { const c = e.currentTarget, left = c.scrollHeight - c.scrollTop - c.clientHeight; if (left < 50) pinned.current = true; else if (c.scrollTop < top.current) pinned.current = false; top.current = c.scrollTop; }}>{children}</div>;
}
function Chat() {
  const s = state.value!, a = s.ais.find((x) => x.id === s.ai), who = a ? personaOf(a) : TOGETHER, list = s.view.items, plan = s.plan, done = plan.filter((p) => p.status === "completed").length;
  const [steps, setSteps] = useState(false);
  return <div class="chat" style={{ "--ai": who.color }}>
    <Scroll deps={[list, s.approvals, s.plan]}>
      {!list.length && <div class="hello"><Avatar of={who} size={44} /><h1>{who.name}</h1><p>{a?.model || "No model chosen"}<br />{s.name}</p>{a?.ready && who.starters.filter((t) => !t.startsWith("Remember")).slice(0, 3).map((t) => <button key={t} onClick={() => void send(t)}>{t}<ChevronRight size={15} /></button>)}<Tip /></div>}
      {list.map((i, n) => <Item key={n} item={i} last={n === list.length - 1} />)}
      {s.busy && !s.approvals.length && <p class="activity"><i /><span>{plan.find((p) => p.status === "in_progress")?.title ?? (activity.value || "Working")}… <Clock /></span></p>}
    </Scroll>
    <div class="tray">
      {plan.length > 0 && done < plan.length && <button class="plan" onClick={() => setSteps(!steps)}><span>{plan.find((p) => p.status === "in_progress")?.title ?? "Plan"}<small>{done} of {plan.length}</small></span>{steps && plan.map((p) => <span key={p.title} class={p.status}>{p.status === "completed" ? <Check size={13} /> : p.status === "in_progress" ? <CircleDot size={13} /> : <Circle size={13} />}{p.title}</span>)}</button>}
      {pending.value.length > 0 && <button class="review" onClick={() => { tab.value = "changes"; }}><GitCompare size={15} />{pending.value.length} {pending.value.length === 1 ? "edit waits" : "edits wait"} for you<ChevronRight size={15} /></button>}
      <Questions />
      {!s.approvals.length && <Composer hint={`Message ${who.name}`} busy={s.busy} photos onSend={(t) => void send(t)} onStop={() => void attempt(() => call("ai:cancel"))}>
        <button class={`mode ${s.power}`} onClick={() => { sheet.value = { title: "How much it may do alone", body: () => <Power /> }; }}><i />{s.power === "own" ? "On its own" : s.power === "smart" ? "Smart" : s.power === "auto" ? "Edits alone" : "Asks first"}</button>
        <span />
        {a?.local && <button onClick={() => void attempt(() => call("phone:think", a.id, NEXT_THINK[a.think]))}>{THINKS[a.think][0]}</button>}
        <button onClick={() => { if (a) models(a.id); }}>{a?.model.split("/").pop() || "Choose a model"}</button>
      </Composer>}
    </div>
  </div>;
}
function Answer({ a, best }: { a: GroupAnswer; best?: boolean }) {
  const s = state.value!, p = a.ai === "claude-code" ? CLAUDE_CODE : personaOf(s.ais.find((x) => x.id === a.ai) ?? { id: "", name: a.name }), [open, setOpen] = useState(true);
  return <div class="answer" style={{ "--ai": p.color }}><button onClick={() => setOpen(!open)}><Avatar of={p} size={20} /><b>{best ? `Combined by ${p.name}` : p.name}</b><small>{a.state === "working" ? a.step || "Thinking" : a.state === "done" ? a.ms ? `${Math.round(a.ms / 1000)}s` : "" : a.state === "error" ? "Failed" : "Stopped"}</small></button>{open && (a.error ? <p class="note">{a.error}</p> : a.text && <Markdown text={a.text} />)}</div>;
}
function Together() {
  const s = state.value!, { rounds, busy } = s.group, last = rounds.at(-1), able = [...(s.claude ? ["claude-code"] : []), ...s.ais.filter((a) => a.ready).map((a) => a.id)];
  const good = last?.answers.filter((a) => a.state === "done") ?? [];
  return <div class="chat" style={{ "--ai": TOGETHER.color }}>
    <Scroll deps={[s.group]}>
      {!rounds.length && <div class="hello"><Avatar of={TOGETHER} size={44} /><h1>Together</h1><p>Ask once and every AI answers on its own.<br />{able.length} can answer now.</p></div>}
      {rounds.map((r, n) => <div key={n} class="round"><div class="user">{r.question}</div>{r.answers.map((a) => <Answer key={a.ai} a={a} />)}{r.best && <Answer a={r.best} best />}</div>)}
      {!busy && good.length > 1 && !last?.best && <button class="btn wide" onClick={() => void attempt(() => call("group:combine", good[0]!.ai))}>Combine the answers into one</button>}
    </Scroll>
    <div class="tray"><Composer hint="Ask all of them" busy={busy} onStop={() => void attempt(() => call("group:cancel"))} onSend={(t) => { draft.value = ""; void call("group:ask", t, able).catch((e) => { draft.value = t; say((e as Error).message, true); }); }} /></div>
  </div>;
}
function Claude() {
  const s = state.value!, running = s.terminals.find((t) => t.kind === "claude"), [starting, setStarting] = useState(false);
  const start = async (resume: boolean) => { setStarting(true); await attempt(() => call("claude:start", 48, 30, resume)); setStarting(false); };
  return <div class="chat" style={{ "--ai": CLAUDE_CODE.color }}>
    {running ? <Term key={running.id} id={running.id} hint="Message Claude Code" claude /> : <div class="messages"><div class="hello"><Avatar of={CLAUDE_CODE} size={44} /><h1>Claude Code</h1><p>Runs on your Mac with your Claude account.<br />{s.name}</p><button disabled={starting} onClick={() => void start(false)}>Start<ChevronRight size={15} /></button><button disabled={starting} onClick={() => void start(true)}>Continue last session<ChevronRight size={15} /></button></div></div>}
    <div class="tray"><Questions /></div>
  </div>;
}

// ---- the other tabs ---------------------------------------------------------
function Files() {
  const [dir, setDir] = useState("."), [list, setList] = useState<Entry[] | null>(null), [file, setFile] = useState<FileData | null>(null), path = openPath.value;
  useEffect(() => { setList(null); void attempt(async () => setList(await call("fs:list", dir))); }, [dir]);
  useEffect(() => { setFile(null); if (path) void attempt(async () => setFile(await call("fs:read", path))).then(() => {}, () => {}); }, [path]);
  if (path) return <div class="page"><header><button class="icon" aria-label="Back" onClick={() => { openPath.value = null; }}><ChevronLeft size={20} /></button><b>{path}</b><button class="btn" onClick={() => { attachments.value = [...attachments.value.filter((a) => a.path !== path), { path }]; setScreen("ai"); openPath.value = null; }}>Ask</button></header>
    <div class="scroll">{!file ? <p class="hint">Loading…</p> : file.image ? <img class="full" src={file.image} alt={path} /> : file.unsupported ? <p class="hint">{file.unsupported === "binary" ? "This is not a text file." : "This file is too large to show."}</p> : <pre class="code">{file.content || "(empty)"}</pre>}</div></div>;
  return <div class="page"><header>{dir !== "." && <button class="icon" aria-label="Back" onClick={() => setDir(dir.includes("/") ? dir.slice(0, dir.lastIndexOf("/")) : ".")}><ChevronLeft size={20} /></button>}<b>{dir === "." ? state.value!.name : dir}</b></header>
    <div class="scroll">{list?.map((e) => <Line key={e.path} icon={e.kind === "dir" ? <Folder size={17} /> : <File size={17} />} title={e.name} end={e.kind === "dir" ? <ChevronRight size={16} /> : <span />} run={() => { if (e.kind === "dir") setDir(e.path); else openPath.value = e.path; }} />)}{list && !list.length && <p class="hint">This folder is empty.</p>}</div></div>;
}
function ChangeCard({ c }: { c: Change }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const act = (what: string, arg: unknown) => void attempt(async () => { const r = [await call(what, arg)].flat() as Change[]; const bad = r.find((x) => x.error); if (bad) say(bad.error!, true); });
  const look = () => rows ? setRows(null) : void attempt(async () => { const x = await call("changes:content", c.id); setRows(diff(x.before, x.after)); });
  return <div class="change"><button onClick={look}><b>{c.path}</b><small><i class="plus">+{c.additions}</i> <i class="minus">−{c.deletions}</i>{c.state !== "pending" && ` ${c.state === "applied" ? "written" : c.state}`}{c.kind === "delete" && " deletes the file"}</small></button>
    {rows && <Diff rows={rows} />}
    <div class="buttons">{c.state === "pending" ? <><button class="btn" onClick={() => act("changes:reject", [c.id])}>Reject</button><button class="btn primary" onClick={() => act("changes:apply", [c.id])}>Accept</button></> : c.state === "applied" && <button class="btn" onClick={() => act("changes:undo", c.id)}>Undo</button>}</div></div>;
}
function Changes() {
  const all = state.value!.changes, waiting = pending.value, rest = all.filter((c) => c.state !== "pending").reverse();
  return <div class="page"><header><b>Edits by the AI</b>{waiting.length > 1 && <button class="btn primary" onClick={() => void attempt(async () => { const bad = (await call("changes:apply", waiting.map((c) => c.id)) as Change[]).find((c) => c.error); if (bad) say(bad.error!, true); })}>Accept all</button>}</header>
    <div class="scroll">{waiting.map((c) => <ChangeCard key={c.id} c={c} />)}{rest.length > 0 && <h3>Earlier</h3>}{rest.map((c) => <ChangeCard key={c.id} c={c} />)}{!all.length && <p class="hint">When an AI edits files, you see every change here and can accept or undo it.</p>}</div></div>;
}
function Terminals() {
  const list = state.value!.terminals.filter((t) => t.kind === "shell"), [chosen, setChosen] = useState<string | null>(null), id = list.some((t) => t.id === chosen) ? chosen! : list.at(-1)?.id;
  const add = () => void attempt(async () => setChosen((await call("term:create", 48, 30)).id));
  return <div class="page"><header><div class="tabs">{list.map((t, i) => <button key={t.id} class={t.id === id ? "on" : ""} onClick={() => setChosen(t.id)}>{t.title} {i + 1}</button>)}</div>{id && <button class="icon" aria-label="End terminal" onClick={() => { if (confirm("End this terminal? What runs in it stops.")) void attempt(() => call("term:kill", id)); }}><Trash2 size={17} /></button>}<button class="icon" aria-label="New terminal" onClick={add}><Plus size={19} /></button></header>
    {id ? <Term key={id} id={id} hint="Type a command" /> : <div class="messages"><div class="hello"><SquareTerminal size={34} /><h1>Terminal</h1><p>A real terminal on your Mac, in {state.value!.name}.</p><button onClick={add}>Open a terminal<ChevronRight size={15} /></button></div></div>}</div>;
}

// ---- frame ------------------------------------------------------------------
function Pair() {
  const [code, setCode] = useState(""), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const go = async (c: string) => { setBusy(true); setError(""); try { await pair({ code: c }); } catch (e) { setError((e as Error).message); setBusy(false); } };
  useEffect(() => { const c = location.hash.slice(1); if (c.startsWith("near=")) { history.replaceState(null, "", "/"); setBusy(true); pair({ near: c.slice(5) }).catch((e) => { setError((e as Error).message); setBusy(false); }); return; } if (/^[A-Z\d]{8}$/.test(c)) { history.replaceState(null, "", "/"); void go(c); }
    const pass = new URLSearchParams(location.search).get("pass"); if (pass) { history.replaceState(null, "", "/"); setBusy(true); pair({ pass }).catch(() => setBusy(false)); } }, []);
  return <form class="pair" onSubmit={(e) => { e.preventDefault(); void go(code); }}><img src="icon.png" width={76} height={76} alt="" /><h1>Connect to your Mac</h1><p>On the Mac, open Umbra, then Settings and iPhone. Enter the code you see there.</p>
    <input aria-label="Code" placeholder="ABCD-EFGH" value={code} maxLength={9} autocapitalize="characters" autocorrect="off" autocomplete="off" spellcheck={false} onInput={(e) => setCode(e.currentTarget.value.toUpperCase())} />
    {error && <p class="bad">{error}</p>}<button class="btn primary wide" disabled={busy || code.replace(/\W/g, "").length !== 8}>{busy ? "Connecting…" : "Connect"}</button></form>;
}
const TABS: [Tab, string, typeof File][] = [["chat", "Chat", MessageSquare], ["files", "Files", Folder], ["changes", "Edits", GitCompare], ["terminal", "Terminal", SquareTerminal]];
/** The way to the Mac inside the home network, for when the website cannot be reached. A real link, because only that opens another address from the Home Screen. */
function AtHome({ small }: { small?: boolean }) {
  const n = near.value, [links, setLinks] = useState<string[]>([]);
  useEffect(() => { if (!n) return; const make = () => void doors(n).then(setLinks, () => {}); make(); const t = setInterval(make, 60000); return () => clearInterval(t); }, [n]);
  if (!n || !links.length) return null;
  if (small) return <a href={links[0]}>Open over Wi-Fi</a>;
  return <div class="at-home"><a class="btn primary wide" href={links[0]}>Open over Wi-Fi</a><p>For when your iPhone and your Mac are in the same Wi-Fi. It needs no internet.</p>
    {links.length > 1 && <p>Does not open? Try {links.slice(1).map((l, i) => <>{i > 0 && " or "}<a key={l} href={l}>{new URL(l).hostname}</a></>)}</p>}</div>;
}
function Wait() {
  const [long, setLong] = useState(false), off = link.value === "offline";
  useEffect(() => { const t = setTimeout(() => setLong(true), 2500); return () => clearTimeout(t); }, []);
  return <div class="wait"><LoaderCircle class="spin" size={24} /><p>{updating.value ? `Umbra is restarting with ${updating.value}. You are connected again by itself.` : off ? location.protocol === "https:" ? "Your Mac does not answer. It must be on and online, with Umbra open." : "Your Mac does not answer. It must be on, with Umbra open, and in the same network." : "Connecting to your Mac…"}</p>{(off || long) && <AtHome />}</div>;
}
function Phone() {
  if (link.value === "unpaired") return <Pair />;
  const s = state.value;
  if (!s) return <Wait />;
  const a = s.ais.find((x) => x.id === s.ai), who = screen.value === "claude" ? CLAUDE_CODE : screen.value === "together" || !a ? TOGETHER : personaOf(a), here = s.projects.find((p) => p.root === s.root), elsewhere = s.projects.some((p) => p.root !== s.root && (p.state === "waiting" || p.state === "done"));
  const projects = () => { sheet.value = { title: "Projects", body: () => <Projects /> }; };
  return <>
    <header class="bar"><button class="where" aria-label="Projects" onClick={projects}>{here && here.state !== "idle" && <i class={`dot ${here.state}`} />}<b>{s.name || "Umbra"}</b><ChevronDown size={15} />{elsewhere && <i class="dot waiting" />}</button>
      <button class="who" aria-label="AIs" onClick={() => { sheet.value = { title: "AIs", body: () => <Ais /> }; }}><Avatar of={who} /><span>{who.name}</span><ChevronDown size={15} /></button>
      {screen.value !== "claude" && tab.value === "chat" && <button class="icon" aria-label="Chats" onClick={() => { sheet.value = { title: "Chats", body: () => <Chats /> }; }}><MessageSquare size={18} /></button>}</header>
    {link.value === "offline" && <p class="offline">{updating.value ? `Umbra is restarting with ${updating.value}…` : "Reconnecting to your Mac…"} <AtHome small /></p>}
    <UpdateBar open={showUpdates} />
    <main>{!s.root ? <div class="messages"><div class="hello"><Folder size={34} /><h1>Choose a project</h1><p>Your open and recent projects are here.</p><button onClick={projects}>Projects<ChevronRight size={15} /></button></div></div>
      : tab.value === "files" ? <Files key={s.root} /> : tab.value === "changes" ? <Changes /> : tab.value === "terminal" ? <Terminals key={s.root} /> : screen.value === "claude" ? <Claude key={s.root} /> : screen.value === "together" ? <Together /> : <Chat key={s.root} />}</main>
    <nav>{TABS.map(([id, name, Icon]) => <button key={id} class={tab.value === id ? "on" : ""} aria-current={tab.value === id} onClick={() => { tab.value = id; }}><Icon size={20} /><span>{name}</span>{id === "changes" && pending.value.length > 0 && <em>{pending.value.length}</em>}{id === "chat" && tab.value !== "chat" && s.approvals.length > 0 && <em>!</em>}</button>)}</nav>
    <Sheet />
  </>;
}
const Note = () => note.value && <button class={`toast ${note.value.bad ? "bad" : ""}`} aria-live="polite" onClick={() => { const go = note.value?.go; note.value = null; if (go) goTo(go); }}>{note.value.text}{note.value.go && <ChevronRight size={15} />}</button>;

// Tapping a button while typing must not close the keyboard first: everything would move away under the finger.
addEventListener("mousedown", (e) => { if ((e.target as Element).closest("button") && /TEXTAREA|INPUT/.test(document.activeElement?.tagName ?? "")) e.preventDefault(); }, true);

// The keyboard covers the page on iPhones instead of making it smaller.
const view = window.visualViewport, root = document.documentElement;
const size = () => { root.style.setProperty("--h", `${view?.height ?? innerHeight}px`); root.classList.toggle("typing", !!view && innerHeight - view.height > 120 || /TEXTAREA|INPUT/.test(document.activeElement?.tagName ?? "") && matchMedia("(pointer: coarse)").matches); scrollTo(0, 0); };
view?.addEventListener("resize", size); view?.addEventListener("scroll", size); addEventListener("focusin", size); addEventListener("focusout", () => setTimeout(size, 150)); size();
const query = new URLSearchParams(location.search), to = query.get("go");
if (to) goTo(to); else if (location.hash.length > 1) link.value = "unpaired"; else connect();
if (to !== null || query.has("pass") && link.value !== "unpaired" && !installed) history.replaceState(null, "", "/");
const seen = () => { if (!document.hidden) void (navigator as { clearAppBadge?: () => Promise<void> }).clearAppBadge?.().catch(() => {}); };
document.addEventListener("visibilitychange", seen); seen();
navigator.serviceWorker?.addEventListener("message", (e) => { if (e.data?.go) goTo(e.data.go); });
void start();
render(<><Phone /><Note /></>, document.getElementById("root")!);
