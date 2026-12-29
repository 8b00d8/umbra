import { shared } from "../share";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { useSignalEffect } from "@preact/signals";
import { ArrowUp, Bookmark, ChevronDown, CircleAlert, Copy, Ellipsis, History, MessageSquarePlus, Square, X } from "lucide-preact";
import { version } from "../../../package.json";
import { THINKS, changeOf, foldSteps } from "../../shared/chat";
import { diff, type Row as DiffRow } from "../../shared/diff";
import { CHOICES, INTENTS } from "../../shared/guide";
import { End, Fold, Logo, Step, Thought, Todo, Took, Working, isProgress } from "../../shared/term";
import type { Approval, ApprovalDecision, Attachment } from "../../shared/types";
import { call, isMac } from "../api";
import { run } from "../commands";
import { activeProvider, keyStates, personaOf, statusOf } from "../ais";
import { activeTab, openChange, openImage } from "../editor/tabs";
import { aiLayout, layout, settings, workspace } from "../state";
import { attempt, IconButton, openMenu, toastError } from "../ui/overlays";
import { fuzzy } from "../ui/Palette";
import { copy, ReplyActions } from "./actions";
import { moveToBackground, pickJobs, pickRewind, help, NEXT, nextThink, pickAi, pickModel, pickPower, powerName, powerNow, savePrompt, setPower, useCommands, when } from "./commands";
import { fold, unfold } from "../../shared/paste";
import { Aside, askAside, aside } from "./Aside";
import { Record, record } from "./Record";
import { StatusLine } from "./StatusLine";
import { CLAUDE, memberOf } from "./group";
import { findLocalModels, isLocal } from "./models";
import { Markdown } from "./Markdown";
import { asTyped, jobs, suggestion, correct, activity, approvals, attachments, busy, cancel, changes, chat, chatMenu, chats, draft, editsSince, focusRequest, items, memory, newChat, openChat, pending, picker, plan, queued, resolveChanges, resume, rewind, send, work, type Item, type Pick } from "./store";

const provider = () => activeProvider.value;
/** On a Mac the control key is free for this, as in a terminal. Elsewhere the menu uses ctrl+o. */
const MORE = isMac ? "o" : "e", MORE_KEY = `ctrl+${MORE}`;
/** The control key moves a command to the background on a Mac. Elsewhere ctrl+b is the sidebar. */
const BACK_KEY = isMac ? "ctrl+b" : "alt+b";
type ToolItem = Extract<Item, { kind: "tool" }>;

function ToolRow({ item, all }: { item: ToolItem; all?: boolean }) {
  const change = changeOf(item, items.value, changes.value), [rows, setRows] = useState<DiffRow[]>([]);
  useEffect(() => { let on = true; if (change && change.kind !== "delete") call("changes:content", change.id).then((c) => { if (on) setRows(diff(c.before, c.after)); }, () => {}); return () => { on = false; }; }, [change?.id, change?.additions, change?.deletions]);
  return <Step item={item} change={change} rows={rows} all={all} hint={MORE_KEY} asking={approvals.value.length > 0} onOpen={change && (() => openChange(change.id, change.path))} />;
}
function EndRow({ item }: { item: Extract<Item, { kind: "end" }> }) {
  return <End item={item}>{items.value.at(-1) === item && !busy.value && item.reason !== "cancelled" && <div class="do">
    {["error", "step-limit", "truncated"].includes(item.reason) && <button onClick={() => void attempt(resume)}>{item.reason === "error" ? "Try again" : "Continue"}</button>}
    {/key|settings|model/i.test(item.message ?? "") && <button onClick={() => run("providers.open")}>Open Settings</button>}</div>}</End>;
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
  const pick = () => { picker.value = { title: "What did you mean?", detail: "Umbra remembers it for next time.", options: CHOICES.map((c) => ({ label: INTENTS[c], hint: c === u.intent ? "this is what it did" : undefined, on: c === u.intent, run: () => void attempt(() => correct(item, c)) })) }; };
  return <button class="understood" title="Not what you meant? Click to correct it. Umbra remembers." onClick={newest ? pick : undefined}>{u.sure ? INTENTS[u.intent] : `Not sure: ${INTENTS[u.intent].toLowerCase()}?`}</button>;
}

function Row({ item, last, all }: { item: Item; last: boolean; /** Every line, as in the record. */ all?: boolean }) {
  switch (item.kind) {
    case "user": { const own = /^! /.test(item.text), text = all ? item.text : item.shown ?? item.text; return <div class="said"><div class={`user ${own ? "shell" : ""}`}>{own ? text.slice(2) : text}{item.attachments.map((a) => <small key={a.path}>@{chip(a)}</small>)}</div><UserActions item={item} />{item.understood && <UnderstoodLine item={item} />}</div>; }
    case "text": return <div class="reply"><Markdown text={item.text} />{!(last && busy.value) && <ReplyActions text={item.text} />}</div>;
    case "thinking": return <Thought item={item} live={last && busy.value} all={all} />;
    case "image": return <ImageCard path={item.path} caption={item.caption} />;
    case "notice": return isProgress(item.text) ? <div class="reply"><div class="md">{item.text}</div></div> : <p class="note notice">{item.text}</p>;
    case "tool": return item.name === "update_plan" && item.status !== "error" ? null : <ToolRow item={item} all={all} />;
    case "took": return <Took item={item} />;
    case "end": return <EndRow item={item} />;
  }
}

/** Edits that wait for the user. */
function Waiting() {
  const waiting = pending.value, bad = changes.value.filter((c) => c.error && c.state !== "pending");
  if (!waiting.length && !bad.length) return null;
  const act = (what: "apply" | "reject", ids: string[]) => void attempt(() => resolveChanges(what, ids));
  return <div class="waiting">
    {waiting.length > 0 && <p><b>{waiting.length} {waiting.length === 1 ? "edit waits" : "edits wait"} for you</b><button aria-label="Accept all" onClick={() => act("apply", waiting.map((c) => c.id))}>accept all</button><button aria-label="Reject all" onClick={() => act("reject", waiting.map((c) => c.id))}>reject all</button></p>}
    {[...waiting, ...bad].map((c) => <div key={c.id}><button class="change-name" title={`Review ${c.path}`} onClick={() => openChange(c.id, c.path)}>{c.kind === "delete" ? "delete " : ""}{c.path}</button><span><i class="add">+{c.additions}</i> <i class="del">-{c.deletions}</i></span>{c.protected && <em>protected file</em>}
      {c.state === "pending" && <><button aria-label={`Accept ${c.path}`} onClick={() => act("apply", [c.id])}>accept</button><button aria-label={`Reject ${c.path}`} onClick={() => act("reject", [c.id])}>reject</button></>}{c.error && <em class="error-text">{c.error}</em>}</div>)}
  </div>;
}

/** Numbered lines to choose from with arrows, numbers or a click. */
function Choices({ options, at, setAt, from = 0, marks }: { options: { label: string; hint?: string; on?: boolean; run(): void }[]; at: number; setAt(n: number): void; from?: number; marks?: boolean }) {
  return <div class="ask-list">{options.map((o, i) => <button key={i} class={from + i === at ? "at" : ""} onMouseMove={() => { if (from + i !== at) setAt(from + i); }} onClick={o.run}><i aria-hidden="true">{from + i === at ? ">" : " "} {String(from + i + 1)}. </i><span>{o.label}{marks && o.on && <em aria-label="in use"> ✔{"\uFE0E"}</em>}</span>{o.hint && <small>{o.hint}</small>}</button>)}</div>;
}
/** A list in the place of the message box: models, chats, what the AI may do. */
function Picker({ pick }: { pick: Pick }) {
  const el = useRef<HTMLDivElement>(null), long = pick.options.length > 9, [query, setQuery] = useState("");
  const found = pick.options.filter((o) => `${o.label} ${o.hint ?? ""}`.toLowerCase().includes(query.trim().toLowerCase())), [at, setAt] = useState(Math.max(0, pick.options.findIndex((o) => o.on)));
  const now = Math.max(0, Math.min(at, found.length - 1)), from = Math.max(0, Math.min(now - 4, found.length - 9)), close = () => { picker.value = null; focusRequest.value++; };
  useLayoutEffect(() => { (el.current!.querySelector("input") ?? el.current!).focus(); setAt(Math.max(0, pick.options.findIndex((o) => o.on))); }, [pick]);
  const options = found.map((o) => ({ ...o, run: () => { close(); setTimeout(o.run, 20); } }));
  const onKey = (e: KeyboardEvent) => {
    if (e.metaKey || e.altKey || (e.ctrlKey && e.key !== "c")) return;
    const n = Number(e.key);
    if (e.key === "Escape" || e.ctrlKey) close();
    else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && found.length) setAt((now + (e.key === "ArrowDown" ? 1 : -1) + found.length) % found.length);
    else if (e.key === "Enter") { if (options[now]) options[now]!.run(); else close(); }
    else if (!long && n >= 1 && n <= options.length) options[n - 1]!.run();
    else return;
    e.preventDefault(); e.stopPropagation();
  };
  return <div class="picker" role="dialog" aria-label={pick.title} tabIndex={-1} ref={el} onKeyDown={onKey}>
    <b>{pick.title}</b>{pick.detail && <p>{pick.detail}</p>}
    {long && <label><i aria-hidden="true">⌕</i><input value={query} aria-label="Filter" placeholder="Type to filter" spellcheck={false} onInput={(e) => { setQuery(e.currentTarget.value); setAt(0); }} /></label>}
    {pick.text && <pre class="job">{pick.text}</pre>}
    {options.length ? <Choices options={options.slice(from, from + 9)} from={from} at={now} setAt={setAt} marks /> : <pre>{query ? "Nothing matches." : pick.empty}</pre>}
    <small class="foot">{options.length > 0 && "Enter to choose · "}<button onClick={close}>Esc to close</button>{long && ` · ${now + 1} of ${found.length}`}</small></div>;
}

/** A question from the AI. It takes the place of the message box and is answered with a number, arrows or a click. */
function ApprovalCard({ approval: a }: { approval: Approval }) {
  const n = a.kind === "command" ? pending.value.length : 0; // live: edits can be resolved while this is open
  const el = useRef<HTMLDivElement>(null), [at, setAt] = useState(0), calm = useRef(Date.now()), name = provider() ? personaOf(provider()!).name : "the AI";
  const plan = a.kind === "plan", options: [string, ApprovalDecision][] = plan ? [["Yes, and work on its own", "allow"], ["Yes, and I accept each edit", "allow-session"], ["No, keep planning", "deny"]] : [
    ...(n ? [[`Yes, and accept the ${n === 1 ? "edit" : "edits"} first`, "apply-and-allow"], [`Yes, without the ${n === 1 ? "edit" : "edits"}`, "allow"]] as [string, ApprovalDecision][] : [["Yes", "allow"]] as [string, ApprovalDecision][]),
    ...(a.kind === "command" && !n ? [[a.risky || a.reason?.startsWith("Claude Code") ? "Yes, and always allow this command in this chat" : "Yes, and don't ask again in this chat", "allow-session"]] as [string, ApprovalDecision][] : []), ...(a.kind === "folder" && !a.risky ? [["Yes, and always allow this folder", "allow-session"]] as [string, ApprovalDecision][] : []), ["No", "deny"]];
  const [comment, setComment] = useState<string | null>(null), field = useRef<HTMLInputElement>(null), canComment = !a.reason?.startsWith("Claude Code");
  const decide = (d: ApprovalDecision, said?: string) => void attempt(() => call("ai:approve", a.id, d, said));
  /** Whoever turns a plan down is asked what should be different. */
  const choose = (n: number) => { setAt(n); if (plan && options[n]![1] === "deny" && comment === null) setComment(""); else decide(options[n]![1], comment ?? undefined); };
  useLayoutEffect(() => { if (comment !== null) field.current?.focus(); }, [comment === null]);
  useEffect(() => { if (!document.activeElement || document.activeElement === document.body) el.current?.focus(); }, []);
  const onKey = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.target === field.current) {
      if (e.key === "Enter" && !e.isComposing) decide(options[at]![1], comment ?? "");
      else if (e.key === "Escape") { setComment(null); el.current?.focus(); }
      else if (e.key === "ArrowDown" || e.key === "ArrowUp") setAt((at + (e.key === "ArrowDown" ? 1 : -1) + options.length) % options.length);
      else return;
      e.preventDefault(); e.stopPropagation(); return;
    }
    // Someone who was still typing when the question appeared must not answer it by accident.
    const early = Date.now() - calm.current < 700; if (early) { calm.current = Date.now(); if (e.key !== "Tab") e.preventDefault(); return; }
    const number = Number(e.key);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") setAt((at + (e.key === "ArrowDown" ? 1 : -1) + options.length) % options.length);
    else if (e.key === "Enter" && e.target === el.current) choose(Math.min(at, options.length - 1));
    else if (e.key === "Escape") decide("deny");
    else if (e.key === "Tab" && !e.shiftKey && canComment) setComment(comment ?? "");
    else if (number >= 1 && number <= options.length) choose(number - 1);
    else return;
    e.preventDefault();
  };
  const place = a.risky && a.reason?.startsWith("This") ? "file" : "folder";
  const [title, ask] = plan ? ["The plan is ready", "Do you want it to start?"] : a.kind === "command" ? ["Run command", "Do you want to run this?"] : a.kind === "ask-ai" ? [`Ask ${memberOf(a.target!).name}`, "Do you want to send this question?"] : a.kind === "task" ? ["New task", "Do you want to set this up?"]
    : a.kind === "folder" ? [`${place === "file" ? "File" : "Folder"} outside the project`, `Do you want to let ${name} use this ${place}?`] : ["Read a private file", `Do you want to let ${name} read this?`];
  return (
    <div class="approval" role="alertdialog" aria-label="Approval needed" tabIndex={-1} ref={el} onKeyDown={onKey}>
      <b>{title}</b>
      {plan ? <p>It is above. Nothing was changed so far.</p> : <pre>{a.detail}</pre>}
      {a.reason && <p>{a.reason}</p>}
      {a.kind === "read-secret" && <p>It may contain passwords or keys. Its contents will be sent to {provider()?.name ?? "your AI provider"}.</p>}
      {a.kind === "ask-ai" && <p>{a.target === CLAUDE ? "This is sent to your own Claude Code and counts toward your Claude plan." : `It is sent to ${memberOf(a.target!).name}, with any files it reads to answer.`}</p>}
      {n > 0 && <p class="warn">{n} {n === 1 ? "edit is" : "edits are"} not on disk yet, so the command will not see {n === 1 ? "it" : "them"} unless you accept first.</p>}
      <h3>{ask}</h3>
      <Choices options={options.map(([label, d], i) => ({ label, hint: d === "deny" ? "esc" : undefined, run: () => choose(i) }))} at={at} setAt={(n) => { if (comment === null) setAt(n); }} />
      {comment !== null ? <label class="comment"><i aria-hidden="true">{">"}</i><input ref={field} value={comment} aria-label="Comment" placeholder={plan && options[at]![1] === "deny" ? "What should be different? Enter without words stops here" : `Tell ${name} something with "${options[at]![0].split(",")[0]}"`} onInput={(e) => setComment(e.currentTarget.value)} /></label>
        : canComment && <small class="foot"><button onClick={() => setComment("")}>Tab to add a comment</button></small>}
    </div>
  );
}

const KEYS: [string, string][] = [["/", "everything you can do"], ["@", "add a file"], ["!", "run a command yourself"], ["shift+tab", "what it may do by itself"], [MORE_KEY, "read and search everything"], ["ctrl+t", "show or hide the steps"], [BACK_KEY, "command to the background"], ["/btw", "ask on the side"], ["tab", "take the grey suggestion"], ["↑", "earlier messages"], ["esc", "stop the AI"], ["esc esc", "clear the box, or go back"], ["shift+enter", "new line"], [isMac ? "⌘B" : "ctrl+B", "chats, files and AIs"], [isMac ? "⌘J" : "ctrl+J", "terminal"]];

function Composer() {
  const box = useRef<HTMLTextAreaElement>(null);
  const [mention, setMention] = useState<{ query: string; at: number } | null>(null);
  const [files, setFiles] = useState<string[]>([]);
  const [index, setIndex] = useState(0);
  // The box comes back after a question was answered; the user goes on typing where they were.
  useEffect(() => { if (!document.activeElement || document.activeElement === document.body) box.current?.focus(); }, []);
  useSignalEffect(() => { if (focusRequest.value) requestAnimationFrame(() => box.current?.focus()); });
  useEffect(() => { const el = box.current!; el.style.height = "0"; el.style.height = `${Math.min(260, el.scrollHeight)}px`; }, [draft.value]);
  const picking = mention !== null;
  useEffect(() => { if (picking) call("fs:files").then(setFiles, toastError); }, [picking]);
  const slash = useCommands(draft.value, (t) => { draft.value = t; box.current?.focus(); });
  const matches = useMemo(() => mention ? files.map((f) => [f, fuzzy(mention.query, f)] as const).filter((x) => x[1] !== null).sort((a, b) => a[1]! - b[1]!).slice(0, 8).map((x) => x[0]) : [], [mention, files]);
  const attach = (path: string) => {
    if (mention) { const t = draft.value; draft.value = t.slice(0, mention.at) + t.slice(mention.at + 1 + mention.query.length); }
    if (!attachments.value.some((a) => a.path === path && !a.startLine)) attachments.value = [...attachments.value, { path }];
    setMention(null); box.current?.focus();
  };
  const submit = async () => {
    const text = draft.value.trim();
    if (!text || text === "!") return;
    const side = /^\/btw\s+(\S[\s\S]*)/i.exec(text)?.[1], planned = /^\/plan\s+(\S[\s\S]*)/i.exec(text)?.[1];
    if (side) { draft.value = ""; askAside(unfold(side)); return; }
    if (planned) { setPower("plan"); draft.value = planned; return submit(); }
    draft.value = ""; back.current = 0; help.value = false;
    if (busy.value) { queued.value = [...queued.value, text]; return; }
    if (!await send(text)) draft.value = text;
  };
  const p = provider(), power = powerNow(), local = !!p && isLocal(p), thinks = p?.think ?? "auto", back = useRef(0), esc = useRef(0), [again, setAgain] = useState(false), cleared = useRef(""), hint = !draft.value && !busy.value && suggestion.value, shell = /^!/.test(draft.value), m = memory.value, left = m ? Math.max(0, Math.round(100 - m.used / m.room * 100)) : null;
  // The model is loaded while the user types, so that the first answer does not wait for it.
  const warmed = useRef("");
  useEffect(() => { const key = `${p?.id}:${p?.model}`; if (local && draft.value && !shell && !busy.value && warmed.current !== key) { warmed.current = key; void call("ai:warm").catch(() => {}); } }, [draft.value !== "", p?.id, p?.model]);
  const files_ = mention && matches.length > 0 && <div class="mentions" role="listbox" aria-label="Files">{matches.map((f, i) => <button key={f} role="option" aria-selected={i === index} class={i === index ? "active" : ""} onMouseDown={(e) => { e.preventDefault(); attach(f); }}><b>{f}</b></button>)}</div>;
  return (
    <div class={`writer ${shell ? "shell" : ""}`}><div class="composer">
      {attachments.value.length > 0 && <div class="chips">{attachments.value.map((a, i) => <span class="chip">@{chip(a)}<button aria-label={`Remove ${a.path}`} onClick={() => { attachments.value = attachments.value.filter((_, n) => n !== i); }}><X size={11} /></button></span>)}</div>}
      <span class="prompt" aria-hidden="true">{">"}</span>
      <textarea ref={box} rows={1} value={draft.value} disabled={!workspace.value} aria-label="Message" spellcheck={false}
        placeholder={!workspace.value ? "Open a folder to start" : hint ? hint : items.value.length ? "" : `Try "${(p ? personaOf(p).starters[0] : "") || "What files are here?"}"`}
        onInput={(e) => {
          const el = e.currentTarget; if (el.value === "?" && !draft.value) { el.value = ""; help.value = !help.value; return; }
          draft.value = el.value;
          const m = /(?:^|\s)@([\w./-]*)$/.exec(el.value.slice(0, el.selectionStart));
          setMention(m ? { query: m[1]!, at: el.selectionStart - m[1]!.length - 1 } : null); setIndex(0);
        }}
        onPaste={(e) => { // long text becomes one short line, so that the box stays readable
          const line = fold(e.clipboardData?.getData("text/plain") ?? "");
          if (line) { e.preventDefault(); document.execCommand("insertText", false, line); }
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
          if (e.key === "Escape") { if (busy.value) cancel(); else if (help.value) help.value = false; else if (draft.value === "!") draft.value = "";
            else if (Date.now() - esc.current < 900) { esc.current = 0; setAgain(false); if (draft.value) { cleared.current = draft.value; draft.value = ""; } else pickRewind(); }
            else { esc.current = Date.now(); setAgain(true); setTimeout(() => setAgain(false), 900); } }
          if (hint && ((e.key === "Tab" && !e.shiftKey) || e.key === "ArrowRight")) { e.preventDefault(); draft.value = hint; return; }
          if (e.key === "Tab" && e.shiftKey) { e.preventDefault(); setPower(NEXT[power]); }
          // Up and down go through what was written before, as in a terminal.
          const said = [...items.value.flatMap((i) => i.kind === "user" ? [asTyped(i)] : []), ...(cleared.current ? [cleared.current] : [])], n = back.current + (e.key === "ArrowUp" ? 1 : -1);
          if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !e.shiftKey && (!draft.value || (back.current > 0 && draft.value === said.at(-back.current))) && n >= 0 && n <= said.length && n !== back.current) { e.preventDefault(); back.current = n; draft.value = n ? said.at(-n)! : ""; }
        }} />
      {busy.value ? <button class="send stop" aria-label="Stop" title="Stop (Esc)" onClick={cancel}><Square size={10} fill="currentColor" /></button>
          : <button class="send" aria-label="Send" title="Send (Enter)" disabled={!draft.value.trim()} onClick={() => void submit()}><ArrowUp size={14} /></button>}
    </div>
      {slash.menu || files_ || (help.value ? <div class="help" role="note" aria-label="Keys">{KEYS.map(([k, t]) => <span key={k}><b>{k}</b>{t}</span>)}</div> : <><div class="status-bar">
        <button class={`edits ${power}`} title="What this AI may do" onClick={pickPower}>{">>"} {powerName(power)}</button>
        <small>{again ? draft.value ? "esc again to clear" : "esc again to go back" : shell ? "runs in your folder at once" : busy.value ? "esc to stop" : hint ? "tab to take the suggestion" : "shift+tab to change · ? for help"}</small>
        <span class="grow" />
        {jobs.value.jobs.some((j) => j.state === "running") && <button class="shared" onClick={pickJobs}>{jobs.value.jobs.filter((j) => j.state === "running").length} in the background</button>}
        {shared.value && <button class="shared" title={`${shared.value.name} can be opened in your Wi-Fi: ${shared.value.url}`} onClick={(e) => openMenu(e, [{ label: "Copy address", hint: shared.value!.url, run: () => void navigator.clipboard.writeText(shared.value!.url) }, { label: "Open here", run: () => void attempt(() => call("preview:external", shared.value!.url)) }, { label: "Stop sharing", run: () => void attempt(() => call("share:stop")) }])}>on your Wi-Fi</button>}
        {activeTab.value?.kind === "file" && <button aria-label={`Attach ${activeTab.value.path}`} title={`Attach ${activeTab.value.path}`} onClick={() => attach(activeTab.value!.path)}>@{activeTab.value.path.split("/").pop()}</button>}
        {local && <button class="think" title={THINKS[thinks][1]} onClick={nextThink}>{THINKS[thinks][0].toLowerCase()}</button>}
        <button class="model" onClick={() => void pickModel()} title={p ? `${p.name}: ${p.model || "no model chosen"}` : ""}>{p?.model || "choose a model"}</button>
        {left !== null && left < 60 && <small title="How much of the model's memory is free. Umbra drops the oldest parts by itself.">{left}% memory left</small>}
      </div><StatusLine /></>)}
    </div>
  );
}

/** The top of every conversation. */
function Hail() {
  const p = provider();
  if (!p) return null;
  const persona = personaOf(p), status = statusOf(p), local = isLocal(p), earlier = chats.value.filter((c) => c.provider === p.id && c.id !== chat.value?.id).slice(0, 3), notes = settings.value?.profiles[p.id]?.memory.trim().split("\n").filter(Boolean).length ?? 0;
  const starter = (s: string) => { if (busy.value) return; if (s.startsWith("Remember")) { draft.value = "Remember that I like "; focusRequest.value++; } else void send(s, "agent"); };
  return (
    <div class="chat-empty">
      <div class="hail"><h1>{persona.name} <small>v{version}</small></h1>
        <div class="me"><b>{new Date().getHours() < 5 ? "Still up?" : new Date().getHours() < 12 ? "Good morning" : new Date().getHours() < 18 ? "Good afternoon" : "Good evening"}</b><Logo /><span title={p.model}>{p.model || "no model chosen"}</span><span>{local ? "on this computer" : p.name}{notes > 0 && ` · ${notes} ${notes === 1 ? "note" : "notes"} about you`}</span><span title={workspace.value?.root}>{workspace.value?.root.replace(/^\/(Users|home)\/[^/]+/, "~")}</span></div>
        <div class="side"><h2>Say what you want in your own words</h2>{persona.starters.slice(0, 3).map((s) => <button key={s} onClick={() => starter(s)}><span>{s}</span></button>)}<p>Type <b>/</b> to see everything you can do.</p><hr /><h2>Earlier chats</h2>{earlier.map((c) => <button key={c.id} onClick={() => void attempt(() => openChat(c.id))}><small>{when(c.updated)}</small><span>{c.title}</span></button>)}{!earlier.length && <p>None in this folder yet</p>}</div></div>
      {!status.ready && <div class="end"><p>{status.text}. {local ? p.id === "umbra" ? "Download a model or choose one to start." : `Open ${p.name.replace(" (local)", "")} on this computer and start its server, or choose a model.` : persona.name === "Claude" ? "Add an API key to chat here, or use Claude Code with your Claude account and no key." : "Add an API key to start."}</p>
        <div class="do">{persona.name === "Claude" && <button onClick={() => run("claude.code")}>Use Claude Code</button>}<button onClick={() => run(p.id === "umbra" ? "models.open" : "providers.open")}>{p.id === "umbra" ? "Get a model" : "Open Settings"}</button>{local && <button onClick={() => void findLocalModels()}>Check again</button>}</div></div>}
    </div>
  );
}

export function Chat() {
  const scroller = useRef<HTMLDivElement>(null), pinned = useRef(true), scrolled = useRef(0);
  useEffect(() => { // the chat gets smaller when a question or a panel appears; the newest line stays in view
    const el = scroller.current!, watch = new ResizeObserver(() => { if (pinned.current) el.scrollTo(0, 1e9); });
    watch.observe(el); return () => watch.disconnect();
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as Element).closest?.(".monaco-editor, .xterm")) return;
      if (jobs.value.waiting && e.code === "KeyB" && !e.metaKey && !e.shiftKey && (isMac ? e.ctrlKey && !e.altKey : e.altKey && !e.ctrlKey)) { e.preventDefault(); moveToBackground(); return; }
      if (!e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      if (e.key === MORE) record.value = !record.value;
      else if (e.key === "t") layout.steps.value = !layout.steps.value;
      else if (isMac && e.key === "c" && busy.value) cancel();
      else return;
      e.preventDefault();
    };
    addEventListener("keydown", onKey); return () => removeEventListener("keydown", onKey);
  }, []);
  const mine = items.value.at(-1)?.kind === "user";
  useEffect(() => { if (mine) pinned.current = true; if (pinned.current) scroller.current?.scrollTo(0, 1e9); }, [items.value, plan.value, approvals.value, pending.value.length, layout.steps.value, record.value, picker.value, aside.value]);
  const list = items.value, p = provider(), persona = p && personaOf(p), w = work.value, ai = aiLayout.value;
  void keyStates.value;
  // A click on an empty place goes to the message box, as in a terminal.
  const toBox = (e: MouseEvent) => { if (!record.value && !getSelection()?.toString() && !(e.target as Element).closest("button, a, textarea, input, pre, .md, .edited")) focusRequest.value++; };
  return (
    <section class={`panel chat tty ${list.length ? "" : "fresh"}`} aria-label="AI chat" style={{ "--ai": "var(--violet)" }} onClick={toBox}>
      {!ai && <header class="panel-head">
        {persona && <button class="who" onClick={pickAi} title="Switch to another AI"><h2>{persona.name}</h2><ChevronDown size={12} /></button>}
        {chat.value && <><span class="chat-title">{chat.value.title}</span><IconButton small label="Chat options" onClick={(e) => openMenu(e, chatMenu(chat.value!))}><Ellipsis size={15} /></IconButton></>}
        <span class="grow" /><IconButton label="New chat" disabled={!list.length} onClick={() => void attempt(newChat)}><MessageSquarePlus size={15} /></IconButton></header>}
      {record.value && <Record keyName={MORE_KEY} row={(item, last) => <Row item={item} last={last} all />} />}
      <div class="messages" ref={scroller} onScroll={(e) => { const el = e.currentTarget, left = el.scrollHeight - el.scrollTop - el.clientHeight; if (left < 60) pinned.current = true; else if (el.scrollTop < scrolled.current) pinned.current = false; scrolled.current = el.scrollTop; }}>
        <Hail />
        {settings.value?.simple ? foldSteps(list).map((g, n, all) => g.kind === "one" ? <Row key={g.at} item={g.item} last={g.at === list.length - 1} />
          : <Fold key={g.at} group={g} live={busy.value && n === all.length - 1} hint="click to see the steps">{() => g.items.map((t) => <ToolRow key={t.id} item={t} />)}</Fold>)
          : list.map((item, i) => <Row key={i} item={item} last={i === list.length - 1} />)}
        {busy.value && !approvals.value.length && <Working text={plan.value.find((s) => s.status === "in_progress")?.title ?? (activity.value || "Working")} since={w.since} written={w.written + w.more} about={w.more > 0}>{jobs.value.waiting && <><button onClick={moveToBackground}>{BACK_KEY} to run in the background</button> · </>}<button onClick={cancel}>esc to stop</button></Working>}
        {plan.value.length > 0 && (busy.value || plan.value.some((s) => s.status !== "completed")) && (layout.steps.value ? <Todo steps={plan.value} /> : <button class="note steps-hidden" onClick={() => { layout.steps.value = true; }}>{plan.value.filter((s) => s.status === "completed").length} of {plan.value.length} steps done · ctrl+t to show them</button>)}
      </div>
      <div class="tray">
        {queued.value.map((t, i) => <button key={i} class="queued" title="Take it back" onClick={() => { queued.value = queued.value.filter((_, n) => n !== i); draft.value = t; focusRequest.value++; }}>{`> ${t}`}<small>sent when it is done</small></button>)}
        <Waiting />
        {approvals.value[0] ? <ApprovalCard key={approvals.value[0].id} approval={approvals.value[0]} /> : picker.value ? <Picker pick={picker.value} /> : aside.value ? <Aside /> : <Composer />}
      </div>
    </section>
  );
}
