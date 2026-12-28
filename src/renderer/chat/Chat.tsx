import { shared } from "../share";
import type { ComponentChildren } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { useSignalEffect } from "@preact/signals";
import { NEXT_THINK, THINKS, callOf, changeOf, sizeOf } from "../../shared/chat";
import { diff, type Row as DiffRow } from "../../shared/diff";
import { ArrowUp, Ban, Brain, Check, ChevronDown, ChevronRight, CircleAlert, CircleCheck, CircleDashed, Ellipsis, AppWindow, Bookmark, Copy, History, FileText, Image as Picture, ListChecks, LoaderCircle, MessageSquarePlus, MessagesSquare, Globe, Paperclip, Pencil, Search, ShieldAlert, Square, Terminal, Trash2, Undo2, X } from "lucide-preact";
import type { Approval, ApprovalDecision, Attachment, Change } from "../../shared/types";
import { call } from "../api";
import { run } from "../commands";
import { activeProvider, keyStates, personaOf, statusOf } from "../ais";
import { activeTab, openChange, openImage } from "../editor/tabs";
import { aiLayout, rosterOpen, settings, updateSettings, workspace } from "../state";
import { attempt, FileBadge, IconButton, openMenu, toastError } from "../ui/overlays";
import { copy, ReplyActions } from "./actions";
import { savePrompt, usePrompts } from "./prompts";
import { fuzzy } from "../ui/Palette";
import { Avatar } from "../ui/Avatar";
import { chooseModel, findLocalModels, isLocal, modelLists } from "./models";
import { Markdown } from "./Markdown";
import { CLAUDE, memberOf } from "./group";
import { CHOICES, INTENTS } from "../../shared/guide";
import { correct, activity, approvals, attachments, busy, cancel, changes, chat, chatMenu, draft, editsSince, enterAi, focusRequest, items, mode, newChat, pending, plan, queued, resolveChanges, resume, rewind, send, usage, type Item } from "./store";

const ICONS = { read_file: FileText, list_files: Search, search: Search, edit_file: Pencil, write_file: Pencil, delete_file: Trash2, run_command: Terminal, update_plan: ListChecks, ask_ai: MessagesSquare, web_search: Globe, read_page: Globe, open_file: AppWindow, control_app: AppWindow, show_image: Picture, remember: Bookmark } as Record<string, typeof FileText>;

type ToolItem = Extract<Item, { kind: "tool" }>;
function ToolRow({ item }: { item: Extract<Item, { kind: "tool" }> }) {
  const [open, setOpen] = useState(false);
  const Icon = ICONS[item.name] ?? FileText;
  const path = ["edit_file", "write_file", "delete_file"].includes(item.name) ? item.title.replace(/^\w+ /, "") : null;
  const change = path && item.status === "ok" ? changes.value.findLast((c) => c.path === path) : undefined;
  const output = useRef<HTMLPreElement>(null);
  useEffect(() => { output.current?.scrollTo(0, 1e9); }, [item.output, open]);
  const expandable = !!item.output || item.status === "error";
  const expanded = open || (item.name === "run_command" && item.status === "running" && !!item.output);
  return (
    <div class={`tool ${item.status}`}>
      <button class="tool-head" onClick={() => change ? openChange(change.id, change.path) : expandable && setOpen(!open)} aria-expanded={expandable ? expanded : undefined}>
        {item.status === "running" ? <LoaderCircle size={13} class="spin" /> : item.status === "ok" ? <Icon size={13} /> : item.status === "error" ? <CircleAlert size={13} /> : <Ban size={13} />}
        <span class={item.name === "run_command" ? "mono title" : "title"}>{item.title}</span>
        {!(aiLayout.value && item.summary === "Done") && <small>{item.summary}</small>}
        {expandable && !change && (expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />)}
      </button>
      {expanded && <pre ref={output}>{item.output || item.summary}</pre>}
    </div>
  );
}

/** How many lines of a long result are shown at first. */
const SHORT = 4, LONG = 16;
function Lines({ text, live }: { text: string; live: boolean }) {
  const [open, setOpen] = useState(false), all = text.replace(/\n+$/, "").split("\n"), more = all.length - SHORT;
  const shown = open || more <= 1 ? all : live ? all.slice(-SHORT) : all.slice(0, SHORT);
  return <div class="result"><pre>{shown.join("\n")}</pre>{more > 1 && <button onClick={() => setOpen(!open)}>{open ? "Show less" : `… ${more} more lines`}</button>}</div>;
}
function Edited({ change }: { change: Change }) {
  const [rows, setRows] = useState<DiffRow[]>([]), [open, setOpen] = useState(false);
  useEffect(() => { let on = true; call("changes:content", change.id).then((c) => { if (on) setRows(diff(c.before, c.after)); }, () => {}); return () => { on = false; }; }, [change.id, change.additions, change.deletions]);
  const more = rows.length - LONG, width = String(rows.at(-1)?.line ?? 1).length;
  if (change.kind === "delete" || !rows.length) return null;
  return <div class="result"><div class="edited">{(open || more <= 2 ? rows : rows.slice(0, LONG)).map((r, i) => <div key={i} class={r.kind}><i>{r.kind === "gap" ? "" : String(r.line).padStart(width)}</i><b>{r.kind === "add" ? "+" : r.kind === "del" ? "-" : " "}</b><span>{r.kind === "gap" ? "⋯" : r.text}</span></div>)}</div>
    {more > 2 && <button onClick={() => setOpen(!open)}>{open ? "Show less" : `… ${more} more lines`}</button>}</div>;
}
/** A step in a local AI's chat: the call, and under it what came of it. */
function CallRow({ item }: { item: ToolItem }) {
  const [what, given] = callOf(item), change = changeOf(item, items.value, changes.value), command = item.name === "run_command";
  const text = change ? sizeOf(change) : item.status === "running" || item.summary === "Done" || (command && item.output && item.summary === "Exit code 0") ? "" : item.summary;
  return <div class={`tool ${item.status}`}>
    <button class="tool-head" disabled={!change} onClick={() => change && openChange(change.id, change.path)} title={change ? `Review ${change.path}` : undefined}><span class="title">{what}{given && <em>({given})</em>}</span></button>
    {text && <small class="outcome">{text}</small>}
    {change && <Edited change={change} />}
    {command && item.output && <Lines text={item.output} live={item.status === "running"} />}
  </div>;
}

function Thinking({ text, live }: { text: string; live: boolean }) {
  const [open, setOpen] = useState(false);
  return <div class="thinking"><button onClick={() => setOpen(!open)} aria-expanded={open}><Brain size={13} class={live ? "pulse" : ""} />{live ? "Thinking" : "Thought process"}{open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}</button>{open && <Markdown text={text} />}</div>;
}

function EndRow({ item }: { item: Extract<Item, { kind: "end" }> }) {
  const last = items.value.at(-1) === item;
  const label = { cancelled: "Stopped", "step-limit": "Paused", refused: "Declined", truncated: "Cut off", error: "Failed" }[item.reason];
  return (
    <div class={`end ${item.reason === "error" ? "error" : ""}`}>
      {item.reason === "error" ? <CircleAlert size={14} /> : <Ban size={14} />}
      <div><b>{label}</b>{item.message && <p>{item.message}</p>}
        {last && !busy.value && <div class="row">
          {["error", "step-limit", "truncated"].includes(item.reason) && <button class="btn small" onClick={() => void attempt(resume)}>{item.reason === "error" ? "Try again" : "Continue"}</button>}
          {/key|settings|model/i.test(item.message ?? "") && <button class="btn small" onClick={() => run("settings.open")}>Open Settings</button>}
        </div>}
      </div>
    </div>
  );
}

/** Pictures are read from the folder each time, so the saved chat stays small and shows the current version. */
function ImageCard({ path, caption }: { path: string; caption?: string }) {
  const [src, setSrc] = useState<string | null>(null), [error, setError] = useState("");
  useEffect(() => { let live = true; call("fs:image", path).then((s) => live && setSrc(s), (e) => live && setError((e as Error).message)); return () => { live = false; }; }, [path]);
  if (error) return <div class="notice"><CircleAlert size={13} />{error}</div>;
  return <figure class="shot"><button aria-label={`Open ${path}`} onClick={() => void attempt(() => openImage(path))}>{src && <img src={src} alt={caption || path} />}</button><figcaption>{caption || path}</figcaption></figure>;
}

const chip = (a: Attachment) => a.path.split("/").pop() + (a.startLine ? `:${a.startLine}${a.endLine !== a.startLine ? `–${a.endLine}` : ""}` : "");

function UserActions({ item }: { item: Extract<Item, { kind: "user" }> }) {
  const edits = editsSince(item.turn).length;
  return <div class="actions">
    {edits > 0 && !busy.value && <IconButton small label="Undo everything since this message" onClick={() => void attempt(() => rewind(item.turn!))}><History size={13} /></IconButton>}
    <IconButton small label="Save as a prompt" onClick={() => void attempt(() => savePrompt(item.text))}><Bookmark size={13} /></IconButton>
    <IconButton small label="Copy message" onClick={() => copy(item.text)}><Copy size={13} /></IconButton></div>;
}

/** How Umbra's own model read a message. One click corrects it, and it learns from that. */
function UnderstoodLine({ item }: { item: Extract<Item, { kind: "user" }> }) {
  const u = item.understood!, newest = items.value.findLast((i) => i.kind === "user") === item;
  if (!newest && !u.chosen) return null;
  const pick = (e: MouseEvent) => openMenu(e, CHOICES.map((c) => ({ label: INTENTS[c], hint: c === u.intent ? "this is what it did" : undefined, run: () => void attempt(() => correct(item, c)) })));
  return <button class="understood" title="Not what you meant? Click to correct it. Umbra remembers." onClick={newest ? pick : undefined}>{u.sure ? INTENTS[u.intent] : `Not sure: ${INTENTS[u.intent].toLowerCase()}?`}</button>;
}

function Row({ item, last }: { item: Item; last: boolean }) {
  switch (item.kind) {
    case "user": return <div class="said"><UserActions item={item} /><div class="user">{item.attachments.length > 0 && <div class="chips">{item.attachments.map((a) => <span class="chip"><FileBadge path={a.path} />{chip(a)}</span>)}</div>}<p>{item.text}</p></div>{item.understood && <UnderstoodLine item={item} />}</div>;
    case "text": return <div class="reply"><Markdown text={item.text} />{!(last && busy.value) && <ReplyActions text={item.text} />}</div>;
    case "thinking": return <Thinking text={item.text} live={last && busy.value} />;
    case "image": return <ImageCard path={item.path} caption={item.caption} />;
    case "notice": return isConsole() && /^Done: |: done\.( Now starting on: |$)/.test(item.text) ? <div class="reply"><div class="md">{item.text}</div></div> : <div class="notice"><CircleAlert size={13} />{item.text}</div>;
    case "tool": return item.name === "update_plan" && item.status !== "error" ? null : isConsole() ? <CallRow item={item} /> : <ToolRow item={item} />;
    case "end": return <EndRow item={item} />;
  }
}

function PlanView() {
  const [wanted, setOpen] = useState(true), open = wanted && !approvals.value.length; // a question to the user needs the room
  const steps = plan.value, done = steps.filter((s) => s.status === "completed").length;
  if (!steps.length) return null;
  return (
    <div class="tray-card">
      <button class="tray-head" onClick={() => setOpen(!open)} aria-expanded={open}><ListChecks size={14} class="violet" /><b>Plan</b><small>{done} of {steps.length}</small><span class="progress"><i style={{ width: `${done / steps.length * 100}%` }} /></span>{open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}</button>
      {open && <ol class="plan">{steps.map((s) => <li class={s.status}>{s.status === "completed" ? <CircleCheck size={13} /> : s.status === "in_progress" ? <LoaderCircle size={13} class={busy.value ? "spin" : ""} /> : <CircleDashed size={13} />}<span>{s.title}</span></li>)}</ol>}
    </div>
  );
}

function ChangeRow({ change }: { change: Change }) {
  return (
    <li>
      <button class="change-name" title={`Review ${change.path}`} onClick={() => openChange(change.id, change.path)}><FileBadge path={change.path} /><span class={change.kind === "delete" ? "struck" : ""}>{change.path}</span>{change.protected && <ShieldAlert size={12} class="warn" aria-label="Protected file" />}</button>
      <span class="stats"><i class="add">+{change.additions}</i> <i class="del">−{change.deletions}</i></span>
      {change.state === "pending" ? <>
        <IconButton small label={`Reject ${change.path}`} onClick={() => void attempt(() => resolveChanges("reject", [change.id]))}><X size={13} /></IconButton>
        <IconButton small label={`Accept ${change.path}`} onClick={() => void attempt(() => resolveChanges("apply", [change.id]))}><Check size={13} /></IconButton>
      </> : <IconButton small label={`Undo ${change.path}`} onClick={() => void attempt(() => resolveChanges("undo", [change.id]))}><Undo2 size={13} /></IconButton>}
      {change.error && <p class="error-text">{change.error}</p>}
    </li>
  );
}
function ChangesView() {
  const waiting = pending.value, turns = new Set(items.value.map((i) => i.kind === "user" ? i.turn : undefined)), applied = changes.value.filter((c) => c.state === "applied" && turns.has(c.turn));
  const [showApplied, setShowApplied] = useState(false);
  if (!waiting.length && !applied.length) return null;
  const all = (action: "apply" | "reject") => void attempt(() => resolveChanges(action, waiting.map((c) => c.id)));
  return (
    <div class="tray-card">
      {waiting.length > 0 && <>
        <div class="tray-head"><Pencil size={14} class="violet" /><b>{waiting.length} {waiting.length === 1 ? "change" : "changes"} to review</b><span class="grow" />
          <button class="btn small" onClick={() => all("reject")}>Reject all</button><button class="btn small primary" onClick={() => all("apply")}>Accept all</button></div>
        <ul class="changes">{waiting.map((c) => <ChangeRow key={c.id} change={c} />)}</ul>
      </>}
      {applied.length > 0 && <>
        <button class="tray-head" onClick={() => setShowApplied(!showApplied)} aria-expanded={showApplied}><CircleCheck size={14} class="green" /><b>{applied.length} written to disk</b><span class="grow" />{showApplied ? <ChevronDown size={13} /> : <ChevronRight size={13} />}</button>
        {showApplied && <ul class="changes">{applied.map((c) => <ChangeRow key={c.id} change={c} />)}</ul>}
      </>}
    </div>
  );
}

/** A question from the AI. It takes the place of the message box and is answered with a number, arrows or a click. */
function ApprovalCard({ approval: a }: { approval: Approval }) {
  const n = a.kind === "command" ? pending.value.length : 0; // live: edits can be resolved while this is open
  const el = useRef<HTMLDivElement>(null), [at, setAt] = useState(0), calm = useRef(Date.now());
  const options: [string, ApprovalDecision][] = [
    ...(n ? [[`Accept ${n === 1 ? "edit" : "edits"} and run`, "apply-and-allow"], ["Run anyway", "allow"]] as [string, ApprovalDecision][] : [[a.kind === "command" ? "Run" : a.kind === "ask-ai" ? "Ask" : a.kind === "task" ? "Set it up" : "Allow", "allow"]] as [string, ApprovalDecision][]),
    ...(a.kind === "command" && !n ? [[a.risky || a.reason?.startsWith("Claude Code") ? "Always allow this command in this chat" : "Yes, and don't ask again in this chat", "allow-session"]] as [string, ApprovalDecision][] : []), ...(a.kind === "folder" && !a.risky ? [["Always allow this folder", "allow-session"]] as [string, ApprovalDecision][] : []), [a.kind === "task" ? "No" : "Don't allow", "deny"]];
  const decide = (d: ApprovalDecision) => void attempt(() => call("ai:approve", a.id, d));
  useEffect(() => { if (!document.activeElement || document.activeElement === document.body) el.current?.focus(); }, []);
  const onKey = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    // Someone who was still typing when the question appeared must not answer it by accident.
    const early = Date.now() - calm.current < 700; if (early) { calm.current = Date.now(); if (e.key !== "Tab") e.preventDefault(); return; }
    const number = Number(e.key);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") setAt((at + (e.key === "ArrowDown" ? 1 : -1) + options.length) % options.length);
    else if (e.key === "Enter" && e.target === el.current) decide(options[Math.min(at, options.length - 1)]![1]);
    else if (e.key === "Escape") decide("deny");
    else if (number >= 1 && number <= options.length) decide(options[number - 1]![1]);
    else return;
    e.preventDefault();
  };
  return (
    <div class="approval" role="alertdialog" aria-label="Approval needed" tabIndex={-1} ref={el} onKeyDown={onKey}>
      <b>{a.kind === "command" ? "Run this command?" : a.kind === "ask-ai" ? `Ask ${memberOf(a.target!).name}?` : a.kind === "task" ? "Set up this task?" : a.kind === "folder" ? `Let ${provider() ? personaOf(provider()!).name : "the AI"} use this ${a.risky && a.reason?.startsWith("This") ? "file" : "folder"} outside the project?` : `Let ${provider() ? personaOf(provider()!).name : "the AI"} read this file?`}</b>
      <pre>{a.detail}</pre>
      {a.reason && <p>{a.reason}</p>}
      {a.kind === "read-secret" && <p>It may contain passwords or keys. Its contents will be sent to {provider()?.name ?? "your AI provider"}.</p>}
      {a.kind === "ask-ai" && <p>{a.target === CLAUDE ? "This is sent to your own Claude Code and counts toward your Claude plan." : `This question is sent to ${memberOf(a.target!).name}, with any files it reads to answer.`}</p>}
      {n > 0 && <p class="warn">{n} unapplied {n === 1 ? "edit is" : "edits are"} not on disk, so the command will not see {n === 1 ? "it" : "them"} unless you accept first.</p>}
      <div class="ask-list">{options.map(([label, d], i) => <button key={d} class={i === at ? "at" : ""} onMouseEnter={() => setAt(i)} onClick={() => decide(d)}><i aria-hidden="true">{i === at ? "›" : " "} {i + 1}.</i>{label}</button>)}</div>
      <small>Enter to choose · Esc to refuse</small>
    </div>
  );
}
const provider = () => activeProvider.value;
const isConsole = () => !!provider() && isLocal(provider()!);

function Composer() {
  const box = useRef<HTMLTextAreaElement>(null);
  const [mention, setMention] = useState<{ query: string; at: number } | null>(null);
  const [files, setFiles] = useState<string[]>([]);
  const [index, setIndex] = useState(0);
  // The box comes back after a question was answered; the user goes on typing where they were.
  useEffect(() => { if (!document.activeElement || document.activeElement === document.body) box.current?.focus(); }, []);
  useSignalEffect(() => { if (focusRequest.value) requestAnimationFrame(() => box.current?.focus()); });
  useEffect(() => { const el = box.current!; el.style.height = "0"; el.style.height = `${Math.min(220, el.scrollHeight)}px`; }, [draft.value]);
  const picking = mention !== null;
  useEffect(() => { if (picking) call("fs:files").then(setFiles, toastError); }, [picking]);
  const slash = usePrompts(draft.value, (t) => { draft.value = t; box.current?.focus(); });
  const matches = useMemo(() => mention ? files.map((f) => [f, fuzzy(mention.query, f)] as const).filter((x) => x[1] !== null).sort((a, b) => a[1]! - b[1]!).slice(0, 8).map((x) => x[0]) : [], [mention, files]);
  const attach = (path: string) => {
    if (mention) { const t = draft.value; draft.value = t.slice(0, mention.at) + t.slice(mention.at + 1 + mention.query.length); }
    if (!attachments.value.some((a) => a.path === path && !a.startLine)) attachments.value = [...attachments.value, { path }];
    setMention(null); box.current?.focus();
  };
  const submit = async () => {
    const text = draft.value.trim();
    if (!text) return;
    draft.value = ""; back.current = 0;
    if (busy.value) { queued.value = [...queued.value, text]; return; }
    if (!await send(text)) draft.value = text;
  };
  const p = provider(), used = usage.value.input + usage.value.output;
  const [looking, setLooking] = useState(false);
  const pickModel = async (e: MouseEvent) => {
    e.preventDefault();
    if (looking) return;
    setLooking(true); await findLocalModels(); setLooking(false);
    const s = settings.value!;
    const options = s.providers.flatMap((x) => {
      const found = isLocal(x) ? modelLists.value[x.id]?.models ?? [] : [];
      const list = !x.model || found.some((m) => m.id === x.model) ? found : [{ id: x.model, loaded: false }, ...found];
      return list.slice(0, 40).map((m) => ({ label: `${x.id === s.activeProvider && m.id === x.model ? "✓ " : ""}${m.id}`, hint: m.loaded ? `${x.name} · loaded` : x.name, run: () => void chooseModel(x.id, m.id, true) }));
    });
    openMenu(e, [...options, ...(options.length ? ["-" as const] : []), { label: "Models and API keys…", run: () => run("settings.open") }]);
  };
  const smart = settings.value?.editMode === "auto" && settings.value.smartCommands, talk = mode.value === "ask";
  const own = smart && settings.value!.trust;
  const power = talk ? "Read only" : own ? "On its own" : smart ? "Smart" : settings.value?.editMode === "auto" ? "Edits automatically" : "Asks first";
  const local = !!p && isLocal(p), thinks = p?.think ?? "auto";
  // The model is loaded while the user types, so that the first answer does not wait for it.
  const warmed = useRef("");
  useEffect(() => { const key = `${p?.id}:${p?.model}`; if (local && draft.value && !busy.value && warmed.current !== key) { warmed.current = key; void call("ai:warm").catch(() => {}); } }, [draft.value !== "", p?.id, p?.model]);
  const back = useRef(0), setPower = (to: "ask" | "review" | "auto" | "own") => { mode.value = to === "ask" ? "ask" : "agent"; if (to !== "ask") void updateSettings({ editMode: to === "review" ? "review" : "auto", smartCommands: to !== "review", trust: to === "own" }); };
  const pickPower = (e: MouseEvent) => {
    const option = (label: string, hint: string, to: "ask" | "review" | "auto" | "own") => ({ label: `${label === power ? "✓ " : ""}${label}`, hint, run: () => setPower(to) });
    openMenu(e, [option("On its own", "Runs commands without asking, except dangerous ones", "own"), option("Smart", "Asks before most commands", "auto"), option("Asks first", "You accept everything", "review"), option("Read only", "Changes nothing", "ask")]);
  };
  return (
    <div class="writer"><div class="composer">
      {slash.menu}
      {mention && matches.length > 0 && <div class="mentions" role="listbox">{matches.map((f, i) => <button role="option" aria-selected={i === index} class={i === index ? "active" : ""} onMouseDown={(e) => { e.preventDefault(); attach(f); }}><FileBadge path={f} /><span>{f}</span></button>)}</div>}
      {attachments.value.length > 0 && <div class="chips">{attachments.value.map((a, i) => <span class="chip"><FileBadge path={a.path} />{chip(a)}<button aria-label={`Remove ${a.path}`} onClick={() => { attachments.value = attachments.value.filter((_, n) => n !== i); }}><X size={11} /></button></span>)}</div>}
      <textarea ref={box} rows={1} value={draft.value} disabled={!workspace.value} aria-label="Message"
        placeholder={!workspace.value ? "Open a folder to start" : mode.value === "agent" ? p ? `Message ${personaOf(p).name}` : "Message" : "Ask anything. Nothing will be changed"}
        onInput={(e) => {
          const el = e.currentTarget; draft.value = el.value;
          const m = /(?:^|\s)@([\w./-]*)$/.exec(el.value.slice(0, el.selectionStart));
          setMention(m ? { query: m[1]!, at: el.selectionStart - m[1]!.length - 1 } : null); setIndex(0);
        }}
        onBlur={() => setMention(null)}
        onKeyDown={(e) => {
          if (e.isComposing || slash.onKey(e)) return;
          if (mention && matches.length) {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setIndex((index + (e.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length); return; }
            if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); attach(matches[index]!); return; }
            if (e.key === "Escape") { setMention(null); return; }
          }
          if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void submit(); }
          if (e.key === "Escape" && busy.value) cancel();
          if (e.key === "Tab" && e.shiftKey) { e.preventDefault(); setPower(power === "Smart" ? "review" : power === "Asks first" ? "ask" : power === "Read only" ? "own" : "auto"); }
          // Up and down go through what was written before, as in a terminal.
          const said = items.value.flatMap((i) => i.kind === "user" ? [i.text] : []), n = back.current + (e.key === "ArrowUp" ? 1 : -1);
          if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !e.shiftKey && (!draft.value || (back.current > 0 && draft.value === said.at(-back.current))) && n >= 0 && n <= said.length && n !== back.current) { e.preventDefault(); back.current = n; draft.value = n ? said.at(-n)! : ""; }
        }} />
      {busy.value ? <button class="send stop" aria-label="Stop" title="Stop (Esc)" onClick={cancel}><Square size={11} fill="currentColor" /></button>
          : <button class="send" aria-label="Send" title="Send (Enter)" disabled={!draft.value.trim()} onClick={() => void submit()}><ArrowUp size={15} /></button>}
    </div>
      <div class="status-bar">
        <button class={`model edits ${talk ? "read" : smart ? "smart" : ""}`} title="What this AI may do" onClick={pickPower}><i /><span>{power}</span></button>
        <small class="keys">{busy.value ? "esc to stop" : "shift+tab to change"}</small>
        <span class="grow" />
        {shared.value && <button class="model shared" title={`${shared.value.name} can be opened in your Wi-Fi: ${shared.value.url}`} onClick={(e) => openMenu(e, [{ label: "Copy address", hint: shared.value!.url, run: () => void navigator.clipboard.writeText(shared.value!.url) }, { label: "Open here", run: () => void attempt(() => call("preview:external", shared.value!.url)) }, { label: "Stop sharing", run: () => void attempt(() => call("share:stop")) }])}><i /><span>On your Wi-Fi</span></button>}
        {activeTab.value?.kind === "file" && <IconButton small label={`Attach ${activeTab.value.path}`} onClick={() => attach(activeTab.value!.path)}><Paperclip size={14} /></IconButton>}
        {local && <button class="model think" title={THINKS[thinks][1]} onClick={() => void updateSettings({ providers: settings.value!.providers.map((x) => x.id === p!.id ? { ...x, think: NEXT_THINK[thinks] } : x) })}><span>{THINKS[thinks][0]}</span></button>}
        <button class="model" onClick={pickModel} title={p ? `${p.name}: ${p.model || "no model chosen"}${used ? `. ${used.toLocaleString()} tokens used in this chat` : ""}` : ""}><span>{p?.model || "Choose model"}</span>{looking ? <LoaderCircle size={11} class="spin" /> : <ChevronDown size={11} />}</button>
      </div>
    </div>
  );
}

/** What an AI's space looks like before the first message. */
function Greeting() {
  const p = activeProvider.value;
  if (!p) return null;
  const persona = personaOf(p), status = statusOf(p), local = isLocal(p);
  const memory = settings.value?.profiles[p.id]?.memory.trim();
  return (
    <div class="chat-empty">
      {local ? <div class="plate"><Avatar of={persona} size={34} /><div><h1>{persona.name}</h1><dl><dt>model</dt><dd>{p.model || "none chosen"}</dd><dt>folder</dt><dd title={workspace.value?.root}>{workspace.value?.root}</dd><dt>access</dt><dd>files, terminal, app{settings.value?.web ? ", internet" : ""}</dd></dl></div></div>
        : <div class="intro"><Avatar of={persona} size={34} /><div><h1>{persona.name}</h1><p>{persona.about}</p></div></div>}
      {!status.ready && <div class="setup">
        <b>{status.text}</b>
        <p>{local ? `Open ${p.name.replace(" (local)", "")} on this computer and start its server, or choose a model.` : persona.name === "Claude" ? "Add an API key to chat here, or use Claude Code with your Claude account and no key." : "Add an API key to start."}</p>
        <div class="row">{persona.name === "Claude" && <button class="btn small primary" onClick={() => run("claude.code")}>Use Claude Code</button>}<button class="btn small" onClick={() => run("settings.open")}>Open Settings</button>{local && <button class="btn small" onClick={() => void findLocalModels()}>Check again</button>}</div>
      </div>}
      {memory && <button class="link" onClick={() => run("settings.open")}>{memory.split("\n").length} saved {memory.split("\n").length === 1 ? "preference" : "preferences"}</button>}
    </div>
  );
}

/** Ideas for a first message, under the message box. */
function Starters() {
  const p = activeProvider.value;
  if (!p || !workspace.value || !statusOf(p).ready) return null;
  return <div class="starters"><h2>Suggestions</h2>{personaOf(p).starters.map((s) => <button key={s} onClick={() => { if (s.startsWith("Remember")) { draft.value = "Remember that I like "; focusRequest.value++; } else void send(s, "agent"); }}><span>{s}</span><ArrowUp size={13} /></button>)}</div>;
}

/** Finished steps in a row fold into one line; the answer matters more than how it got there. */
function Steps({ items: steps }: { items: ToolItem[] }) {
  const [open, setOpen] = useState(false), failed = steps.filter((s) => s.status !== "ok").length;
  return <div class="steps"><button onClick={() => setOpen(!open)} aria-expanded={open}>{steps.length} steps{failed > 0 && <em>{failed} failed</em>}{open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}</button>{open && steps.map((s) => <ToolRow key={s.id} item={s} />)}</div>;
}
function Conversation({ list }: { list: Item[] }) {
  const out: ComponentChildren[] = [];
  for (let i = 0; i < list.length; i++) {
    let end = i;
    if (aiLayout.value && !isConsole()) while (end < list.length && list[end]!.kind === "tool" && (list[end] as ToolItem).status !== "running") end++;
    const steps = (list.slice(i, end) as ToolItem[]).filter((t) => t.name !== "update_plan");
    if (steps.length > 1 && (end < list.length || !busy.value)) { out.push(<Steps key={`s${i}`} items={steps} />); i = end - 1; }
    else out.push(<Row key={i} item={list[i]!} last={i === list.length - 1} />);
  }
  return <>{out}</>;
}

/** Seconds since the AI began, so that a long step does not look like a frozen app. */
function Clock() {
  const [start] = useState(Date.now), [now, setNow] = useState(start);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const s = Math.round((now - start) / 1000);
  const [before] = useState(usage.value.output), written = usage.value.output - before, time = s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
  if (!isConsole()) return s < 2 ? null : <small class="clock">{time}</small>;
  return <small class="clock">({[time, written > 0 && `${written < 1000 ? written : `${(written / 1000).toFixed(1)}k`} tokens`, "esc to stop"].filter(Boolean).join(" · ")})</small>;
}

export function Chat() {
  const scroller = useRef<HTMLDivElement>(null), pinned = useRef(true), scrolled = useRef(0);
  useEffect(() => { // the chat gets smaller when a question or a panel appears; the newest line stays in view
    const el = scroller.current!, watch = new ResizeObserver(() => { if (pinned.current) el.scrollTo(0, 1e9); });
    watch.observe(el); return () => watch.disconnect();
  }, []);
  const mine = items.value.at(-1)?.kind === "user";
  useEffect(() => { if (mine) pinned.current = true; if (pinned.current) scroller.current?.scrollTo(0, 1e9); }, [items.value, plan.value, approvals.value, pending.value.length]);
  const list = items.value, p = activeProvider.value;
  const persona = p && personaOf(p);
  void keyStates.value;
  const switchAi = (e: MouseEvent) => openMenu(e, [
    ...(settings.value?.providers ?? []).map((x) => ({ label: `${x.id === p?.id ? "✓ " : ""}${personaOf(x).name}`, hint: statusOf(x).text, run: () => void attempt(() => enterAi(x.id)) })),
    { label: "Claude Code", hint: "Your Claude account", run: () => run("claude.code") }]);
  return (
    <section class={`panel chat ${p && isLocal(p) ? "console" : ""} ${list.length ? "" : "fresh"} ${rosterOpen.value ? "named" : ""}`} aria-label="AI chat" style={persona ? { "--ai": persona.color } : undefined}>
      <header class="panel-head">
        {persona && <button class="who" onClick={switchAi} title="Switch to another AI"><Avatar of={persona} live={busy.value} /><h2>{persona.name}</h2><ChevronDown size={12} /></button>}
        {chat.value && <><span class="chat-title">{chat.value.title}</span><IconButton small label="Chat options" onClick={(e) => openMenu(e, chatMenu(chat.value!))}><Ellipsis size={15} /></IconButton></>}
        <span class="grow" />
        {!rosterOpen.value && <IconButton label="New chat" disabled={!list.length} onClick={() => void attempt(newChat)}><MessageSquarePlus size={15} /></IconButton>}</header>
      <div class="messages" ref={scroller} onScroll={(e) => { const el = e.currentTarget, left = el.scrollHeight - el.scrollTop - el.clientHeight; if (left < 60) pinned.current = true; else if (el.scrollTop < scrolled.current) pinned.current = false; scrolled.current = el.scrollTop; }}>
        {!list.length && <Greeting />}
        <Conversation list={list} />
        {busy.value && !approvals.value.length && <div class="activity"><span class="orb" />{isConsole() ? `${plan.value.find((s) => s.status === "in_progress")?.title ?? (activity.value.replace(/^Running .*/s, "Running") || "Working")}…` : activity.value}<Clock /></div>}
        {isConsole() && plan.value.length > 0 && (busy.value || plan.value.some((s) => s.status !== "completed")) && <ol class="plan todo">{plan.value.map((s) => <li key={s.title} class={s.status}><i>{s.status === "completed" ? <Check size={11} /> : null}</i><span>{s.title}</span></li>)}</ol>}
      </div>
      <div class="tray">
        {!isConsole() && <PlanView />}
        {queued.value.map((t, i) => <button key={i} class="queued" title="Take it back" onClick={() => { queued.value = queued.value.filter((_, n) => n !== i); draft.value = t; focusRequest.value++; }}>› {t}<small>sent when it is done</small></button>)}
        <ChangesView />
        {approvals.value[0] ? <ApprovalCard key={approvals.value[0].id} approval={approvals.value[0]} /> : <Composer />}
      </div>
      {!list.length && <Starters />}
    </section>
  );
}
