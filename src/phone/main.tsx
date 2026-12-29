import "@fontsource-variable/jetbrains-mono";
import "@xterm/xterm/css/xterm.css";
import "./styles.css";
import "../shared/term.css";
import { render, type ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { signal } from "@preact/signals";
import { ArrowUp, ArrowUpCircle, Bell, BellOff, Check, ChevronLeft, ChevronRight, Ellipsis, File, Folder, LoaderCircle, LogOut, Paperclip, Plus, Share, Square, Trash2, X } from "lucide-preact";
import { NEXT_THINK, THINKS, changeOf, foldSteps } from "../shared/chat";
import { diff, type Row } from "../shared/diff";
import { CHOICES, INTENTS, type Intent } from "../shared/guide";
import { markdown } from "../shared/markdown";
import { CLAUDE_CODE, personaOf, type Persona } from "../shared/personas";
import type { PhoneProject } from "../shared/phone";
import { lasted, DiffLines, End, Fold, Logo, Step, Thought, Todo, Took, Working, isProgress } from "../shared/term";
import type { Approval, ApprovalDecision, Change, ChatItem, ChatMeta, Entry, FileData, GroupAnswer, ModelInfo } from "../shared/types";
import { apple, installed, notify, start, turnOff, turnOn } from "./device";
import { atHome, doors, keep, near } from "./near";
import { PhotoButton } from "./PhotoButton";
import { room, Term } from "./Term";
import { UpdateBar, Updates, updateText, updating } from "./Update";
import { findIn, markIn } from "../shared/find";
import { fold, unfold } from "../shared/paste";
import { isLight } from "../shared/colors";
import { NAMES, nameOf, PALETTES, type Looks } from "../shared/palettes";
import { look as shown } from "../shared/theme";
import { Accents, ThemeCard } from "../shared/themes";
import { Bot, Copy, Cpu, Eye, History, Palette, Rewind as Back, Search, ShieldCheck, Smartphone, SquareTerminal, Brain } from "lucide-preact";
import { aside, askAside, closeAside, editsSince, goBack, mode, steps, suggestion, toggleSteps, activity, all, attachments, attempt, call, connect, draft, enter, forget, goTo, leave, link, look, newChat, note, pair, pending, place, projects, queued, say, screen, send, setScreen, state, tab, toggleAll, useAi, visit, visitChat, work, type Tab } from "./store";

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
const Avatar = ({ of }: { of: Persona; size?: number }) => <span class="mark" style={{ "--ai": of.color }} aria-hidden="true">●</span>;
const TOGETHER: Persona = { name: "Together", color: "var(--violet)", mark: "∞", about: "Every AI answers the same question.", starters: [] };

// ---- sheets ----------------------------------------------------------------
const sheet = signal<{ title: string; body: () => ComponentChildren } | null>(null);
const close = () => { sheet.value = null; closeAside(); };
function Sheet() {
  const s = sheet.value;
  useEffect(() => { if (s) (document.activeElement as HTMLElement | null)?.blur(); }, [s]);
  if (!s) return null;
  return <div class="shade" onClick={(e) => { if (e.target === e.currentTarget) close(); }}><div class="sheet" role="dialog" aria-label={s.title}><header><b>{s.title}</b><button class="icon" aria-label="Close" onClick={close}><X size={18} /></button></header><div class="scroll">{s.body()}</div></div></div>;
}
const Line = ({ icon, title, detail, on, end, run }: { icon?: ComponentChildren; title: string; detail?: string; on?: boolean; end?: ComponentChildren; run(): void }) =>
  <button class={`line-row ${on ? "on" : ""}`} onClick={run}>{icon}<span><b>{title}</b>{detail && <small>{detail}</small>}</span>{end ?? (on && <Check size={17} />)}</button>;

/** Rows that belong together, with their name in the border. */
const Group = ({ title, children }: { title?: string; children: ComponentChildren }) => <section class={`cluster ${title ? "named" : ""}`}>{title && <h3>{title}</h3>}{children}</section>;

const open = (title: string, body: () => ComponentChildren) => { sheet.value = { title, body }; };
/** What reached Downloads while the Mac sat in the back is found now. */
const showUpdates = () => { open("Update Umbra", () => <Updates />); void call("phone:look").catch(() => {}); };
const ago = (t: number) => { const s = (Date.now() - t) / 1000, d = new Date(t); return s < 60 ? "now" : s < 3600 ? `${Math.floor(s / 60)}m` : s < 86400 && d.getDate() === new Date().getDate() ? `${Math.floor(s / 3600)}h` : s < 6 * 86400 ? d.toLocaleDateString(undefined, { weekday: "short" }) : d.toLocaleDateString(undefined, { day: "numeric", month: "short" }); };
const STATES = { idle: "", working: "working", waiting: "needs your answer", done: "done" };

// ---- what this phone and the Mac can do ---------------------------------------
const WHY = { "needs-https": "They need your Cloudflare website. On your Mac: Settings, iPhone, Anywhere: Cloudflare.", "needs-install": "Add Umbra to the Home Screen first: tap Share, then Add to Home Screen.", blocked: "Blocked. Allow them in the iPhone's Settings, Notifications, Umbra.", unsupported: "This browser cannot show them." };
function Notifications() {
  const n = notify.value, on = n === "on", can = on || n === "off";
  return <Line icon={on ? <Bell size={16} /> : <BellOff size={16} />} title="Notifications" detail={can ? "When an AI is done or needs your answer" : WHY[n]} end={can ? <i class={`switch ${on ? "on" : ""}`} aria-label={on ? "On" : "Off"} /> : <span />} run={() => { if (can) void attempt(on ? turnOff : turnOn); }} />;
}
function ThisPhone() {
  return <>
    <Notifications />
    <Line icon={<ArrowUpCircle size={16} />} title="Update Umbra" detail={updateText()} run={showUpdates} />
    <Line icon={<Folder size={16} />} title="Umbra folder" detail="For chatting without a project" run={() => void attempt(async () => { const root = await call("phone:home"); if (root) { close(); visit(root); } })} />
    <Line icon={<LogOut size={16} />} title="Disconnect this phone" detail={location.host} run={() => { if (confirm("Disconnect this phone? You need a new code from your Mac to come back.")) void attempt(async () => { await call("phone:leave"); keep(null); forget(); close(); link.value = "unpaired"; }); }} />
  </>;
}
const showPhone = () => open("This phone", () => <ThisPhone />);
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
const showAis = () => open("AIs", () => <Ais />);
const showModels = () => { const s = state.value; if (s) models(s.ai); };
const remove = (c: ChatMeta) => { if (confirm(`Delete "${c.title}"? Your files are not affected.`)) void attempt(() => call("chats:delete", c.id)); };
function Chats() {
  const s = state.value, [query, setQuery] = useState("");
  if (!s) return null;
  const together = screen.value === "together", mine = s.chats.filter((c) => together ? c.provider === "together" : c.provider !== "together"), now = together ? s.group.meta?.id : s.view.meta?.id, found = mine.filter((c) => c.title.toLowerCase().includes(query.trim().toLowerCase()));
  return <>
    <Line icon={<Plus size={17} />} title="New chat" run={() => { close(); void attempt(newChat); }} />
    {mine.length > 8 && <input class="filter" aria-label="Find a chat" placeholder="Find a chat" value={query} onInput={(e) => setQuery(e.currentTarget.value)} />}
    {found.map((c) => <Line key={c.id} title={c.title} detail={`${ago(c.updated)}${together ? "" : ` · ${personaOf(s.ais.find((a) => a.id === c.provider) ?? { id: c.provider, name: c.provider }).name}`}`} on={c.id === now} run={() => { close(); visitChat(s.root!, c); }}
      end={<span class="more" role="button" aria-label={`Delete ${c.title}`} onClick={(e) => { e.stopPropagation(); remove(c); }}><Trash2 size={15} /></span>} />)}
    {!found.length && <p class="hint">{mine.length ? "No chat matches." : "No saved chats here yet."}</p>}
  </>;
}
const showChats = () => open("Chats", () => <Chats />);
function Power() {
  const s = state.value;
  if (!s) return null;
  const works = mode.value === "agent", pick = (v: string) => { close(); mode.value = "agent"; void attempt(() => call("phone:power", v)); };
  return <><Line title="On its own" detail="Runs commands without asking, except dangerous ones" on={works && s.power === "own"} run={() => pick("own")} /><Line title="Smart" detail="Asks before most commands" on={works && s.power === "smart"} run={() => pick("smart")} /><Line title="Asks first" detail="You accept every edit and command" on={works && s.power === "review"} run={() => pick("review")} />
    <Line title="Plan mode" detail="Shows a plan and changes nothing until you agree" on={mode.value === "plan"} run={() => { close(); mode.value = "plan"; }} /><Line title="Read only" detail="Answers and reads, changes nothing" on={mode.value === "ask"} run={() => { close(); mode.value = "ask"; }} /></>;
}

const showPower = () => open("What it may do by itself", () => <Power />);
const POWER = { own: "on its own", smart: "smart", auto: "edits alone", review: "asks first" };
const powerNow = () => mode.value === "plan" ? "plan mode" : mode.value === "ask" ? "read only" : POWER[state.value!.power];
const lastAnswer = () => { const t = state.value?.view.items.findLast((i) => i.kind === "text"); if (t?.kind === "text") copy(t.text); else say("There is no answer yet"); };

/** Going back to before a message. */
function Rewind() {
  const said = state.value?.view.items.flatMap((i) => i.kind === "user" && i.turn ? [i] : []).reverse() ?? [];
  const how = (i: (typeof said)[number]) => { const n = editsSince(i.turn!).length, go = (files: boolean, chat: boolean) => () => { close(); void attempt(() => goBack(i, files, chat)); };
    sheet.value = { title: "What should go back?", body: () => <>{n > 0 && <Line title="The files and the chat" detail={`${n} ${n === 1 ? "edit" : "edits"} undone`} run={go(true, true)} />}<Line title="Only the chat" detail="Your message returns to the box" run={go(false, true)} />{n > 0 && <Line title="Only the files" detail="The chat stays" run={go(true, false)} />}<p class="hint">Things done by commands are not undone.</p></> }; };
  return <>{said.map((i) => <Line key={i.turn} title={(i.shown ?? i.text).split("\n")[0]!} detail={`${editsSince(i.turn!).length || "No"} edits since then`} end={<ChevronRight size={16} />} run={() => how(i)} />)}{!said.length && <p class="hint">Nothing was said in this chat yet.</p>}</>;
}
const showRewind = () => { if (state.value?.busy) say("The AI is still working", true); else open("Go back to before…", () => <Rewind />); };
/** Commands that go on in the background. */
function Jobs() {
  const jobs = state.value?.jobs.jobs ?? [];
  return <>{[...jobs].reverse().map((j) => <Line key={j.id} title={j.command.split("\n")[0]!} detail={j.state === "running" ? "Still running" : `${j.summary}${j.ms ? ` after ${lasted(j.ms)}` : ""}`} end={<ChevronRight size={16} />} run={() => void attempt(async () => { const text = await call("jobs:output", j.id); sheet.value = { title: j.command.split("\n")[0]!.slice(0, 60), body: () => <JobOutput id={j.id} first={text} /> }; })} />)}{!jobs.length && <p class="hint">None yet. While a command runs, move it here to go on without waiting.</p>}</>;
}
function JobOutput({ id, first }: { id: string; first: string }) {
  const [text, setText] = useState(first), on = state.value?.jobs.jobs.find((j) => j.id === id)?.state === "running";
  useEffect(() => { const look = () => void call("jobs:output", id).then(setText, () => {}); look(); if (!on) return; const t = setInterval(look, 2000); return () => clearInterval(t); }, [on]);
  return <><pre class="job">{text.trimEnd() || "(no output so far)"}</pre>{on && <button class="btn wide" onClick={() => void attempt(() => call("jobs:stop", id))}>Stop it</button>}</>;
}
const showJobs = () => open("Background commands", () => <Jobs />);
/** The same themes as on the Mac, which changes along. */
function Themes() {
  const [light, setLight] = useState<boolean | null>(null), l = state.value?.looks;
  if (!l) return null;
  const auto = l.theme === "auto", set = (patch: Partial<Looks>) => void attempt(() => call("phone:theme", { ...l, ...patch }));
  return <><div class="choice">{([["All", null], ["Dark", false], ["Light", true]] as const).map(([name, v]) => <button key={name} class={light === v ? "on" : ""} aria-pressed={light === v} onClick={() => setLight(v)}>{name}</button>)}</div>
    <Line title="Like the device" detail={auto ? "Choose one light and one dark theme" : "Changes with the light and dark mode"} end={<i class={`switch ${auto ? "on" : ""}`} aria-label={auto ? "On" : "Off"} />} run={() => set({ theme: auto ? shown.value.name : "auto" })} />
    <div class="gallery"><div class="themes" role="radiogroup" aria-label="Theme">{NAMES.filter((n) => light === null || isLight(PALETTES[n]) === light).map((n) => <ThemeCard key={n} name={n} on={auto ? n === l.day || n === l.night : n === l.theme} tag={auto ? n === l.day ? "light" : n === l.night ? "dark" : "" : ""} pick={() => { const side = isLight(PALETTES[n]) ? { day: n } : { night: n }; set(auto ? side : { theme: n, ...side }); }} />)}</div>
    <h3>Accent colour</h3><Accents value={l.accent} pick={(accent) => set({ accent })} /></div></>;
}
const showTheme = () => open("Theme", () => <Themes />);
/** The answer to a question on the side. */
function Side() {
  const a = aside.value;
  return a && <div class="side tty"><p class="user">{a.question}</p>{a.text ? <Markdown text={a.text} /> : !a.error && <p class="note">Thinking…</p>}{a.error && <p class="note">{a.error}</p>}<p class="hint">This is not part of the chat.</p></div>;
}
const side = (question: string) => { askAside(unfold(question)); open("On the side", () => <Side />); };
/** The search in the open chat. */
const finding = signal(false);
function Find() {
  const [query, setQuery] = useState(""), [hit, setHit] = useState({ at: -1, of: 0 }), box = () => document.querySelector(".chat .messages")!, was = useRef(all.value);
  const go = (q: string, step: number) => { const found = findIn(box(), q), at = found.length ? step ? (hit.at + step + found.length) % found.length : found.length - 1 : -1; markIn(box(), found, at); setHit({ at, of: found.length }); };
  useEffect(() => { if (!was.current) toggleAll(); return () => { if (!was.current && all.value) toggleAll(); const b = document.querySelector(".chat .messages"); if (b) markIn(b, [], -1); }; }, []);
  return <div class="find"><input class="filter" aria-label="Find in this chat" placeholder="Find in this chat" autofocus autocapitalize="off" autocorrect="off" spellcheck={false} value={query} ref={(e) => { if (e && !query && document.activeElement !== e) e.focus(); }} onInput={(e) => { setQuery(e.currentTarget.value); go(e.currentTarget.value, 0); }} />
    <small role="status">{query && (hit.of ? `${hit.at + 1} of ${hit.of}` : "none")}</small><button class="icon" aria-label="Previous match" disabled={!hit.of} onClick={() => go(query, -1)}>↑</button><button class="icon" aria-label="Next match" disabled={!hit.of} onClick={() => go(query, 1)}>↓</button><button class="icon" aria-label="Close search" onClick={() => { finding.value = false; }}><X size={17} /></button></div>;
}

/** Everything that can be done by typing "/" or from the menu. */
interface Command { name: string; also?: string; text: string; run?(): void; put?: string }
const COMMANDS: Command[] = [
  { name: "new", also: "clear", text: "Start a new chat", run: () => void attempt(newChat) },
  { name: "resume", also: "chats", text: "Go on with an earlier chat", run: showChats },
  { name: "projects", also: "home", text: "All projects", run: leave },
  { name: "model", text: "Choose the model", run: showModels },
  { name: "ai", text: "Switch to another AI", run: showAis },
  { name: "permissions", text: "Choose what it may do by itself", run: showPower },
  { name: "plan", text: "Let it plan first, and agree before it changes anything", run: () => { mode.value = "plan"; } },
  { name: "btw", also: "aside", text: "Ask something on the side, also while it works", put: "/btw " },
  { name: "find", also: "search record", text: "Search everything in this chat", run: () => { tab.value = "chat"; finding.value = true; } },
  { name: "rewind", also: "undo back", text: "Go back to before a message", run: showRewind },
  { name: "background", also: "jobs", text: "Commands that go on in the background", run: showJobs },
  { name: "theme", also: "light dark colors", text: "Choose a theme and an accent colour", run: showTheme },
  { name: "all", also: "verbose", text: "Show every line and thought, or less", run: () => { toggleAll(); say(all.value ? "Showing everything" : "Showing the short form"); } },
  { name: "files", text: "Look at the files", run: () => { tab.value = "files"; } },
  { name: "edits", also: "diff", text: "Look at what the AI edited", run: () => { tab.value = "changes"; } },
  { name: "terminal", text: "Open a terminal on your Mac", run: () => { tab.value = "terminal"; } },
  { name: "claude", text: "Go to Claude Code", run: () => setScreen("claude") },
  { name: "together", text: "Ask all AIs at once", run: () => setScreen("together") },
  { name: "copy", text: "Copy the last answer", run: lastAnswer },
  { name: "update", text: "Update Umbra on your Mac", run: showUpdates },
  { name: "phone", also: "settings notifications", text: "Notifications and this phone", run: showPhone },
];
function Menu() {
  const s = state.value, a = s?.ais.find((x) => x.id === s.ai), go = (run: () => void) => () => { close(); setTimeout(run, 0); };
  if (!s) return null;
  const running = s.jobs.jobs.filter((j) => j.state === "running").length;
  return <>
    <Group><Line icon={<Plus size={17} />} title="New chat" run={go(() => void attempt(newChat))} /><Line icon={<History size={17} />} title="Earlier chats" detail={`${s.chats.length} in this project`} run={go(showChats)} /></Group>
    <Group title="The AI">
      <Line icon={<Bot size={17} />} title="Switch AI" detail={screen.value === "claude" ? "Claude Code" : screen.value === "together" ? "Together" : a ? personaOf(a).name : ""} run={go(showAis)} /><Line icon={<Cpu size={17} />} title="Model" detail={a?.model || "Choose a model"} run={go(showModels)} />
      <Line icon={<ShieldCheck size={17} />} title="What it may do by itself" detail={powerNow()} run={go(showPower)} />
      {a?.local && <Line icon={<Brain size={17} />} title={THINKS[a.think][0]} detail={THINKS[a.think][1]} end={<span class="more">Change</span>} run={() => void attempt(() => call("phone:think", a.id, NEXT_THINK[a.think]))} />}</Group>
    <Group title="This chat">
      <Line icon={<Eye size={17} />} title="Show every line and thought" end={<i class={`switch ${all.value ? "on" : ""}`} aria-label={all.value ? "On" : "Off"} />} run={toggleAll} /><Line icon={<Search size={17} />} title="Find in this chat" run={go(() => { tab.value = "chat"; finding.value = true; })} /><Line icon={<Back size={17} />} title="Go back to before a message" run={go(showRewind)} /><Line icon={<SquareTerminal size={17} />} title="Background commands" detail={running ? `${running} running` : undefined} run={go(showJobs)} /><Line icon={<Copy size={17} />} title="Copy the last answer" run={go(lastAnswer)} /></Group>
    <Group title="Umbra">
      <Line icon={<Palette size={17} />} title="Theme" detail={nameOf(s.looks.theme)} run={go(showTheme)} />
      <Line icon={<Smartphone size={17} />} title="This phone and updates" run={go(showPhone)} /></Group>
  </>;
}

// ---- conversation -----------------------------------------------------------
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
  return <button class="understood" disabled={state.value?.busy} onClick={() => open("What did you mean?", () => <>{CHOICES.map((c) => <Line key={c} title={INTENTS[c]} on={c === u.intent} run={() => pick(c)} />)}</>)}>{u.sure ? INTENTS[u.intent] : `Did you mean: ${INTENTS[u.intent].toLowerCase()}? Tap to change`}</button>;
}
function Tool({ item }: { item: Extract<ChatItem, { kind: "tool" }> }) {
  const s = state.value!, change = changeOf(item, s.view.items, s.changes), [rows, setRows] = useState<Row[]>([]);
  useEffect(() => { if (change && change.kind !== "delete") call("changes:content", change.id).then((c) => setRows(diff(c.before, c.after)), () => {}); }, [change?.id, change?.additions, change?.deletions]);
  return <Step item={item} change={change} rows={rows} all={all.value} asking={s.approvals.length > 0} onOpen={change && (() => { tab.value = "changes"; })} />;
}
function Item({ item, last }: { item: ChatItem; last: boolean }) {
  const busy = !!state.value?.busy;
  switch (item.kind) {
    case "user": { const own = /^! /.test(item.text), text = all.value ? item.text : item.shown ?? item.text; return <div class="said"><div class={`user ${own ? "shell" : ""}`}>{own ? text.slice(2) : text}{item.attachments.map((a) => <small key={a.path}>@{a.path}</small>)}</div>{item.understood && (all.value || !item.understood.sure) && <Understood item={item} />}</div>; }
    case "text": return <div class="reply"><Markdown text={item.text} /></div>;
    case "thinking": return <Thought item={item} live={last && busy} all={all.value} />;
    case "notice": return isProgress(item.text) ? <div class="reply">{item.text}</div> : <p class="note">{item.text}</p>;
    case "image": return <Picture path={item.path} caption={item.caption} />;
    case "tool": return item.name === "update_plan" ? null : <Tool item={item} />;
    case "took": return <Took item={item} />;
    case "end": return <End item={item}>{last && !busy && ["error", "step-limit", "truncated"].includes(item.reason) && <button class="act" onClick={() => void attempt(() => call("ai:continue"))}>{item.reason === "error" ? "Try again" : "Continue"}</button>}</End>;
  }
}
function Question({ a }: { a: Approval }) {
  const plan = a.kind === "plan", [comment, setComment] = useState<string | null>(null), refuse = plan && comment !== null, s = state.value!, decide = (d: ApprovalDecision) => { if (plan && d === "deny" && comment === null) setComment(""); else void attempt(() => call("ai:approve", a.id, d, comment ?? "")); }, many = pending.value.length, claude = a.reason?.startsWith("Claude Code"), first = many > 0 && !claude;
  const [title, ask] = plan ? ["The plan is ready", refuse ? "What should be different?" : "Do you want it to start?"] : a.kind === "command" ? ["Run command", "Do you want to run this?"] : a.kind === "read-secret" ? ["Read a private file", "It may hold secrets. Do you want to let it?"] : a.kind === "task" ? ["New task", "Do you want to set this up?"] : a.kind === "folder" ? ["Outside the project", "Do you want to let it use this place?"]
    : [`Ask ${personaOf(s.ais.find((x) => x.id === a.target) ?? { id: "", name: a.target === "claude-code" ? "Claude Code" : "another AI" }).name}`, "Do you want to send this question?"];
  const answers = (plan ? [["Yes, and work on its own", "allow"], ["Yes, and I accept each edit", "allow-session"], [comment ? "Plan again with this" : refuse ? "Stop here" : "No, keep planning", "deny"]] : [[a.kind === "command" && first ? `Yes, and accept the ${many === 1 ? "edit" : "edits"} first` : "Yes", a.kind === "command" && first ? "apply-and-allow" : "allow"], ...(a.kind === "command" && !claude ? [[a.risky ? "Yes, and always allow this command in this chat" : "Yes, and don't ask again in this chat", "allow-session"]] : []), ...(a.kind === "folder" && !a.risky ? [["Yes, and always allow this folder", "allow-session"]] : []), ["No", "deny"]]) as [string, ApprovalDecision][];
  return <div class="question" role="alertdialog" aria-label={title}><b>{title}</b>{plan ? <p>It is above. Nothing was changed so far.</p> : <pre>{a.detail}</pre>}{a.reason && <p>{a.reason}</p>}<h4>{ask}</h4>
    <div class={`answers ${refuse ? "last" : ""}`}>{answers.map(([label, d], i) => <button key={d} onClick={() => decide(d)}><i aria-hidden="true">{i + 1}.</i><span>{label}</span></button>)}</div>
    {comment !== null ? <textarea class="comment" rows={2} aria-label="Comment" placeholder={plan ? "Tell it what should be different" : "Goes along with your answer"} value={comment} ref={(e) => { if (e && !comment && document.activeElement !== e) e.focus(); }} onInput={(e) => setComment(e.currentTarget.value)} /> : !claude && <button class="act" onClick={() => setComment("")}>Add a comment</button>}</div>;
}
const Questions = () => <>{state.value?.approvals.map((a) => <Question key={a.id} a={a} />)}</>;

/** Rows over the keyboard: commands after "/", files after "@". */
function Hints({ text, put }: { text: string; put(text: string): void }) {
  const slash = /^\/([^\s/]*)$/.exec(text)?.[1]?.toLowerCase(), at = /(?:^|\s)@([\w./-]*)$/.exec(text)?.[1]?.toLowerCase(), [files, setFiles] = useState<string[]>([]);
  useEffect(() => { if (at !== undefined) call("fs:files").then(setFiles, () => {}); }, [at !== undefined]);
  if (slash !== undefined) {
    const mine: Command[] = [...COMMANDS, ...(state.value?.prompts ?? []).map((p) => ({ name: p.name, text: p.text, put: p.text }))], rank = (c: Command) => { const n = c.name.toLowerCase(); return n.startsWith(slash) ? 0 : c.also?.split(" ").some((x) => x.startsWith(slash)) ? 1 : n.includes(slash) ? 2 : 9; };
    const found = mine.map((c) => [c, rank(c)] as const).filter((x) => x[1] < 9).sort((a, b) => a[1] - b[1]).map((x) => x[0]);
    return found.length ? <div class="hints" role="listbox" aria-label="Commands">{found.map((c) => <button key={c.name} role="option" onClick={() => { put(c.put ?? ""); if (c.run) c.run(); }}><b>/{c.name}</b><span>{c.text}</span></button>)}</div> : null;
  }
  if (at === undefined) return null;
  const found = files.filter((f) => f.toLowerCase().includes(at)).sort((a, b) => a.length - b.length).slice(0, 30);
  return found.length ? <div class="hints" role="listbox" aria-label="Files">{found.map((f) => <button key={f} role="option" onClick={() => { if (!attachments.value.some((a) => a.path === f)) attachments.value = [...attachments.value, { path: f }]; put(text.replace(/@[\w./-]*$/, "")); }}><b>{f}</b></button>)}</div> : null;
}
function Composer({ hint, busy, full, onSend, onStop }: { hint: string; busy: boolean; /** With commands, files and photos. */ full?: boolean; onSend(text: string): void; onStop?(): void }) {
  const box = useRef<HTMLTextAreaElement>(null), s = state.value, a = s?.ais.find((x) => x.id === s.ai), shell = full && /^!/.test(draft.value);
  useEffect(() => { const el = box.current!; el.style.height = "0"; el.style.height = `${Math.min(150, el.scrollHeight)}px`; }, [draft.value]);
  const warm = useRef(""), key = `${s?.root}${s?.ai}`, put = (t: string) => { draft.value = t; if (t) box.current?.focus(); };
  const go = () => { const t = draft.value.trim(), btw = full && /^\/btw\s+(\S[\s\S]*)/i.exec(t)?.[1], planned = full && /^\/plan\s+(\S[\s\S]*)/i.exec(t)?.[1];
    if (btw) { draft.value = ""; side(btw); return; }
    if (planned) { mode.value = "plan"; onSend(planned); return; }
    if (t && t !== "!" && (!busy || full)) onSend(t); };
  const add = (c: string) => { const t = draft.value; put(c === "@" ? `${t}${t && !t.endsWith(" ") ? " " : ""}@` : t.startsWith(c) ? "" : c); box.current?.focus(); };
  return <div class={`composer ${shell ? "shell" : ""}`}>
    {full && <Hints text={draft.value} put={put} />}
    {attachments.value.length > 0 && <div class="chips">{attachments.value.map((x) => <button key={x.path} aria-label={`Remove ${x.path}`} onClick={() => { attachments.value = attachments.value.filter((y) => y !== x); }}><Paperclip size={12} />{x.path.split("/").pop()}<X size={12} /></button>)}</div>}
    {full && !busy && !draft.value && suggestion.value && <button class="next" onClick={() => put(suggestion.value)}><i aria-hidden="true">→</i>{suggestion.value}</button>}
    <div class="box"><span aria-hidden="true">&gt;</span><textarea ref={box} rows={1} aria-label="Message" placeholder={hint} value={draft.value} enterkeyhint="enter" onPaste={(e) => { const line = fold(e.clipboardData?.getData("text/plain") ?? ""); if (line) { e.preventDefault(); document.execCommand("insertText", false, line); } }} onInput={(e) => { draft.value = e.currentTarget.value; if (warm.current !== key && !busy && full) { warm.current = key; void call("ai:warm").catch(() => {}); } }}
      onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing && !matchMedia("(pointer: coarse)").matches) { e.preventDefault(); go(); } }} />
      {busy && onStop && !draft.value.trim() ? <button class="send stop" aria-label="Stop" onClick={onStop}><Square size={13} fill="currentColor" /></button> : <button class="send" aria-label="Send" disabled={!draft.value.trim()} onClick={go}><ArrowUp size={19} /></button>}</div>
    {full && s && <div class="quick"><PhotoButton onPhoto={(path) => { attachments.value = [...attachments.value, { path }]; }} /><button aria-label="Commands" onClick={() => add("/")}>/</button><button aria-label="Add a file" onClick={() => add("@")}>@</button><button aria-label="Run a command" onClick={() => add("!")}>!</button><span />
      <button class={`mode ${mode.value === "agent" ? s.power : mode.value}`} onClick={showPower}>{powerNow()}</button><button class="model" onClick={showModels}>{a?.model.split("/").pop() || "choose a model"}</button></div>}
  </div>;
}
/** Keeps the newest line in view until the user scrolls up. */
function Scroll({ deps, children }: { deps: unknown[]; children: ComponentChildren }) {
  const el = useRef<HTMLDivElement>(null), pinned = useRef(true), top = useRef(0);
  useEffect(() => { if (pinned.current && el.current) el.current.scrollTop = 1e9; }, deps);
  useEffect(() => { const w = new ResizeObserver(() => { if (pinned.current && el.current) el.current.scrollTop = 1e9; }); w.observe(el.current!); return () => w.disconnect(); }, []);
  return <div class="messages" ref={el} onScroll={(e) => { const c = e.currentTarget, left = c.scrollHeight - c.scrollTop - c.clientHeight; if (left < 50) pinned.current = true; else if (c.scrollTop < top.current) pinned.current = false; top.current = c.scrollTop; }}>{children}</div>;
}
const Hail = ({ of, model, place: where, children }: { of: Persona; model: string; place: string; children?: ComponentChildren }) => <div class="hello"><div class="hail"><h1>{of.name} <small>v{state.value?.update.now}</small></h1><Logo size={4} /><p><span>{model}</span><span>{where}</span></p></div>{children}</div>;
function Chat() {
  const s = state.value!, a = s.ais.find((x) => x.id === s.ai), who = a ? personaOf(a) : TOGETHER, list = s.view.items, plan = s.plan, w = work.value, open = plan.some((p) => p.status !== "completed");
  return <div class="chat tty" style={{ "--ai": who.color }}>
    {finding.value && <Find />}
    <Scroll deps={[list, s.approvals, s.plan, queued.value, all.value]}>
      <Hail of={who} model={a?.model || "No model chosen"} place={s.name}>{!list.length && <>{a?.ready ? who.starters.filter((t) => !t.startsWith("Remember")).slice(0, 3).map((t) => <button key={t} class="try" onClick={() => void send(t)}><i aria-hidden="true">&gt;</i>{t}</button>) : <button class="try" onClick={showModels}>Choose a model<ChevronRight size={15} /></button>}<p class="tips">Type <b>/</b> for everything you can do, <b>@</b> to add a file.</p><Tip /></>}</Hail>
      {all.value ? list.map((i, n) => <Item key={n} item={i} last={n === list.length - 1} />)
        : foldSteps(list).map((g, n, groups) => g.kind === "one" ? <Item key={g.at} item={g.item} last={g.at === list.length - 1} /> : <Fold key={g.at} group={g} live={s.busy && n === groups.length - 1} hint="show">{() => g.items.map((t) => <Item key={t.id} item={t} last={false} />)}</Fold>)}
      {s.busy && !s.approvals.length && <Working text={plan.find((p) => p.status === "in_progress")?.title ?? (activity.value || "Working")} since={w.since || Date.now()} written={w.written + w.more} about={w.more > 0}>{s.jobs.waiting && <button onClick={() => void attempt(() => call("jobs:move"))}>to the background</button>}</Working>}
      {plan.length > 0 && (s.busy || open) && <button class="steps" aria-expanded={steps.value} onClick={toggleSteps}>{steps.value ? <Todo steps={plan} /> : <span class="note">{plan.filter((p) => p.status === "completed").length} of {plan.length} steps done · tap to show them</span>}</button>}
      {queued.value.map((t, i) => <button key={i} class="queued" onClick={() => { queued.value = queued.value.filter((_, n) => n !== i); draft.value = t; }}>&gt; {t}<small>sent when it is done</small></button>)}
    </Scroll>
    <div class="tray">
      {pending.value.length > 0 && <button class="review" onClick={() => { tab.value = "changes"; }}>{pending.value.length} {pending.value.length === 1 ? "edit waits" : "edits wait"} for you<ChevronRight size={15} /></button>}
      <Questions />
      {!s.approvals.length && <Composer hint={s.busy ? "Add something for afterwards" : `Tell ${who.name} what to do`} busy={s.busy} full onSend={(t) => void send(t)} onStop={() => void attempt(() => call("ai:cancel"))} />}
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
  return <div class="chat tty" style={{ "--ai": TOGETHER.color }}>
    <Scroll deps={[s.group]}>
      <Hail of={TOGETHER} model="Ask once, every AI answers" place={`${able.length} can answer now`} />
      {rounds.map((r, n) => <div key={n} class="round"><div class="user">{r.question}</div>{r.answers.map((a) => <Answer key={a.ai} a={a} />)}{r.best && <Answer a={r.best} best />}</div>)}
      {!busy && good.length > 1 && !last?.best && <button class="btn wide" onClick={() => void attempt(() => call("group:combine", good[0]!.ai))}>Combine the answers into one</button>}
    </Scroll>
    <div class="tray"><Composer hint="Ask all of them" busy={busy} onStop={() => void attempt(() => call("group:cancel"))} onSend={(t) => { draft.value = ""; void call("group:ask", t, able).catch((e) => { draft.value = t; say((e as Error).message, true); }); }} /></div>
  </div>;
}
function Claude() {
  const s = state.value!, running = s.terminals.find((t) => t.kind === "claude"), [starting, setStarting] = useState(false);
  const start = async (resume: boolean) => { setStarting(true); await attempt(() => call("claude:start", ...room(), resume)); setStarting(false); };
  return <div class="chat tty" style={{ "--ai": CLAUDE_CODE.color }}>
    {running ? <Term key={running.id} id={running.id} hint="Message Claude Code" claude /> : <div class="messages"><Hail of={CLAUDE_CODE} model="Your Claude account" place={s.name}><button class="try" disabled={starting} onClick={() => void start(false)}><i aria-hidden="true">&gt;</i>Start</button><button class="try" disabled={starting} onClick={() => void start(true)}><i aria-hidden="true">&gt;</i>Continue last session</button></Hail></div>}
    <div class="tray"><Questions /></div>
  </div>;
}

// ---- files, edits and terminals ----------------------------------------------
function Files() {
  const [dir, setDir] = useState("."), [list, setList] = useState<Entry[] | null>(null), [file, setFile] = useState<FileData | null>(null), [every, setEvery] = useState<string[]>([]), [query, setQuery] = useState(""), path = openPath.value;
  useEffect(() => { setList(null); void attempt(async () => setList(await call("fs:list", dir))); }, [dir]);
  useEffect(() => { setFile(null); if (path) void attempt(async () => setFile(await call("fs:read", path))); }, [path]);
  useEffect(() => { if (query && !every.length) call("fs:files").then(setEvery, () => {}); }, [query]);
  if (path) return <div class="page"><header><button class="icon" aria-label="Close file" onClick={() => { openPath.value = null; }}><ChevronLeft size={20} /></button><b>{path}</b><button class="act" onClick={() => { attachments.value = [...attachments.value.filter((a) => a.path !== path), { path }]; setScreen("ai"); openPath.value = null; }}>Ask about it</button></header>
    <div class="scroll">{!file ? <p class="hint">Loading…</p> : file.image ? <img class="full" src={file.image} alt={path} /> : file.unsupported ? <p class="hint">{file.unsupported === "binary" ? "This is not a text file." : "This file is too large to show."}</p> : <pre class="code">{file.content || "(empty)"}</pre>}</div></div>;
  const q = query.trim().toLowerCase(), hits = q ? every.filter((f) => f.toLowerCase().includes(q)).slice(0, 60) : null;
  return <div class="page"><input class="filter" type="search" aria-label="Find a file" placeholder="Find a file" value={query} autocapitalize="off" autocorrect="off" spellcheck={false} onInput={(e) => setQuery(e.currentTarget.value)} />
    <div class="scroll">{hits ? <>{hits.map((f) => <Line key={f} icon={<File size={16} />} title={f.split("/").pop()!} detail={f.includes("/") ? f.slice(0, f.lastIndexOf("/")) : undefined} run={() => { openPath.value = f; }} />)}{!hits.length && <p class="hint">No file matches.</p>}</> : <>
      {dir !== "." && <Line icon={<ChevronLeft size={16} />} title=".." detail={dir} run={() => setDir(dir.includes("/") ? dir.slice(0, dir.lastIndexOf("/")) : ".")} />}
      {list?.map((e) => <Line key={e.path} icon={e.kind === "dir" ? <Folder size={16} /> : <File size={16} />} title={e.name + (e.kind === "dir" ? "/" : "")} end={e.kind === "dir" ? <ChevronRight size={16} /> : <span />} run={() => { if (e.kind === "dir") setDir(e.path); else openPath.value = e.path; }} />)}{list && !list.length && <p class="hint">This folder is empty.</p>}</>}</div></div>;
}
function ChangeCard({ c }: { c: Change }) {
  const [rows, setRows] = useState<Row[] | null>(null), waiting = c.state === "pending";
  const act = (what: string, arg: unknown) => void attempt(async () => { const r = [await call(what, arg)].flat() as Change[]; const bad = r.find((x) => x.error); if (bad) say(bad.error!, true); });
  const look = () => rows ? setRows(null) : void attempt(async () => { const x = await call("changes:content", c.id); setRows(diff(x.before, x.after)); });
  useEffect(() => { if (waiting) look(); }, []); // what waits for an answer is shown at once
  return <div class="change"><button onClick={look}><b>{c.path}</b><small><i class="plus">+{c.additions}</i> <i class="minus">−{c.deletions}</i>{!waiting && ` ${c.state === "applied" ? "written" : c.state}`}{c.kind === "delete" && " deletes the file"}</small></button>
    {rows && <DiffLines rows={rows} whole />}
    <div class="buttons">{waiting ? <><button class="btn" onClick={() => act("changes:reject", [c.id])}>Reject</button><button class="btn primary" onClick={() => act("changes:apply", [c.id])}>Accept</button></> : c.state === "applied" && <button class="btn" onClick={() => act("changes:undo", c.id)}>Undo</button>}</div></div>;
}
function Changes() {
  const every = state.value!.changes, waiting = pending.value, rest = every.filter((c) => c.state !== "pending").reverse();
  return <div class="page tty"><div class="scroll">
    {waiting.length > 1 && <div class="buttons top"><button class="btn primary" onClick={() => void attempt(async () => { const bad = (await call("changes:apply", waiting.map((c) => c.id)) as Change[]).find((c) => c.error); if (bad) say(bad.error!, true); })}>Accept all {waiting.length}</button></div>}
    {waiting.map((c) => <ChangeCard key={c.id} c={c} />)}{rest.length > 0 && <h3>Earlier</h3>}{rest.map((c) => <ChangeCard key={c.id} c={c} />)}{!every.length && <p class="hint">When an AI edits files, you see every change here and can accept or undo it.</p>}</div></div>;
}
function Terminals() {
  const list = state.value!.terminals.filter((t) => t.kind === "shell"), [chosen, setChosen] = useState<string | null>(null), id = list.some((t) => t.id === chosen) ? chosen! : list.at(-1)?.id;
  const add = () => void attempt(async () => setChosen((await call("term:create", ...room())).id));
  return <div class="page">{id && <header><div class="tabs">{list.map((t, i) => <button key={t.id} class={t.id === id ? "on" : ""} onClick={() => setChosen(t.id)}>{t.title} {i + 1}</button>)}</div><button class="icon" aria-label="End terminal" onClick={() => { if (confirm("End this terminal? What runs in it stops.")) void attempt(() => call("term:kill", id)); }}><Trash2 size={17} /></button><button class="icon" aria-label="New terminal" onClick={add}><Plus size={19} /></button></header>}
    {id ? <Term key={id} id={id} hint="Type a command" /> : <div class="messages tty"><p class="hint">A real terminal on your Mac, in {state.value!.name}.</p><button class="try" onClick={add}><i aria-hidden="true">&gt;</i>Open a terminal</button></div>}</div>;
}

// ---- the start screen: every project, and what is going on there ---------------
function Project({ p }: { p: PhoneProject }) {
  const [more, setMore] = useState(false), shown = more ? p.chats : p.chats.slice(0, 3);
  return <section class="project"><header><button class="name" onClick={() => visit(p.root)}><i class={`dot ${p.state}`} /><b>{p.name}</b>{STATES[p.state] ? <em class={p.state}>{STATES[p.state]}</em> : <small>{p.root.split("/").slice(-3, -1).join("/")}</small>}</button>
    <button class="act" aria-label={`New chat in ${p.name}`} onClick={() => visit(p.root, newChat)}><span>+ new</span></button></header>
    {shown.map((c) => <button key={c.id} class="session" onClick={() => visitChat(p.root, c)}><span>{c.title}</span><small>{ago(c.updated)}</small></button>)}
    {p.chats.length > 3 && <button class="session rest" onClick={() => setMore(!more)}>{more ? "Show less" : `… +${p.chats.length - 3} chats`}</button>}
    {!p.chats.length && <button class="session rest" onClick={() => visit(p.root)}>No chats yet</button>}</section>;
}
function Home() {
  const s = state.value, list = projects.value, online = link.value === "online", hot = { waiting: 0, working: 1, done: 2, idle: 3 }, order = [...list].sort((a, b) => hot[a.state] - hot[b.state] || Number(b.open) - Number(a.open));
  const live = order.filter((p) => p.open), rest = order.filter((p) => !p.open), [target, setTarget] = useState<string | null>(null), to = list.find((p) => p.root === (target ?? s?.root)) ?? live[0];
  useEffect(() => { look(); const t = setInterval(() => { if (!document.hidden) look(); }, 20000); return () => clearInterval(t); }, []);
  const choose = () => open("In which project?", () => <>{order.map((p) => <Line key={p.root} title={p.name} detail={p.root} on={p.root === to?.root} run={() => { setTarget(p.root); close(); }} />)}</>);
  const begin = (t: string) => { if (!to) return; draft.value = ""; visit(to.root, async () => {
      if (state.value!.busy) { draft.value = t; throw new Error("The AI there is still working. Your message is in the box."); }
      const text = draft.value, files = attachments.value; // what was being written there stays
      setScreen("ai"); await newChat(); attachments.value = []; await send(t); draft.value ||= text; if (!attachments.value.length) attachments.value = files;
    }); };
  return <div class="home tty">
    <header class="bar"><Logo size={2.6} /><h1>umbra</h1><small class={online ? "on" : ""}>{online ? "your Mac is connected" : "connecting…"}</small><button class="icon" aria-label="This phone" onClick={showPhone}><Ellipsis size={20} /></button></header>
    <Offline />
    <UpdateBar open={showUpdates} />
    <div class="scroll">
      <Tip />
      {live.map((p) => <Project key={p.root} p={p} />)}
      {rest.length > 0 && <h3>Recent folders</h3>}{rest.map((p) => <Project key={p.root} p={p} />)}
      {!list.length && <p class="hint">{online ? "No project is open on your Mac yet." : "Looking for your projects…"}</p>}
    </div>
    {to && online && <div class="tray"><button class="to" onClick={choose}>New chat in <b>{to.name}</b></button><Composer hint="What should be done?" busy={false} onSend={begin} /></div>}
  </div>;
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
const TABS: [Tab, string][] = [["chat", "chat"], ["files", "files"], ["changes", "edits"], ["terminal", "terminal"]];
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
const Offline = () => link.value === "offline" ? <p class="offline">{updating.value ? `Umbra is restarting with ${updating.value}…` : "Reconnecting to your Mac…"} <AtHome small /></p> : null;
function Phone() {
  if (link.value === "unpaired") return <Pair />;
  const s = state.value;
  if (place.value === "home" && (s || projects.value.length)) return <><Home /><Sheet /></>;
  if (!s) return <>{place.value === "project" && <header class="bar"><button class="icon" aria-label="All projects" onClick={leave}><ChevronLeft size={22} /></button></header>}<Wait /></>;
  const a = s.ais.find((x) => x.id === s.ai), who = screen.value === "claude" ? CLAUDE_CODE : screen.value === "together" || !a ? TOGETHER : personaOf(a), here = s.projects.find((p) => p.root === s.root), elsewhere = s.projects.filter((p) => p.root !== s.root && (p.state === "waiting" || p.state === "done")).length;
  const title = screen.value === "claude" ? "Claude Code" : (screen.value === "together" ? s.group.meta?.title : s.view.meta?.title) ?? "New chat";
  return <>
    <header class="bar"><button class="icon" aria-label="All projects" onClick={leave}><ChevronLeft size={22} />{elsewhere > 0 && <em>{elsewhere}</em>}</button>
      <button class="where" aria-label="Chats" onClick={showChats}><b>{title}</b><small>{here && here.state !== "idle" && <i class={`dot ${here.state}`} />}{s.name} · {who.name}</small></button>
      <button class="icon" aria-label="New chat" disabled={screen.value === "ai" && !s.view.items.length} onClick={() => void attempt(newChat)}><Plus size={21} /></button>
      <button class="icon" aria-label="Menu" onClick={() => open("Menu", () => <Menu />)}><Ellipsis size={20} /></button></header>
    <nav>{TABS.map(([id, name]) => <button key={id} class={tab.value === id ? "on" : ""} aria-current={tab.value === id} onClick={() => { tab.value = id; }}>{name}{id === "changes" && pending.value.length > 0 && <em>{pending.value.length}</em>}{id === "chat" && tab.value !== "chat" && s.approvals.length > 0 && <em>!</em>}</button>)}</nav>
    <Offline />
    <UpdateBar open={showUpdates} />
    <main>{!s.root ? <p class="hint">Choose a project first.</p>
      : tab.value === "files" ? <Files key={s.root} /> : tab.value === "changes" ? <Changes /> : tab.value === "terminal" ? <Terminals key={s.root} /> : screen.value === "claude" ? <Claude key={s.root} /> : screen.value === "together" ? <Together /> : <Chat key={s.root} />}</main>
    <Sheet />
  </>;
}
const Note = () => note.value && <button class={`toast ${note.value.bad ? "bad" : ""}`} aria-live="polite" onClick={() => { const go = note.value?.go; note.value = null; if (go) visit(go); }}>{note.value.text}{note.value.go && <ChevronRight size={15} />}</button>;

// Tapping a button while typing must not close the keyboard first: everything would move away under the finger.
addEventListener("mousedown", (e) => { if ((e.target as Element).closest("button") && /TEXTAREA|INPUT/.test(document.activeElement?.tagName ?? "")) e.preventDefault(); }, true);

// The keyboard covers the page on iPhones instead of making it smaller. And from the Home Screen, iPhones say a height
// that leaves out the status bar although the page lies under it: what is missing would stay empty below the message box.
const view = window.visualViewport, root = document.documentElement;
const inset = () => { const e = document.createElement("i"); e.style.cssText = "position:fixed;visibility:hidden;padding-top:env(safe-area-inset-top)"; document.body.append(e); const n = parseFloat(getComputedStyle(e).paddingTop) || 0; e.remove(); return n; };
const size = () => {
  const seen = view?.height ?? innerHeight, writing = /TEXTAREA|INPUT/.test(document.activeElement?.tagName ?? "") && matchMedia("(pointer: coarse)").matches, covered = innerHeight - seen > 120;
  const whole = innerHeight > innerWidth ? Math.max(window.screen.width, window.screen.height) : Math.min(window.screen.width, window.screen.height), missing = whole - innerHeight, under = installed && apple ? inset() : 0;
  root.style.setProperty("--h", `${!covered && under > 0 && missing > 0 && missing <= under + 1 ? whole : seen}px`);
  root.classList.toggle("under", under > 0); root.classList.toggle("typing", covered || writing); scrollTo(0, 0);
};
view?.addEventListener("resize", size); view?.addEventListener("scroll", size); addEventListener("resize", size); addEventListener("pageshow", () => { size(); setTimeout(size, 400); }); addEventListener("focusin", size); addEventListener("focusout", () => setTimeout(size, 150)); size();
const query = new URLSearchParams(location.search), to = query.get("go");
if (to) goTo(to); else if (location.hash.length > 1) link.value = "unpaired"; else connect();
if (to !== null || query.has("pass") && link.value !== "unpaired" && !installed) history.replaceState(null, "", "/");
if (to) enter();
const seen = () => { if (!document.hidden) void (navigator as { clearAppBadge?: () => Promise<void> }).clearAppBadge?.().catch(() => {}); };
document.addEventListener("visibilitychange", seen); seen();
navigator.serviceWorker?.addEventListener("message", (e) => { if (e.data?.go) { close(); visit(e.data.go); } });
void start();
render(<><Phone /><Note /></>, document.getElementById("root")!);
