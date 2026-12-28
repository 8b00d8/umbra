import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { accessSync, constants, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { ChatHit, ChatItem, ChatMeta, GroupChat } from "../../shared/types";
import { UserError } from "../errors";
import type { Message } from "./provider";

export interface Chat { meta: ChatMeta; items: ChatItem[]; history: Message[]; group?: GroupChat }
const MAX_CHATS = 200;
const tidy = (title: string) => { const t = title.replace(/\s+/g, " ").trim(); return t.length > 60 ? `${t.slice(0, 59)}…` : t; };

/** What may be written to disk: contents of secret files are replaced, and vendor blocks that only work in their own session are left out. */
export function forDisk(history: Message[]): Message[] {
  return history.map((m): Message => {
    if (m.role === "user") return { role: "user", text: m.saved ?? m.text, ...(m.own && { own: true as const }), ...(m.turn && { turn: m.turn }) };
    if (m.role === "tool") return { role: "tool", results: m.results.map(({ saved, ...r }) => ({ ...r, content: saved ?? r.content })) };
    return { role: "assistant", text: m.text, calls: m.calls };
  });
}

/** The hidden folder in a project where Umbra keeps its chats and a note of what was done. */
export const HIDDEN = ".umbra";
const KEEP_OUT = "# Chats with AIs are private, so Git leaves this folder out.\n*\n";
const isMeta = (m: any): m is ChatMeta => typeof m?.id === "string" && /^[\w-]+$/.test(m.id) && typeof m.provider === "string" && typeof m.title === "string" && typeof m.updated === "number";
/** A real folder, or nothing yet. A link could lead the chats somewhere else. */
const plain = (p: string): boolean => { try { return lstatSync(p).isDirectory(); } catch { return true; } };

/** The newest chats of a project that is not open. It only looks: nothing is moved or written. */
export function glimpse(root: string, many: number): ChatMeta[] {
  try {
    const list = JSON.parse(readFileSync(path.join(root, HIDDEN, "chats", "index.json"), "utf8"));
    return Array.isArray(list) ? list.filter(isMeta).sort((a, b) => b.updated - a.updated).slice(0, many).map((m) => ({ id: m.id, provider: m.provider, title: m.title.slice(0, 200), updated: m.updated })) : [];
  } catch { return []; }
}

/** Saved conversations of one project. Every chat belongs to one AI. They are in a hidden folder of the project, so they move with it. */
export class ChatStore {
  private dir: string;
  /** The hidden folder in the project; null when the project cannot be written. */
  private home: string | null;
  private key: Buffer;
  private index: ChatMeta[] = [];
  constructor(base: string, root: string) {
    this.key = secret(base);
    const old = path.join(base, createHash("sha256").update(root).digest("hex").slice(0, 24)), hidden = path.join(root, HIDDEN), inside = path.join(hidden, "chats");
    let ok = plain(hidden) && plain(inside);
    if (ok) try { accessSync(existsSync(inside) ? inside : existsSync(hidden) ? hidden : root, constants.W_OK); } catch { ok = false; }
    this.home = ok ? hidden : null;
    this.dir = ok ? inside : old; // a folder that cannot be written keeps its chats in the app
    this.index = this.known(this.dir);
    if (ok) this.bring(old);
  }
  /** The chats in a folder. Those missing from the list, for example after two computers wrote it, are found by their files. */
  private known(dir: string): ChatMeta[] {
    let list: ChatMeta[] = [];
    try { const saved = JSON.parse(readFileSync(path.join(dir, "index.json"), "utf8")); if (Array.isArray(saved)) list = saved.filter(isMeta); } catch { /* nothing saved yet, or a damaged index */ }
    if (dir !== this.dir || !this.home) return list;
    let files: string[] = []; try { files = readdirSync(dir); } catch { /* no chats yet */ }
    list = list.filter((m) => files.includes(`${m.id}.json`));
    for (const f of files) if (f.endsWith(".json") && f !== "index.json" && !list.some((m) => `${m.id}.json` === f)) try { const { meta } = JSON.parse(readFileSync(path.join(dir, f), "utf8")); if (isMeta(meta) && `${meta.id}.json` === f) list.push(meta); } catch { /* not a chat */ }
    return list;
  }
  /** Chats of earlier versions were kept in the app. They move into the project; each is only removed there once it is here. */
  private bring(old: string): void {
    const list = this.known(old);
    if (!list.length) return;
    try {
      for (const meta of list) {
        const text = readFileSync(path.join(old, `${meta.id}.json`), "utf8"); // a chat that cannot be read stays where it is
        if (!this.index.some((m) => m.id === meta.id)) { this.write(`${meta.id}.json`, { ...JSON.parse(text), meta, mark: this.mark(meta.id) }); this.index.push(meta); }
      }
      this.write("index.json", this.index);
      if (list.every((m) => existsSync(path.join(this.dir, `${m.id}.json`)))) rmSync(old, { recursive: true, force: true });
    } catch { /* what did not move is still in the app and is tried again next time */ }
  }
  /** Shows that a chat was written by this Umbra. A project from someone else can come with chats that only look like the user's. */
  private mark(id: string): string { return createHmac("sha256", this.key).update(id).digest("hex"); }
  private mine(id: string): boolean { if (!this.home) return true; try { return JSON.parse(readFileSync(path.join(this.dir, `${id}.json`), "utf8")).mark === this.mark(id); } catch { return false; } }

  /** Adds to the note of what was done in this project. */
  note(entry: string): void {
    if (!this.home) return;
    const file = path.join(this.home, "history.md");
    try {
      if (existsSync(file) && !lstatSync(file).isFile()) return;
      this.shelter();
      let text = existsSync(file) ? readFileSync(file, "utf8") : "# What was done in this folder\n\nWritten by Umbra. The newest is at the end.\n";
      if (text.length > 400000) { const half = text.slice(-200000); text = `# What was done in this folder\n\nWritten by Umbra. The newest is at the end. Older notes were removed.\n\n${half.slice(half.indexOf("\n## ") + 1)}`; }
      writeFileSync(`${file}.tmp`, `${text.trimEnd()}\n\n${entry.trim()}\n`, { mode: 0o600 }); renameSync(`${file}.tmp`, file);
    } catch { /* the chat itself is still saved */ }
  }
  /** The end of that note, for an AI that starts a new chat. */
  notes(length: number): string {
    if (!this.home) return "";
    try { const file = path.join(this.home, "history.md"); if (!lstatSync(file).isFile()) return ""; const text = readFileSync(file, "utf8").slice(-length), at = text.indexOf("## "); return at < 0 ? "" : text.slice(at).trim(); } catch { return ""; }
  }
  private shelter(): void {
    if (!this.home) return;
    mkdirSync(this.home, { recursive: true, mode: 0o700 });
    const file = path.join(this.home, ".gitignore"); if (!existsSync(file)) writeFileSync(file, KEEP_OUT);
  }
  private write(name: string, value: unknown) {
    this.shelter();
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const file = path.join(this.dir, name), tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
    renameSync(tmp, file);
  }
  list(): ChatMeta[] { return [...this.index].sort((a, b) => b.updated - a.updated); }
  /** Chats with AIs that are no longer used go on with another one. */
  adopt(from: string[], to: string): void {
    const mine = this.index.filter((c) => from.includes(c.provider));
    if (!mine.length) return;
    for (const c of mine) c.provider = to;
    this.write("index.json", this.index);
  }
  /** The chat to open by itself. One that did not come from this Umbra waits in the list until the user opens it. */
  latest(provider: string): ChatMeta | undefined { return this.list().find((c) => c.provider === provider && this.mine(c.id)); }
  create(provider: string, title: string): Chat {
    return { meta: { id: randomUUID(), provider, title: tidy(title) || "New chat", updated: Date.now() }, items: [], history: [] };
  }
  save(chat: Chat): void {
    chat.meta.updated = Date.now();
    this.write(`${chat.meta.id}.json`, { meta: chat.meta, mark: this.mark(chat.meta.id), items: chat.items, history: forDisk(chat.history), ...(chat.group && { group: { rounds: chat.group.rounds, memory: Object.fromEntries(Object.entries(chat.group.memory).map(([ai, m]) => [ai, Array.isArray(m) ? forDisk(m) : m])) } }) });
    this.index = [{ ...chat.meta }, ...this.index.filter((c) => c.id !== chat.meta.id)];
    for (const old of this.list().slice(MAX_CHATS)) this.remove(old.id);
    this.write("index.json", this.index);
  }
  load(id: string): Chat {
    const meta = this.index.find((c) => c.id === id);
    if (!meta) throw new UserError("This chat no longer exists");
    try {
      const { items, history, group } = JSON.parse(readFileSync(path.join(this.dir, `${id}.json`), "utf8"));
      if (!Array.isArray(items) || !Array.isArray(history)) throw new Error();
      // If the app stopped in the middle of a step, its calls have no results and the model could not continue from them.
      const last = history.at(-1);
      if (last?.role === "assistant" && last.calls?.length) history.pop();
      if (!group) return { meta: { ...meta }, items, history };
      if (!Array.isArray(group.rounds)) throw new Error();
      return { meta: { ...meta }, items, history, group: { meta: { ...meta }, rounds: group.rounds, memory: group.memory ?? {} } };
    } catch { throw new UserError(`The saved chat "${meta.title}" could not be read`); }
  }
  /** Chats that contain all the words, newest first. */
  search(query: string): ChatHit[] {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean), out: ChatHit[] = [];
    if (!words.length) return [];
    for (const meta of this.list()) {
      let texts: string[] = [];
      try {
        const { items, group } = this.load(meta.id);
        texts = group ? group.rounds.flatMap((r) => [r.question, ...r.answers.map((a) => a.text), r.best?.text ?? ""]) : items.flatMap((i) => i.kind === "user" || i.kind === "text" ? [i.text] : []);
      } catch { /* an unreadable chat can still match by its title */ }
      const all = [meta.title, ...texts].join("\n").toLowerCase();
      if (!words.every((w) => all.includes(w))) continue;
      const text = texts.find((t) => t.toLowerCase().includes(words[0]!)) ?? "", at = text.toLowerCase().indexOf(words[0]!), from = Math.max(0, at - 40);
      out.push({ meta, snippet: text && `${from ? "…" : ""}${text.slice(from, at + 90).replace(/[*`#]+/g, "").replace(/\s+/g, " ").trim()}` });
      if (out.length === 60) break;
    }
    return out;
  }
  rename(id: string, title: string): void {
    const meta = this.index.find((c) => c.id === id);
    if (!meta) throw new UserError("This chat no longer exists");
    if (!tidy(title)) throw new UserError("A chat needs a name");
    meta.title = tidy(title);
    this.write("index.json", this.index);
  }
  remove(id: string): void {
    if (!this.index.some((c) => c.id === id)) return;
    rmSync(path.join(this.dir, `${id}.json`), { force: true });
    this.index = this.index.filter((c) => c.id !== id);
    this.write("index.json", this.index);
  }
}

function secret(base: string): Buffer {
  const file = path.join(base, "key");
  try { const key = readFileSync(file); if (key.length === 32) return key; } catch { /* the first time */ }
  const key = randomBytes(32);
  try { mkdirSync(base, { recursive: true, mode: 0o700 }); writeFileSync(file, key, { mode: 0o600 }); } catch { /* chats then only open by themselves until Umbra quits */ }
  return key;
}

/** What one message led to, for the note in the project. */
/** The note about messages the user took back. */
export function takenBack(items: ChatItem[], now = new Date()): string {
  const [head] = noteOf("", items.slice(0, 1), now).split(" · "), said = items.flatMap((i) => i.kind === "user" ? [`"${i.text.replace(/\s+/g, " ").trim().slice(0, 120)}"`] : []);
  return `${head} · Taken back\n\nThe user took back ${said.slice(0, 5).join(", ")}${said.length > 5 ? ` and ${said.length - 5} more` : ""} and the answers. Edits from there may be undone, so the files count and not the notes about it.`;
}
export function noteOf(ai: string, items: ChatItem[], now = new Date()): string {
  const at = items.findLastIndex((i) => i.kind === "user"), said = items[at], one = (t: string, n: number) => { const s = t.replace(/\s+/g, " ").trim(); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };
  if (said?.kind !== "user") return "";
  const two = (n: number) => String(n).padStart(2, "0"), steps = new Map<string, string>();
  let answer = "", end = "";
  for (const i of items.slice(at + 1)) {
    if (i.kind === "text") answer = i.text;
    else if (i.kind === "end") end = i.message ?? (i.reason === "cancelled" ? "Stopped" : i.reason);
    else if (i.kind === "tool" && !["update_plan", "read_file", "list_files", "search", "git_diff"].includes(i.name)) steps.set(i.title, i.status === "ok" ? "" : ` (${i.summary || i.status})`);
  }
  return [`## ${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())} ${two(now.getHours())}:${two(now.getMinutes())} · ${ai}`, "", `**You:** ${one(said.text, 400)}`, ...(steps.size ? ["", ...[...steps].slice(0, 40).map(([t, x]) => `- ${one(t, 160)}${x}`)] : []), ...(answer.trim() ? ["", `**${ai}:** ${one(answer, 500)}`] : []), ...(end ? ["", `Ended early: ${one(end, 200)}`] : [])].join("\n");
}
