import assert from "node:assert/strict";
import { test } from "node:test";
import { chmodSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { AgentEvent, ProviderConfig } from "../src/shared/types";
import { groupItems, toMarkdown } from "../src/shared/chat";
import { Agent, wantsAnotherAi } from "../src/main/ai/agent";
import { ChangeStore } from "../src/main/ai/changes";
import { ChatStore } from "../src/main/ai/chats";
import type { Provider, Turn, TurnRequest } from "../src/main/ai/provider";
import { Team } from "../src/main/ai/team";
import { Git } from "../src/main/git";
import { Workspace } from "../src/main/workspace";
import { tempDir } from "./helpers";

const text = (t: string): Turn => ({ message: { role: "assistant", text: t, calls: [] }, stop: "end", usage: { input: 1, output: 1 } });
const tool = (name: string, input: Record<string, unknown>): Turn => ({ message: { role: "assistant", text: "", calls: [{ id: `t${Math.random()}`, name, input }] }, stop: "tools", usage: { input: 1, output: 1 } });
type Script = (r: TurnRequest, n: number) => Turn | Promise<Turn>;

function setup(scripts: Record<string, Script>, local: string[] = [], claude: string | null = null) {
  const ws = new Workspace(tempDir({ "a.txt": "apple", ".env": "KEY=1" })), base = tempDir({});
  const providers = Object.keys(scripts).map((id): ProviderConfig => ({ id, name: `${id[0]!.toUpperCase()}${id.slice(1)}`, kind: "openai", baseUrl: "", model: `${id}-model`, effort: "medium" }));
  const changes = new ChangeStore(ws, { protectedPatterns: () => [], isDirty: () => false, trash: async () => {}, onUpdate: () => {} });
  const count: Record<string, number> = {}, seen: Record<string, TurnRequest[]> = {}, events: AgentEvent[] = [];
  const provider = (id: string): Provider => ({
    async turn(r, h) { (seen[id] ??= []).push({ ...r, messages: structuredClone(r.messages) }); const t = await scripts[id]!(r, count[id] = (count[id] ?? 0) + 1); if (t.message.text) h.onText(t.message.text); return t; },
    complete: async () => "", models: async () => [{ id: "m" }],
  });
  const settings = () => ({ editMode: "auto" }) as any, git = new Git(ws), chats = () => new ChatStore(base, ws.root);
  const store = chats();
  const team = new Team({
    providers: () => providers, isLocal: (p) => local.includes(p.id), hasKey: () => true, provider, claude: () => claude, root: () => ws.root, chats: () => store, update: () => {}, saved: () => {},
    agent: (id, emit) => new Agent({ ws, git, changes, emit, readOnly: true, settings, provider: () => provider(id), local: () => local.includes(id), dirtyFiles: () => [], identity: () => ({ name: id, instructions: "", memory: "" }), remember: () => {}, ui: async () => "" }),
  });
  const agent = (id: string) => new Agent({ ws, git, changes, emit: (e) => { events.push(e); }, settings, provider: () => provider(id), local: () => local.includes(id), dirtyFiles: () => [], identity: () => ({ name: id, instructions: "", memory: "" }), remember: () => {}, ui: async () => "",
    team: { names: () => providers.map((p) => p.name), find: (n) => team.find(n, id), ask: (...a) => team.ask(...a) } });
  return { ws, team, seen, changes, chats, agent, events };
}
const states = (t: Team) => t.chat!.rounds.at(-1)!.answers.map((a) => a.state);

test("all AIs answer the same question, and one failing does not stop the others", async () => {
  const { team, seen } = setup({ one: (_r, n) => n === 1 ? tool("read_file", { path: "a.txt" }) : text("It says apple."), two: () => { throw new Error("no credit left"); }, three: () => text("Fruit.") });
  await team.start("What is in a.txt?", ["one", "two", "three"]);
  assert.deepEqual(states(team), ["done", "error", "done"]);
  assert.equal(team.chat!.rounds[0]!.answers[0]!.text, "It says apple."); assert.match(team.chat!.rounds[0]!.answers[1]!.error!, /no credit left/);
  assert.match(JSON.stringify(seen.one![1]!.messages), /apple/); assert.ok(!JSON.stringify(seen.three).includes("It says apple")); // nobody sees another's answer
});

test("in a group no AI can change files, run commands or read secrets", async () => {
  const results: string[] = [];
  const { team, seen, changes, ws } = setup({ one: (r, n) => { const last = r.messages.at(-1)!; if (last.role === "tool") results.push(last.results[0]!.content); return [tool("write_file", { path: "b.txt", content: "x" }), tool("run_command", { command: "touch c.txt", reason: "x" }), tool("read_file", { path: ".env" }), text("Fine.")][n - 1]!; } });
  await team.start("Do it", ["one"]);
  assert.deepEqual(seen.one![0]!.tools.map((t) => t.name).sort(), ["git_diff", "list_files", "read_file", "search"]);
  assert.match(results[0]!, /read-only/); assert.match(results[1]!, /read-only/); assert.match(results[2]!, /did not allow/); assert.ok(!JSON.stringify(seen).includes("KEY=1"));
  assert.equal(changes.pending().length, 0); assert.equal(await ws.exists("b.txt"), false); assert.equal(await ws.exists("c.txt"), false);
});

test("models on this computer take turns; others do not wait", async () => {
  let running = 0, most = 0; const slow: Script = async () => { most = Math.max(most, ++running); await new Promise((r) => setTimeout(r, 30)); running--; return text("ok"); };
  const { team } = setup({ a: slow, b: slow }, ["a", "b"]);
  await team.start("Hi", ["a", "b"]); assert.equal(most, 1); assert.deepEqual(states(team), ["done", "done"]);
});

test("stopping stops everyone, also those still waiting", async () => {
  const hang: Script = (r) => new Promise((_ok, no) => r.signal.addEventListener("abort", () => no(new Error("aborted"))));
  const { team } = setup({ a: hang, b: () => text("never"), c: hang }, ["a", "b"]);
  const run = team.start("Hi", ["a", "b", "c"]); await new Promise((r) => setTimeout(r, 30)); assert.equal(team.busy, true); await assert.rejects(team.start("again", ["a"]), /still answering/);
  team.cancel(); await run; assert.deepEqual(states(team), ["stopped", "stopped", "stopped"]); assert.equal(team.busy, false);
});

test("answers can be combined, continued alone, and are still there after a restart", async () => {
  const { team, seen, chats } = setup({ one: (r) => text(r.tools.length ? `one ${r.messages.length}` : "Best of both"), two: () => text("two says") });
  await assert.rejects(team.combine("one"), /at least two/);
  await team.start("Which?", ["one", "two"]); await team.combine("one");
  assert.equal(team.chat!.rounds[0]!.best!.text, "Best of both"); assert.match(JSON.stringify(seen.one!.at(-1)!.messages), /two says/); assert.equal(seen.one!.at(-1)!.tools.length, 0);
  await team.start("And now?", ["one", "two"]); assert.equal(team.chat!.rounds[1]!.answers[0]!.text, "one 3"); // it remembers its own side
  const next = team.continueWith("two") as { meta: { id: string } }, saved = chats().load(next.meta.id);
  assert.equal(saved.meta.provider, "two"); assert.deepEqual(saved.items.map((i) => i.kind), ["user", "text", "user", "text"]); assert.equal(saved.history.length, 4);
  const again = chats().load(team.chat!.meta.id); assert.equal(again.group!.rounds.length, 2); assert.equal(again.meta.provider, "together");
  assert.match(toMarkdown("T", "AIs", groupItems(again.group!.rounds)), /### One\n\none 1[^]*### Combined by One\n\nBest of both/);
});

test("one AI asks another: freely on this computer, with approval beyond it", async () => {
  const ask = (ai: string): Script => (_r, n) => n === 1 ? tool("ask_ai", { ai, question: "2+2?" }) : text("They said so.");
  const near = setup({ cloud: ask("ollama"), ollama: () => text("Four") }, ["ollama"]);
  await near.agent("cloud").send({ text: "Ask Ollama", mode: "agent", attachments: [] });
  assert.match(JSON.stringify(near.seen.cloud!.at(-1)!.messages), /Ollama answered:\\\\?nFour|Ollama answered:\\nFour/); assert.ok(!near.events.some((e) => e.type === "approval"));
  const far = setup({ ollama: ask("cloud"), cloud: () => text("Four") }, ["ollama"]), agent = far.agent("ollama");
  const run = agent.send({ text: "ask cloud what 2+2 is", mode: "agent", attachments: [] });
  for (let i = 0; i < 100 && !far.events.some((e) => e.type === "approval"); i++) await new Promise((r) => setTimeout(r, 10));
  const e = far.events.find((x) => x.type === "approval") as any; assert.equal(e.approval.detail, "2+2?"); assert.equal(e.approval.target, "cloud"); assert.equal(far.seen.cloud, undefined);
  agent.decide(e.approval.id, "deny"); await run; assert.equal(far.seen.cloud, undefined); assert.match(JSON.stringify(far.seen.ollama!.at(-1)!.messages), /did not want this question sent/);
  await assert.rejects(far.team.find("grok"), /No AI called "grok".*Available: Ollama, Cloud/); await assert.rejects(far.team.find("cloud", "claude-code", true), /No AI called/);
});

test("small models get the tool for asking others only when it is wanted", () => {
  assert.ok(wantsAnotherAi("ask LM Studio about it", ["LM Studio"])); assert.ok(wantsAnotherAi("get a second opinion", []));
  assert.ok(!wantsAnotherAi("what is LM Studio", ["LM Studio"])); assert.ok(!wantsAnotherAi("can I ask something", ["Ollama"]));
});

test("Claude Code takes part through the user's own program, and its failures are shown", async () => {
  const dir = tempDir({}), file = path.join(dir, "claude");
  writeFileSync(file, `#!${process.execPath}
const a = process.argv.slice(2), out = (o) => console.log(JSON.stringify({ session_id: "s-1", ...o })); let q = "";
process.stdin.on("data", (d) => q += d).on("end", () => {
  if (q.includes("fail")) { out({ type: "result", is_error: true, result: "Usage limit reached" }); process.exit(1); }
  out({ type: "assistant", message: { content: [{ type: "tool_use", input: { file_path: "/x/a.txt" } }] } });
  const t = [a.includes("--resume"), a[a.indexOf("--tools") + 1], a.some((x) => /dangerously|bypass/.test(x)), q].join("|");
  out({ type: "stream_event", event: { type: "content_block_start", content_block: { type: "text" } } }); out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: t } } }); out({ type: "result", result: t });
});`); chmodSync(file, 0o755);
  const { team } = setup({}, [], file); const answer = () => team.chat!.rounds.at(-1)!.answers[0]!;
  await team.start("hello", ["claude-code"]); assert.equal(answer().text, "false|Read,Glob,Grep|false|hello"); assert.deepEqual(team.continueWith("claude-code"), { session: "s-1" });
  await team.start("more", ["claude-code"]); assert.match(answer().text, /^true\|/);
  await team.start("fail", ["claude-code"]); assert.equal(answer().state, "error"); assert.match(answer().error!, /Usage limit reached/);
});
