import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Task, TaskInput } from "../shared/types";
import { whenOf } from "../shared/when";
import { messageOf, UserError } from "./errors";

/** A task still runs when Umbra or the Mac was not ready at the exact minute. Later than this it counts as missed. */
const GRACE = 30 * 60000;

export interface TaskDeps {
  file: string;
  /** Does the task and says what came of it. Resolves to null when it has to wait, because the AI is busy. */
  run(task: Task): Promise<string | null>;
  changed(tasks: Task[]): void;
  /** Tells the user what a task did, or that it was missed. */
  tell(task: Task): void;
  now?(): number;
}

/** The last moment at or before `now` at which the task was to run. */
export function lastTime(t: Pick<Task, "time" | "days" | "date">, now: number): number | null {
  const [h, m] = t.time.split(":").map(Number) as [number, number];
  if (t.date) { const [y, mo, d] = t.date.split("-").map(Number) as [number, number, number], at = new Date(y, mo - 1, d, h, m).getTime(); return at <= now ? at : null; }
  const day = new Date(now);
  for (let back = 0; back < 8; back++) {
    const at = new Date(day.getFullYear(), day.getMonth(), day.getDate() - back, h, m);
    if (at.getTime() <= now && (!t.days.length || t.days.includes(at.getDay()))) return at.getTime();
  }
  return null;
}

/** Digits of an international number, as WhatsApp wants them. */
export function phoneOf(text: string): string {
  const digits = text.replace(/[\s().\-/\u200e\u200f\u202a-\u202e]/g, "").replace(/^(\+|00)/, "");
  if (/^0/.test(digits)) throw new UserError("The phone number needs its country code, for example +49 for Germany or +966 for Saudi Arabia, without the first 0");
  if (!/^\d{7,15}$/.test(digits)) throw new UserError(`"${text}" is not a phone number. WhatsApp needs the number with its country code, such as +49 151 23456789`);
  return digits;
}

const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
/** "every day", "weekdays", "weekends", "mon, wed". An empty list means every day. */
export function daysOf(text: string | undefined): number[] {
  const t = (text ?? "").toLowerCase();
  if (!t.trim() || /every ?day|daily|all/.test(t)) return [];
  if (/week ?day|work/.test(t)) return [1, 2, 3, 4, 5];
  if (/weekend/.test(t)) return [0, 6];
  const out = [...new Set(t.split(/[\s,;&+]+|\band\b/).filter((w) => w && w !== "every").map((w) => DAYS.indexOf(w.slice(0, 3))))].sort();
  if (!out.length || out.includes(-1)) throw new UserError(`"${text}" are not days. Use "every day", "weekdays", or names such as "mon, wed"`);
  return out;
}
/** "12", "12:30", "9 am", "9:15pm" as HH:MM. */
export function timeOf(text: string): string {
  const m = /^(\d{1,2})(?:[:.](\d{2}))?\s*([ap])?\.?(m\.?)?$/i.exec(text.trim()), h = Number(m?.[1]), min = Number(m?.[2] ?? 0), half = m?.[3]?.toLowerCase();
  if (!m || min > 59 || h > 23 || (half && (h < 1 || h > 12))) throw new UserError(`"${text}" is not a time. Use 24 hours, such as 12:00 or 18:30`);
  return `${String(half ? (h % 12) + (half === "p" ? 12 : 0) : h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

/** Things Umbra does at a set time while it is open. */
export class Tasks {
  private list: Task[];
  private running = new Set<string>();
  private timer: NodeJS.Timeout | null = null;
  constructor(private deps: TaskDeps) {
    let saved: any = [];
    try { saved = JSON.parse(readFileSync(deps.file, "utf8")); } catch { /* none yet */ }
    this.list = Array.isArray(saved) ? saved.filter((t) => t && typeof t.id === "string" && /^\d\d:\d\d$/.test(t.time) && Array.isArray(t.days) && typeof t.text === "string" && typeof t.seen === "number" && ["ask", "whatsapp"].includes(t.kind)) : [];
  }
  private now(): number { return this.deps.now?.() ?? Date.now(); }
  private save(next: Task[]): void {
    mkdirSync(path.dirname(this.deps.file), { recursive: true });
    writeFileSync(`${this.deps.file}.tmp`, JSON.stringify(next, null, 2), { mode: 0o600 }); renameSync(`${this.deps.file}.tmp`, this.deps.file);
    this.list = next; this.deps.changed(this.all());
  }
  start(): void { this.timer ??= setInterval(() => void this.check(), 10000); void this.check(); }
  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = null; }
  all(): Task[] { return structuredClone(this.list).sort((a, b) => a.time.localeCompare(b.time)); }

  /** Checks what was given, without saving it. */
  prepare(input: TaskInput): Task {
    const text = input.text.trim(), time = timeOf(input.time), old = this.list.find((t) => t.id === input.id);
    if (!text) throw new UserError(input.kind === "whatsapp" ? "Write the message" : "Say what should be done");
    if (text.length > 4000) throw new UserError("The text is too long");
    if (input.date) {
      const d = /^\d{4}-\d{2}-\d{2}$/.test(input.date) ? new Date(`${input.date}T${time}`) : null;
      if (!d || Number.isNaN(d.getTime())) throw new UserError(`"${input.date}" is not a date. Use the form 2030-01-31`);
      if (d.getTime() <= this.now()) throw new UserError(`${input.date} ${time} is in the past`);
    }
    if (input.days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) throw new UserError("Unknown day");
    if (input.kind === "ask" && !input.root) throw new UserError("Open the folder the AI should work in first");
    return { id: old?.id ?? randomUUID().slice(0, 8), kind: input.kind, text, time, days: input.date ? [] : [...new Set(input.days)].sort(), ...(input.date && { date: input.date }),
      ...(input.kind === "whatsapp" ? { to: phoneOf(input.to ?? "") } : { root: input.root }), on: true, seen: this.now(), ...(old?.last && { last: old.last }) };
  }
  put(input: TaskInput): Task {
    const task = this.prepare(input);
    if (this.list.length >= 100 && !this.list.some((t) => t.id === task.id)) throw new UserError("There are too many tasks. Delete some first.");
    this.save([...this.list.filter((t) => t.id !== task.id), task]);
    return structuredClone(task);
  }
  find(name: string): Task {
    const want = name.trim().toLowerCase(), hits = this.list.filter((t) => t.id === want), near = hits.length ? hits : this.list.filter((t) => want && `${whenOf(t)} ${t.text} ${t.to ?? ""}`.toLowerCase().includes(want));
    if (near.length === 1) return near[0]!;
    throw new UserError(near.length ? `Several tasks fit "${name}". Use the id.` : `There is no task "${name}"`);
  }
  remove(id: string): void { this.save(this.list.filter((t) => t.id !== id)); }
  turn(id: string, on: boolean): void { this.save(this.list.map((t) => t.id === id ? { ...t, on, seen: this.now() } : t)); } // what was missed while it was off is not made up for

  /** Runs what is due. */
  async check(): Promise<void> {
    const now = this.now();
    for (const t of [...this.list]) {
      if (!t.on || this.running.has(t.id)) continue;
      const at = lastTime(t, now);
      if (at === null || at <= t.seen) continue;
      if (now - at > GRACE) this.finish(t.id, at, false, "Missed, because Umbra was not open, the Mac was asleep, or the AI was busy");
      else await this.go(t, at);
    }
  }
  async runNow(id: string): Promise<void> {
    const t = this.find(id);
    if (this.running.has(t.id)) throw new UserError("This task is running already");
    if (!await this.go(t, null)) throw new UserError("The AI in that folder is still working. Try again when it is done.");
  }
  private async go(t: Task, at: number | null): Promise<boolean> {
    this.running.add(t.id);
    // Noted before it starts: after a crash a message is rather not sent than sent twice.
    if (at !== null) this.save(this.list.map((x) => x.id === t.id ? { ...x, seen: at } : x));
    try {
      const said = await this.deps.run(structuredClone(t));
      if (said === null) { if (at !== null) this.save(this.list.map((x) => x.id === t.id && x.seen === at ? { ...x, seen: t.seen } : x)); return false; }
      this.finish(t.id, at, true, said);
    } catch (error) { this.finish(t.id, at, false, messageOf(error)); }
    finally { this.running.delete(t.id); }
    return true;
  }
  private finish(id: string, at: number | null, ok: boolean, text: string): void {
    this.save(this.list.map((x) => x.id === id ? { ...x, seen: Math.max(x.seen, at ?? 0), last: { at: this.now(), ok, text: text.slice(0, 500) }, ...(x.date && at !== null && { on: false }) } : x));
    const task = this.list.find((t) => t.id === id);
    if (task) this.deps.tell(structuredClone(task));
  }
}
