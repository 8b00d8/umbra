import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import { callOf, sizeOf, sumUp, type Folded } from "./chat";
import type { Row } from "./diff";
import type { Change, ChatItem, PlanStep } from "./types";

/** How a conversation looks: like a program in a terminal. The app and the phone share it, so both show the same. */
type ToolItem = Extract<ChatItem, { kind: "tool" }>;

const MOON = ["....####....", "..####......", ".####.......", ".###........", "####........", "####........", ".####......#", ".#####...##.", "..########..", "....####...."];
/** Umbra's sign, in blocks. */
export const Logo = ({ size = 5 }: { size?: number }) => <svg class="logo" width={size * 12} height={size * 10} viewBox="0 0 12 10" shape-rendering="crispEdges" aria-hidden="true">{MOON.flatMap((r, y) => [...r].map((c, x) => c === "#" && <rect key={`${x}.${y}`} x={x} y={y} width={1.02} height={1.02} />))}</svg>;

/** "8s", "1m 12s" */
export const lasted = (ms: number): string => { const s = Math.max(1, Math.round(ms / 1000)); return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor(s % 3600 / 60)}m`; };
export const tokens = (n: number): string => `${n < 1000 ? Math.round(n) : `${(n / 1000).toFixed(1)}k`} tokens`;

const FRAMES = ["·", "✢", "✳", "✶", "✻", "✽", "✻", "✶", "✳", "✢"].map((c) => `${c}\uFE0E`);
/** What the AI does right now, with a sign that never stands still while it works. */
export function Working({ text, since, written, about, children }: { text: string; since: number; written: number; /** The number is an estimate so far. */ about?: boolean; children?: ComponentChildren }) {
  const [n, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((x) => x + 1), 130); return () => clearInterval(t); }, []);
  const info = [lasted(Date.now() - since), written > 0 && `↓ ${about ? "~" : ""}${tokens(written)}`].filter(Boolean).join(" · ");
  return <div class="activity"><i class="glyph" aria-hidden="true">{FRAMES[n % FRAMES.length]}</i><span class="doing">{text.replace(/…$/, "")}…</span><small class="clock">({info}{children && <> · {children}</>})</small></div>;
}

/** The AI's list of steps, under what it does right now. */
export const Todo = ({ steps }: { steps: PlanStep[] }) => <ol class="todo">{steps.map((s, i) => <li key={`${i}${s.title}`} class={s.status}><i aria-hidden="true">{s.status === "completed" ? "✔\uFE0E" : s.status === "in_progress" ? "◼\uFE0E" : "◻\uFE0E"}</i><span>{s.title}</span></li>)}</ol>;

const SHORT = 4, LONG = 18;
const Rest = ({ n, open, toggle, hint }: { n: number; open: boolean; toggle(): void; hint?: string }) => <button class="rest" onClick={toggle}>{open ? "Show less" : `… +${n} lines${hint ? ` (${hint})` : ""}`}</button>;
export function Output({ text, live, all, hint }: { text: string; live?: boolean; all?: boolean; hint?: string }) {
  const [own, setOpen] = useState<boolean | null>(null), open = own ?? !!all, lines = text.replace(/\s+$/, "").split("\n"), more = lines.length - SHORT;
  useEffect(() => { setOpen(null); }, [all]);
  return <div class="result"><pre>{(open || more <= 1 ? lines : live ? lines.slice(-SHORT) : lines.slice(0, SHORT)).join("\n")}</pre>{more > 1 && !all && <Rest n={more} open={open} toggle={() => setOpen(!open)} hint={hint} />}</div>;
}
export function DiffLines({ rows, all, hint, whole }: { rows: Row[]; all?: boolean; hint?: string; /** Never shortened. */ whole?: boolean }) {
  const [own, setOpen] = useState<boolean | null>(null), open = whole || (own ?? !!all), more = rows.length - LONG, width = String(rows.at(-1)?.line ?? 1).length;
  useEffect(() => { setOpen(null); }, [all]);
  return <div class="result"><div class="edited"><div>{(open || more <= 2 ? rows : rows.slice(0, LONG)).map((r, i) => <div key={i} class={r.kind}><i>{r.kind === "gap" ? " ".repeat(width) : String(r.line).padStart(width)}</i><b>{r.kind === "add" ? "+" : r.kind === "del" ? "-" : " "}</b><span>{r.kind === "gap" ? "⋯" : r.text}</span></div>)}</div></div>{more > 2 && !whole && !all && <Rest n={more} open={open} toggle={() => setOpen(!open)} hint={hint} />}</div>;
}

/** One step: what was done and with what, then what came of it. */
export function Step({ item, change, rows, all, hint, asking, onOpen }: { item: ToolItem; /** It waits for the user's answer. */ asking?: boolean; change?: Change; rows?: Row[]; all?: boolean; hint?: string; onOpen?(): void }) {
  const [what, given] = callOf(item), command = item.name === "run_command", live = item.status === "running", good = command && item.summary === "Exit code 0";
  const text = change ? sizeOf(change) : live ? (asking ? "Waiting for you" : command && !item.output ? "Running…" : "") : item.summary === "Done" ? (item.output ? "" : "Done") : good ? (item.output ? "" : "(No output)") : /^\d+ /.test(item.summary) ? `${{ read_file: "Read", list_files: "Listed", search: "Found", web_search: "Found" }[item.name] ?? ""} ${item.summary}`.trim() : item.summary;
  const slow = !live && command && (item.ms ?? 0) >= 2000 ? ` (${lasted(item.ms!)})` : "";
  return <div class={`tool ${item.status}`}>
    <button class="tool-head" disabled={!onOpen} onClick={onOpen} title={onOpen && change ? `Review ${change.path}` : undefined}><span class="title">{what}{given && <em>({given})</em>}</span></button>
    {(text || slow) && <small class="outcome">{text || "Finished"}{slow}</small>}
    {rows && rows.length > 0 && <DiffLines rows={rows} all={all} hint={hint} />}
    {item.output && !change && <Output text={item.output} live={live && command} all={all} hint={hint} />}
  </div>;
}

/** What the AI thinks: along with it while it does, shortened afterwards. */
export function Thought({ item, live, all }: { item: Extract<ChatItem, { kind: "thinking" }>; live: boolean; all?: boolean }) {
  const [own, setOpen] = useState<boolean | null>(null), open = own ?? !!all, text = item.text.trim(), lines = text.split("\n").filter((l) => l.trim());
  useEffect(() => { setOpen(null); }, [all]);
  if (!text) return null;
  return <div class={`thinking ${live ? "live" : ""}`}><button onClick={() => setOpen(!open)} aria-expanded={open}><i class="glyph" aria-hidden="true">✻{"\uFE0E"}</i>{live ? "Thinking…" : `Thought${item.ms ? ` for ${lasted(item.ms)}` : ""}`}</button>
    {(live || open) && <p>{open ? text : lines.slice(-5).join("\n")}</p>}</div>;
}
export const Took = ({ item }: { item: Extract<ChatItem, { kind: "took" }> }) => item.ms < 1500 ? null : <p class="took"><i class="glyph" aria-hidden="true">✻{"\uFE0E"}</i>Worked for {lasted(item.ms)}{item.tokens > 0 && ` · ${tokens(item.tokens)}`}</p>;

const ENDS = { cancelled: "Stopped by you. What should it do instead?", "step-limit": "Paused after many steps", refused: "The AI declined", truncated: "The answer was cut off", error: "It did not work" };
export const End = ({ item, children }: { item: Extract<ChatItem, { kind: "end" }>; children?: ComponentChildren }) => <div class={`end ${item.reason}`}><p>{item.reason === "cancelled" ? item.message ?? ENDS.cancelled : <><b>{ENDS[item.reason]}</b>{item.message && `: ${item.message}`}</>}</p>{children}</div>;
/** Lines that Umbra writes when the AI finished a step without a word. */
export const isProgress = (text: string): boolean => /^Done: |: done\.( Now starting on: |$)/.test(text);

/** What was done between two texts, in one line. A click shows every step. */
export function Fold({ group, live, hint, children }: { group: Folded; live?: boolean; hint?: string; children: () => ComponentChildren }) {
  const [open, setOpen] = useState(false);
  return <div class={`fold ${live ? "live" : ""}`}><button aria-expanded={open} onClick={() => setOpen(!open)}><span>{sumUp(group.items)}{live && "…"}</span><small>{open ? "show less" : hint ?? "show"}</small></button>{open && <div class="folded">{children()}</div>}</div>;
}
