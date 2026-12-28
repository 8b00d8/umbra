import assert from "node:assert/strict";
import { test } from "node:test";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { ChatItem, UiAction } from "../src/shared/types";
import { applyEvent, toMarkdown } from "../src/shared/chat";
import { APP_TOOLS, runAppTool } from "../src/main/ai/app-tools";
import { ChangeStore } from "../src/main/ai/changes";
import { ChatStore, forDisk } from "../src/main/ai/chats";
import type { Message } from "../src/main/ai/provider";
import { validate } from "../src/main/ai/tools";
import { ClaudeCodeLink } from "../src/main/claude-code";
import { UiBridge } from "../src/main/ui-bridge";
import { Workspace } from "../src/main/workspace";
import { tempDir } from "./helpers";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
function app(files: Record<string, string> = {}) {
  const ws = new Workspace(tempDir(files)), ui: UiAction[] = [];
  const changes = new ChangeStore(ws, { protectedPatterns: () => [], isDirty: () => false, trash: async () => {}, onUpdate: () => {} });
  return { ws, changes, ui, run: (name: string, input: object) => runAppTool(name, input, { ws, changes, ui: async (a) => { ui.push(a); return "ok"; }, approveCommand: async () => false }) };
}

test("app tools check what they are asked to show", async () => {
  const t = app({ "index.html": "<p>", "a.txt": "x", "pic.png": "" });
  writeFileSync(path.join(t.ws.root, "pic.png"), PNG);
  await t.run("show_image", { path: "pic.png" }); await t.run("open_file", { path: "pic.png" }); await t.run("open_file", { path: "a.txt", line: 1 });
  await t.run("control_app", { action: "open_preview", target: "index.html" }); await t.run("control_app", { action: "open_preview", target: "http://localhost:3000/x" });
  assert.deepEqual(t.ui.map((a) => a.type === "control" ? a.target : a.type === "confirm" ? a.command : `${a.type} ${a.path}`), ["show-image pic.png", "show-image pic.png", "open-file a.txt", "index.html", "http://localhost:3000/x"]);
  await assert.rejects(t.run("show_image", { path: "a.txt" }), /not an image/);
  await assert.rejects(t.run("show_image", { path: "nope.png" }), /File not found/);
  await assert.rejects(t.run("show_image", { path: "../../etc/x.png" }), /outside/);
  for (const target of ["https://example.com", "http://localhost.evil.com", "http://localhost@evil.com/", "file:///etc/passwd", "javascript:alert(1)"]) await assert.rejects(t.run("control_app", { action: "open_preview", target }), /Only pages of this project/);
  assert.match(await t.run("control_app", { action: "open_preview", target: "a.txt" }), /^Opened index\.html, because a\.txt is not a web page itself/);
  await assert.rejects(t.run("control_app", { action: "close_tab" }), /needs a target/);
  assert.equal(t.ui.length, 6);
});
test("a proposed drawing can be shown before it is accepted, a proposed page cannot be previewed", async () => {
  const t = app();
  await t.changes.stage("art/sun.svg", "<svg/>"); await t.changes.stage("index.html", "<p>");
  await t.run("show_image", { path: "art/sun.svg" });
  await assert.rejects(t.run("control_app", { action: "open_preview", target: "index.html" }), /waiting for the user's review/);
  await assert.rejects(t.run("open_file", { path: "index.html" }), /not on disk yet/);
});
test("tool input outside the allowed values is refused", () => {
  const schema = APP_TOOLS.find((t) => t.name === "control_app")!.schema;
  assert.match(validate({ action: "explode" }, schema)!, /must be one of: look/); assert.equal(validate({ action: "look" }, schema), null);
});
test("window actions report the real result, and silence is not success", async () => {
  const sent: string[] = [], bridge = new UiBridge((r) => sent.push(r.id));
  const ok = bridge.request({ type: "control", action: "look" }); bridge.settle(sent[0]!, true, "seen"); assert.equal(await ok, "seen");
  const bad = bridge.request({ type: "control", action: "look" }); bridge.settle(sent[1]!, false, "no such tab"); await assert.rejects(bad, /no such tab/);
  await assert.rejects(bridge.request({ type: "control", action: "look" }, 10), /did not respond/);
  bridge.settle("unknown", true, "x");
});
test("chats are kept per AI, survive a restart and can be deleted", () => {
  const base = tempDir({}), store = new ChatStore(base, "/project");
  const a = store.create("anthropic", "  Hello\n there "), b = store.create("ollama", "x".repeat(200));
  a.items.push({ kind: "text", text: "hi" }); a.history.push({ role: "user", text: "hello" }, { role: "assistant", text: "hi", calls: [] });
  store.save(a); store.save(b);
  const again = new ChatStore(base, "/project");
  assert.equal(again.latest("anthropic")!.title, "Hello there"); assert.equal(again.latest("ollama")!.title.length, 60); assert.equal(again.latest("gemini"), undefined);
  assert.deepEqual([again.load(a.meta.id).items, again.load(a.meta.id).history], [a.items, a.history]);
  assert.equal(new ChatStore(base, "/other").list().length, 0);
  again.remove(a.meta.id); assert.throws(() => again.load(a.meta.id), /no longer exists/); assert.equal(new ChatStore(base, "/project").list().length, 1);
  const dir = path.join(base, readdirSync(base).find((f) => f !== "key")!); writeFileSync(path.join(dir, `${b.meta.id}.json`), "{broken"); assert.throws(() => again.load(b.meta.id), /could not be read/);
  writeFileSync(path.join(dir, "index.json"), "nonsense"); assert.equal(new ChatStore(base, "/project").list().length, 0);
});
test("saved chats leave out secrets and unfinished steps", () => {
  const history: Message[] = [
    { role: "user", text: "key=TOPSECRET", saved: "(hidden)" },
    { role: "assistant", text: "", calls: [{ id: "1", name: "read_file", input: {} }], native: { kind: "anthropic", content: [] } },
    { role: "tool", results: [{ id: "1", name: "read_file", content: "TOPSECRET", isError: false, saved: "(hidden)" }] },
    { role: "assistant", text: "", calls: [{ id: "2", name: "read_file", input: {} }] },
  ];
  assert.ok(!JSON.stringify(forDisk(history)).includes("TOPSECRET")); assert.equal((history[0] as { text: string }).text, "key=TOPSECRET");
  const store = new ChatStore(tempDir({}), "/p"), chat = store.create("x", "t"); chat.history = history; store.save(chat);
  assert.deepEqual(store.load(chat.meta.id).history.map((m) => m.role), ["user", "assistant", "tool"]);
});
test("a stopped step is shown as cancelled in the saved chat", () => {
  const items: ChatItem[] = [];
  applyEvent(items, { type: "text", delta: "a" }); applyEvent(items, { type: "text", delta: "b" }); applyEvent(items, { type: "image", path: "p.png" });
  applyEvent(items, { type: "tool-start", id: "1", name: "x", title: "X" }); applyEvent(items, { type: "end", reason: "cancelled" });
  assert.deepEqual(items.map((i) => i.kind === "tool" ? i.status : i.kind === "text" ? i.text : i.kind), ["ab", "image", "cancelled", "end"]);
});
test("Claude Code reaches the app only with its token, and never from a web page", async () => {
  const dir = tempDir({}), bin = tempDir({ claude: "#!/bin/sh\n" }), before = process.env.PATH;
  (await import("node:fs")).chmodSync(path.join(bin, "claude"), 0o755); process.env.PATH = bin;
  const link = new ClaudeCodeLink(dir, APP_TOOLS, async (name, input) => { if (name === "bad") throw new Error("nope"); return `${name} ${JSON.stringify(input)}`; });
  try {
    const { file, args } = await link.command(true);
    assert.equal(file, path.join(bin, "claude")); assert.ok(args.includes("--continue") && args.includes("mcp__umbra") && !args.some((a) => /dangerously|Bearer/.test(a)));
    const { url, headers } = JSON.parse(readFileSync(args[1]!, "utf8")).mcpServers.umbra;
    const post = (body: unknown, h: Record<string, string> = headers) => fetch(url, { method: "POST", headers: h, body: JSON.stringify(body) });
    const rpc = async (method: string, params?: unknown) => (await post({ jsonrpc: "2.0", id: 1, method, params })).json() as Promise<any>;
    assert.equal((await post({}, {})).status, 403); assert.equal((await post({}, { Authorization: "Bearer x" })).status, 403); assert.equal((await post({}, { ...headers, Origin: "https://evil.example" })).status, 403);
    assert.equal((await rpc("initialize", { protocolVersion: "2025-06-18" })).result.protocolVersion, "2025-06-18");
    assert.equal((await post({ jsonrpc: "2.0", method: "notifications/initialized" })).status, 202);
    assert.deepEqual((await rpc("tools/list")).result.tools.map((t: any) => t.name), ["open_file", "show_image", "control_app", "schedule"]);
    assert.equal((await rpc("tools/call", { name: "open_file", arguments: { path: "a" } })).result.content[0].text, 'open_file {"path":"a"}');
    assert.deepEqual((await rpc("tools/call", { name: "bad" })).result, { content: [{ type: "text", text: "nope" }], isError: true });
    assert.equal((await rpc("other")).error.code, -32601); assert.equal((await fetch(url, { method: "POST", headers, body: "{" })).status, 400);
  } finally { process.env.PATH = before; link.stop(); }
});

test("a chat can be renamed, and reads well when exported", () => {
  const dir = tempDir({}), store = new ChatStore(dir, "/project");
  assert.throws(() => store.rename("nope", "x"), /no longer exists/);
  const text = toMarkdown("Plan", "Claude", [{ kind: "user", text: "Fix it", attachments: [{ path: "a.ts" }] }, { kind: "thinking", text: "private" }, { kind: "tool", id: "1", name: "read_file", title: "Read a.ts", status: "ok", summary: "3 lines", output: "" }, { kind: "tool", id: "2", name: "run_command", title: "npm test", status: "error", summary: "Exit code 1", output: "" }, { kind: "text", text: "Done." }] as ChatItem[]);
  assert.equal(text, "# Plan\n\n## You\n\nAttached: `a.ts`\n\nFix it\n\n## Claude\n\n- Read a.ts\n- npm test (Exit code 1)\n\nDone.\n");
});
