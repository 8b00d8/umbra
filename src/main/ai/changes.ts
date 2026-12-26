import { randomUUID } from "node:crypto";
import type { Change, ChangeContent } from "../../shared/types";
import { matchesAny } from "../../shared/glob";
import { UserError, messageOf } from "../errors";
import type { Workspace } from "../workspace";

interface Record_ extends Change { before: string | null; after: string | null }

export interface ChangeOptions {
  protectedPatterns(): string[];
  isDirty(path: string): boolean;
  trash(abs: string): Promise<void>;
  onUpdate(changes: Change[]): void;
}

/**
 * Edits proposed by the AI. They live here, not on disk, until applied.
 * Reads made by the AI go through `read`, so later edits build on earlier ones.
 */
export class ChangeStore {
  private records: Record_[] = [];
  /** What the user decided since the AI was last told. */
  private decisions: string[] = [];
  /** The message the AI is working on now. */
  turn: string | undefined;
  constructor(private ws: Workspace, private options: ChangeOptions) {}

  private emit() { this.options.onUpdate(this.list()); }
  private pendingFor(path: string) { return this.records.find((r) => r.path === path && r.state === "pending"); }
  private get(id: string): Record_ {
    const found = this.records.find((r) => r.id === id);
    if (!found) throw new UserError("This change no longer exists");
    return found;
  }
  list(): Change[] { return this.records.map(({ before: _b, after: _a, ...c }) => ({ ...c })); }
  pending(): Change[] { return this.list().filter((c) => c.state === "pending"); }
  content(id: string): ChangeContent {
    const { before, after, ...change } = this.get(id);
    return { change, before: before ?? "", after: after ?? "" };
  }

  /** File as the AI should see it: staged version first, then disk. Null when missing. */
  async read(path: string): Promise<string | null> {
    const rel = this.ws.rel(path);
    const staged = this.pendingFor(rel);
    return staged ? staged.after : this.ws.text(rel);
  }

  /** Records a proposed version of a file. `after` null means delete. */
  async stage(path: string, after: string | null): Promise<Change | null> {
    const rel = this.ws.rel(path);
    if (!rel || rel === ".git" || rel.startsWith(".git/")) throw new UserError(`"${path}" cannot be edited`);
    await this.ws.resolve(rel);
    const existing = this.pendingFor(rel);
    const before = existing ? existing.before : await this.ws.text(rel);
    if (before === after) {
      if (existing) { this.records = this.records.filter((r) => r !== existing); this.emit(); }
      return null;
    }
    const kind = before === null ? "create" : after === null ? "delete" : "modify";
    const record: Record_ = {
      id: existing?.id ?? randomUUID(), path: rel, kind, state: "pending", turn: this.turn,
      protected: matchesAny(rel, this.options.protectedPatterns()), ...countLines(before ?? "", after ?? ""), before, after,
    };
    if (existing) this.records[this.records.indexOf(existing)] = record; else this.records.push(record);
    this.emit();
    return this.content(record.id).change;
  }

  /** Writes changes to disk. Each one succeeds or fails on its own and reports its real outcome. */
  async apply(ids: string[], byUser = true): Promise<Change[]> {
    for (const id of ids) {
      const r = this.get(id);
      if (r.state !== "pending") continue;
      try {
        await this.swap(r, r.before, r.after);
        r.state = "applied"; delete r.error;
        if (byUser) this.decisions.push(`accepted your change to ${r.path}`);
      } catch (error) { r.error = messageOf(error); }
    }
    this.emit();
    return ids.map((id) => this.content(id).change);
  }

  reject(ids: string[]): Change[] {
    for (const id of ids) {
      const r = this.get(id);
      if (r.state !== "pending") continue;
      r.state = "rejected"; delete r.error;
      this.decisions.push(`rejected your change to ${r.path}; it was not written`);
    }
    this.emit();
    return ids.map((id) => this.content(id).change);
  }

  async undo(id: string): Promise<Change> {
    const r = this.get(id);
    if (r.state !== "applied") throw new UserError("Only applied changes can be undone");
    if (this.pendingFor(r.path)) throw new UserError(`${r.path} has a newer pending change. Accept or reject it first.`);
    try {
      await this.swap(r, r.after, r.before, `${r.path} was changed again after this edit, so it was left as it is.`);
      r.state = "undone"; delete r.error;
      this.decisions.push(`undid your applied change to ${r.path}`);
    } catch (error) { r.error = messageOf(error); }
    this.emit();
    return this.content(id).change;
  }

  /** Replaces `expected` with `next`, refusing if the file is not exactly what the diff was based on. */
  private async swap(r: Record_, expected: string | null, next: string | null, conflict = `${r.path} changed since this edit was proposed. Ask the AI to redo it against the current version.`): Promise<void> {
    if (this.options.isDirty(r.path)) throw new UserError(`${r.path} has unsaved edits in the editor. Save or revert them first.`);
    const current = await this.ws.text(r.path);
    if (current !== expected) throw new UserError(conflict);
    if (next === null) await this.options.trash(await this.ws.resolveForDelete(r.path));
    else await this.ws.write(r.path, next);
    if (await this.ws.text(r.path) !== next) throw new UserError(`${r.path} could not be verified after writing`);
  }

  takeDecisions(): string[] { const out = this.decisions; this.decisions = []; return out; }
  /** Forgets what was rejected or undone. Applied edits stay, so that they can be undone later, up to a limit that keeps memory small. */
  clearFinished() {
    const applied = this.records.filter((r) => r.state === "applied"); let size = 0, keep = applied.length;
    while (keep > 0 && applied.length - keep < 500 && (size += (applied[keep - 1]!.before?.length ?? 0) + (applied[keep - 1]!.after?.length ?? 0)) < 50_000_000) keep--;
    const old = new Set(applied.slice(0, keep));
    this.records = this.records.filter((r) => r.state === "pending" || (r.state === "applied" && !old.has(r)));
    this.decisions = []; this.emit();
  }
}

/** Added and removed line counts (LCS after trimming the common ends). */
export function countLines(before: string, after: string): { additions: number; deletions: number } {
  const split = (t: string) => { if (!t) return []; const l = t.split("\n"); if (l.at(-1) === "") l.pop(); return l; };
  let a = split(before), b = split(after);
  let s = 0; while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let e = 0; while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
  a = a.slice(s, a.length - e); b = b.slice(s, b.length - e);
  let common = 0;
  if (a.length * b.length <= 4_000_000) {
    let prev = new Uint32Array(b.length + 1);
    for (const line of a) {
      const row = new Uint32Array(b.length + 1);
      for (let j = 1; j <= b.length; j++) row[j] = line === b[j - 1] ? prev[j - 1]! + 1 : Math.max(prev[j]!, row[j - 1]!);
      prev = row;
    }
    common = prev[b.length]!;
  }
  return { additions: b.length - common, deletions: a.length - common };
}
