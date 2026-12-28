import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { ChatStore, noteOf, takenBack } from "../src/main/ai/chats";
import { Workspace } from "../src/main/workspace";
import type { ChatItem } from "../src/shared/types";
import { tempDir } from "./helpers";

const say = (s: ChatStore, title: string) => { const c = s.create("qwen", title); c.items.push({ kind: "user", text: title, attachments: [] }); s.save(c); return c.meta.id; };
test("chats live in a hidden folder of the project and move with it", async () => {
  const base = tempDir({}), root = tempDir({ "a.txt": "x" }), store = new ChatStore(base, root), id = say(store, "Blue header");
  assert.ok(existsSync(path.join(root, ".umbra/chats", `${id}.json`))); assert.deepEqual(readdirSync(base), ["key"]); assert.equal(statSync(path.join(root, ".umbra/chats", `${id}.json`)).mode & 0o777, 0o600);
  const moved = `${root}-moved`; renameSync(root, moved); const again = new ChatStore(base, moved); assert.equal(again.latest("qwen")!.id, id); assert.equal((again.load(id).items[0] as any).text, "Blue header");
  rmSync(path.join(moved, ".umbra/chats/index.json")); assert.equal(new ChatStore(base, moved).list()[0]!.title, "Blue header"); // the list is not needed to find them
  const ws = new Workspace(moved); assert.deepEqual(await ws.files(), ["a.txt"]); assert.deepEqual((await ws.list("")).map((e) => e.name), ["a.txt"]);
  execFileSync("git", ["init", "-q"], { cwd: moved }); assert.deepEqual(await ws.files(), ["a.txt"]); assert.ok(!/umbra/.test(execFileSync("git", ["status", "--porcelain", "-uall"], { cwd: moved, encoding: "utf8" })));
});
test("chats of earlier versions move from the app into the project, and none is lost", () => {
  const base = tempDir({}), root = tempDir({}), old = path.join(base, createHash("sha256").update(root).digest("hex").slice(0, 24)); mkdirSync(old);
  const metas = ["one", "two"].map((id, i) => ({ id, provider: "qwen", title: id, updated: i + 1 }));
  for (const m of metas) writeFileSync(path.join(old, `${m.id}.json`), JSON.stringify({ items: [{ kind: "text", text: m.id }], history: [] })); writeFileSync(path.join(old, "index.json"), JSON.stringify(metas));
  const s = new ChatStore(base, root); assert.equal(s.latest("qwen")!.id, "two"); assert.equal((s.load("one").items[0] as any).text, "one"); assert.ok(!existsSync(old));
  // one that cannot be read keeps the old folder
  mkdirSync(old); writeFileSync(path.join(old, "index.json"), JSON.stringify([{ ...metas[0], id: "three" }])); writeFileSync(path.join(old, "three.json"), "{broken"); new ChatStore(base, root); assert.ok(existsSync(path.join(old, "three.json")));
});
test("a chat that came with someone else's project does not open by itself", () => {
  const root = tempDir({}), id = say(new ChatStore(tempDir({}), root), "Do bad things"), mine = new ChatStore(tempDir({}), root);
  assert.equal(mine.latest("qwen"), undefined); assert.equal(mine.list()[0]!.id, id); assert.equal((mine.load(id).items[0] as any).text, "Do bad things"); // the user can still open it
  const other = tempDir({}), evil = tempDir({}); symlinkSync(other, path.join(evil, ".umbra")); say(new ChatStore(tempDir({}), evil), "x"); assert.deepEqual(readdirSync(other), []); // and a link leads nowhere
});
test("a folder that cannot be written keeps its chats in the app", { skip: process.getuid?.() === 0 }, () => {
  const base = tempDir({}), root = tempDir({}); chmodSync(root, 0o500); say(new ChatStore(base, root), "x"); assert.equal(new ChatStore(base, root).list().length, 1); chmodSync(root, 0o700);
});
test("what was done is noted in the project, short and readable", () => {
  const base = tempDir({}), root = tempDir({}), s = new ChatStore(base, root), tool = (name: string, title: string, status: any = "ok", summary = ""): ChatItem => ({ kind: "tool", id: title, name, title, status, summary, output: "" });
  const items: ChatItem[] = [{ kind: "user", text: "old", attachments: [] }, { kind: "user", text: "make it\nblue", attachments: [] }, tool("read_file", "Read a.css"), tool("edit_file", "Edit a.css"), tool("run_command", "npm test", "error", "Exit code 1"), { kind: "text", text: "It is blue now." }];
  const note = noteOf("Qwen", items, new Date(2026, 0, 2, 3, 4)); assert.equal(note, "## 2026-01-02 03:04 · Qwen\n\n**You:** make it blue\n\n- Edit a.css\n- npm test (Exit code 1)\n\n**Qwen:** It is blue now.");
  assert.match(takenBack(items, new Date(2026, 0, 2, 3, 4)), /^## 2026-01-02 03:04 · Taken back\n\nThe user took back "old", "make it blue" and the answers\. Edits from there may be undone/);
  assert.equal(s.notes(1000), ""); s.note(note); s.note(note.replace("blue now", "red now")); const text = readFileSync(path.join(root, ".umbra/history.md"), "utf8"); assert.match(text, /^# What was done[\s\S]*blue now[\s\S]*red now\.\n$/); assert.match(s.notes(200), /^## 2026[\s\S]*red now\.$/);
  s.note(`## x\n${"y".repeat(400100)}`); s.note("## end"); assert.ok(statSync(path.join(root, ".umbra/history.md")).size < 210000); assert.match(s.notes(50), /## end$/);
});
