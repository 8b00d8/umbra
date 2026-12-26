import assert from "node:assert/strict";
import { test } from "node:test";
import path from "node:path";
import { ChangeStore } from "../src/main/ai/changes";
import { ChatStore } from "../src/main/ai/chats";
import { DEFAULTS, SettingsStore } from "../src/main/settings";
import { Workspace } from "../src/main/workspace";
import { pieces, spoken } from "../src/renderer/chat/speech";
import { tempDir } from "./helpers";

test("searching chats finds words in questions, answers and group answers", () => {
  const store = new ChatStore(tempDir({}), "/p"), one = store.create("qwen", "Holiday plans"), two = store.create("together", "Pick a colour"), three = store.create("qwen", "Other");
  one.items.push({ kind: "user", text: "Where to go?", attachments: [] }, { kind: "text", text: `${"Long start. ".repeat(20)}Lisbon is **warm** in October.` }); store.save(one);
  two.group = { rounds: [{ question: "Red or blue?", answers: [{ ai: "a", name: "A", state: "done", text: "Teal, honestly", step: "" }] }], memory: {} } as any; store.save(two); store.save(three);
  assert.deepEqual(store.search("lisbon october").map((h) => h.meta.id), [one.meta.id]); assert.match(store.search("lisbon")[0]!.snippet, /^….*Lisbon is warm in October/);
  assert.deepEqual(store.search("TEAL").map((h) => h.meta.id), [two.meta.id]); assert.equal(store.search("holiday")[0]!.meta.id, one.meta.id);
  assert.deepEqual(store.search("lisbon teal"), []); assert.deepEqual(store.search("  "), []);
});

test("edits remember their message and can still be undone after later messages", async () => {
  const ws = new Workspace(tempDir({ "a.txt": "1" })), store = new ChangeStore(ws, { protectedPatterns: () => [], isDirty: () => false, trash: async () => {}, onUpdate: () => {} });
  const edit = async (turn: string, text: string) => { store.clearFinished(); store.turn = turn; const c = (await store.stage("a.txt", text))!; await store.apply([c.id]); return c.id; };
  const ids = [await edit("t1", "2"), await edit("t2", "3")]; store.clearFinished();
  assert.deepEqual(store.list().map((c) => c.turn), ["t1", "t2"]);
  for (const id of ids.reverse()) assert.equal((await store.undo(id)).state, "undone");
  assert.equal(await ws.text("a.txt"), "1"); store.clearFinished(); assert.equal(store.list().length, 0);
});

test("saved prompts survive a restart and damaged ones are dropped", () => {
  const file = path.join(tempDir({}), "s.json"), s = new SettingsStore(file);
  assert.equal(s.get().prompts.length, DEFAULTS.prompts.length);
  s.set({ prompts: [{ name: " mine ", text: "Do it" }, { name: "", text: "x" }, { name: 3, text: "x" } as any], quickKey: false });
  assert.deepEqual(new SettingsStore(file).get().prompts, [{ name: "mine", text: "Do it" }]); assert.equal(new SettingsStore(file).get().quickKey, false);
  s.set({ prompts: [] }); assert.deepEqual(new SettingsStore(file).get().prompts, []);
});

test("read-aloud text has no symbols, and long text is split without losing words", () => {
  assert.equal(spoken("## Hello\n\n- **one** `x`\n- [two](https://a.b)\n\n```js\nlet a;\n```"), "Hello.\none x.\ntwo.\n(Code is shown on screen.)");
  assert.equal(spoken("| a | b |\n|---|---|\n| 1 | 2 |").includes("|"), false); assert.equal(spoken("snake_case stays"), "snake_case stays");
  const long = "word ".repeat(200).trim(), parts = pieces(long); assert.ok(parts.every((p) => p.length <= 220)); assert.equal(parts.join(" "), long); assert.equal(pieces("x".repeat(500)).join("").length, 500); assert.deepEqual(pieces("مرحبا. كيف؟"), ["مرحبا.", "كيف؟"]);
});
