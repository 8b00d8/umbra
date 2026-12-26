import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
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
    if (m.role === "user") return { role: "user", text: m.saved ?? m.text, ...(m.own && { own: true as const }) };
    if (m.role === "tool") return { role: "tool", results: m.results.map(({ saved, ...r }) => ({ ...r, content: saved ?? r.content })) };
    return { role: "assistant", text: m.text, calls: m.calls };
  });
}

/** Saved conversations of one project. Every chat belongs to one AI. Stored in the app's own folder, not in the project. */
export class ChatStore {
  private dir: string;
  private index: ChatMeta[] = [];
  constructor(base: string, root: string) {
    this.dir = path.join(base, createHash("sha256").update(root).digest("hex").slice(0, 24));
    try {
      const saved = JSON.parse(readFileSync(path.join(this.dir, "index.json"), "utf8"));
      if (Array.isArray(saved)) this.index = saved.filter((m) => typeof m?.id === "string" && /^[\w-]+$/.test(m.id) && typeof m.provider === "string" && typeof m.title === "string" && typeof m.updated === "number");
    } catch { /* nothing saved yet, or a damaged index */ }
  }
  private write(name: string, value: unknown) {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const file = path.join(this.dir, name), tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
    renameSync(tmp, file);
  }
  list(): ChatMeta[] { return [...this.index].sort((a, b) => b.updated - a.updated); }
  latest(provider: string): ChatMeta | undefined { return this.list().find((c) => c.provider === provider); }
  create(provider: string, title: string): Chat {
    return { meta: { id: randomUUID(), provider, title: tidy(title) || "New chat", updated: Date.now() }, items: [], history: [] };
  }
  save(chat: Chat): void {
    chat.meta.updated = Date.now();
    this.write(`${chat.meta.id}.json`, { items: chat.items, history: forDisk(chat.history), ...(chat.group && { group: { rounds: chat.group.rounds, memory: Object.fromEntries(Object.entries(chat.group.memory).map(([ai, m]) => [ai, Array.isArray(m) ? forDisk(m) : m])) } }) });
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
