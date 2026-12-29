import { useEffect, useRef, useState } from "preact/hooks";
import { useSignalEffect } from "@preact/signals";
import { ArrowRight, ArrowUp, ChevronDown, CircleAlert, Ellipsis, Merge, Plus, Square } from "lucide-preact";
import type { GroupAnswer, GroupRound } from "../../shared/types";
import { call } from "../api";
import { run } from "../commands";
import { startClaude } from "../panels/terminal-store";
import { layout, rosterOpen, workspace } from "../state";
import { Avatar, TogetherMark } from "../ui/Avatar";
import { attempt, IconButton, openMenu } from "../ui/overlays";
import { checkClaude, chosen, CLAUDE, group, loadGroup, memberOf, members, newGroup } from "./group";
import { Markdown } from "./Markdown";
import { ReplyActions } from "./actions";
import { useCommands } from "./commands";
import { chatMenu, focusRequest, openChat } from "./store";

const IDEAS = ["What is in this folder, and what should I do next?", "Find the biggest problem in this project", "Give me your honest opinion on an idea: "];
const seconds = (ms: number) => ms < 9950 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms / 1000)} s`;

async function goOn(ai: string) {
  const next = await call("group:continue", ai);
  if (next.chat) await openChat(next.chat);
  if (next.session) { layout.screen.value = "claude"; await startClaude(next.session); }
}

function Answer({ a, last }: { a: GroupAnswer; last: boolean }) {
  const p = memberOf(a.ai, a.name), working = a.state === "working";
  return (
    <article class={`answer ${a.state}`} style={{ "--ai": p.color }} aria-busy={working} aria-label={`${p.name}'s answer`}>
      <header><Avatar of={p} live={working} /><b>{p.name}</b><small>{working ? a.step : a.state === "stopped" ? "Stopped" : a.state === "error" ? "Failed" : a.ms !== undefined ? seconds(a.ms) : ""}</small></header>
      <div class="answer-text">{a.text ? <Markdown text={a.text} /> : working ? <div class="lines"><i /><i /><i /></div> : null}{a.error && <p class="answer-error"><CircleAlert size={13} />{a.error}</p>}</div>
      {a.state === "done" && <footer><ReplyActions text={a.text} name={`${p.name}'s answer`} /><span class="grow" />{last && !group.value.busy && <button class="btn small" onClick={() => void attempt(() => goOn(a.ai))}>Continue with {p.name}<ArrowRight size={12} /></button>}</footer>}
    </article>
  );
}

function Combine({ round }: { round: GroupRound }) {
  const answered = round.answers.filter((a) => a.state === "done").map((a) => a.ai), ready = members.value;
  const [by, setBy] = useState<string | null>(null);
  // Someone who answered, and by default the strongest: Claude Code, then a cloud AI, then a local one.
  const options = [...answered.filter((id) => ready.includes(id)), ...ready.filter((id) => !answered.includes(id))];
  const who = by && options.includes(by) ? by : options.includes(CLAUDE) ? CLAUDE : options.find((id) => !["ollama", "lmstudio"].includes(id)) ?? options[0];
  if (answered.length < 2 || !who) return null;
  return <div class="combine"><button class={`btn ${round.best ? "" : "primary"}`} onClick={() => void attempt(() => call("group:combine", who))}><Merge size={14} />{round.best ? "Combine again" : "Combine into one answer"}</button>
    <button class="model" onClick={(e) => openMenu(e, options.map((id) => ({ label: `${id === who ? "✓ " : ""}${memberOf(id).name}`, run: () => setBy(id) })))}><span>by {memberOf(who).name}</span><ChevronDown size={11} /></button></div>;
}

function Round({ round, last }: { round: GroupRound; last: boolean }) {
  const { best } = round, colors = round.answers.map((a) => memberOf(a.ai, a.name).color);
  return (
    <section class="round">
      <div class="user"><p>{round.question}</p></div>
      <div class="answers">{round.answers.map((a) => <Answer key={a.ai} a={a} last={last} />)}</div>
      {best && <article class={`answer best ${best.state}`} style={{ "--blend": `linear-gradient(90deg, ${colors.length > 1 ? colors.join(", ") : `${colors[0]}, ${colors[0]}`})` }} aria-busy={best.state === "working"} aria-label="Combined answer">
        <header><TogetherMark colors={colors} live={best.state === "working"} /><b>Combined answer</b><small>{best.state === "working" ? `${best.name}: ${best.step}` : best.state === "stopped" ? "Stopped" : best.state === "error" ? "Failed" : `by ${best.name}`}</small></header>
        <div class="answer-text">{best.text ? <Markdown text={best.text} /> : best.state === "working" && <div class="lines"><i /><i /><i /></div>}{best.error && <p class="answer-error"><CircleAlert size={13} />{best.error}</p>}</div>
        {best.state === "done" && <footer><ReplyActions text={best.text} name="combined answer" /></footer>}
      </article>}
      {last && !group.value.busy && <Combine round={round} />}
    </section>
  );
}

/** One question, all AIs: their answers side by side, and one answer made from them. */
export function Together() {
  const [text, setText] = useState(""), box = useRef<HTMLTextAreaElement>(null), scroller = useRef<HTMLDivElement>(null), pinned = useRef(true);
  const { rounds, meta, busy } = group.value, picked = chosen.value, fresh = !rounds.length;
  useEffect(() => { void checkClaude(); void attempt(loadGroup); box.current?.focus(); }, [workspace.value?.root]);
  useEffect(() => { const el = box.current!; el.style.height = "0"; el.style.height = `${Math.min(220, el.scrollHeight)}px`; }, [text]);
  useEffect(() => { if (pinned.current) scroller.current?.scrollTo(0, 1e9); }, [group.value]);
  useSignalEffect(() => { if (focusRequest.value) requestAnimationFrame(() => box.current?.focus()); });
  const slash = useCommands(text, (t) => { setText(t); box.current?.focus(); });
  const ask = (question: string) => void attempt(async () => {
    if (!question.trim() || busy) return;
    if (!picked.length) throw new Error("Choose at least one AI");
    pinned.current = true;
    await call("group:ask", question.trim(), picked); setText("");
  });
  const toggle = (id: string) => { layout.leftOut.value = picked.includes(id) ? [...layout.leftOut.value, id] : layout.leftOut.value.filter((x) => x !== id); };
  return (
    <section class={`panel chat tty together ${fresh ? "fresh" : ""} ${rosterOpen.value ? "named" : ""}`} aria-label="All AIs together">
      <header class="panel-head">{!rosterOpen.value && <TogetherMark live={busy} />}<span class="chat-title">{meta?.title ?? (rosterOpen.value ? "" : "Together")}</span>
        {meta && !busy && <IconButton small label="Chat options" onClick={(e) => openMenu(e, chatMenu(meta))}><Ellipsis size={15} /></IconButton>}<span class="grow" />
        {!rosterOpen.value && <IconButton label="New question" disabled={fresh || busy} onClick={() => void attempt(newGroup)}><Plus size={15} /></IconButton>}</header>
      <div class="messages" ref={scroller} onScroll={(e) => { const el = e.currentTarget; pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60; }}>
        {fresh && <div class="chat-empty"><div class="intro"><TogetherMark size={38} colors={picked.map((id) => memberOf(id).color)} /><div><h1>Together</h1><p>Ask once. Every AI answers on its own, side by side. Then combine the answers into one.</p></div></div></div>}
        {rounds.map((r, i) => <Round key={i} round={r} last={i === rounds.length - 1} />)}
      </div>
      <div class="tray"><div class="composer">
        {slash.menu}
        <span class="prompt" aria-hidden="true">{">"}</span>
        <textarea ref={box} rows={1} value={text} aria-label="Message" placeholder={picked.length > 1 ? `Ask ${picked.length} AIs` : picked.length ? `Ask ${memberOf(picked[0]!).name}` : "Choose who answers"} onInput={(e) => setText(e.currentTarget.value)}
          onKeyDown={(e) => { if (e.isComposing || slash.onKey(e)) return; if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); ask(text); } if (e.key === "Escape" && busy) void attempt(() => call("group:cancel")); }} />
        {busy ? <button class="send stop" aria-label="Stop" title="Stop (Esc)" onClick={() => void attempt(() => call("group:cancel"))}><Square size={11} fill="currentColor" /></button>
          : <button class="send" aria-label="Send" title="Send (Enter)" disabled={!text.trim() || !picked.length} onClick={() => ask(text)}><ArrowUp size={15} /></button>}
      </div>
        <div class="members" role="group" aria-label="Who answers">{members.value.map((id) => { const p = memberOf(id), on = picked.includes(id); return <button key={id} aria-pressed={on} class={on ? "on" : ""} style={{ "--ai": p.color }} title={on ? `Leave ${p.name} out` : `Include ${p.name}`} onClick={() => toggle(id)}><i aria-hidden="true">{on ? "[x]" : "[ ]"}</i>{p.name}</button>; })}
          {members.value.length < 2 && <button onClick={() => run("providers.open")}><Plus size={11} />Set up another AI</button>}</div>
      </div>
      {fresh && picked.length > 0 && <div class="starters"><h2>Suggestions</h2>{IDEAS.map((s) => <button key={s} onClick={() => { if (s.endsWith(": ")) { setText(s); box.current?.focus(); } else ask(s); }}><span>{s.trim()}</span><ArrowUp size={13} /></button>)}</div>}
    </section>
  );
}
