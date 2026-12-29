import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import type { AgentEvent, Approval, ApprovalDecision, ProviderConfig, Settings, UiAction } from "../src/shared/types";
import { closeMatch } from "../src/main/ai/tools";
import { Agent, announcesStep, asksLocation, isPlan, obviousTool, transcript } from "../src/main/ai/agent";
import { LOCAL_CONTEXT } from "../src/main/ai/pace";
import { ChangeStore, countLines } from "../src/main/ai/changes";
import { forDisk } from "../src/main/ai/chats";
import { callsInText } from "../src/main/ai/openai";
import { createProvider, type Provider } from "../src/main/ai/provider";
import { Git } from "../src/main/git";
import { statusLine } from "../src/main/statusline";
import { cleanSuggestion, nextUp } from "../src/shared/next";
import { fold, known, unfold } from "../src/shared/paste";
import { DEFAULTS } from "../src/main/settings";
import { Workspace } from "../src/main/workspace";
import { anthropicTurn, fakeServer, openaiCall, openaiText, sse, tempDir } from "./helpers";

const config = (kind: "openai" | "anthropic", baseUrl: string): ProviderConfig => ({ id: "t", name: "Test", kind, baseUrl, model: "claude-opus-5-6", effort: "medium" });

async function setup(handlers: Parameters<typeof fakeServer>[0], o: { files?: Record<string, string>; kind?: "openai" | "anthropic"; editMode?: Settings["editMode"]; smart?: boolean; decide?: ApprovalDecision | ((a: Approval) => [ApprovalDecision, string?]); dirty?: string[]; local?: boolean; onApproval?(c: ChangeStore): void } = {}) {
  const ws = new Workspace(tempDir(o.files ?? { "a.txt": "hello\nworld\n" }));
  const server = await fakeServer(handlers), kind = o.kind ?? "openai";
  const events: AgentEvent[] = [], ui: UiAction[] = [], notes: string[] = [];
  const changes = new ChangeStore(ws, { protectedPatterns: () => DEFAULTS.protectedPatterns, isDirty: (p) => o.dirty?.includes(p) ?? false, trash: async (abs) => rmSync(abs), onUpdate: () => {} });
  const agent: Agent = new Agent({
    ws, git: new Git(ws), changes, settings: () => ({ ...DEFAULTS, editMode: o.editMode ?? "review", smartCommands: o.smart ?? false, trust: false }), dirtyFiles: () => o.dirty ?? [], local: () => o.local ?? false,
    identity: () => ({ name: "Testy", instructions: "Be brief.", memory: "- Likes tea" }), remember: (n) => { notes.push(n); },
    ui: async (a) => { ui.push(a); if (a.type === "control" && a.target === "gone") throw new Error("No tab is open for gone"); return "Shown."; },
    provider: () => createProvider(config(kind, server.url), "key"),
    emit: (e) => { events.push(e); if (e.type === "approval") { o.onApproval?.(changes); } if (e.type === "approval") setImmediate(() => { const [d, said] = typeof o.decide === "function" ? o.decide(e.approval) : [o.decide ?? "allow"]; agent.decide(e.approval.id, d as ApprovalDecision, said); }); },
  });
  const end = () => events.findLast((e) => e.type === "end") as Extract<AgentEvent, { type: "end" }>;
  const ask = (text: string, mode: "agent" | "ask" | "plan" = "agent", turn?: string) => agent.send({ text, mode, attachments: [], turn });
  const disk = (f: string) => existsSync(path.join(ws.root, f)) ? readFileSync(path.join(ws.root, f), "utf8") : null;
  return { ui, notes, ws, server, events, changes, agent, end, ask, disk, tool: (id: string) => events.find((e) => e.type === "tool-end" && e.id === id) as Extract<AgentEvent, { type: "tool-end" }> };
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
test("what a step found is shown to the user, but never a secret", async () => {
  const t = await setup([openaiCall("1", "read_file", { path: "a.ts" }), openaiCall("2", "read_file", { path: ".env" }), openaiText("x")], { files: { ".env": "KEY=TOPSECRET", "a.ts": "const one = 1;" }, decide: "allow" });
  await t.ask("x");
  const shown = (id: string) => t.events.filter((e) => e.type === "tool-output" && e.id === id).map((e) => (e as { chunk: string }).chunk).join("");
  assert.match(shown("1"), /const one = 1/); assert.equal(shown("2"), ""); assert.ok(!JSON.stringify(t.events).includes("TOPSECRET"));
  assert.ok(t.end().ms! >= 0); t.server.close();
});
test("a command of the user's own runs at once, with its real result, and the AI knows it", async () => {
  const t = await setup([openaiText("I saw it")]);
  await t.agent.shell("echo own$((40+4)); exit 3");
  assert.equal(t.events.some((e) => e.type === "approval"), false);
  assert.match(JSON.stringify(t.events), /own44/); assert.equal((t.events.findLast((e) => e.type === "tool-end") as { status: string }).status, "error");
  assert.equal(t.server.requests.length, 0); assert.equal(t.agent.running, null);
  await t.ask("what did it say?"); assert.match(JSON.stringify(t.server.requests[0]!.body.messages), /own44/); t.server.close();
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
const LS = (id: string, name: string, input: unknown) => openaiCall(id, name, input as any);
test("local models are told to act, and get the project folder and open file", async () => {
  const t = await setup([LS("1", "list_files", {}), openaiText("ok")], { local: true });
  await t.ask("where are you?");
  const [system, user] = t.server.requests[0]!.body.messages;
  assert.match(system.content, /Act on your own/); assert.equal(t.server.requests[1]!.body.messages.at(-1).content, `Files in the project:\na.txt\n\nYou are in the project folder ${t.ws.root}. No file is open in the editor, so you are not inside any file.`);
  assert.match(user.content, /Files:\na\.txt/); t.server.close(); // a short list saves a step
  const c = await setup([openaiText("ok")]); await c.ask("where are you?");
  assert.doesNotMatch(c.server.requests[0]!.body.messages[0].content, /Act on your own/); c.server.close();
});
test("open_file opens real files and never guesses silently", async () => {
  const t = await setup([LS("1", "open_file", { path: "app.js" }), LS("2", "open_file", { path: "src/app.js", line: "2" }), LS("3", "read_file", { path: "/etc/passwd" }), openaiText("ok")], { files: { "src/app.js": "a\nb\n" } });
  await t.ask("go to app");
  assert.equal(t.tool("1").status, "error"); assert.match(t.tool("1").summary, /Did you mean src\/app\.js\?/);
  assert.deepEqual(t.ui, [{ type: "open-file", path: "src/app.js", line: 2 }]);
  assert.ok(t.events.some((e) => e.type === "approval" && e.approval.kind === "read-secret" && e.approval.detail === "/etc/passwd")); t.server.close(); // a private place is asked about
});
test("list_files accepts folder names", async () => {
  const t = await setup([LS("1", "list_files", { glob: "src/" }), LS("2", "list_files", { glob: "." }), LS("3", "list_files", { glob: "nope" }), openaiText("ok")], { files: { "src/a.js": "", "b.js": "" } });
  await t.ask("x");
  const out = t.server.requests[3]!.body.messages.filter((m: any) => m.role === "tool").map((m: any) => m.content);
  assert.deepEqual(out.slice(0, 2), ["src/a.js", "b.js\nsrc/a.js"]); assert.match(out[2], /No files match "nope"/); t.server.close();
});
test("a tool call written as text by a local model runs and is not shown", async () => {
  const t = await setup([openaiText('<tool_call>\n{"name": "list_files", "arguments": {}}\n</tool_call>'), openaiText("You are here.")], { local: true });
  await t.ask("where are you?");
  assert.equal(t.events.filter((e) => e.type === "tool-start").length, 1);
  assert.equal(t.events.filter((e) => e.type === "text").map((e: any) => e.delta).join(""), "You are here."); t.server.close();
  const known = new Set(["list_files"]);
  for (const s of ['{"name":"other","arguments":{}}', '{"a":1}', 'Use {"name":"list_files"}', "[]"]) assert.equal(callsInText(s, known), null, s);
  assert.equal(callsInText('```json\n{"name":"list_files","parameters":{"glob":"*.js"}}\n```', known)![0]!.input.glob, "*.js");
  const j = await setup([openaiText('{"a": 1}')]); await j.ask("json please"); // ordinary JSON still arrives
  assert.equal(j.events.filter((e) => e.type === "text").map((e: any) => e.delta).join(""), '{"a": 1}'); j.server.close();
});
test("a model stuck on one call is stopped", async () => {
  const t = await setup(Array.from({ length: 8 }, (_, i) => LS(`c${i}`, "list_files", {})));
  await t.ask("x");
  assert.equal(t.end().reason, "error"); assert.match(t.end().message!, /kept repeating/); assert.equal(t.server.requests.length, 5);
  assert.equal(t.events.filter((e) => e.type === "tool-start").length, 2); t.server.close();
});
test("LM Studio and Ollama report which models are loaded", async () => {
  const serve = async (routes: Record<string, unknown>) => { const s = http.createServer((q, r) => { const v = routes[q.url!]; r.writeHead(v ? 200 : 404).end(JSON.stringify(v ?? { error: "no" })); }).listen(0, "127.0.0.1"); await new Promise((r) => s.once("listening", r)); return { url: `http://127.0.0.1:${(s.address() as any).port}/v1`, close: () => { s.closeAllConnections(); s.close(); } }; };
  const models = { data: [{ id: "a" }, { id: "b" }, { id: "embed" }] };
  const lm = await serve({ "/v1/models": models, "/api/v0/models": { data: [{ id: "a", type: "llm", state: "not-loaded" }, { id: "b", type: "vlm", state: "loaded" }, { id: "embed", type: "embeddings", state: "loaded" }] } });
  assert.deepEqual(await createProvider(config("openai", lm.url), null).models(), [{ id: "a", loaded: false }, { id: "b", loaded: true }]); lm.close();
  const ol = await serve({ "/v1/models": { data: [{ id: "llama3.1:latest" }, { id: "x" }] }, "/api/ps": { models: [{ name: "llama3.1:latest", model: "llama3.1:latest" }] } });
  assert.deepEqual(await createProvider({ ...config("openai", ol.url), id: "ollama" }, null).models(), [{ id: "llama3.1:latest", loaded: true }, { id: "x", loaded: false }]); ol.close();
  const plain = await serve({ "/v1/models": { data: [{ id: "x" }] } });
  assert.deepEqual(await createProvider(config("openai", plain.url), null).models(), [{ id: "x" }]); plain.close();
});
test("a model the server does not have is explained", async () => {
  const t = await setup([(res) => res.writeHead(404).end('{"error":{"message":"model \'zz\' not found"}}')], { local: true });
  await t.ask("x"); assert.match(t.end().message!, /does not have the model .* ready\. Choose one/); t.server.close();
});
test("a local model that repeats itself has to answer without tools", async () => {
  const t = await setup([LS("1", "list_files", {}), LS("2", "list_files", {}), openaiText("You are here."), openaiText("ok")], { local: true });
  await t.ask("look at the files");
  assert.equal(t.end().reason, "done"); assert.deepEqual(t.server.requests.map((r) => !!r.body.tools), [true, true, false]);
  await t.ask("look at the next file"); assert.ok(t.server.requests[3]!.body.tools); t.server.close();
});
test("Ollama: asks for enough context, runs tools and replays them in its own format", async () => {
  const bodies: any[] = [], nd = (...l: unknown[]) => l.map((x) => JSON.stringify(x)).join("\n") + "\n";
  const replies = [
    nd({ message: { role: "assistant", thinking: "hm", content: "" } }, { message: { content: "", tool_calls: [{ function: { name: "list_files", arguments: {} } }] } }, { message: { content: "" }, done: true, done_reason: "stop", prompt_eval_count: 9, eval_count: 2 }),
    nd({ message: { content: "Here" } }, { message: { content: "." }, done: true, done_reason: "stop" }),
    nd({ message: { content: "cut" } }),
  ];
  const s = http.createServer((q, r) => { let b = ""; q.on("data", (d) => { b += d; }).on("end", () => {
    if (q.url === "/api/show") return r.end('{"model_info":{"llama.context_length":131072}}');
    if (q.url === "/api/ps") return r.end('{"models":[]}');
    assert.equal(q.url, "/api/chat"); bodies.push(JSON.parse(b)); r.end(replies.shift());
  }); }).listen(0, "127.0.0.1"); await new Promise((r) => s.once("listening", r));
  const provider = createProvider({ ...config("openai", `http://127.0.0.1:${(s.address() as any).port}/v1`), id: "ollama", name: "Ollama" }, null);
  const t = await setup([], { local: true }); (t.agent as any).deps.provider = () => provider;
  await t.ask("look at the files");
  assert.equal(t.end().reason, "done"); assert.equal(t.events.filter((e) => e.type === "text").map((e: any) => e.delta).join(""), "Here.");
  assert.equal(bodies[0].options.num_ctx, LOCAL_CONTEXT); assert.equal(bodies[0].think, undefined); assert.ok(bodies[0].tools.length > 5);
  assert.deepEqual(bodies[1].messages.slice(2).map((m: any) => [m.role, m.tool_name, m.tool_calls?.[0].function]), [["assistant", undefined, { name: "list_files", arguments: {} }], ["tool", "list_files", undefined]]);
  await t.ask("again"); assert.equal(t.end().reason, "error"); assert.match(t.end().message!, /before the answer was complete/);
  s.closeAllConnections(); s.close(); t.server.close();
});
test("a location question offers a local model only list_files, then makes it answer", async () => {
  for (const q of ["which file are you inside?", "Where are you?", "what folder are you in right now", "wich file are you in", "where am I?"]) assert.ok(asksLocation(q), q);
  for (const q of ["where are you defining add?", "which file are you going to edit?", "what files are here", "where are you? fix the bug", "go to app"]) assert.ok(!asksLocation(q), q);
  const t = await setup([LS("1", "list_files", {}), openaiText("Here."), openaiText("ok")], { local: true });
  await t.ask("where are you?"); await t.ask("fix it");
  assert.deepEqual(t.server.requests.map((r) => r.body.tools?.length ?? 0).map((n) => Math.min(n, 2)), [1, 0, 2]); t.server.close();
});
test("edits copied with line numbers or wrong indentation still land, but only in one clear place", () => {
  const file = "function a() {\n  return 1;\n}\n";
  const run = (from: string, to: string, text = file) => { const m = closeMatch(text, from, to); return m && text.replace(m[0], () => m[1]); };
  assert.equal(run("2\t  return 1;", "2\t  return 2;"), "function a() {\n  return 2;\n}\n");
  assert.equal(run("function a() {\nreturn 1;\n}", "function a() {\n  return 3;\n}"), "function a() {\n  return 3;\n}\n");
  assert.equal(run("return 1; ", "return 1;\nlog();"), "function a() {\n  return 1;\n  log();\n}\n");
  assert.equal(run("function a() { return 1; }", "function a() { return 1; }\nfunction b() {}"), "function a() {\n  return 1;\n}\nfunction b() {}\n");
  assert.equal(run("return 9;", "x"), null); assert.equal(run("  x ", "y", "a x\n x\n\tx\n"), null);
});
test("a local model that only announces an edit is told to make it, and the user is told if it does not", async () => {
  for (const s of ["I'll use `edit_file` to make the change.", "Let me add that function now."]) assert.ok(announcesStep(s), s);
  for (const s of ["Let me know if you want to add tests.", "The file adds two numbers.", "Done."]) assert.ok(!announcesStep(s), s);
  const t = await setup([openaiText("I will edit a.txt now."), LS("1", "edit_file", edit("hello", "bye")), openaiText("Proposed.")], { local: true });
  await t.ask("change it"); assert.equal(t.changes.pending().length, 1); assert.ok(!t.events.some((e) => e.type === "notice")); t.server.close();
  const u = await setup([openaiText("I will edit a.txt now."), openaiText("I will edit a.txt now.")], { local: true });
  await u.ask("change it"); assert.ok(u.events.some((e) => e.type === "notice" && /No file was changed/.test(e.text))); assert.equal(u.server.requests.length, 2); u.server.close();
});

test("each AI knows who it is, and its instructions stay fixed for the whole chat", async () => {
  const t = await setup([LS("1", "remember", { note: " Likes\n blue " }), openaiText("ok"), openaiText("ok")]);
  await t.ask("hi"); await t.ask("more");
  const [system, first] = t.server.requests[0]!.body.messages;
  assert.match(system.content, /live[s]? inside Umbra/); for (const part of ["appear as Testy", "Be brief.", "Likes tea"]) assert.ok(first.content.includes(part), part);
  assert.deepEqual(t.notes, ["Likes blue"]); const later = t.server.requests[2]!.body.messages;
  assert.equal(later[1].content, first.content); assert.doesNotMatch(later.at(-1).content, /about_you/); t.server.close();
});
test("an AI is told when the window did not do what it asked", async () => {
  const t = await setup([LS("1", "control_app", { action: "close_tab", target: "gone" }), LS("2", "show_image", { path: "s.svg", caption: "Sun" }), openaiText("ok")], { files: { "s.svg": "<svg/>" } });
  await t.ask("x");
  assert.equal(t.tool("1").status, "error"); assert.match(t.tool("1").summary, /No tab is open/);
  assert.deepEqual(t.events.filter((e) => e.type === "image"), [{ type: "image", path: "s.svg", caption: "Sun" }]); t.server.close();
});
test("loading a saved chat continues it, and secrets it read are not in what is saved", async () => {
  const t = await setup([LS("1", "read_file", { path: ".env" }), openaiText("ok"), openaiText("fresh"), openaiText("again")], { files: { ".env": "K=TOPSECRET\n" } });
  await t.ask("read it"); assert.ok(JSON.stringify(t.server.requests[1]!.body).includes("TOPSECRET"));
  const saved = forDisk(t.agent.messages); assert.ok(!JSON.stringify(saved).includes("TOPSECRET"));
  t.agent.load(); await t.ask("new"); assert.equal(t.server.requests[2]!.body.messages.length, 2);
  t.agent.load(saved); await t.ask("go on"); const m = t.server.requests[3]!.body.messages;
  assert.deepEqual(m.map((x: any) => x.role), ["system", "user", "assistant", "tool", "assistant", "user"]); assert.match(m[3].content, /not stored/); t.server.close();
});
test("plain requests lead a local model to the right tool, others stay open", async () => {
  for (const q of ["what tabs are open?", "What is open in the app right now?", "what's open", "what do you see?", "Which tabs do I have open"]) assert.equal(obviousTool(q), "control_app", q);
  for (const q of ["remember that I like tea", "Please remember my name is Sam"]) assert.equal(obviousTool(q), "remember", q);
  for (const q of ["what tabs are open and close them", "do you remember me?", "what is open source?", "open the file", "what do you see in app.js?"]) assert.equal(obviousTool(q), null, q);
  assert.equal(obviousTool("where are you?"), "list_files");
  const t = await setup([LS("1", "control_app", { action: "look" }), openaiText("a.txt is open")], { local: true }); await t.ask("what tabs are open?");
  assert.deepEqual(t.server.requests[0]!.body.tools.map((x: any) => x.function.name), ["control_app"]); assert.equal(t.server.requests[1]!.body.tools, undefined); assert.equal(t.end().reason, "done"); t.server.close();
});

const PLAN = "The greeting will say bye.\n\n1. Change `a.txt`: hello becomes bye.\n2. Read it again to check.";
const lastText = (r: any) => String(r.body.messages.at(-1).content);
test("plan mode: only looks, asks once there is a plan, and works after a yes", async () => {
  for (const local of [false, true]) {
    const asked: Approval[] = [];
    const t = await setup([openaiCall("1", "edit_file", edit("hello", "bye")), openaiCall("2", "read_file", { path: "a.txt" }), openaiText(PLAN), openaiCall("3", "edit_file", edit("hello", "bye")), openaiText("The greeting says bye now.")],
      { editMode: "auto", local, decide: (a) => { asked.push(a); return ["allow", "Keep it lowercase"]; } });
    await t.ask("change the greeting to bye", "plan");
    const tools = t.server.requests[0]!.body.tools.map((x: any) => x.function.name);
    assert.ok(tools.includes("read_file") && !tools.includes("edit_file") && !tools.includes("run_command"), String(tools));
    assert.equal(t.tool("1").status, "error"); assert.match(t.tool("1").summary, /Plan mode/);
    assert.deepEqual(asked.map((a) => [a.kind, a.detail]), [["plan", PLAN]]);
    assert.ok(t.server.requests[3]!.body.tools.some((x: any) => x.function.name === "edit_file"));
    assert.match(lastText(t.server.requests[3]), /agree with your plan[\s\S]*Keep it lowercase/);
    assert.ok(t.events.some((e) => e.type === "mode" && e.mode === "agent"));
    assert.equal(t.disk("a.txt"), "bye\nworld\n"); assert.equal(t.end().reason, "done");
    t.server.close();
  }
});
test("plan mode: no keeps planning with a comment, and changes nothing", async () => {
  let n = 0;
  const t = await setup([openaiText(PLAN), openaiText(PLAN.replace("bye", "ciao"))], { editMode: "auto", decide: () => ++n === 1 ? ["deny", "Say ciao instead"] : ["deny"] });
  await t.ask("change it", "plan");
  assert.equal(n, 2); assert.match(lastText(t.server.requests[1]), /Say ciao instead/); assert.equal(t.disk("a.txt"), "hello\nworld\n"); assert.equal(t.end().reason, "done");
  assert.ok(t.events.some((e) => e.type === "notice" && e.text === "You said: Say ciao instead"));
  t.server.close();
  for (const [text, yes] of [[PLAN, true], [`${PLAN}\n\nShall I proceed?`, true], ["1. Blue\n2. Red\n\nWhich colour do you want?", false], ["This file says hello.", false]] as const) assert.equal(isPlan(text), yes, text);
});
test("a comment with an answer reaches the model", async () => {
  const t = await setup([openaiCall("1", "run_command", { command: "touch made", reason: "r" }), openaiText("ok")], { decide: () => ["deny", "use the other folder"] });
  await t.ask("x"); assert.equal(t.disk("made"), null); assert.match(lastText(t.server.requests[1]), /said no and wrote: "use the other folder"/); t.server.close();
  const y = await setup([openaiCall("1", "run_command", { command: "echo hi", reason: "r" }), openaiText("ok")], { decide: () => ["allow", "then stop"] });
  await y.ask("x"); assert.match(lastText(y.server.requests[1]), /hi[\s\S]*allowed it and wrote: "then stop"/); y.server.close();
});
const until = async (what: string, ok: () => boolean) => { for (let i = 0; i < 200; i++) { if (ok()) return; await new Promise((r) => setTimeout(r, 25)); } assert.fail(what); };
test("a command goes on in the background, and the model hears how it ended", async () => {
  const t = await setup([openaiCall("1", "run_command", { command: "echo first; while [ ! -f go ]; do sleep 0.05; done; echo last; exit 4", reason: "r" }), openaiText("It runs."), openaiCall("2", "background_commands", { action: "output", id: "1" }), openaiText("ok")]);
  assert.throws(() => t.agent.background(), /No command is running/);
  const run = t.ask("x");
  await until("output", () => t.events.some((e) => e.type === "tool-output")); assert.equal(t.agent.background(), "1"); await run;
  assert.equal(t.tool("1").status, "ok"); assert.match(lastText(t.server.requests[1]), /still runs as number 1/); assert.equal(t.agent.jobs.list()[0]!.state, "running");
  writeFileSync(path.join(t.ws.root, "go"), "");
  await until("end", () => t.agent.jobs.list()[0]!.state !== "running");
  assert.deepEqual([t.agent.jobs.list()[0]!.state, t.agent.jobs.list()[0]!.summary], ["failed", "Exit code 4"]); assert.equal(t.agent.jobs.output("1"), "first\nlast\n");
  assert.ok(t.events.some((e) => e.type === "notice" && /command 1 ended \(Exit code 4\)/.test(e.text)));
  await t.ask("and now?"); assert.match(lastText(t.server.requests[2]), /has ended: Exit code 4[\s\S]*last/); assert.match(lastText(t.server.requests[3]), /first\nlast/);
  t.server.close();
});
test("background commands can be stopped, also when the project closes; a cancelled run keeps them", async () => {
  const t = await setup([openaiCall("1", "run_command", { command: "echo $$; sleep 30", reason: "r" }), (res) => { setTimeout(() => res.destroy(), 3000); }]);
  const run = t.ask("x"); await until("pid", () => t.events.some((e) => e.type === "tool-output")); t.agent.background();
  await until("asked", () => t.server.requests.length === 2); t.agent.cancel(); await run;
  assert.equal(t.agent.jobs.list()[0]!.state, "running"); const pid = Number(t.agent.jobs.output("1")); process.kill(pid, 0);
  t.agent.jobs.end(); await until("stopped", () => t.agent.jobs.list()[0]!.state === "stopped"); assert.throws(() => process.kill(pid, 0)); t.server.close();
});
test("a question on the side sees the chat, has no tools and leaves nothing behind", async () => {
  const t = await setup([openaiCall("1", "read_file", { path: "a.txt" }), openaiText("It greets."), openaiText("It says hello.")]);
  await t.ask("what is in a.txt"); const before = JSON.stringify(t.agent.messages); let said = "";
  await t.agent.aside("what was the first word?", AbortSignal.timeout(5000), (x) => { said += x; });
  assert.equal(said, "It says hello."); assert.equal(JSON.stringify(t.agent.messages), before);
  const { body } = t.server.requests[2]!; assert.equal(body.tools, undefined); assert.match(lastText(t.server.requests[2]), /hello[\s\S]*It greets\.[\s\S]*what was the first word\?/);
  assert.ok(transcript(t.agent.messages, 300).length <= 400); t.server.close();
});
test("going back takes a message and everything after it out of the chat", async () => {
  const t = await setup([openaiText("one"), openaiText("two"), openaiText("three")]);
  await t.ask("first", "agent", "t1"); await t.ask("second", "agent", "t2"); t.agent.back("t2");
  assert.deepEqual(t.agent.messages.map((m) => m.role), ["user", "assistant"]); assert.equal(forDisk(t.agent.messages)[0]!.role === "user" && (forDisk(t.agent.messages)[0] as any).turn, "t1");
  assert.throws(() => t.agent.back("t2"), /older version/); await t.ask("third", "agent", "t3");
  const sent = JSON.stringify(t.server.requests[2]!.body.messages); assert.ok(!sent.includes("second") && sent.includes("one")); t.server.close();
});
test("what may come next, long pasted text and the status line", async () => {
  const user = { kind: "user" as const, text: "x", attachments: [] }, tool = (name: string, title: string, status = "ok") => ({ kind: "tool" as const, id: title, name, title, status: status as "ok", summary: "", output: "" }), said = (text: string) => ({ kind: "text" as const, text });
  assert.equal(nextUp([user, tool("edit_file", "Edit index.html"), said("Done.")], [], []), "Open the page so I can see it");
  assert.equal(nextUp([user, tool("edit_file", "Edit a.ts"), said("Done.")], [], ["a.ts", "test/a.test.ts"]), "Run the tests");
  assert.equal(nextUp([user, said("It is broken. Do you want me to fix it?")], [], []), "Yes, do it");
  assert.equal(nextUp([user, said("Which colour?")], [], []), null); assert.equal(nextUp([user, { kind: "end", reason: "error" }], [], []), "Try again"); assert.equal(nextUp([user, said("Hello!")], [], []), null);
  assert.equal(cleanSuggestion('"Run the tests"\nbecause'), "Run the tests"); assert.equal(cleanSuggestion("NONE"), null);
  const long = Array.from({ length: 120 }, (_, i) => `line ${i}`).join("\n"), line = fold(long)!; assert.match(line, /^\[Pasted text #\d+ \+120 lines\]$/); assert.equal(unfold(`Look: ${line}!`), `Look: ${long}!`); assert.equal(fold("a\nb\nc"), null); assert.ok(!known("[Pasted text #99 +5 lines]")); assert.equal(unfold("[Pasted text #99 +5 lines]"), "[Pasted text #99 +5 lines]");
  assert.equal(await statusLine("cat; echo; pwd", { a: 1 }, "/tmp"), '{"a":1}\n/tmp'); assert.equal(await statusLine("echo no; exit 1", {}, "/tmp"), null); assert.equal(await statusLine("sleep 9", {}, "/tmp", 200), null); assert.equal(await statusLine("true", {}, "/tmp"), "");
});

const pageWith = (body: string) => `<!doctype html><html><style>b { color: red }</style><body>${body}</body></html>`;
test("big work goes part by part, is checked, and every finished part is told", async () => {
  const t = await setup([
    openaiText("GOAL: You want a site for the bakery\n1. Start page | a page with a menu\n2. Security | a login\n3. Themes | light and dark"),
    openaiCall("1", "write_file", { path: "index.html", content: pageWith('<button id="buy"></button><script src="app.js"></script>') }), openaiText("Part 1 is now complete. The page shows the menu with prices."),
    openaiCall("2", "write_file", { path: "app.js", content: 'document.getElementById("buy").onclick = () => {};' }), openaiText("The page shows the menu with prices."),
    openaiCall("3", "write_file", { path: "login.html", content: pageWith("<form></form>") }), openaiText("Visitors log in with a password."),
    openaiText("Themes are a good idea."), openaiCall("4", "write_file", { path: "theme.css", content: "a { color: red; }" }), openaiText("There is a light and a dark look."),
    openaiText("You have a site for the bakery now. Open index.html to see it."),
  ], { local: true, editMode: "auto" });
  await t.ask("build a big website for my bakery with a menu, a login and themes");
  const said = t.events.flatMap((e) => e.type === "text" ? [e.delta] : []).join("");
  assert.equal(t.end().reason, "done");
  for (const m of [/I'll do it in 3 parts:\n\n1\. Start page\n2\. Security\n3\. Themes\n\nI'm starting with the start page\./, /The start page is finished\. The page shows the menu with prices\. Now I'm starting on the security\./, /The security is finished\. Visitors log in with a password\. Now I'm starting on the themes\./, /The themes are finished\. There is a light and a dark look\./, /You have a site for the bakery now/]) assert.match(said, m);
  assert.doesNotMatch(said, /Part 1|good idea/); // single steps stay quiet
  const heard = t.server.requests.map((r) => String(r.body.messages.at(-1).content));
  assert.ok(heard.some((h) => /index\.html uses app\.js, but there is no such file/.test(h))); assert.ok(heard.some((h) => /Nothing has been changed for this part yet/.test(h)));
  assert.ok(t.disk("theme.css")); const plan = t.events.findLast((e) => e.type === "plan") as Extract<AgentEvent, { type: "plan" }>;
  assert.deepEqual(plan.steps.map((s) => s.status), ["completed", "completed", "completed"]);
  t.server.close();
});
test("a part that does not get done is said, and stays open in the list", async () => {
  const t = await setup([openaiText("GOAL: A site\n1. Start page | a page\n2. Security | a login"),
    openaiCall("1", "write_file", { path: "index.html", content: pageWith("Hello") }), openaiText("It greets the visitor."),
    openaiText("I like logins."), openaiText("Logins are useful."), openaiText("You have a start page. The login is missing.")], { local: true, editMode: "auto" });
  await t.ask("build a complete website for my bakery with a login");
  const said = t.events.flatMap((e) => e.type === "text" ? [e.delta] : []).join("");
  assert.match(said, /I could not finish the security: the model made no change for it\./); assert.doesNotMatch(said, /security is finished/);
  assert.deepEqual((t.events.findLast((e) => e.type === "plan") as Extract<AgentEvent, { type: "plan" }>).steps.map((s) => s.status), ["completed", "pending"]);
  assert.ok(t.events.some((e) => e.type === "notice" && /^Not finished: Security/.test(e.text)));
  t.server.close();
});

test("a picture is not written as text", async () => {
  const t = await setup([openaiCall("1", "write_file", { path: "bread.jpg", content: "https://example.com/bread" }), openaiText("I'll draw it instead.")], { editMode: "auto" });
  await t.ask("add a picture of bread"); assert.equal(t.disk("bread.jpg") ?? null, null); assert.match(JSON.stringify(t.server.requests.at(-1)!.body.messages), /write an \.svg file/);
  t.server.close();
});
