import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import path from "node:path";
import type { AgentEvent, ApprovalDecision, ProviderConfig, Settings } from "../src/shared/types";
import { Agent } from "../src/main/ai/agent";
import { ChangeStore, countLines } from "../src/main/ai/changes";
import { createProvider, type Provider } from "../src/main/ai/provider";
import { Git } from "../src/main/git";
import { DEFAULTS } from "../src/main/settings";
import { Workspace } from "../src/main/workspace";
import { anthropicTurn, fakeServer, openaiCall, openaiText, sse, tempDir } from "./helpers";

const config = (kind: "openai" | "anthropic", baseUrl: string): ProviderConfig => ({ id: "t", name: "Test", kind, baseUrl, model: "claude-opus-5-6", effort: "medium" });

async function setup(handlers: Parameters<typeof fakeServer>[0], o: { files?: Record<string, string>; kind?: "openai" | "anthropic"; editMode?: Settings["editMode"]; decide?: ApprovalDecision; dirty?: string[]; onApproval?(c: ChangeStore): void } = {}) {
  const ws = new Workspace(tempDir(o.files ?? { "a.txt": "hello\nworld\n" }));
  const server = await fakeServer(handlers), kind = o.kind ?? "openai";
  const events: AgentEvent[] = [];
  const changes = new ChangeStore(ws, { protectedPatterns: () => DEFAULTS.protectedPatterns, isDirty: (p) => o.dirty?.includes(p) ?? false, trash: async (abs) => rmSync(abs), onUpdate: () => {} });
  const agent: Agent = new Agent({
    ws, git: new Git(ws), changes, settings: () => ({ ...DEFAULTS, editMode: o.editMode ?? "review" }), dirtyFiles: () => o.dirty ?? [],
    provider: () => createProvider(config(kind, server.url), "key"),
    emit: (e) => { events.push(e); if (e.type === "approval") { o.onApproval?.(changes); } if (e.type === "approval") setImmediate(() => agent.decide(e.approval.id, o.decide ?? "allow")); },
  });
  const end = () => events.findLast((e) => e.type === "end") as Extract<AgentEvent, { type: "end" }>;
  const ask = (text: string, mode: "agent" | "ask" = "agent") => agent.send({ text, mode, attachments: [] });
  const disk = (f: string) => existsSync(path.join(ws.root, f)) ? readFileSync(path.join(ws.root, f), "utf8") : null;
  return { ws, server, events, changes, agent, end, ask, disk, tool: (id: string) => events.find((e) => e.type === "tool-end" && e.id === id) as Extract<AgentEvent, { type: "tool-end" }> };
}
const edit = (from: string, to: string, p = "a.txt") => ({ path: p, old_text: from, new_text: to });

test("edits stay off disk until accepted, and the model is told so", async () => {
  const t = await setup([openaiCall("1", "edit_file", edit("hello", "bye")), openaiCall("2", "edit_file", edit("bye", "ciao")), openaiText("Done"), openaiText("ok")]);
  await t.ask("change it");
  assert.equal(t.end().reason, "done");
  assert.equal(t.disk("a.txt"), "hello\nworld\n");
  const [c] = t.changes.pending();
  assert.deepEqual([c!.additions, c!.deletions, t.changes.content(c!.id).after], [1, 1, "ciao\nworld\n"]); // the second edit built on the first
  assert.match(t.server.requests[1]!.body.messages.at(-1).content, /NOT on disk/);
  assert.equal((await t.changes.apply([c!.id]))[0]!.state, "applied");
  assert.equal(t.disk("a.txt"), "ciao\nworld\n");
  await t.ask("next");
  assert.match(t.server.requests[3]!.body.messages.at(-1).content, /accepted your change to a\.txt/);
  assert.equal((await t.changes.undo(c!.id)).state, "undone");
  assert.equal(t.disk("a.txt"), "hello\nworld\n");
  t.server.close();
});
test("accepting reports failure when the file moved on or is unsaved", async () => {
  const t = await setup([openaiCall("1", "edit_file", edit("hello", "bye")), openaiText("x")], { dirty: [] });
  await t.ask("x");
  writeFileSync(path.join(t.ws.root, "a.txt"), "someone else\n");
  const [c] = await t.changes.apply([t.changes.pending()[0]!.id]);
  assert.equal(c!.state, "pending"); assert.match(c!.error!, /changed since/);
  assert.equal(t.disk("a.txt"), "someone else\n");
  t.server.close();
  const d = await setup([openaiCall("1", "edit_file", edit("hello", "bye")), openaiText("x")], { dirty: ["a.txt"], editMode: "auto" });
  await d.ask("x");
  assert.equal(d.tool("1").status, "error"); assert.match(d.tool("1").summary, /unsaved edits/);
  d.server.close();
});
test("auto mode writes normal files but holds protected ones", async () => {
  const t = await setup([openaiCall("1", "write_file", { path: "src/new.ts", content: "x\n" }), openaiCall("2", "write_file", { path: "package.json", content: "{}" }), openaiCall("3", "delete_file", { path: "a.txt" }), openaiText("x")], { editMode: "auto" });
  await t.ask("x");
  assert.equal(t.disk("src/new.ts"), "x\n"); assert.equal(t.disk("package.json"), null); assert.equal(t.disk("a.txt"), null);
  assert.deepEqual(t.changes.pending().map((c) => [c.path, c.protected]), [["package.json", true]]);
  t.server.close();
});
test("commands: approval, real exit codes, output, declining", async () => {
  const t = await setup([openaiCall("1", "run_command", { command: "echo out; echo err >&2; exit 3", reason: "r" }), openaiText("x")]);
  await t.ask("x");
  assert.equal(t.tool("1").status, "error"); assert.equal(t.tool("1").summary, "Exit code 3");
  assert.match(t.server.requests[1]!.body.messages.at(-1).content, /ERROR: Exit code 3[\s\S]*out[\s\S]*err/);
  t.server.close();
  const d = await setup([openaiCall("1", "run_command", { command: "touch made", reason: "r" }), openaiText("x")], { decide: "deny" });
  await d.ask("x");
  assert.equal(d.tool("1").status, "denied"); assert.equal(d.disk("made"), null);
  d.server.close();
});
test("accept-and-run applies edits before the command", async () => {
  const t = await setup([openaiCall("1", "edit_file", edit("hello", "bye")), openaiCall("2", "run_command", { command: "cat a.txt", reason: "r" }), openaiText("x")], { decide: "apply-and-allow" });
  await t.ask("x");
  assert.match(t.server.requests[2]!.body.messages.at(-1).content, /Exit code 0\nbye/);
  t.server.close();
});
test("accept-and-run ignores edits rejected while the question was open", async () => {
  const t = await setup([openaiCall("1", "edit_file", edit("hello", "bye")), openaiCall("2", "write_file", { path: "b.txt", content: "b" }), openaiCall("3", "run_command", { command: "cat a.txt", reason: "r" }), openaiText("x")], { decide: "apply-and-allow", onApproval: (c) => { c.reject([c.pending().find((x) => x.path === "b.txt")!.id]); } });
  await t.ask("x");
  assert.equal(t.tool("3").status, "ok"); assert.equal(t.disk("b.txt"), null); t.server.close();
});
test("ask mode, bad arguments, unknown tools and path escapes do nothing", async () => {
  const a = await setup([openaiCall("1", "write_file", { path: "x", content: "x" }), openaiText("x")]);
  await a.ask("x", "ask");
  assert.equal(a.tool("1").status, "error"); assert.equal(a.changes.pending().length, 0); a.server.close();
  const t = await setup([openaiCall("1", "write_file", '{"path": "x", "con'), openaiCall("2", "nope", {}), openaiCall("3", "write_file", { path: "../../x", content: "" }), openaiCall("4", "edit_file", { path: "a.txt" }), openaiCall("5", "write_file", { path: ".git/hooks/pre-commit", content: "" }), openaiCall("6", "edit_file", edit("l", "L")), openaiText("x")]);
  await t.ask("x");
  for (const id of ["1", "2", "3", "4", "5", "6"]) assert.equal(t.tool(id).status, "error", id);
  assert.match(t.tool("6").summary, /appears \d+ times/);
  assert.equal(t.changes.list().length, 0); t.server.close();
});
test("secret files need permission and never show up in search", async () => {
  const t = await setup([openaiCall("1", "read_file", { path: ".env" }), openaiCall("2", "search", { query: "TOPSECRET" }), openaiText("x")], { files: { ".env": "KEY=TOPSECRET", "a.ts": "1" }, decide: "deny" });
  await t.ask("x");
  assert.equal(t.tool("1").status, "denied");
  assert.ok(!JSON.stringify(t.server.requests.map((r) => r.body.messages.filter((m: any) => m.role === "tool"))).includes("KEY="));
  assert.match(t.tool("2").summary, /^0 matches/); t.server.close();
});
test("truncated output is never executed and is reported", async () => {
  const cut = sse([{ choices: [{ delta: { tool_calls: [{ index: 0, id: "1", function: { name: "write_file", arguments: '{"path":"x","content":"half"}' } }] } }] }, { choices: [{ delta: {}, finish_reason: "length" }] }, "[DONE]"]);
  const t = await setup([cut, cut, cut]);
  await t.ask("x");
  assert.equal(t.end().reason, "truncated"); assert.equal(t.changes.list().length, 0); t.server.close();
});
test("provider failures are shown, and the chat can continue", async () => {
  const t = await setup([(res) => res.writeHead(401).end('{"error":{"message":"bad"}}'), sse([{ choices: [{ delta: { content: "par" } }] }]), openaiText("fine")]);
  await t.ask("x"); assert.match(t.end().message!, /rejected the API key/);
  await t.agent.continue(); assert.match(t.end().message!, /before the answer was complete/);
  await t.agent.continue(); assert.equal(t.end().reason, "done"); t.server.close();
});
test("cancelling stops the command and leaves valid history", async () => {
  const t = await setup([openaiCall("1", "run_command", { command: "sleep 30; touch late", reason: "r" }), openaiText("ok")]);
  const started = Date.now(), run = t.ask("x");
  while (!t.events.some((e) => e.type === "approval-closed")) await new Promise((r) => setTimeout(r, 10));
  setTimeout(() => t.agent.cancel(), 100);
  await run;
  assert.equal(t.end().reason, "cancelled"); assert.ok(Date.now() - started < 5000);
  await t.ask("again"); assert.equal(t.end().reason, "done");
  assert.deepEqual(t.server.requests[1]!.body.messages.map((m: any) => m.role), ["system", "user", "assistant", "tool", "user"]); t.server.close();
});
test("Anthropic: streams, validates, replays thinking blocks unchanged", async () => {
  const thinking = { type: "thinking", thinking: "hmm", signature: "sig==" };
  const t = await setup([anthropicTurn([thinking, { type: "text", text: "Reading. " }, { type: "tool_use", id: "tu_1", name: "read_file", input: { path: "a.txt" } }], "tool_use"), anthropicTurn([{ type: "text", text: "It greets." }], "end_turn")], { kind: "anthropic" });
  await t.ask("what is it?");
  assert.equal(t.end().reason, "done", t.end().message);
  assert.equal(t.events.filter((e) => e.type === "text").map((e: any) => e.delta).join(""), "Reading. It greets.");
  const [first, second] = t.server.requests.map((r) => r.body);
  assert.deepEqual([first.model, first.stream, first.thinking.type, first.output_config.effort], ["claude-opus-5-6", true, "adaptive", "medium"]);
  assert.deepEqual(second.messages.slice(0, 1), first.messages); // append-only
  assert.deepEqual([second.system, second.tools], [first.system, first.tools]);
  assert.deepEqual(second.messages[1].content[0], thinking);
  assert.deepEqual(second.messages[2].content[0], { type: "tool_result", tool_use_id: "tu_1", content: "1\thello\n2\tworld", is_error: false });
  t.server.close();
});
test("Anthropic: refusals and API errors are explained", async () => {
  const t = await setup([anthropicTurn([{ type: "text", text: "" }], "refusal"), (res) => res.writeHead(401, { "content-type": "application/json" }).end('{"type":"error","error":{"type":"authentication_error","message":"x"}}')], { kind: "anthropic" });
  await t.ask("x"); assert.equal(t.end().reason, "refused");
  await t.agent.continue(); assert.match(t.end().message!, /rejected the API key/); t.server.close();
});
test("models that send whole tool calls without an index still work", async () => {
  const s = await fakeServer([sse([{ choices: [{ delta: { tool_calls: [{ id: "a", function: { name: "x", arguments: { q: 1 } } }] } }] }, { choices: [{ delta: { tool_calls: [{ id: "b", function: { name: "y", arguments: "{}" } }] }, finish_reason: "stop" }] }, "[DONE]"])]);
  const p: Provider = createProvider(config("openai", s.url), null);
  const turn = await p.turn({ system: "", tools: [], messages: [], signal: new AbortController().signal }, { onText() {}, onThinking() {}, onNotice() {}, onToolDraft() {} });
  assert.deepEqual([turn.stop, turn.message.calls.map((c) => [c.name, c.input])], ["tools", [["x", { q: 1 }], ["y", {}]]]);
  s.close();
});
test("line counts", () => {
  assert.deepEqual(countLines("a\nb\nc\n", "a\nx\nc\nd\n"), { additions: 2, deletions: 1 });
  assert.deepEqual(countLines("", "a\n"), { additions: 1, deletions: 0 });
});
