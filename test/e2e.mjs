// Drives the built app the way a person would. Needs Playwright: `node test/e2e.mjs [scenario...]`
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, utimesSync, writeFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
const { _electron, chromium, devices } = require("playwright");
const root = path.join(import.meta.dirname, "..");
const shots = process.env.SHOTS;
const temp = (n) => realpathSync(mkdtempSync(path.join(os.tmpdir(), `umbra-${n}-`)));

function project(files) {
  const dir = temp("project");
  for (const [f, text] of Object.entries(files)) { mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); writeFileSync(path.join(dir, f), text); }
  const git = (...a) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", ...a], { cwd: dir });
  git("init", "-q", "-b", "main"); git("config", "user.name", "T"); git("config", "user.email", "t@example.com"); git("add", "-A"); git("commit", "-qm", "Initial commit");
  return dir;
}
async function launch(name, dir, settings = {}, onStart, env = {}, files = {}, args = []) {
  const data = temp("data");
  for (const [f, text] of Object.entries(files)) { mkdirSync(path.dirname(path.join(data, f)), { recursive: true }); writeFileSync(path.join(data, f), text, { mode: 0o755 }); }
  writeFileSync(path.join(data, "settings.json"), JSON.stringify({ layout: "code", smartCommands: true, trust: false, news: "", look: 1, simple: false, ...settings }));
  const app = await _electron.launch({
    executablePath: process.env.UMBRA_BIN ?? require("electron"), args: [...(process.env.UMBRA_BIN ? [] : [root]), ...(dir ? [dir] : []), ...(process.platform === "linux" ? ["--no-sandbox"] : []), ...args],
    env: { ...process.env, UMBRA_USER_DATA: data, SHELL: "/bin/bash", ...env },
  });
  const page = await app.firstWindow();
  const problems = [];
  page.on("pageerror", (e) => problems.push(`page error: ${e.stack ?? e.message}`));
  page.on("console", (m) => { if (m.type() === "error") problems.push(`console: ${m.text()}`); });
  page.setDefaultTimeout(12000);
  await page.setViewportSize({ width: 1440, height: 900 }).catch(() => {});
  const menu = (id) => app.evaluate(({ Menu }, i) => Menu.getApplicationMenu().getMenuItemById(i).click(), id);
  const shot = async (n) => { if (shots) await page.screenshot({ path: path.join(shots, `${n}.png`) }); };
  const until = async (what, fn) => { for (let i = 0; i < 100; i++) { if (await fn()) return; await page.waitForTimeout(100); } await shot(`FAIL-${name}`); throw new Error(`Timed out: ${what}`); };
  return onStart({ app, page, menu, shot, until, problems, data });
}
const type = async (page, text) => { await page.locator(".monaco-editor textarea, .monaco-editor .native-edit-context").first().focus(); await page.keyboard.type(text); };

const FILES = {
  "src/math.ts": "export function add(a: number, b: number): number {\n  return a + b;\n}\n",
  "src/app.ts": 'import { add } from "./math";\n\nconst total: string = add(1, 2);\nconsole.log(total);\n',
  "hello.py": 'import sys\n\ndef greet(name):\n    return f"Hello {name}"\n\nprint(greet("py-" + str(6 * 7)))\nprint("to-stderr", file=sys.stderr)\n',
  "index.html": '<!doctype html><html><head><link rel="stylesheet" href="style.css"></head><body><h1>Preview one</h1><script>undefinedFn()</script></body></html>',
  "style.css": "h1 { color: rgb(255, 0, 0); }\n",
  "package.json": '{ "name": "demo" }\n', ".env": "KEY=TOPSECRET\n", "README.md": "# Demo\n",
};

const scenarios = {
  async editor(started) {
    const dir = project(FILES), x = await launch("editor", dir, {}, started), { page, menu, until, shot } = x;
    const read = (f) => readFileSync(path.join(dir, f), "utf8"), row = (n) => page.locator(".tree-row", { has: page.getByText(n, { exact: true }) });
    // open, highlight, cross-file types
    await row("src").click(); await row("app.ts").click();
    await page.locator(".view-line .mtk1, .view-line span[class*=mtk]").first().waitFor();
    await until("syntax colours", () => page.locator(".view-line span[class*=mtk]").evaluateAll((els) => new Set(els.map((e) => getComputedStyle(e).color)).size > 3)); // the first paint is plain
    await page.getByRole("button", { name: /^1 error/ }).waitFor(); // number is not assignable to string, found through ./math
    await shot("editor");
    // edit, dirty, auto-indent, save
    await page.keyboard.press("Control+End"); await type(page, "function go() {\nreturn 1;");
    await page.locator(".tab.dirty").waitFor();
    await menu("file.save"); await until("saved", () => read("src/app.ts").includes("function go() {\n  return 1;\n}"));
    await until("clean", async () => !(await page.locator(".tab.dirty").count()));
    // completion from another file
    await page.keyboard.press("Control+End"); await type(page, "\nad"); await page.keyboard.press("Control+Space");
    await page.locator(".suggest-widget.visible .monaco-list-row", { hasText: "add" }).first().waitFor(); await page.keyboard.press("Escape");
    // external change conflicts with unsaved edits
    writeFileSync(path.join(dir, "src/app.ts"), "// external\n"); await page.waitForTimeout(600); await menu("file.save");
    await page.getByText("src/app.ts changed on disk").waitFor(); assert.equal(read("src/app.ts"), "// external\n");
    await page.getByRole("button", { name: "Discard Mine and Reload" }).click(); await page.locator(".view-line", { hasText: "// external" }).waitFor();
    // external change to a clean file shows up by itself
    writeFileSync(path.join(dir, "src/app.ts"), "// second\n"); await page.locator(".view-line", { hasText: "// second" }).waitFor();
    // find widget
    await menu("editor.replace"); await page.locator(".find-widget.visible .replace-part").waitFor(); await page.keyboard.press("Escape");
    // explorer: new file, rename keeps tab, drag into folder, delete dialog
    await page.getByRole("button", { name: "Collapse all" }).click();
    await row("README.md").click({ button: "right" }); await page.getByRole("menuitem", { name: "New File…" }).click();
    await page.locator("input.rename").fill("notes.txt"); await page.keyboard.press("Enter"); await until("created", () => existsSync(path.join(dir, "notes.txt")));
    await page.locator(".tab.active", { hasText: "notes.txt" }).waitFor(); await type(page, "draft");
    await row("notes.txt").click({ button: "right" }); await page.getByRole("menuitem", { name: "Rename…" }).click();
    await page.locator("input.rename").fill("todo.txt"); await page.keyboard.press("Enter");
    await until("renamed", () => existsSync(path.join(dir, "todo.txt")) && !existsSync(path.join(dir, "notes.txt")));
    await page.locator(".tab.active.dirty", { hasText: "todo.txt" }).waitFor(); await page.locator(".view-line", { hasText: "draft" }).waitFor();
    await menu("file.save");
    await row("todo.txt").dragTo(row("src")); await until("moved", () => existsSync(path.join(dir, "src/todo.txt"))); assert.equal(read("src/todo.txt"), "draft");
    await page.getByRole("button", { name: "New folder" }).click(); await page.locator("input.rename").waitFor(); await page.locator("input.rename").fill("assets"); await page.keyboard.press("Enter");
    await until("folder", () => existsSync(path.join(dir, "assets")) || existsSync(path.join(dir, "src/assets")));
    // delete asks first and goes through the system trash
    await x.app.evaluate(({ shell }) => { shell.trashItem = async (p) => { globalThis.trashed = p; process.getBuiltinModule("fs").rmSync(p, { recursive: true }); }; });
    await row("README.md").click({ button: "right" }); await page.getByRole("menuitem", { name: "Move to Trash" }).click(); assert.ok(existsSync(path.join(dir, "README.md")));
    await page.locator(".dialog").getByRole("button", { name: "Move to Trash" }).click(); await until("trashed", async () => await x.app.evaluate(() => globalThis.trashed) === path.join(dir, "README.md")); await until("row gone", async () => await row("README.md").count() === 0);
    // go to file
    await menu("palette.files"); await page.getByPlaceholder("Go to file").fill("math"); await page.locator(".palette-item.active", { hasText: "math.ts" }).waitFor(); await shot("palette"); await page.keyboard.press("Enter");
    await page.locator(".tab.active", { hasText: "math.ts" }).waitFor();
    // project search and replace
    await menu("view.search"); await page.getByLabel("Search", { exact: true }).last().fill("return a"); await page.getByText("1 result in 1 file").waitFor();
    await page.locator(".sidebar").getByLabel("Replace", { exact: true }).fill("return  a"); await page.getByRole("button", { name: "Replace all" }).click(); await page.locator(".dialog").getByRole("button", { name: "Replace" }).click();
    await until("replaced", () => read("src/math.ts").includes("return  a + b"));
    // git: diff, stage, commit, branch
    await menu("view.git"); await page.locator(".git-name", { hasText: "math.ts" }).click(); await page.locator(".monaco-diff-editor .line-insert").first().waitFor(); await shot("git");
    await page.getByRole("button", { name: "Stage src/math.ts" }).click(); await page.getByRole("button", { name: "Commit 1 staged" }).waitFor();
    await page.getByLabel("Commit message").fill("Change math"); await page.getByRole("button", { name: "Commit 1 staged" }).click();
    await until("committed", () => execFileSync("git", ["log", "-1", "--format=%s", "--name-only"], { cwd: dir }).toString() === "Change math\n\nsrc/math.ts\n");
    await page.locator(".statusbar").getByRole("button", { name: "main" }).click(); await page.getByPlaceholder(/Switch branch/).fill("feature/one"); await page.getByText('Create branch "feature/one"').waitFor(); await page.keyboard.press("Enter");
    await page.locator(".statusbar", { hasText: "feature/one" }).waitFor();
    // the UI cannot reach outside the project, and the preload exposes nothing else
    const escape = await page.evaluate(() => window.umbra.invoke("fs:read", ["../../etc/passwd"])); assert.equal(escape.ok, false);
    assert.equal(await page.evaluate(() => typeof window.require + typeof window.process), "undefinedundefined");
    return x;
  },

  async runtime(started) {
    const dir = project(FILES), x = await launch("runtime", dir, {}, started), { page, menu, until, shot } = x;
    const screen = () => page.locator(".term .xterm-rows").innerText(), row = (n) => page.locator(".tree-row", { has: page.getByText(n, { exact: true }) });
    await row("hello.py").click(); await menu("run.file");
    await until("python output", async () => { const t = await screen().catch(() => ""); return t.includes("Hello py-42") && t.includes("to-stderr"); });
    await page.locator(".term textarea").focus();
    await page.keyboard.type("node -e 'console.log(6*7+\"-node\")'; ls nope; tty\n");
    await until("real tty", async () => { const t = await screen(); return t.includes("42-node") && /No such file/.test(t) && t.includes("/dev/pts/"); });
    await page.keyboard.type("sleep 60\n"); await page.waitForTimeout(400); await page.keyboard.press("Control+c"); await page.keyboard.type("echo inter$((1+1))\n"); await until("ctrl-c", async () => (await screen()).includes("inter2"));
    await page.getByRole("button", { name: "New terminal" }).click(); await until("second terminal", async () => await page.locator(".term-tab").count() === 2);
    // preview, live reload, css, error reporting
    await row("index.html").click(); await page.locator(".tab.active", { hasText: "index.html" }).waitFor(); await menu("run.file");
    const frame = page.frameLocator(".frame-host iframe"); await frame.getByText("Preview one").waitFor();
    await page.getByText("1 error").first().waitFor();
    writeFileSync(path.join(dir, "index.html"), readFileSync(path.join(dir, "index.html"), "utf8").replace("Preview one", "Preview two")); await frame.getByText("Preview two").waitFor();
    writeFileSync(path.join(dir, "style.css"), "h1 { color: rgb(0, 128, 0); }"); await until("css", async () => await frame.locator("h1").evaluate((e) => getComputedStyle(e).color) === "rgb(0, 128, 0)");
    await page.waitForTimeout(300); assert.equal(await page.getByText("1 error").count(), 1); await shot("runtime"); // reloads start a fresh console
    // previewed pages must not reach the app
    const inner = page.frames().find((f) => f.url().startsWith("http://127.0.0.1")); assert.equal(await inner.evaluate(() => typeof window.umbra), "undefined");
    // another dev server
    const server = http.createServer((_q, r) => r.setHeader("content-type", "text/html").end("<h1>dev server</h1>")).listen(0, "127.0.0.1"); await new Promise((r) => server.once("listening", r));
    await page.getByLabel("Address").fill(`localhost:${server.address().port}`); await page.keyboard.press("Enter"); await frame.getByText("dev server").waitFor(); server.closeAllConnections(); server.close();
    x.problems = x.problems.filter((p) => !/undefinedFn/.test(p));
    return x;
  },

  async assistant(started) {
    const dir = project(FILES), read = (f) => readFileSync(path.join(dir, f), "utf8"), bodies = [];
    const ev = (...list) => (res) => { res.writeHead(200, { "content-type": "text/event-stream" }); for (const e of list) res.write(`data: ${JSON.stringify(e)}\n\n`); res.end("data: [DONE]\n\n"); };
    const calls = (...c) => ev(...c.map(([name, args], index) => ({ choices: [{ delta: { tool_calls: [{ index, id: `c${bodies.length}_${index}`, function: { name, arguments: JSON.stringify(args) } }] } }] })), { choices: [{ delta: {}, finish_reason: "tool_calls" }] });
    const say = (t) => ev({ choices: [{ delta: { content: t } }] }, { choices: [{ delta: {}, finish_reason: "stop" }] }, { choices: [], usage: { prompt_tokens: 1200, completion_tokens: 80 } });
    const plan = (a, b, c) => ["update_plan", { steps: [{ title: "Read the code", status: a }, { title: "Rename add to sum", status: b }, { title: "Run a check", status: c }] }];
    const script = [
      calls(plan("in_progress", "pending", "pending"), ["read_file", { path: "src/math.ts" }], ["search", { query: "add" }]),
      calls(plan("completed", "in_progress", "pending"), ["edit_file", { path: "src/math.ts", old_text: "function add", new_text: "function sum" }], ["edit_file", { path: "src/app.ts", old_text: "add", new_text: "sum", replace_all: true }], ["write_file", { path: "src/new.ts", content: "export const n = 1;\n" }]),
      calls(["run_command", { command: "grep -c sum src/app.ts", reason: "Check that the rename reached app.ts" }]),
      say("Renamed `add` to `sum` in `src/math.ts:1` and `src/app.ts`.\n\n1. **Two files** changed\n2. One added\n\n```ts\nsum(1, 2);\n```\n<img src=x onerror=alert(1)>"), say("The check is done."),
      calls(["read_file", { path: ".env" }]), say("I could not read it."),
      (res) => res.writeHead(400).end('{"error":{"message":"model exploded"}}'),
    ];
    let loaded = "";
    const ai = http.createServer((q, r) => { let b = ""; q.on("data", (d) => { b += d; }).on("end", () => { if (q.method === "GET") { const v = { "/v1/models": '{"data":[{"id":"mock-1"},{"id":"mock-2"}]}', "/api/v0/models": JSON.stringify({ data: ["mock-1", "mock-2"].map((id) => ({ id, type: "llm", state: id === loaded ? "loaded" : "not-loaded" })) }) }[q.url]; return r.writeHead(v ? 200 : 404).end(v); } bodies.push({ auth: q.headers.authorization, ...JSON.parse(b) }); (script.shift() ?? ((s) => s.writeHead(500).end()))(r); }); }).listen(0, "127.0.0.1");
    await new Promise((r) => ai.once("listening", r));
    const provider = { id: "mock", name: "Mock", kind: "openai", baseUrl: `http://127.0.0.1:${ai.address().port}/v1`, model: "", effort: "medium" };
    const x = await launch("assistant", dir, { editMode: "review", smartCommands: false, providers: [provider], activeProvider: "mock" }, started), { page, menu, until, shot, data } = x;
    const ask = async (t) => { await page.getByLabel("Message", { exact: true }).fill(t); await page.keyboard.press("Enter"); };
    // no model yet: an honest failure
    await ask("hi"); await page.getByText("Choose a Mock model in Settings first.").waitFor();
    loaded = "mock-1"; await page.locator(".end").getByRole("button", { name: "Open Settings" }).last().click();
    await page.getByPlaceholder("Paste your key").fill("sk-test-key"); await page.getByRole("button", { name: "Save key" }).click(); await page.getByText(/Key (saved, encrypted|kept until you quit)/).first().waitFor();
    for (const f of ["settings.json", "keys.json"]) if (existsSync(path.join(data, f))) assert.ok(!readFileSync(path.join(data, f), "utf8").includes("sk-test-key"));
    // the loaded model was found and chosen without being asked for
    await page.locator(".model-list .active", { hasText: "mock-1" }).getByText("Loaded").waitFor(); await shot("settings"); await page.keyboard.press("Escape"); await page.locator(".status-bar .model", { hasText: "mock-1" }).waitFor();
    loaded = "mock-2"; await page.locator(".status-bar .model").click(); await page.locator(".picker button", { hasText: /mock-2.*loaded/ }).click(); await page.locator(".status-bar .model", { hasText: "mock-2" }).waitFor();
    await menu("ai.new");
    // coordinated edit across files, reviewed before anything is written
    await page.locator(".tree-row", { hasText: "src" }).click(); await page.locator(".tree-row", { hasText: "app.ts" }).click(); await page.locator(".view-line", { hasText: "total" }).first().waitFor();
    await page.keyboard.press("Control+Home"); await page.keyboard.press("Shift+End"); await menu("ai.selection"); await page.locator(".composer .chip", { hasText: "app.ts:1" }).waitFor();
    await ask("Rename add to sum everywhere");
    await page.getByText("Do you want to run this?").waitFor(); await page.getByText("3 edits wait for you").waitFor(); await page.locator(".todo .completed").waitFor();
    await page.getByText(/3 edits are not on disk yet/).waitFor(); assert.ok(read("src/app.ts").includes("add(1, 2)")); assert.ok(!existsSync(path.join(dir, "src/new.ts")));
    assert.equal(bodies[0].auth, "Bearer sk-test-key"); const sent = bodies[0].messages[1].content; for (const part of ["<project>", '<selection path="src/app.ts" lines="1-1">', "Open file: src/app.ts"]) assert.ok(sent.includes(part), part);
    await page.locator(".change-name", { hasText: "src/app.ts" }).click(); await page.locator(".monaco-diff-editor .line-insert").first().waitFor(); await page.waitForTimeout(400); await shot("review");
    await page.getByRole("button", { name: "Reject src/new.ts" }).click(); await page.getByText("2 edits wait for you").waitFor();
    await page.getByRole("button", { name: /and accept the edits first/ }).click(); await page.locator(".waiting").waitFor({ state: "detached" });
    assert.ok(read("src/app.ts").includes("sum(1, 2)") && read("src/math.ts").includes("function sum") && !existsSync(path.join(dir, "src/new.ts")));
    await page.locator(".tool .result pre").first().waitFor(); await page.locator(".codeblock").waitFor(); assert.equal(await page.locator(".md img").count(), 0);
    assert.match(bodies[3].messages.at(-1).content, /Exit code 0\n2/); await page.getByText("The check is done.").waitFor();
    // the open editor follows the file, and undo restores it
    await page.locator(".code-link, code.file-link", { hasText: "src/math.ts:1" }).click(); await page.locator(".view-line", { hasText: "function sum" }).waitFor(); await shot("chat");
    await page.getByLabel("Message", { exact: true }).fill("/edits"); await page.keyboard.press("Enter"); await page.locator(".picker button", { hasText: "src/math.ts" }).click(); await page.getByRole("button", { name: "Undo", exact: true }).click(); await until("undo", () => read("src/math.ts").includes("function add"));
    // secrets need permission; declining is respected
    await ask("what is my key?"); await page.getByText("Do you want to let Mock read this?").waitFor(); await page.getByRole("button", { name: /^(\d\.)?\s*No\b/ }).click(); await page.getByText("I could not read it.").waitFor(); assert.ok(!JSON.stringify(bodies).includes("TOPSECRET"));
    await ask("again"); await page.getByText("model exploded").waitFor(); await page.getByRole("button", { name: "Try again" }).waitFor();
    script.push(calls(["open_file", { path: "src/app.ts" }]), say("Opened it.")); await ask("go to app"); await page.locator(".tab.active", { hasText: "app.ts" }).waitFor(); await page.getByText("Opened it.").waitFor();
    // AI commit message and grey inline suggestion
    const reply = (t) => (s) => s.end(JSON.stringify({ choices: [{ message: { content: t } }] }));
    script.push(reply("Rename add to sum")); await menu("view.git"); await page.getByRole("button", { name: "Write message with AI" }).click(); await until("commit message", async () => await page.getByLabel("Commit message").inputValue() === "Rename add to sum");
    await page.evaluate(() => window.umbra.invoke("settings:set", [{ inlineCompletions: true }])); await menu("editor.zoomIn"); // zoom makes the UI re-read settings
    script.push(reply("completedByAi();"), reply("")); await page.locator(".tab", { hasText: "math.ts" }).first().click(); await page.keyboard.press("Control+End"); await type(page, "\nzz");
    await page.locator(".ghost-text, .ghost-text-decoration", { hasText: "completedByAi" }).first().waitFor(); await page.keyboard.press("Tab"); await page.locator(".view-line", { hasText: "zzcompletedByAi();" }).waitFor(); await menu("file.save");
    ai.closeAllConnections(); ai.close();
    return x;
  },

  // The AI-first layout: every AI has its own space, and can operate the window.
  async ai(started) {
    const dir = project({ ...FILES, "logo.svg": '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><circle cx="40" cy="40" r="36" fill="orange"/></svg>' }), bodies = [];
    const ev = (...list) => (res) => { res.writeHead(200, { "content-type": "text/event-stream" }); for (const e of list) res.write(`data: ${JSON.stringify(e)}\n\n`); res.end("data: [DONE]\n\n"); };
    const call = (name, args) => ev({ choices: [{ delta: { tool_calls: [{ index: 0, id: `c${bodies.length}`, function: { name, arguments: JSON.stringify(args) } }] } }] }, { choices: [{ delta: {}, finish_reason: "tool_calls" }] });
    const say = (t) => ev({ choices: [{ delta: { content: t } }] }, { choices: [{ delta: {}, finish_reason: "stop" }] });
    const script = [];
    const ai = http.createServer((q, r) => { let b = ""; q.on("data", (d) => { b += d; }).on("end", () => { if (q.method === "GET") return r.writeHead(q.url === "/v1/models" ? 200 : 404).end('{"data":[{"id":"mock-1"}]}'); bodies.push(JSON.parse(b)); (script.shift() ?? ((s) => s.writeHead(500).end()))(r); }); }).listen(0, "127.0.0.1");
    await new Promise((r) => ai.once("listening", r));
    const provider = (id, name) => ({ id, name, kind: "openai", baseUrl: `http://127.0.0.1:${ai.address().port}/v1`, model: "mock-1", effort: "medium" });
    // a stand-in for the user's Claude Code: it uses the app's tools the way the real one does
    const bin = temp("bin");
    writeFileSync(path.join(bin, "claude"), `#!${process.execPath}
const fs = require("fs"), a = process.argv.slice(2), { url, headers } = JSON.parse(fs.readFileSync(a[a.indexOf("--mcp-config") + 1], "utf8")).mcpServers.umbra;
const use = async (name, args) => (await (await fetch(url, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) })).json()).result.content[0].text;
(async () => { console.log("fake claude in " + process.cwd()); console.log(await use("open_file", { path: "README.md" })); console.log(await use("control_app", { action: "look" })); process.stdin.on("data", () => process.exit(0)); })();
`, { mode: 0o755 });
    const x = await launch("ai", dir, { layout: "ai", editMode: "review", providers: [provider("one", "First AI"), provider("two", "Second AI")], activeProvider: "one" }, started, { PATH: `${bin}:${process.env.PATH}` }), { page, menu, until, shot } = x;
    const ask = async (t) => { await page.getByLabel("Message", { exact: true }).fill(t); await page.keyboard.press("Enter"); };
    const roster = (n) => page.locator(".ai-row", { hasText: n }), last = () => bodies.at(-1).messages.at(-1).content;
    // the chat is the app: nothing else is open until there is something to show
    await page.locator(".chat-empty h1", { hasText: "First AI" }).waitFor(); assert.equal(await page.locator(".center").isVisible(), false); await page.locator(".side-nav").waitFor(); await page.waitForTimeout(400); await shot("ai-home");
    await page.getByRole("button", { name: "Hide menu" }).click(); assert.equal(await page.locator(".sidebar").count(), 0); await page.getByRole("button", { name: "Show menu" }).click();
    // the AI opens a picture, a page and closes a tab; each result is what really happened
    script.push(call("show_image", { path: "logo.svg", caption: "The logo" }), call("control_app", { action: "open_preview", target: "index.html" }), say("Here is the logo, and the page beside it.")); await ask("Show me the logo and the page");
    await page.getByText("and the page beside it").waitFor(); await page.locator(".shot img").waitFor(); await page.locator(".tab.active", { hasText: "Web page" }).waitFor();
    assert.ok(await page.locator(".shot img").evaluate((i) => i.decode().then(() => i.naturalWidth === 80))); await page.frameLocator(".frame-host iframe").getByText("Preview one").waitFor(); await shot("ai-stage");
    await page.locator(".tab", { hasText: "logo.svg" }).click(); await page.locator(".checker img").waitFor(); assert.equal(await page.locator(".frame-host").isVisible(), false); await page.locator(".tab", { hasText: "Web page" }).click(); await page.locator(".frame-host").waitFor();
    script.push(call("control_app", { action: "look" }), call("control_app", { action: "close_tab", target: "nothing.txt" }), call("control_app", { action: "close_tab", target: "logo" }), call("open_file", { path: "README.md" }), call("control_app", { action: "close_all_tabs" }), call("control_app", { action: "hide", target: "preview" }), say("All tidy.")); await ask("Tidy up"); await page.getByText("All tidy.").waitFor();
    const results = bodies.at(-1).messages.filter((m) => m.role === "tool").map((m) => m.content).slice(-6);
    assert.match(results[0], /Open tabs: logo\.svg \(picture\)[^]*Web preview: showing index\.html/); assert.match(results[1], /No tab is open for "nothing\.txt"/); assert.match(results[2], /Closed logo\.svg/); assert.match(results[4], /Closed 1 tab/); assert.match(results[5], /hidden now/);
    assert.equal(await page.locator(".center").isVisible(), false);
    script.push(call("remember", { note: "Likes orange" }), say("Noted.")); await ask("Remember I like orange"); await page.getByText("Noted.").waitFor();
    script.push(call("control_app", { action: "show", target: "terminal" }), say("There.")); await ask("terminal please"); await page.getByText("There.", { exact: true }).waitFor(); await page.locator(".term .xterm-rows").waitFor();
    await menu("view.terminal"); await until("terminal hidden", async () => !(await page.locator(".center").isVisible()));
    // the other AI has a separate space
    await roster("Second AI").click(); await page.locator(".chat-empty h1", { hasText: "Second AI" }).waitFor(); assert.equal(await page.locator(".chat-list .saved").count(), 0);
    script.push(say("I am the second.")); await ask("Who are you?"); await page.getByText("I am the second.").waitFor(); assert.ok(!JSON.stringify(bodies.at(-1)).includes("orange"));
    // coming back finds the chat, and it continues with its history
    await roster("First AI").click(); await page.getByText("All tidy.").waitFor(); await page.locator(".chat-list .saved", { hasText: "Show me the logo" }).waitFor();
    script.push(say("Still here.")); await ask("Are you there?"); await page.getByText("Still here.").waitFor(); assert.ok(bodies.at(-1).messages.some((m) => m.content?.includes?.("Show me the logo")));
    // a new chat starts with what it was asked to remember
    await page.getByRole("button", { name: "New chat", exact: true }).click(); await page.getByText("1 note about you").waitFor();
    script.push(say("Orange!")); await ask("My colour?"); await page.getByText("Orange!").waitFor(); assert.match(last(), /Likes orange/); await until("two chats", async () => await page.locator(".chat-list .saved").count() === 2); await shot("ai-chats");
    const options = async (chat, item) => { await page.locator(".chat-list .saved", { hasText: chat }).hover(); await page.getByRole("button", { name: `Options for ${chat}` }).click(); await page.getByRole("menuitem", { name: item }).click(); };
    await options("My colour?", "Rename…"); await page.locator(".dialog input").fill("Colours"); await page.locator(".dialog").getByRole("button", { name: "Rename" }).click(); await page.locator(".titlebar .title", { hasText: "Colours" }).waitFor();
    const out = path.join(temp("export"), "chat.md"); await x.app.evaluate(({ dialog }, p) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: p }); }, out);
    await options("Colours", "Export…"); await page.getByText("Chat exported").waitFor(); assert.equal(readFileSync(out, "utf8"), "# Colours\n\n## You\n\nMy colour?\n\n## First AI\n\nOrange!\n");
    await options("Colours", "Delete…"); await page.locator(".dialog").getByRole("button", { name: "Delete" }).click(); await until("deleted", async () => await page.locator(".chat-list .saved").count() === 1);
    // reviewing edits and a command, in a small window
    await page.setViewportSize({ width: 1080, height: 720 });
    script.push(call("update_plan", { steps: [{ title: "Change the page", status: "in_progress" }, { title: "Check it", status: "pending" }] }), call("edit_file", { path: "index.html", old_text: "Preview one", new_text: "Hello there" }), call("run_command", { command: "cat index.html > /dev/null", reason: "See if it can be read" }), say("Changed the heading."), say("It can be read too."));
    await ask("Change the heading"); await page.getByText("Do you want to run this?").waitFor(); await page.locator(".change-name", { hasText: "index.html" }).click(); await page.locator(".monaco-diff-editor .line-insert").first().waitFor(); await page.waitForTimeout(400); await shot("ai-review");
    for (const el of [page.getByRole("button", { name: /and accept the edits first/ }).or(page.getByRole("button", { name: /and accept the edit first/ })), page.getByRole("button", { name: /^(\d\.)?\s*No\b/ })]) { const b = await el.boundingBox(); assert.ok(b && b.x >= 0 && b.y >= 0 && b.x + b.width <= 1080 && b.y + b.height <= 720, "reachable in a small window"); }
    assert.ok((await page.locator(".chat").boundingBox()).width >= 360, "the chat keeps its width");
    await page.getByRole("button", { name: /and accept the edit first/ }).click(); await page.getByText("Changed the heading.").waitFor(); assert.ok(readFileSync(path.join(dir, "index.html"), "utf8").includes("Hello there")); await page.locator(".tool", { hasText: "Edit(index.html)" }).waitFor();
    await menu("tab.close"); await page.locator(".ai-row.more").click(); await page.locator(".ai-row", { has: page.getByText("Claude", { exact: true }) }).click(); await page.getByRole("button", { name: "Use Claude Code" }).waitFor(); await page.waitForTimeout(300); await shot("ai-setup");
    await page.getByRole("button", { name: "Use Claude Code" }).click(); await page.getByRole("button", { name: "Start Claude Code" }).waitFor(); await page.waitForTimeout(300); await shot("claude-start"); await roster("First AI").click(); await page.setViewportSize({ width: 1440, height: 900 });
    // switching layouts keeps what is open
    await page.locator(".ai-row.active").waitFor(); await menu("view.layout"); await page.locator(".body.code .editor").waitFor(); await menu("view.layout"); await page.locator(".body.ai").waitFor();
    // Claude Code runs in its own screen and operates the same window
    await roster("Claude Code").click(); await page.getByRole("button", { name: "Start Claude Code" }).click(); await page.locator(".tab.active", { hasText: "README.md" }).waitFor();
    const term = () => page.locator(".claude-code .xterm-rows").innerText(); await until("claude output", async () => { const t = await term(); return t.includes("fake claude in") && t.includes("Opened README.md") && t.includes("Open tabs: README.md"); }); await shot("claude-code");
    // leaving its screen does not stop it; when it ends, the start screen returns
    await roster("First AI").click(); await page.locator(".composer").waitFor(); await roster("Claude Code").click(); await until("still running", async () => (await term()).includes("Opened README.md"));
    await page.locator(".claude-code .term textarea, .claude-code textarea").first().focus(); await page.keyboard.press("Enter"); await page.getByRole("button", { name: "Continue last session" }).waitFor();
    // everything is still there after a restart of the window
    await page.reload(); await page.locator(".claude-code h1").waitFor(); await roster("First AI").click(); await page.locator(".chat-empty, .user").first().waitFor(); await page.locator(".chat-list .saved", { hasText: "Show me the logo" }).click(); await page.getByText("Still here.").waitFor(); await page.locator(".shot img").waitFor();
    await menu("settings.open"); await page.getByRole("tab", { name: "AI providers" }).click(); await page.getByLabel(/What First AI remembers/).waitFor(); await page.waitForTimeout(300); await shot("ai-settings");
    await page.getByRole("tab", { name: "Permissions" }).click(); await page.getByText("Protected files", { exact: true }).waitFor(); await shot("ai-permissions"); await page.getByRole("tab", { name: "About" }).click(); await page.getByText(/^Version \d/).waitFor();
    x.problems = x.problems.filter((p) => !/undefinedFn/.test(p));
    ai.closeAllConnections(); ai.close();
    return x;
  },

  async together(started) {
    const dir = project(FILES), bodies = [];
    const chunk = (r, o) => r.write(`data: ${JSON.stringify(o)}\n\n`);
    const ai = http.createServer((q, r) => { let b = ""; q.on("data", (d) => { b += d; }).on("end", async () => {
      if (q.method === "GET") return r.writeHead(200).end('{"data":[{"id":"mock"}]}');
      const j = JSON.parse(b), all = JSON.stringify(j.messages), last = j.messages.at(-1); bodies.push(j); r.writeHead(200, { "content-type": "text/event-stream" });
      const say = async (t) => { for (const w of t.split(/(?<= )/)) { chunk(r, { choices: [{ delta: { content: w } }] }); await new Promise((k) => setTimeout(k, 4)); } chunk(r, { choices: [{ delta: {}, finish_reason: "stop" }] }); };
      const use = (name, args) => chunk(r, { choices: [{ delta: { tool_calls: [{ index: 0, id: `c${bodies.length}`, function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: "tool_calls" }] });
      if (all.includes("Wait forever")) return;
      if (all.includes("Several AIs answered")) await say("**Start with the type error in `src/app.ts:3`.** `add` returns a number, but `total` is declared as a string, so the check fails.\n\n1. Change `string` to `number`.\n2. Add a script so the check runs every time.\n\n### Where they differed\n\nQwen would write tests first. Claude Code would fix the error first, which is more convincing: a test cannot pass while the code does not compile.");
      else if (all.includes("ask Claude Code") && last.role !== "tool") use("ask_ai", { ai: "Claude Code", question: "Is the type error real?" });
      else if (all.includes("ask Claude Code")) await say("Claude Code confirmed it.");
      else if (all.includes("ask Llama") && last.role !== "tool") use("ask_ai", { ai: "Llama", question: "Is add correct?" });
      else if (all.includes("ask Llama")) await say("Llama agrees with me.");
      else if (all.includes("Another AI in the app asks you")) await say("Yes, it adds.");
      else if (j.model === "qwen" && last.role !== "tool") use("read_file", { path: "src/app.ts" });
      else await say(j.model === "qwen" ? "The project is a small **TypeScript** app: `src/app.ts` adds two numbers with `src/math.ts`.\n\nI would write tests first:\n\n- one for `add`\n- one for the page" : "It adds two numbers and shows a page.\n\nNext, fill in `README.md`. It only has a title, so nobody knows how to start the app.");
      r.end("data: [DONE]\n\n"); }); }).listen(0, "127.0.0.1");
    await new Promise((r) => ai.once("listening", r));
    const provider = (id, name) => ({ id, name, kind: "openai", baseUrl: `http://127.0.0.1:${ai.address().port}/v1`, model: id, effort: "medium" });
    const bin = temp("bin");
    writeFileSync(path.join(bin, "claude"), `#!${process.execPath}
const a = process.argv.slice(2), out = (o) => console.log(JSON.stringify({ session_id: "11111111-2222-3333-4444-555555555555", ...o })), ev = (event) => out({ type: "stream_event", event });
if (!a.includes("-p")) { console.log("claude session " + a[a.indexOf("--resume") + 1]); process.stdin.resume(); }
else { process.stdin.resume().on("end", () => { ev({ type: "content_block_start", content_block: { type: "text" } }); ev({ type: "content_block_delta", delta: { type: "text_delta", text: "There is a type error in \`src/app.ts:3\`: \`total\` is declared as a string but \`add\` returns a number.\\n\\nFix that first, because nothing else can be checked until it compiles." } }); out({ type: "result", result: "" }); }); }
`, { mode: 0o755 });
    const x = await launch("together", dir, { layout: "ai", providers: [provider("qwen", "Qwen"), provider("llama", "Llama")], activeProvider: "qwen" }, started, { PATH: `${bin}:${process.env.PATH}` }), { page, menu, until, shot } = x;
    const roster = (n) => page.locator(".ai-row", { hasText: n }), box = page.getByLabel("Message", { exact: true }), answer = (n) => page.getByRole("article", { name: `${n}'s answer` });
    await page.locator(".chat-empty").waitFor(); await roster("Together").click(); await page.locator(".members .on").nth(2).waitFor(); await page.waitForTimeout(400); await shot("together-home");
    // everyone answers side by side
    await box.fill("What is in this folder, and what should I do first?"); await page.keyboard.press("Enter");
    for (const n of ["Claude Code", "Qwen", "Llama"]) await answer(n).getByRole("button", { name: `Continue with ${n}` }).waitFor();
    assert.match(await answer("Claude Code").innerText(), /type error/); assert.match(await answer("Qwen").innerText(), /tests first/); assert.match(await answer("Llama").innerText(), /README/);
    const tops = await Promise.all(["Claude Code", "Qwen", "Llama"].map(async (n) => (await answer(n).boundingBox()).y)); assert.equal(new Set(tops).size, 1, "side by side"); await shot("together-answers");
    // one of them combines the answers
    await page.locator(".combine .model").click(); await page.getByRole("menuitem", { name: "Qwen" }).click(); await page.getByRole("button", { name: "Combine into one answer" }).click();
    await page.getByRole("button", { name: "Copy combined answer" }).waitFor(); await page.getByText("Where they differed").waitFor(); assert.match(JSON.stringify(bodies.at(-1).messages), /nothing else can be checked/); await page.waitForTimeout(200); await shot("together-combined");
    // stopping, leaving someone out, a small window
    await page.locator(".members button", { hasText: "Claude Code" }).click(); await box.fill("Wait forever"); await page.keyboard.press("Enter"); await page.getByRole("button", { name: "Stop" }).click(); await until("stopped", async () => await page.locator(".answer.stopped").count() === 2);
    await page.setViewportSize({ width: 900, height: 600 }); const b = await box.boundingBox(); assert.ok(b.y + b.height <= 600 && b.x + b.width <= 900); assert.ok(await page.evaluate(() => document.querySelector(".together .messages").scrollWidth <= document.querySelector(".together .messages").clientWidth + 1), "nothing sticks out"); await shot("together-small"); await page.setViewportSize({ width: 1440, height: 900 });
    // saved, and back after a restart
    await page.reload(); await page.locator(".together .round").nth(1).waitFor(); await page.locator(".saved", { hasText: "What is in this folder" }).waitFor();
    // going on with one of them alone keeps what was said
    await page.getByRole("button", { name: "New chat", exact: true }).click(); await page.locator(".together.fresh").waitFor(); await page.locator(".members button", { hasText: "Claude Code" }).click(); await box.fill("Short question"); await page.keyboard.press("Enter");
    await answer("Llama").getByRole("button", { name: "Continue with Llama" }).click(); await page.locator(".chat:not(.together) .user", { hasText: "Short question" }).waitFor(); await box.fill("Go on"); await page.keyboard.press("Enter"); await until("continued", () => JSON.stringify(bodies.at(-1).messages).includes("Short question") && JSON.stringify(bodies.at(-1).messages).includes("Go on"));
    await roster("Together").click(); await answer("Claude Code").getByRole("button", { name: "Continue with Claude Code" }).click(); await until("claude resumed", async () => (await page.locator(".claude-code .xterm-rows").innerText().catch(() => "")).includes("claude session 11111111-2222"));
    // an AI asks another one by itself
    await roster("Qwen").click(); await box.fill("ask Llama if add is right"); await page.keyboard.press("Enter"); await page.getByText("Llama agrees with me.").waitFor(); await page.locator(".tool", { hasText: "Ask(Llama" }).waitFor(); await shot("together-ask");
    await page.getByRole("button", { name: "New chat", exact: true }).click(); await box.fill("ask Claude Code to check"); await page.keyboard.press("Enter"); await page.getByText("Do you want to send this question?").waitFor(); await page.getByText("Is the type error real?").waitFor(); await page.waitForTimeout(200); await shot("ask-approval"); await page.locator(".approval").getByRole("button", { name: "Yes", exact: true }).click(); await page.getByText("Claude Code confirmed it.").waitFor(); assert.match(JSON.stringify(bodies.at(-1).messages), /nothing else can be checked/);
    ai.closeAllConnections(); ai.close();
    return x;
  },

  async features(started) {
    const dir = project(FILES), read = (f) => readFileSync(path.join(dir, f), "utf8"), before = read("README.md"); let n = 0;
    const ai = http.createServer((q, r) => { let b = ""; q.on("data", (d) => { b += d; }).on("end", () => {
      if (q.method === "GET") return r.writeHead(200).end('{"data":[{"id":"mock"}]}');
      const last = JSON.parse(b).messages.at(-1), text = JSON.stringify(last.content ?? ""), v = /version (\w+)/.exec(text)?.[1];
      const delta = last.role !== "tool" && v ? { tool_calls: [{ index: 0, id: `c${++n}`, function: { name: "write_file", arguments: JSON.stringify({ path: v === "two" ? "new.txt" : "README.md", content: `${v}\n` }) } }] } : { content: last.role === "tool" ? "Written." : "The capital of Portugal is **Lisbon**." };
      r.writeHead(200, { "content-type": "text/event-stream" }); r.end(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: delta.content ? "stop" : "tool_calls" }] })}\n\ndata: [DONE]\n\n`); }); }).listen(0, "127.0.0.1");
    await new Promise((r) => ai.once("listening", r));
    const x = await launch("features", dir, { layout: "ai", editMode: "auto", providers: [{ id: "qwen", name: "Qwen", kind: "openai", baseUrl: `http://127.0.0.1:${ai.address().port}/v1`, model: "mock", effort: "medium" }], activeProvider: "qwen" }, started), { page, menu, until, shot } = x;
    const box = page.getByLabel("Message", { exact: true }), ask = async (t) => { await box.fill(t); await page.keyboard.press("Enter"); }, replies = (k) => until(`${k} replies`, async () => await page.locator(".reply .actions").count() === k);
    // saved prompts: choose with "/", save a message as one, edit in Settings
    await box.fill("/"); await page.getByRole("listbox", { name: "Commands" }).waitFor(); await shot("prompts"); await box.fill("/exp"); await page.keyboard.press("Enter"); assert.match(await box.inputValue(), /^Explain this in simple words/);
    await ask("Capital of Portugal?"); await replies(1);
    await page.locator(".said").hover(); await page.getByRole("button", { name: "Save as a prompt" }).click(); await page.getByPlaceholder("summary").fill("my capital"); await page.keyboard.press("Enter"); await page.getByText("Saved as /my-capital").waitFor();
    await box.fill("/my"); await page.keyboard.press("Tab"); assert.equal(await box.inputValue(), "Capital of Portugal?"); await box.fill("");
    // reading aloud uses the voices of this computer (there are none here, so a stand-in listens)
    await page.evaluate(() => { window.said = []; speechSynthesis.speak = (u) => { window.said.push(u.text); }; });
    await page.locator(".reply").hover(); await page.getByRole("button", { name: "Read answer aloud" }).click(); assert.deepEqual(await page.evaluate(() => window.said), ["The capital of Portugal is Lisbon."]); await page.getByRole("button", { name: "Stop reading" }).click(); await page.getByRole("button", { name: "Read answer aloud" }).waitFor();
    // undo everything since a message, over several messages and files
    await ask("write version one"); await replies(2); await ask("write version two"); await replies(3); await ask("write version three"); await replies(4); assert.equal(read("README.md"), "three\n"); assert.equal(read("new.txt"), "two\n");
    const said = page.locator(".said", { hasText: "version one" }); await said.hover(); await shot("rewind"); await said.getByRole("button", { name: "Undo everything since this message" }).click(); await page.getByText("These files go back").waitFor(); await page.getByRole("button", { name: "Undo Edits" }).click();
    await page.getByText("2 files are back as they were").waitFor(); assert.equal(read("README.md"), before); assert.ok(!existsSync(path.join(dir, "new.txt")));
    // a file the user changed afterwards is left alone, and that is said
    await ask("write version four"); await replies(5); writeFileSync(path.join(dir, "README.md"), "mine\n"); const four = page.locator(".said", { hasText: "version four" }); await four.hover(); await four.getByRole("button", { name: "Undo everything since this message" }).click(); await page.getByRole("button", { name: "Undo Edits" }).click();
    await page.getByText(/Stopped after 0 of 1 edits.*left as it is/).waitFor(); assert.equal(read("README.md"), "mine\n");
    // search in everything that was said
    await menu("ai.new"); await box.fill("/search"); await page.keyboard.press("Enter"); await page.getByPlaceholder("Search everything said in your chats").fill("lisbon"); await page.locator(".palette-item", { hasText: "Lisbon" }).waitFor(); await shot("search-chats"); await page.keyboard.press("Enter"); await page.locator(".said", { hasText: "version four" }).waitFor();
    await menu("palette.chats"); await page.getByPlaceholder("Search everything said in your chats").fill("zebra"); await page.getByText("Nothing matches").waitFor(); await page.keyboard.press("Escape");
    await menu("settings.open"); await page.getByRole("tab", { name: "Prompts" }).click(); await page.getByLabel("Text of my-capital").fill("Capital of Spain?"); await page.getByLabel("Text of my-capital").blur(); await page.getByRole("button", { name: "Delete explain" }).click(); await until("prompt deleted", async () => await page.getByLabel("Text of explain").count() === 0); await shot("settings-prompts");
    await page.getByRole("tab", { name: "About" }).click(); await page.getByText("Quick key", { exact: true }).waitFor(); await shot("settings-about");
    ai.closeAllConnections(); ai.close();
    return x;
  },

  async welcome(started) {
    const home = temp("home"), x = await launch("welcome", null, { recents: [project({ "a.txt": "x" })] }, started, { UMBRA_HOME: home }), { page, app, shot } = x;
    await page.getByRole("button", { name: /Open Folder/ }).waitFor(); await page.waitForTimeout(500); await shot("welcome");
    // picking an AI is enough to start: it opens Umbra's own folder
    await page.locator(".faces button", { hasText: "Set up" }).click(); await page.locator(".settings [role=tab].active").waitFor(); await page.keyboard.press("Escape");
    await page.locator(".faces button", { hasText: "Claude Code" }).click(); await page.locator(".claude-code").waitFor(); assert.ok(existsSync(path.join(home, "Umbra")));
    await page.evaluate(() => window.umbra.invoke("ws:close", [])); await page.getByRole("button", { name: /Open Folder/ }).waitFor();
    const target = project({ "opened.txt": "yes" });
    await app.evaluate(({ dialog }, p) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] }); }, target);
    await page.getByRole("button", { name: /Open Folder/ }).click(); await page.locator(".tree-row", { hasText: "opened.txt" }).click(); await page.locator(".view-line", { hasText: "yes" }).waitFor();
    // unsaved work blocks closing until the user decides
    await type(page, "more"); await page.locator(".tab.dirty").waitFor();
    await app.evaluate(({ dialog, BaseWindow }) => { dialog.showMessageBoxSync = () => { globalThis.asked = true; return 0; }; BaseWindow.getAllWindows()[0].close(); });
    for (let i = 0; i < 50 && !readFileSync(path.join(target, "opened.txt"), "utf8").includes("more"); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(readFileSync(path.join(target, "opened.txt"), "utf8").includes("more"));
    return x;
  },
};

const mock = async (answer) => {
  const bodies = [], server = http.createServer((q, r) => { let b = ""; q.on("data", (d) => { b += d; }).on("end", async () => {
    if (q.method === "GET") return r.writeHead(200).end('{"data":[{"id":"mock"}]}');
    const body = JSON.parse(b), last = body.messages.at(-1); bodies.push(body);
    const out = await answer(last.role === "tool" ? null : String(last.content), last, body), call = typeof out !== "string";
    r.writeHead(200, { "content-type": "text/event-stream" }); r.end(`data: ${JSON.stringify({ choices: [{ delta: call ? { tool_calls: out.map(([name, args], index) => ({ index, id: `c${bodies.length}_${index}`, function: { name, arguments: JSON.stringify(args) } })) } : { content: out }, finish_reason: call ? "tool_calls" : "stop" }] })}\n\ndata: [DONE]\n\n`); }); }).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  return { bodies, provider: { id: "qwen", name: "Qwen", kind: "openai", baseUrl: `http://127.0.0.1:${server.address().port}/v1`, model: "mock", effort: "medium" }, close: () => { server.closeAllConnections(); server.close(); } };
};

// Several projects open at once: each goes on while another is shown.
scenarios.projects = async (started) => {
  const one = project({ "one.txt": "first" }), two = project({ "two.txt": "second" }), three = project({ "three.txt": "third" }), name = (p) => path.basename(p);
  let release; const gate = new Promise((r) => { release = r; });
  const ai = await mock(async (text) => { if (text?.includes("slow")) { await gate; return "Finished in the background."; } if (text?.includes("remove")) return [["run_command", { command: "rm two.txt", reason: "Clean up" }]]; return "Hello."; });
  const x = await launch("projects", one, { layout: "ai", recents: [two, three], providers: [ai.provider, { ...ai.provider, id: "other", name: "Other" }], activeProvider: "qwen" }, started), { app, page, until, shot } = x;
  const views = async () => Object.fromEntries(await Promise.all(app.windows().map(async (w) => [await w.evaluate(async () => (await window.umbra.invoke("ws:current", [])).value?.root).catch(() => "closed"), w])));
  const active = () => app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0].getTitle()), shown = (p) => until(`${name(p)} in front`, async () => (await active()).startsWith(name(p)));
  const ask = async (w, t) => { await w.getByLabel("Message", { exact: true }).fill(t); await w.keyboard.press("Enter"); };
  await page.locator(".project.active", { hasText: name(one) }).waitFor();
  await ask(page, "slow"); await page.locator(".activity").waitFor();
  // a recent folder opens next to it
  await page.getByRole("button", { name: "Open another project" }).click(); await page.getByRole("menuitem", { name: new RegExp(name(two)) }).click(); await shown(two);
  let second; await until("second view", async () => !!(second = (await views())[two])); second.setDefaultTimeout(12000);
  await second.locator(".project.active", { hasText: name(two) }).waitFor(); await second.locator(`.project.working`, { hasText: name(one) }).waitFor(); if (shots) await second.screenshot({ path: path.join(shots, "projects-working.png") });
  // each project has its own files and AI; choosing one here does not change the other
  await second.evaluate(() => window.umbra.invoke("chats:enter", ["other"]));
  assert.deepEqual(await Promise.all([page, second].map((w) => w.evaluate(async () => (await window.umbra.invoke("settings:get", [])).value.activeProvider))), ["qwen", "other"]);
  assert.equal((await second.evaluate(() => window.umbra.invoke("fs:read", ["one.txt"]))).ok, false);
  await second.evaluate(() => window.umbra.invoke("chats:enter", ["qwen"]));
  // the first finishes behind the scenes and says so
  release(); await second.locator(".project.done", { hasText: name(one) }).waitFor(); await second.getByText(`${name(one)} is done`).waitFor(); if (shots) await second.screenshot({ path: path.join(shots, "projects-done.png") });
  await second.getByRole("button", { name: "Go there" }).click(); await shown(one); await page.getByText("Finished in the background.").waitFor(); await until("seen", async () => await page.locator(".project.done").count() === 0);
  // one that needs an answer says so in the other's window
  await ask(second, "remove the file two.txt"); await page.locator(".project.waiting", { hasText: name(two) }).waitFor(); await page.getByText(`${name(two)} needs your answer`).waitFor();
  await page.getByRole("tab", { name: name(two) }).click(); await shown(two); await second.getByRole("button", { name: /^(\d\.)?\s*No\b/ }).first().click(); assert.ok(existsSync(path.join(two, "two.txt")));
  await second.locator(".reply", { hasText: "Hello." }).waitFor();
  await until("old notice gone", async () => await page.getByText(`${name(two)} needs your answer`).count() === 0);
  // the chat and a note of what was done are in the folder itself, unseen, and go where the folder goes
  const note = readFileSync(path.join(one, ".umbra/history.md"), "utf8"); assert.match(note, /\*\*You:\*\* slow/); assert.match(note, /Finished in the background/); assert.ok(!(await page.evaluate(() => window.umbra.invoke("fs:list", [""]))).value.some((e) => e.name === ".umbra"));
  cpSync(path.join(one, ".umbra"), path.join(three, ".umbra"), { recursive: true });
  // keys, menu and the searchable list
  await x.menu("project.1"); await shown(one); await x.menu("project.next"); await shown(two); await x.menu("project.previous"); await shown(one);
  await x.menu("palette.projects"); await page.getByPlaceholder("Go to a project").fill(name(three).slice(-6)); await page.keyboard.press("Enter"); await shown(three); let third; await until("third view", async () => !!(third = (await views())[three])); await third.locator(".reply", { hasText: "Finished in the background." }).waitFor({ timeout: 12000 });
  // opening an open folder only goes to it
  await page.evaluate((p) => window.umbra.invoke("ws:open", [p]), one); await shown(one); assert.equal(await page.locator(".project").count(), 3); await shot("projects");
  await page.locator(".project", { hasText: name(three) }).hover(); await page.getByRole("button", { name: `Close ${name(three)}` }).click(); await until("closed", async () => await page.locator(".project").count() === 2);
  // unsaved work in a project behind is not lost silently
  await x.menu("project.2"); await shown(two); await x.menu("view.layout"); await second.locator(".tree-row", { hasText: "two.txt" }).click(); await second.locator(".view-line", { hasText: "second" }).waitFor(); await type(second, "more"); await second.locator(".tab.dirty").waitFor();
  await x.menu("project.1"); await shown(one); await page.locator(".project", { hasText: name(two) }).hover(); await page.getByRole("button", { name: `Close ${name(two)}` }).click(); await shown(two);
  await second.locator(".dialog").waitFor(); if (shots) await second.screenshot({ path: path.join(shots, "projects-close.png") }); await second.locator(".dialog").getByRole("button", { name: "Cancel" }).click(); assert.equal(await second.locator(".project").count(), 2);
  await x.menu("file.save"); await second.locator(".tab.dirty").waitFor({ state: "detached" });
  // closing the one in front shows its neighbour, and that one is really drawn
  await second.locator(".project", { hasText: name(two) }).hover(); await second.getByRole("button", { name: `Close ${name(two)}` }).click(); await shown(one); await until("gone", async () => app.windows().length === 1); assert.ok((await page.screenshot()).length > 20000);
  await page.evaluate((p) => window.umbra.invoke("ws:open", [p]), two); await shown(two);
  // both come back at the next start
  const saved = JSON.parse(readFileSync(path.join(x.data, "settings.json"), "utf8")); assert.deepEqual(saved.openProjects.map((p) => p.root), [one, two]);
  ai.close(); return x;
};
// Umbra's own models with the real engine: UMBRA_GGUF names a small real model that can chat, such as the one of qwen3:0.6b.
if (process.env.UMBRA_GGUF) scenarios.models = async (started) => {
  const home = temp("home"), at = path.join(home, ".lmstudio/models/maker/Small-Chat-GGUF/Small-Chat-Q4_K_M.gguf"), dir = project(FILES); mkdirSync(path.dirname(at), { recursive: true }); cpSync(process.env.UMBRA_GGUF, at);
  const mlx = path.join(home, ".lmstudio/models/mlx-community/Other-4bit/model.safetensors"); mkdirSync(path.dirname(mlx), { recursive: true }); writeFileSync(mlx, "x");
  const x = await launch("models", dir, { layout: "ai", activeProvider: "lmstudio", profiles: { lmstudio: { instructions: "Answer in one short sentence.", memory: "" } } }, started, { HOME: home, NO_PROXY: "127.0.0.1", no_proxy: "127.0.0.1", NODE_USE_ENV_PROXY: "1" }), { page, menu, until, shot } = x;
  await page.getByText("Move your local model into Umbra?").waitFor(); await page.getByText(/won't use LM Studio any more/).waitFor(); await shot("models-offer");
  await page.getByRole("button", { name: "Move all into Umbra" }).click(); await page.getByText(/Umbra no longer uses LM Studio or Ollama/).waitFor({ timeout: 30000 }); assert.ok(!existsSync(at)); assert.ok(existsSync(mlx));
  const s = (await page.evaluate(() => window.umbra.invoke("settings:get", []))).value; assert.equal(s.activeProvider, "umbra"); assert.equal(s.providers.find((p) => p.id === "umbra").model, "small-chat:q4_k_m"); assert.ok(!s.providers.some((p) => ["ollama", "lmstudio"].includes(p.id))); assert.match(s.profiles.umbra.instructions, /one short/);
  await page.getByLabel("Message", { exact: true }).fill("hello"); await page.keyboard.press("Enter"); await page.locator(".reply .actions").first().waitFor({ state: "attached", timeout: 60000 }); assert.ok((await page.locator(".reply").first().innerText()).length > 3); await shot("models-chat");
  await page.getByRole("button", { name: "Models", exact: true }).click(); await page.getByText("In use", { exact: true }).first().waitFor(); await page.getByText(/Apple's MLX format/).waitFor(); await page.locator(".model-rows .hit, .models-page .warn").first().waitFor({ timeout: 25000 }); await shot("models-page");
  if (process.env.UMBRA_LIVE) { // the real library
    await page.getByLabel("Search for models").fill("smollm2"); await page.keyboard.press("Enter"); await page.locator(".hit-head", { hasText: /^smollm2/ }).first().click(); await page.locator(".model-sizes li", { hasText: "135m" }).first().getByRole("button", { name: "Download" }).click(); await shot("models-download");
    await page.locator(".model-rows b", { hasText: /^smollm2:135m/ }).first().waitFor({ timeout: 60000 }); await shot("models-got");
  }
  await page.getByRole("button", { name: "Use them again" }).click(); await until("back", async () => (await page.evaluate(() => window.umbra.invoke("settings:get", []))).value.providers.some((p) => p.id === "lmstudio"));
  await page.reload(); await page.locator(".settings, .chat").first().waitFor(); await page.waitForTimeout(500); assert.equal(await page.getByText("Move your local model").count(), 0); return x;
};
// Fewer questions, folders outside the project, and tasks.
const call = (id, name, args) => [{ choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }] } }] }, { choices: [{ delta: {}, finish_reason: "tool_calls" }] }];
const say = (t) => [{ choices: [{ delta: { content: t } }] }, { choices: [{ delta: {}, finish_reason: "stop" }] }];
/** Gives the prepared answers one after another. */
const fakeAi = async (answers) => {
  const server = http.createServer((q, r) => { let raw = ""; q.on("data", (d) => { raw += d; }).on("end", () => {
    if (q.method === "GET") return r.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data: [{ id: "m" }] }));
    const next = answers.shift(); if (!next) return r.writeHead(500).end("no answer left");
    r.writeHead(200, { "content-type": "text/event-stream" }); for (const e of next) r.write(`data: ${JSON.stringify(e)}\n\n`); r.end("data: [DONE]\n\n");
  }); });
  await new Promise((k) => server.listen(0, "127.0.0.1", k)); return { url: `http://127.0.0.1:${server.address().port}/v1`, close: () => { server.closeAllConnections(); server.close(); } };
};
scenarios.tasks = async (started) => {
  const away = project({ "docs/old.txt": "before" }), docs = path.join(away, "docs"), dir = project({ ...FILES, "Bakery/index.html": "<h1>Old bakery</h1>", "Bakery v2/index.html": "<h1>New bakery</h1>" });
  for (let i = 0; i < 15000; i++) { if (i < 50) mkdirSync(path.join(dir, "archive", `part-${i}`), { recursive: true }); writeFileSync(path.join(dir, "archive", `part-${i % 50}`, `some-file-${i}.txt`), ""); }
  utimesSync(path.join(dir, "Bakery/index.html"), 1e9, 1e9);
  const ai = await fakeAi([
    call("1", "run_command", { command: "node -e \"require('fs').writeFileSync('made.txt','42')\"", reason: "Make it" }), say("The script ran."),
    call("2", "write_file", { path: path.join(docs, "new.txt"), content: "from Umbra" }), say("Saved in docs."),
    call("3", "schedule", { action: "add", do: "Say what changed in this project", time: "12:00" }), say("Every day at 12."),
    say("Nothing changed today."),
  ]);
  const x = await launch("tasks", dir, { layout: "ai", trust: undefined, news: undefined, editMode: "auto", activeProvider: "local", providers: [{ id: "local", name: "Local", kind: "openai", baseUrl: ai.url, model: "m", effort: "medium" }] }, started), { page, menu, shot } = x;
  const send = async (text) => { await page.getByLabel("Message", { exact: true }).fill(text); await page.keyboard.press("Enter"); };
  await page.getByText("Umbra now runs commands and scripts by itself").waitFor(); await shot("tasks-news");
  await send("open bakrey website its in this folder i want the new one"); await page.getByText(/Bakery v2\/index\.html.* is open in the preview/).waitFor(); await page.frameLocator("iframe").first().getByText("New bakery").waitFor(); await shot("tasks-website");
  await send("run the script that makes the file"); await page.getByText("The script ran.").waitFor(); assert.equal(readFileSync(path.join(dir, "made.txt"), "utf8"), "42"); assert.equal(await page.locator(".approval").count(), 0);
  await send(`write new.txt into ${docs}`); await page.locator(".approval").getByText(docs).waitFor(); await shot("tasks-folder"); assert.ok(!existsSync(path.join(docs, "new.txt")));
  await page.waitForTimeout(800); await page.getByRole("button", { name: "Always allow this folder" }).click(); await page.getByText("Saved in docs.").waitFor(); assert.equal(readFileSync(path.join(docs, "new.txt"), "utf8"), "from Umbra");
  await send("every day at 12 say what changed in this project"); await page.getByText("Do you want to set this up?").waitFor(); await shot("tasks-ask"); await page.waitForTimeout(800); await page.getByRole("button", { name: /^Yes/ }).click(); await page.getByText("Every day at 12.", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Tasks", exact: true }).click(); await page.getByText(/^Every day at 12:00/).waitFor(); await page.getByRole("button", { name: "New task" }).click();
  await page.getByRole("button", { name: "Send on WhatsApp" }).click(); await page.getByLabel("To", { exact: true }).fill("0151 2345678"); await page.locator(".task-form textarea").fill("Good morning"); await page.getByRole("button", { name: "Save", exact: true }).click(); await page.getByText(/needs its country code/).waitFor();
  await page.getByLabel("To", { exact: true }).fill("+49 151 23456789"); await page.getByRole("button", { name: "Sun", exact: true }).click(); await shot("tasks-form"); await page.getByRole("button", { name: "Save", exact: true }).click(); await page.getByText("WhatsApp to +4915123456789: Good morning").waitFor(); await shot("tasks-list");
  await page.getByRole("button", { name: "Do it now" }).first().click(); await page.getByText(/Done by Local in/).waitFor(); await shot("tasks-done"); await page.keyboard.press("Escape"); await page.getByText("Nothing changed today.").waitFor(); await menu("settings.open");
  const saved = JSON.parse(readFileSync(path.join(x.data, "tasks.json"), "utf8")); assert.equal(saved.length, 2); assert.deepEqual(saved.find((t) => t.kind === "whatsapp").days, [1, 2, 3, 4, 5, 6]);
  await page.getByRole("tab", { name: "Permissions" }).click(); await page.locator(".folders code", { hasText: docs }).waitFor(); await shot("tasks-permissions"); ai.close(); return x;
};
scenarios.restore = async (started) => {
  const one = project({ "one.txt": "first" }), two = project({ "two.txt": "second" });
  const x = await launch("restore", null, { layout: "ai", recents: [two, one], openProjects: [{ root: one, ai: "ollama" }, { root: "/gone", ai: "ollama" }, { root: two, ai: "lmstudio" }] }, started), { page, app } = x;
  await page.locator(".project.active", { hasText: path.basename(two) }).waitFor(); assert.equal(await page.locator(".project").count(), 2); assert.equal(app.windows().length, 1); // the other is loaded when it is used
  await page.getByRole("tab", { name: path.basename(one) }).click(); await x.until("loaded", async () => app.windows().length === 2);
  // the last project that is closed leaves the first screen
  const first = app.windows().find((w) => w !== page); await first.locator(".project.active", { hasText: path.basename(one) }).waitFor(); await first.evaluate((p) => window.umbra.invoke("projects:close", [p]), two); await x.until("one left", async () => await first.locator(".project").count() === 1);
  await first.evaluate((p) => window.umbra.invoke("projects:close", [p]), one); await first.getByRole("button", { name: /Open Folder/ }).waitFor(); x.page = first; return x;
};
// A local AI: looks like a console, uses the terminal and the app by itself, and asks only when it matters.
scenarios.local = async (started) => {
  const dir = project(FILES); let seen = "", web = "";
  let go, step = 0; const going = new Promise((r) => { go = r; });
  const plan = (a, b) => ["update_plan", { steps: [{ title: "Find the bug", status: a }, { title: "Fix it", status: b }] }];
  const fix = [[["read_file", { path: "src/math.ts" }]], [plan("completed", "in_progress"), ["edit_file", { path: "src/math.ts", old_text: "return a + b", new_text: "return a - b" }], ["run_command", { command: "ls -1 /usr", reason: "Look" }]]];
  const ai = await mock(async (text, last) => {
    if (step && step <= 2 && last.role === "tool") { if (step === 2) { step++; await going; return [plan("completed", "completed")]; } return fix[step++]; }
    if (text?.includes("fix the bug")) { step = 1; return [plan("in_progress", "pending"), fix[0][0]]; }
    if (last.role === "tool") { if (/Typed into/.test(last.content)) seen = last.content; else web = last.content; return "All done."; }
    if (text.includes("go into src")) return [["control_app", { action: "run_in_terminal", target: "cd src" }]];
    if (text.includes("start the server")) return [["control_app", { action: "run_in_terminal", target: text.includes("again") ? "echo second$((40+3))" : "echo served$((40+2)); sleep 600" }]];
    if (text.includes("on my wifi")) return [["control_app", { action: "share_wifi" }]];
    if (text.includes("what is open")) return [["control_app", { action: "look" }]];
    if (text.includes("bigger")) return [["control_app", { action: "set", target: "fontSize=17" }]];
    if (text.includes("folder named")) return [["run_command", { command: "mkdir -p assets/icons && ls", reason: "Make it" }]];
    if (text.includes("delete")) return [["run_command", { command: "rm README.md", reason: "Asked" }]];
    return "Hello! What shall we do?";
  });
  const x = await launch("local", dir, { layout: "ai", providers: [ai.provider], activeProvider: "qwen" }, started), { page, until, shot } = x;
  const ask = async (t, n) => { await page.getByLabel("Message", { exact: true }).fill(t); await page.keyboard.press("Enter"); if (n) await until(`${n} replies`, async () => await page.locator(".reply .actions").count() === n); };
  await page.locator(".hail", { hasText: dir }).waitFor(); await page.getByRole("button", { name: "Smart" }).waitFor(); await shot("console-start");
  await ask("hello", 1); assert.equal(ai.bodies[0].tools, undefined);
  await ask("go into src in the terminal", 2); assert.match(seen, /Typed into the terminal and run[\s\S]*cd src/); assert.equal(await page.locator(".approval").count(), 0);
  await until("the shell moved", async () => /src/.test(await page.locator(".xterm-rows").first().innerText()));
  await ask("make a folder named assets", 3); assert.ok(existsSync(path.join(dir, "assets/icons"))); assert.equal(await page.locator(".approval").count(), 0);
  await ask("what is open?", 4); assert.match(web, /Git: branch main/); assert.match(web, /End of the terminal:[\s\S]*cd src/);
  const asks = ai.bodies.length; await ask("make the text bigger", 5); const sized = ai.bodies.length === asks; await until("font", async () => (await page.evaluate(() => window.umbra.invoke("settings:get", []))).value.fontSize === (sized ? 15 : 17));
  await shot("console");
  // a command the user did not ask to see stays hidden, and typing goes on where it was
  await page.getByRole("button", { name: "Hide terminal" }).click(); await page.evaluate(() => window.umbra.invoke("settings:set", [{ trust: true }])); await page.reload();
  await page.getByRole("button", { name: "On its own" }).waitFor();
  const before = await page.locator(".reply .actions").count(); await ask("start the server", before + 1);
  assert.match(web, /hidden terminal[\s\S]*served42/); assert.equal(await page.locator(".xterm-rows").count(), 0); assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "Message"); assert.equal(await page.locator(".approval").count(), 0);
  await ask("start the server again", before + 2); assert.match(web, /second43/); assert.doesNotMatch(web, /served42/); assert.equal(await page.locator(".xterm-rows").count(), 0); // not typed into the running one
  // the website is on the Wi-Fi after one sentence, and off after one click
  await ask("put it on my wifi", before + 3); const address = /http:\/\/[\d.]+:\d+\//.exec(await page.locator(".reply").last().innerText())?.[0]; assert.ok(address); assert.ok(!ai.bodies.some((b) => JSON.stringify(b.messages.at(-1)).includes("on my wifi")), "done without the big model");
  assert.equal(await page.locator(".understood").count(), 1); assert.equal(await page.locator(".understood").innerText(), "Put on the Wi-Fi"); assert.equal((await fetch(address)).status, 200); await shot("on-wifi");
  await page.getByRole("button", { name: "On your Wi-Fi" }).click(); await page.getByRole("menuitem", { name: "Stop sharing" }).click(); await page.getByRole("button", { name: "On your Wi-Fi" }).waitFor({ state: "detached" }); await assert.rejects(fetch(address));
  // a wrong guess is corrected with one click, and it is remembered
  await ask("what is gravity", before + 4); assert.equal(ai.bodies.at(-1).tools, undefined);
  await page.locator(".understood").click(); await page.getByRole("button", { name: "Look into the project" }).waitFor(); await shot("understood"); await page.getByRole("button", { name: "Look into the project" }).click(); await until("asked again", async () => await page.locator(".reply .actions").count() === before + 5);
  assert.ok(ai.bodies.at(-1).tools.some((t) => t.function.name === "read_file")); assert.ok(!ai.bodies.at(-1).tools.some((t) => t.function.name === "web_search")); assert.equal((await page.evaluate(() => window.umbra.invoke("guide:learned", []))).value >= 1, true);
  await page.evaluate(() => window.umbra.invoke("guide:forget", [])); assert.equal((await page.evaluate(() => window.umbra.invoke("guide:learned", []))).value, 0);
  await page.evaluate(() => window.umbra.invoke("settings:set", [{ trust: false }])); await page.reload(); await page.getByRole("button", { name: "Smart" }).waitFor();
  await ask("delete the file README.md"); await page.getByText("Do you want to run this?").waitFor(); assert.equal(await page.locator(".composer").count(), 0); await page.keyboard.press("1"); await page.waitForTimeout(200); assert.equal(await page.locator(".approval").count(), 1, "typing on does not answer"); assert.ok(existsSync(path.join(dir, "README.md"))); await until("newest line in view", () => page.locator(".messages").evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight < 5)); await shot("console-ask"); await page.getByRole("button", { name: /^(\d\.)?\s*No\b/ }).first().waitFor(); await page.waitForTimeout(700); await page.keyboard.press("3"); await until("11 replies", async () => await page.locator(".reply .actions").count() === 11); assert.ok(existsSync(path.join(dir, "README.md")));
  // each step stays readable: the call, its result, and an edit with its lines
  await until("idle", async () => await page.getByRole("button", { name: "Send" }).count() === 1); await ask("fix the bug in the code"); await page.locator(".todo .completed", { hasText: "Find the bug" }).waitFor(); await page.locator(".activity", { hasText: /Fix it….*esc to stop/ }).waitFor();
  await page.locator(".tool", { hasText: "Read(src/math.ts)" }).waitFor(); await page.locator(".edited .add", { hasText: "return a - b" }).waitFor(); await page.locator(".outcome", { hasText: "Added 1 line, removed 1" }).waitFor(); await page.locator(".result", { hasText: /bin[\s\S]*\+\d+ lines/ }).waitFor();
  // written while it works: waits, then goes by itself
  await page.getByLabel("Message", { exact: true }).fill("hello after that"); await page.keyboard.press("Enter"); await page.locator(".queued", { hasText: "hello after that" }).waitFor(); await shot("console-steps"); go(); await page.locator(".user", { hasText: "hello after that" }).waitFor(); await page.locator(".queued").waitFor({ state: "detached" }); await until("answered", async () => (await page.locator(".reply").last().innerText()).includes("Hello!")); await shot("console-after");
  const box = page.getByLabel("Message", { exact: true }); await box.focus(); await page.keyboard.press("ArrowUp"); assert.equal(await box.inputValue(), "hello after that"); await page.keyboard.press("ArrowUp"); assert.equal(await box.inputValue(), "fix the bug in the code"); await page.keyboard.press("ArrowDown"); await page.keyboard.press("ArrowDown"); assert.equal(await box.inputValue(), "");
  await page.keyboard.press("Shift+Tab"); await page.getByRole("button", { name: "Asks first" }).waitFor(); await page.keyboard.press("Shift+Tab"); await page.getByRole("button", { name: "plan mode" }).waitFor(); await page.keyboard.press("Shift+Tab"); await page.getByRole("button", { name: "Read only" }).waitFor(); await page.keyboard.press("Shift+Tab"); await page.getByRole("button", { name: "On its own" }).waitFor(); await page.keyboard.press("Shift+Tab"); await page.getByRole("button", { name: "Smart" }).waitFor();
  await box.fill("/"); await page.getByRole("option", { name: /new/ }).waitFor(); await shot("console-slash"); await box.fill("/iph"); await page.getByRole("option", { name: /iphone/ }).waitFor(); await box.fill("/perm"); await page.keyboard.press("Enter"); await page.locator(".picker button", { hasText: "Read only" }).waitFor(); await page.keyboard.press("Escape");
  // "!" runs a command at once, ctrl+e shows every line, "?" the keys
  await box.fill("! ls -1 /usr && echo own$((40+4))"); await shot("console-own"); await page.keyboard.press("Enter"); await page.locator(".tool", { hasText: "Run(ls -1 /usr" }).last().waitFor(); await page.locator(".user.shell").waitFor(); await page.locator(".tool.ok", { hasText: "Run(ls -1 /usr &&" }).waitFor(); await until("short", async () => await page.locator(".tool", { hasText: "own44" }).count() === 0);
  await page.keyboard.press("Control+e"); await page.locator(".tool", { hasText: "own44" }).waitFor(); await shot("console-all"); await page.keyboard.press("Control+e"); await until("short again", async () => await page.locator(".tool", { hasText: "own44" }).count() === 0);
  await box.fill(""); await box.press("?"); await page.locator(".help").waitFor(); await shot("console-help"); await page.keyboard.press("Escape"); await page.locator(".help").waitFor({ state: "detached" });
  await box.fill("/status"); await page.keyboard.press("Enter"); await page.locator(".picker", { hasText: dir }).waitFor(); await shot("console-status"); await page.keyboard.press("Escape"); await page.locator(".composer").waitFor();
  // it thinks when needed, always, or never
  await page.getByRole("button", { name: "thinks if needed" }).click(); await page.getByRole("button", { name: "thinks first" }).click(); await page.getByRole("button", { name: "fast", exact: true }).click(); await page.getByRole("button", { name: "thinks if needed" }).waitFor();
  await page.setViewportSize({ width: 900, height: 560 }).catch(() => {}); await page.waitForTimeout(300); await shot("console-small");
  ai.close(); return x;
};
// The app on an iPhone, next to the same app on the Mac.
// Everything that came with 0.18: plans, comments, the background, the side, suggestions, the record, going back, long text, the status line and themes.
// A big wish in the simple view: only what is finished and what comes next, and the steps in one line. Old settings move to the terminal look once.
scenarios.simple = async (started) => {
  const dir = project({ "README.md": "# Bakery\n" }); let part = 0;
  const NAMES = ["Start page", "Security", "Themes"], ai = await mock((text, last, body) => {
    if (/^You split work into parts/.test(body.messages[0].content)) return "GOAL: A website for a bakery\n1. Start page | The bread with prices\n2. Security | A login\n3. Themes | Dark and light";
    if (last.role !== "tool" && part < 3) { const n = part++; return [["write_file", { path: `${NAMES[n].split(" ")[0].toLowerCase()}.html`, content: `<h1 class="top">${NAMES[n]}</h1>\n` }]]; }
    return "It works.";
  });
  const x = await launch("simple", dir, { layout: "ai", look: undefined, simple: undefined, theme: "dark", editMode: "auto", trust: true, providers: [ai.provider], activeProvider: "qwen" }, started), { page, until, shot } = x;
  const saved = async () => (await page.evaluate(() => window.umbra.invoke("settings:get", []))).value; assert.equal((await saved()).theme, "terminal"); assert.equal((await saved()).simple, true);
  await page.getByLabel("Message", { exact: true }).fill("make me a big website for my bakery with a start page and security and themes"); await page.keyboard.press("Enter");
  await page.getByText(/themes (are|is) finished/i).waitFor(); await until("idle", async () => await page.getByRole("button", { name: "Send" }).count() === 1);
  const said = await page.locator(".messages").innerText(); assert.match(said, /start page is finished[\s\S]*security[\s\S]*security is finished[\s\S]*themes/i);
  for (const n of ["start", "security", "themes"]) assert.ok(existsSync(path.join(dir, `${n}.html`)), n);
  assert.equal(await page.locator(".tool").count(), 0); assert.ok(await page.locator(".fold").count() >= 3); await shot("simple");
  await page.locator(".fold > button").first().click(); await page.locator(".tool", { hasText: "start.html" }).waitFor(); await shot("simple-open");
  // full screen has no window buttons, so the first line keeps no room for them
  const say = (full) => x.app.evaluate(({ webContents }, v) => { for (const w of webContents.getAllWebContents()) w.send("window:full", v); }, full);
  await say(true); await page.locator(".titlebar.full").waitFor(); assert.equal(await page.locator(".titlebar.mac").count(), 0); await say(false); await page.locator(".titlebar.full").waitFor({ state: "detached" });
  ai.close(); return x;
};
scenarios.console = async (started) => {
  const dir = project({ ...FILES, "test/math.test.js": "// checks\n" }), PLAN = "Subtracting will work.\n\n1. Change `src/math.ts`: minus in place of plus.\n2. Read it once more.";
  const edit = [["edit_file", { path: "src/math.ts", old_text: "return a + b", new_text: "return a - b" }]]; let slow; const wait = new Promise((r) => { slow = r; });
  const ai = await mock(async (text, last) => {
    if (last.role !== "tool" && /asks on the side/.test(text)) return "On the side: it is math.ts.";
    if (last.role === "tool" && /return a \+ b/.test(last.content) && !/Edit|edited|written/i.test(last.content)) return PLAN;
    if (last.role === "tool") return /still runs as number/.test(last.content) ? "It runs in the background, so I went on." : /said no and wrote/.test(last.content) ? "I left it alone, as you said." : /has ended/.test(last.content) ? "It ended." : "Subtracting works now.";
    if (/^Check your work/.test(text)) return "Everything is there.";
    if (/wait for the file/.test(text)) return [["update_plan", { steps: [{ title: "Wait for it", status: "in_progress" }, { title: "Go on", status: "pending" }] }], ["run_command", { command: "echo waiting; while [ ! -f go.txt ]; do sleep 0.1; done; echo finished", reason: "Wait" }]];
    if (/I agree with your plan/.test(text)) return edit;
    if (/What I say about it/.test(text)) return PLAN.replace("Read it once more", "Run the tests");
    if (/make it subtract/.test(text)) return [["read_file", { path: "src/math.ts" }]];
    if (/Exported by|line 119/.test(text)) return "That was a lot of text.";
    if (/remove the readme/.test(text)) return [["run_command", { command: "rm README.md", reason: "Asked" }]];
    return "Hello there.";
  });
  const x = await launch("console", dir, { layout: "ai", trust: true, providers: [ai.provider], activeProvider: "qwen" }, started), { page, until, shot } = x, box = page.getByLabel("Message", { exact: true }), set = (patch) => page.evaluate((p) => window.umbra.invoke("settings:set", [p]), patch);
  const idle = () => until("idle", async () => await page.getByRole("button", { name: "Send" }).count() === 1), ask = async (t) => { await box.fill(t); await page.keyboard.press("Enter"); }, math = () => readFileSync(path.join(dir, "src/math.ts"), "utf8");
  // plan mode: nothing changes, a no with words makes a new plan, a yes does the work
  await box.focus(); for (let i = 0; i < 3; i++) await page.keyboard.press("Shift+Tab"); await page.getByRole("button", { name: "plan mode" }).waitFor();
  await ask("make it subtract"); await page.getByText("The plan is ready").waitFor(); await shot("plan"); assert.match(math(), /a \+ b/);
  await page.waitForTimeout(800); await page.keyboard.press("3"); await page.getByLabel("Comment").fill("run the tests too"); await shot("plan-comment"); await page.keyboard.press("Enter");
  await page.locator(".reply", { hasText: "Run the tests" }).waitFor(); await page.getByText("You said: run the tests too").waitFor(); await page.getByText("The plan is ready").waitFor(); await page.waitForTimeout(800); await page.keyboard.press("1");
  await page.locator(".reply", { hasText: /^Subtracting works now/ }).waitFor(); await page.getByText("You agreed to the plan").waitFor(); assert.match(math(), /a - b/); await page.getByRole("button", { name: "On its own" }).waitFor(); await idle();
  // the grey suggestion: Tab takes it
  await until("a suggestion", async () => await box.getAttribute("placeholder") === "Run the tests"); await shot("suggestion"); await box.focus(); await page.keyboard.press("Tab"); assert.equal(await box.inputValue(), "Run the tests");
  // Esc twice clears the box, and with an empty box goes back
  await page.keyboard.press("Escape"); await page.getByText("esc again to clear").waitFor(); await page.keyboard.press("Escape"); assert.equal(await box.inputValue(), ""); await page.keyboard.press("ArrowUp"); assert.equal(await box.inputValue(), "Run the tests"); await box.fill("");
  await page.keyboard.press("Escape"); await page.keyboard.press("Escape"); await page.getByRole("dialog", { name: "Rewind" }).waitFor(); await shot("rewind"); await page.keyboard.press("Enter"); await page.locator(".picker", { hasText: "The files and the chat" }).waitFor(); await shot("rewind-how"); await page.keyboard.press("1");
  await until("back in the box", async () => await box.inputValue() === "make it subtract"); assert.match(math(), /a \+ b/); assert.equal(await page.locator(".user").count(), 0); await box.fill("");
  // a command goes to the background, the steps can be hidden, and a question on the side is answered meanwhile
  await ask("wait for the file"); await page.locator(".todo").waitFor(); await page.getByRole("button", { name: "to run in the background" }).waitFor(); await page.keyboard.press("Control+t"); await page.getByText("0 of 2 steps done").waitFor(); assert.equal(await page.locator(".todo").count(), 0); await page.keyboard.press("Control+t"); await page.locator(".todo").waitFor();
  await ask("/btw which file was it?"); await page.locator(".aside", { hasText: "On the side: it is math.ts." }).waitFor(); await shot("aside"); await page.keyboard.press("Escape"); await page.locator(".aside").waitFor({ state: "detached" });
  await page.keyboard.press("Alt+b"); await page.locator(".reply", { hasText: "I went on" }).waitFor(); await page.getByRole("button", { name: "1 in the background" }).click(); await page.locator(".picker", { hasText: "running for" }).waitFor(); await page.keyboard.press("Enter"); await page.locator(".job", { hasText: "waiting" }).waitFor(); await shot("background"); await page.keyboard.press("Escape");
  await idle(); writeFileSync(path.join(dir, "go.txt"), ""); await page.locator(".note", { hasText: /Background command 1 ended \(Exit code 0\)/ }).waitFor(); assert.ok(!ai.bodies.some((b) => JSON.stringify(b.messages).includes("On the side")), "the side leaves no trace");
  // a comment with a no
  await set({ trust: false }); await ask("remove the readme"); await page.getByText("Do you want to run this?").waitFor(); await page.waitForTimeout(800); await page.keyboard.press("ArrowUp"); await page.keyboard.press("Tab"); await page.getByLabel("Comment").waitFor(); await page.keyboard.type("keep it 1"); assert.equal(await page.getByLabel("Comment").inputValue(), "keep it 1"); await shot("comment"); await page.keyboard.press("Enter"); await page.locator(".reply", { hasText: "I left it alone" }).waitFor(); assert.ok(existsSync(path.join(dir, "README.md"))); await idle();
  // long text that is pasted is one short line, and the AI gets all of it
  await box.focus(); await page.evaluate(() => { const d = new DataTransfer(); d.setData("text/plain", Array.from({ length: 120 }, (_, i) => `line ${i}`).join("\n")); document.activeElement.dispatchEvent(new ClipboardEvent("paste", { clipboardData: d, bubbles: true, cancelable: true })); });
  assert.equal(await box.inputValue(), "[Pasted text #1 +120 lines]"); await shot("pasted"); await page.keyboard.press("Enter"); await page.locator(".user", { hasText: "[Pasted text #1 +120 lines]" }).waitFor(); await page.locator(".reply", { hasText: "a lot of text" }).waitFor(); await idle(); assert.ok(JSON.stringify(ai.bodies.at(-1).messages.at(-1)).includes("line 119"));
  // the record has every line and can be searched
  await page.keyboard.press("Control+e"); const record = page.getByRole("region", { name: "Full record" }); await record.locator(".user", { hasText: "line 119" }).waitFor(); await page.keyboard.press("/"); await page.getByLabel("Search the record").waitFor(); await page.keyboard.type("waiting"); await record.getByText(/^\d of [2-9]$/).waitFor(); const first = await record.getByRole("status").innerText(); await page.keyboard.press("Enter"); await page.keyboard.press("n"); assert.notEqual(await record.getByRole("status").innerText(), first); await shot("record"); await page.keyboard.press("g"); await until("top", async () => await record.locator(".messages").evaluate((e) => e.scrollTop) === 0); await page.keyboard.press("?"); await record.getByText("previous, next message of yours").waitFor(); await page.keyboard.press("q"); await record.waitFor({ state: "detached" });
  // the status line and the themes
  await box.focus(); await ask("/statusline"); await page.locator(".picker button", { hasText: "Folder, model and memory" }).click(); await page.locator(".statusline", { hasText: `${path.basename(dir)}  ` }).waitFor(); assert.match(await page.locator(".statusline").innerText(), /  mock  \d+% of memory used$/);
  for (const [name, bg] of [["Light", "rgb(255, 255, 255)"], ["Light, for colour blindness", "rgb(255, 255, 255)"], ["Dark, for colour blindness", "rgb(0, 0, 0)"], ["Dark", "rgb(0, 0, 0)"]]) { await ask("/theme"); await page.getByLabel("Filter").fill(name); await page.locator(".picker button").filter({ has: page.getByText(name, { exact: true }) }).click(); await until(name, async () => await page.locator(".body.ai").evaluate((e) => getComputedStyle(e).backgroundColor) === bg); await page.waitForTimeout(250); await shot(`theme-${name.replace(/\W+/g, "-").toLowerCase()}`); }
  await ask("/theme"); await page.getByRole("dialog", { name: "Theme" }).waitFor(); await page.keyboard.type("white"); await page.keyboard.press("Enter"); await until("light", async () => await page.locator(".body.ai").evaluate((e) => getComputedStyle(e).backgroundColor) === "rgb(255, 255, 255)"); await ask("/settings"); await page.getByRole("tab", { name: "Appearance" }).click(); await page.getByRole("radiogroup", { name: "Theme", exact: true }).waitFor(); await shot("light-settings");
  ai.close(); slow(); return x;
};
scenarios.phone = async (started) => {
  const dir = project(FILES), two = project({ "two.txt": "second" }), bin = temp("bin"), name = path.basename(dir);
  writeFileSync(path.join(bin, "claude"), `#!${process.execPath}
const fs = require("fs"), a = process.argv.slice(2), { url, headers } = JSON.parse(fs.readFileSync(a[a.indexOf("--mcp-config") + 1], "utf8")).mcpServers.umbra;
console.log("fake claude in " + process.cwd()); process.stdin.setRawMode(true); let line = "";
process.stdin.on("data", async (d) => { for (const c of String(d)) if (c === "\\r") { console.log("you said " + line); if (line === "ask") { const r = await (await fetch(url, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "control_app", arguments: { action: "run_in_terminal", target: "rm two.txt" } } }) })).json(); console.log("result " + JSON.stringify(r).slice(0, 60)); } line = ""; } else line += c; });
`, { mode: 0o755 });
  let release; const gate = new Promise((r) => { release = r; });
  let asked = "";
  const ai = await mock(async (text, last) => {
    // it has to see a file before it may replace it
    if (last.role !== "tool" && /quick aside/.test(text)) return "Aside: two files.";
    if (last.role !== "tool" && /What I say about it/.test(text)) return "A better plan with blue.\n\n1. Make `style.css` blue.\n2. Look at the page.";
    if (last.role !== "tool" && /I agree with your plan/.test(text)) return "The planned work is done.";
    if (last.role !== "tool" && /colour the page/.test(text)) return "The page gets a colour.\n\n1. Change `style.css`.\n2. Look at the page.";
    if (last.role !== "tool" && /hold on a moment/.test(text)) return [["run_command", { command: "echo holding; sleep 30", reason: "Wait" }]];
    if (last.role === "tool" && /still runs as number/.test(last.content)) return "It goes on in the background.";
    if (last.role === "tool" && String(last.content).includes("already exists")) return [["write_file", { path: "package.json", content: '{ "name": "phone" }\n' }]];
    if (last.role === "tool") { if (asked.includes("slowly")) await gate; return "All **done**. See `src/math.ts`."; }
    asked = text;
    if (text.includes("slowly")) return [["update_plan", { steps: [{ title: "Make the theme", status: "completed" }, { title: "Start on the backend", status: "in_progress" }] }]];
    if (text.includes("delete")) return [["run_command", { command: "rm README.md", reason: "You asked for it" }]];
    if (text.includes("edit")) return [["write_file", { path: "package.json", content: '{ "name": "phone" }\n' }]];
    if (text.includes("not marked")) return "The backend is done too.";
    return "Hello from your Mac.";
  });
  const port = 20000 + Math.floor(Math.random() * 12000);
  const x = await launch("phone", dir, { layout: "ai", recents: [two], providers: [ai.provider, { ...ai.provider, id: "other", name: "Other" }], activeProvider: "qwen" }, started, { PATH: `${bin}:${process.env.PATH}` }, { "phones.json": JSON.stringify({ port }) }), { page, menu, until, shot } = x;
  await page.locator(".chat-empty").first().waitFor();
  // turned on in Settings, which shows the code
  await menu("phone.open"); await page.getByText("Allow my iPhone").waitFor(); assert.equal(await fetch(`http://127.0.0.1:${port}/`).then(() => true, () => false), false);
  await page.getByRole("switch", { name: "Allow my iPhone" }).click(); await page.locator(".pairing svg path").waitFor(); const code = (await page.locator(".pairing .code").innerText()).trim(); await shot("phone-settings");
  await page.getByRole("tab", { name: "Anywhere: Cloudflare" }).click(); await page.getByText("Your own website, on Cloudflare").waitFor(); await shot("phone-away"); await page.getByRole("tab", { name: "Anywhere: Tailscale" }).click(); await page.getByText("Connect the two with Tailscale").waitFor(); await page.getByRole("tab", { name: "At home" }).click();
  const browser = await chromium.launch(); x.browser = browser;
  const context = await browser.newContext({ ...devices["iPhone 15"] }), p = await context.newPage(), url = `http://127.0.0.1:${port}/`; p.setDefaultTimeout(12000); x.phone = p;
  p.on("pageerror", (e) => x.problems.push(`phone: ${e.stack}`));
  const snap = async (n, q = p) => { if (shots) { await q.waitForTimeout(260); await q.screenshot({ path: path.join(shots, `iphone-${n}.png`) }); } };
  const say = async (t) => { await p.getByLabel("Message", { exact: true }).fill(t); await p.getByRole("button", { name: "Send" }).click(); };
  const into = async (n) => { await p.locator(".project", { hasText: n }).locator(".name").click(); await p.locator(".where", { hasText: n }).waitFor(); }, back = async () => { await p.getByRole("button", { name: "All projects" }).click(); await p.locator(".home").waitFor(); };
  const switchAi = async (n) => { await p.getByRole("button", { name: "Menu" }).click(); await p.locator(".line-row", { hasText: "Switch AI" }).click(); if (n) await p.locator(".sheet .line-row", { hasText: n }).click(); };
  // a newer version is offered; only the packaged app on a Mac can really take it
  const offer = (v) => x.app.evaluate(({ webContents }, s) => { for (const w of webContents.getAllWebContents()) w.send("update:changed", s); }, { able: true, version: "9.9.9", file: "Umbra-9.9.9-mac-arm64.zip", show: true, step: "idle", blocked: false, ...v });
  await offer({}); await page.locator(".update-card", { hasText: "Umbra 9.9.9 is ready" }).waitFor(); await shot("update"); await page.locator(".update-card").getByRole("button", { name: "Update and restart" }).click(); await page.getByText("There is no newer Umbra to install").waitFor(); await offer({ show: false }); await page.locator(".update-card").waitFor({ state: "detached" });
  await p.goto(url); await p.getByText("Connect to your Mac").waitFor(); await snap("pair");
  await p.getByLabel("Code").fill("ABCDEFGH"); await p.getByRole("button", { name: "Connect" }).click(); await p.getByText("This code is not right").waitFor();
  await p.getByLabel("Code").fill(code); await p.getByRole("button", { name: "Connect" }).click(); await p.locator(".project", { hasText: name }).waitFor(); await snap("home"); await into(name); await p.locator(".hello h1", { hasText: "Qwen" }).waitFor(); await snap("chat");
  await page.locator(".device.online", { hasText: "iPhone" }).waitFor(); await shot("phone-connected");
  // both show the same conversation, whoever writes
  await say("hello"); await p.locator(".reply", { hasText: "Hello from your Mac." }).waitFor(); await page.locator(".reply", { hasText: "Hello from your Mac." }).waitFor({ state: "attached" });
  await page.evaluate(() => window.umbra.invoke("ai:send", [{ text: "hello again", mode: "agent", turn: "mac1", attachments: [] }])); await p.locator(".user", { hasText: "hello again" }).waitFor(); await until("two replies", async () => await p.locator(".reply").count() === 2);
  // a plan, live updates, and a phone that joins in the middle
  await say("build it slowly"); await p.locator(".todo", { hasText: "Start on the backend" }).waitFor(); await p.locator(".activity").waitFor(); await snap("working");
  await p.getByLabel("Message", { exact: true }).fill("hello for later"); await p.getByRole("button", { name: "Send" }).click(); await p.locator(".queued").waitFor(); await p.locator(".queued").click(); assert.equal(await p.getByLabel("Message", { exact: true }).inputValue(), "hello for later"); await p.getByLabel("Message", { exact: true }).fill("");
  await p.reload(); await p.locator(".todo", { hasText: "Start on the backend" }).waitFor(); await p.getByRole("button", { name: "Stop" }).waitFor(); release(); await p.locator(".reply", { hasText: "The backend is done too." }).waitFor();
  // a question is answered on the phone, and goes away on the Mac
  await say("delete the file README.md"); await p.getByText("Do you want to run this?").waitFor(); await page.locator(".approval").first().waitFor({ state: "attached" }); await snap("question"); await p.getByRole("button", { name: /^(\d\.)?\s*No\b/ }).click(); await until("answered", async () => !(await page.locator(".approval").count())); assert.ok(existsSync(path.join(dir, "README.md")));
  await until("idle", async () => await p.getByRole("button", { name: "Send" }).count() === 1);
  // an edit to a protected file waits; it is read and accepted on the phone
  await say("edit the package"); await p.locator(".review").click(); await p.locator(".change .edited .add", { hasText: "phone" }).waitFor(); await snap("edits");
  await p.getByRole("button", { name: "Accept" }).click(); await until("written", () => readFileSync(path.join(dir, "package.json"), "utf8").includes("phone")); await p.getByRole("button", { name: "Undo" }).click(); await until("undone", () => readFileSync(path.join(dir, "package.json"), "utf8").includes("demo"));
  // files
  await p.getByRole("button", { name: "files", exact: true }).click(); await p.locator(".line-row", { hasText: "src" }).click(); await p.locator(".line-row", { hasText: "math.ts" }).click(); await p.locator(".code", { hasText: "export function add" }).waitFor(); await snap("file"); await p.getByRole("button", { name: "Ask about it" }).click(); await p.locator(".chips", { hasText: "math.ts" }).click();
  // a real terminal, which the Mac shows too
  await p.getByRole("button", { name: "terminal", exact: true }).click(); await p.getByRole("button", { name: "Open a terminal" }).click(); await p.getByLabel("Type a command").fill("echo phone$((20+1)); tput cols"); await p.keyboard.press("Enter");
  await until("output", async () => /phone21/.test(await p.locator(".xterm-rows").innerText())); await snap("terminal"); assert.ok((await page.evaluate(() => window.umbra.invoke("remote:status", []))).value.on);
  // Claude Code, with its question
  await p.getByRole("button", { name: "Menu" }).click(); await snap("menu"); await p.getByRole("button", { name: "Close" }).click(); await switchAi(); await snap("ais"); await p.locator(".sheet .line-row", { hasText: "Claude Code" }).click(); await p.locator(".hello").getByRole("button", { name: "Start" }).click();
  const screen = () => p.locator(".xterm-rows").innerText(); await until("claude", async () => /fake claude/.test(await screen()));
  await p.getByLabel("Message Claude Code").fill("ask"); await p.keyboard.press("Enter"); await p.locator(".question").waitFor(); await snap("claude"); await p.getByRole("button", { name: /^(\d\.)?\s*No\b/ }).click(); await until("claude told", async () => /result/.test(await screen())); await until("no dialog left on the Mac", async () => !(await page.locator(".dialog").count()));
  // another project opens for the phone only; the Mac stays where it is
  await back(); await p.locator(".session", { hasText: "hello" }).waitFor(); await snap("projects"); await into(path.basename(two));
  assert.ok((await x.app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0].getTitle())).startsWith(name));
  await p.getByRole("button", { name: "files", exact: true }).click(); await p.locator(".line-row", { hasText: "two.txt" }).waitFor();
  // Together, on the smallest iPhone, and after the network was gone
  await p.getByRole("button", { name: "chat", exact: true }).click(); await switchAi("Together"); await p.setViewportSize({ width: 320, height: 568 }); await snap("small");
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.querySelector(".composer").getBoundingClientRect().bottom <= innerHeight + 1));
  await page.evaluate(() => window.umbra.invoke("remote:set", [{ on: false }])); await p.getByText("Reconnecting to your Mac").waitFor(); await page.evaluate(() => window.umbra.invoke("remote:set", [{ on: true }])); await p.getByText("Reconnecting to your Mac").waitFor({ state: "detached" });
  // from the start screen: straight into a chat, a new one with a message, and back by swiping
  await p.setViewportSize({ width: 393, height: 659 }); await p.goBack(); await p.locator(".project", { hasText: name }).locator(".session").first().click(); await p.locator(".where", { hasText: name }).waitFor(); await p.locator(".reply").first().waitFor(); await back();
  await p.locator(".to").click(); await p.locator(".sheet .line-row", { hasText: name }).click(); await say("hello from the start"); await p.locator(".where", { hasText: name }).waitFor(); await p.locator(".user", { hasText: "hello from the start" }).waitFor(); await until("a new chat", async () => await p.locator(".user").count() === 1); await until("idle", async () => await p.getByRole("button", { name: "Send" }).count() === 1);
  // commands: "/" lists them, "!" runs one on the Mac, "@" adds a file
  await p.getByLabel("Message", { exact: true }).fill("/"); await p.getByRole("option", { name: /new/ }).first().waitFor(); await snap("slash"); await p.getByLabel("Message", { exact: true }).fill("/perm"); await p.getByRole("option").first().click(); await p.locator(".sheet").waitFor(); await p.getByRole("button", { name: "Close" }).click();
  await say("! echo own$((40+4))"); await p.locator(".tool", { hasText: "own44" }).waitFor(); await snap("own"); await back(); assert.equal(await p.locator(".home .chips").count(), 0); await into(name);
  await p.getByLabel("Message", { exact: true }).fill("look at @math"); await p.getByRole("option", { name: /math/ }).click(); await p.locator(".chips", { hasText: "math.ts" }).click();
  // what came with 0.18: a plan with a comment, a question on the side, the background, the search, long text, going back and themes
  const mbox = p.getByLabel("Message", { exact: true }), rest = () => until("idle", async () => await p.getByRole("button", { name: "Send" }).count() === 1), command = async (c) => { await mbox.fill(c); await p.getByRole("option").first().click(); };
  await command("/plan"); await p.locator(".quick .mode", { hasText: "plan mode" }).waitFor(); await say("colour the page"); await p.getByText("The plan is ready").waitFor(); await p.waitForTimeout(500); await p.getByRole("button", { name: /keep planning/ }).click(); await p.getByLabel("Comment").fill("make it blue"); await snap("plan"); await p.getByRole("button", { name: /Plan again/ }).click();
  await p.locator(".reply", { hasText: "A better plan with blue." }).waitFor(); await p.getByText("The plan is ready").waitFor(); await p.waitForTimeout(500); await p.getByRole("button", { name: /work on its own/ }).click(); await p.locator(".reply", { hasText: "The planned work is done." }).waitFor(); await rest(); await p.locator(".quick .mode", { hasText: "on its own" }).waitFor();
  await say("/btw quick aside?"); await p.locator(".side", { hasText: "Aside: two files." }).waitFor(); await snap("aside"); await p.getByRole("button", { name: "Close" }).click(); assert.equal(await p.locator(".messages", { hasText: "two files" }).count(), 0);
  await say("hold on a moment"); await p.getByRole("button", { name: "to the background" }).click(); await p.locator(".reply", { hasText: "It goes on in the background." }).waitFor(); await rest(); await command("/background"); await p.locator(".sheet .line-row", { hasText: "echo holding" }).click(); await p.locator(".sheet .job", { hasText: "holding" }).waitFor(); await snap("background"); await p.getByRole("button", { name: "Stop it" }).click(); await p.getByRole("button", { name: "Stop it" }).waitFor({ state: "detached" }); await p.getByRole("button", { name: "Close" }).click();
  await command("/find"); await p.getByLabel("Find in this chat").fill("holding"); await p.locator(".find").getByText(/^\d+ of \d+$/).waitFor(); await snap("find"); await p.getByRole("button", { name: "Close search" }).click();
  await mbox.focus(); await p.evaluate(() => { const d = new DataTransfer(); d.setData("text/plain", "a\nb\nc\nd\ne"); document.activeElement.dispatchEvent(new ClipboardEvent("paste", { clipboardData: d, bubbles: true, cancelable: true })); }); assert.match(await mbox.inputValue(), /^\[Pasted text #1 \+5 lines\]$/); await mbox.fill("");
  await command("/rewind"); await p.locator(".sheet .line-row", { hasText: "hold on a moment" }).click(); await p.locator(".sheet .line-row", { hasText: "Only the chat" }).click(); await until("back", async () => await mbox.inputValue() === "hold on a moment"); assert.equal(await p.locator(".user", { hasText: "hold on a moment" }).count(), 0); await mbox.fill("");
  await command("/theme"); await p.getByRole("radio", { name: "Light", exact: true }).waitFor(); await snap("themes"); await p.getByRole("radio", { name: "Light", exact: true }).click(); await until("light", async () => await p.evaluate(() => document.documentElement.dataset.theme) === "light"); await until("light on the Mac", async () => await page.evaluate(() => document.documentElement.dataset.theme) === "light"); await snap("light"); await p.getByRole("button", { name: "Close" }).click(); await p.getByRole("button", { name: "Menu" }).click(); await snap("light-menu"); await p.getByRole("button", { name: "Close" }).click();
  // from the Home Screen an iPhone says a height without its status bar, and the page still reaches the bottom
  { const home = await browser.newContext({ ...devices["iPhone 14"], viewport: { width: 390, height: 797 }, screen: { width: 390, height: 844 }, storageState: await context.storageState() }), q = await home.newPage(), cdp = await home.newCDPSession(q);
    await q.addInitScript(() => Object.defineProperty(navigator, "standalone", { value: true })); await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: 47, bottom: 34 } });
    await q.goto(url); await q.locator(".home .tray").waitFor(); const tall = () => q.evaluate(() => document.getElementById("root").getBoundingClientRect().height); assert.equal(await tall(), 844); await snap("installed", q);
    await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: 0, bottom: 34 } }); await q.reload(); await q.locator(".home .tray").waitFor(); assert.equal(await tall(), 797); await home.close(); }
  // removed: out at once
  const { devices: [d] } = (await page.evaluate(() => window.umbra.invoke("remote:status", []))).value; await page.evaluate((id) => window.umbra.invoke("remote:remove", [id]), d.id); await p.getByText("Connect to your Mac").waitFor();
  await context.close(); await browser.close(); ai.close(); return x;
};

// The phone sends a new version, Umbra takes its place and starts again, and the phone is connected again. Only the Mac's own tools are stand-ins.
if (process.platform === "linux" && process.env.UMBRA_BIN) scenarios.update = async (started) => {
  const dir = project(FILES), away = temp("mac"), port = 20000 + Math.floor(Math.random() * 12000), url = `http://127.0.0.1:${port}/`, tool = (n, text) => writeFileSync(path.join(away, n), `#!/bin/sh\n${text}\n`, { mode: 0o755 });
  mkdirSync(path.join(away, "Downloads")); mkdirSync(path.join(away, "Umbra.app/Contents/MacOS"), { recursive: true }); writeFileSync(path.join(away, "Umbra.app/Contents/old"), "");
  tool("ditto", 'exec unzip -q "$3" -d "$4"'); tool("plutil", 'for f; do :; done; exec cat "$f"'); tool("codesign", "exit 0"); tool("rm", 'exec /bin/rm "$@"');
  const pack = (v, start) => {
    const at = temp("new"), app = path.join(at, "Umbra.app/Contents"); mkdirSync(path.join(app, "MacOS"), { recursive: true }); execFileSync("sh", ["-c", `head -c 9000000 /dev/urandom > '${app}/data'`]);
    writeFileSync(path.join(app, "Info.plist"), JSON.stringify({ CFBundleIdentifier: "dev.umbra.editor", CFBundleShortVersionString: v, CFBundleExecutable: "Umbra" })); writeFileSync(path.join(app, "MacOS/Umbra"), start, { mode: 0o755 });
    execFileSync("zip", ["-qry", `Umbra-${v}-mac-arm64.zip`, "Umbra.app"], { cwd: at }); return path.join(at, `Umbra-${v}-mac-arm64.zip`);
  };
  const next = pack("99.0.0", `#!/bin/sh\necho $$ > '${away}/pid'\necho "$@" > '${away}/args'\nUMBRA_TRY_VERSION=99.0.0 exec '${process.env.UMBRA_BIN}' --no-sandbox "$@"\n`);
  const ai = await mock(async () => "Hello from your Mac.");
  const x = await launch("update", dir, { layout: "code", providers: [ai.provider], activeProvider: "qwen" }, started, { UMBRA_TRY_UPDATES: away }, { "phones.json": JSON.stringify({ port }) }), { page, menu, until } = x;
  await page.locator(".tree-row", { hasText: "src" }).waitFor();
  const { value: how } = await page.evaluate(() => window.umbra.invoke("keys:set", ["anthropic", "sk-only-in-memory"])); assert.equal(how.state ?? how, "session");
  await menu("phone.open"); await page.getByRole("switch", { name: "Allow my iPhone" }).click(); const code = (await page.locator(".pairing .code").innerText()).replace("-", "").trim(); await page.keyboard.press("Escape");
  const browser = await chromium.launch(); x.browser = browser; x.end = () => { try { process.kill(Number(readFileSync(path.join(away, "pid"), "utf8"))); } catch { /* not started, or ended */ } };
  const p = await (await browser.newContext({ ...devices["iPhone 15"] })).newPage(); p.setDefaultTimeout(15000); x.phone = p; p.on("pageerror", (e) => x.problems.push(`phone: ${e.stack}`));
  const snap = async (n) => { if (shots) { await p.waitForTimeout(260); await p.screenshot({ path: path.join(shots, `iphone-${n}.png`) }); } };
  await p.goto(`${url}#${code}`); await p.locator(".project").first().waitFor();
  const into = async (n) => { await p.locator(".project", { hasText: n }).locator(".name").click(); await p.locator(".where", { hasText: n }).waitFor(); }, back = async () => { await p.getByRole("button", { name: "All projects" }).click(); await p.locator(".home").waitFor(); };
  const switchAi = async (n) => { await p.getByRole("button", { name: "Menu" }).click(); await p.locator(".line-row", { hasText: "Switch AI" }).click(); if (n) await p.locator(".sheet .line-row", { hasText: n }).click(); };
  // a file that is not saved yet; nobody is at the Mac to answer a question about it
  await page.locator(".tree-row", { hasText: "src" }).click(); await page.locator(".tree-row", { hasText: "math.ts" }).click(); await page.locator(".monaco-editor").first().waitFor(); await type(page, "// typed on the Mac\n");
  await p.getByRole("button", { name: "This phone" }).click(); await p.locator(".line-row", { hasText: "Update Umbra" }).click(); await snap("update");
  const old = path.join(temp("old"), "Umbra-0.1.0-mac-arm64.zip"); writeFileSync(old, "x"); await p.getByLabel("New version").setInputFiles(old); await p.getByText("This is Umbra 0.1.0").waitFor();
  // the network breaks in the middle
  let broken = 0; await p.route("**/api/update?at=4000000", (r) => broken++ > 1 ? r.continue() : r.abort());
  const { pid } = x.app.process(), gone = new Promise((r) => x.app.process().once("exit", r)); const seen = [["Waiting for your Mac", "sending"], [/Checking Umbra 99|Restarting with Umbra 99|Umbra is restarting with 99/, "restarting"]].map(([t, n]) => p.getByText(t).first().waitFor().then(() => shots && p.screenshot({ path: path.join(shots, `iphone-update-${n}.png`) })));
  await Promise.all([p.getByLabel("New version").setInputFiles(next), ...seen]); await gone;
  await p.getByText("Umbra was updated to 99.0.0").waitFor({ timeout: 40000 }); assert.ok(broken > 1); assert.notEqual(Number(readFileSync(path.join(away, "pid"), "utf8")), pid);
  await into(path.basename(dir)); await p.locator(".hello h1", { hasText: "Qwen" }).waitFor(); assert.match(readFileSync(path.join(dir, "src/math.ts"), "utf8"), /typed on the Mac/); assert.ok(!existsSync(path.join(away, "Umbra.app/Contents/old")));
  assert.ok(!existsSync(path.join(x.data, "handover"))); assert.match(readFileSync(path.join(away, "args"), "utf8"), /--handover=/);
  // it works on, with the key that was never on the disk
  await p.getByLabel("Message", { exact: true }).fill("hello"); await p.getByRole("button", { name: "Send" }).click(); await p.locator(".reply", { hasText: "Hello from your Mac." }).waitFor(); await snap("updated");
  await switchAi(); await p.getByText("Not set up on your Mac: OpenAI").waitFor(); await p.locator(".line-row", { hasText: "claude-opus" }).waitFor();
  await browser.close(); ai.close(); return x;
};

// Umbra's website (the folder web), run by Cloudflare's own local runtime. Needs `npm install` in web first.
scenarios.site = async (started) => {
  const dir = project(FILES), name = path.basename(dir), port = 20000 + Math.floor(Math.random() * 12000), store = temp("site"), pushed = [], certs = temp("cert"), seen = [];
  const url = `http://localhost:${port + 1}/`, run = async () => {
    const child = spawn(path.join(root, "web/node_modules/.bin/wrangler"), ["dev", "--port", String(port + 1), "--ip", "127.0.0.1", "--persist-to", store, "--show-interactive-dev-session=false"], { cwd: path.join(root, "web"), detached: true, stdio: "ignore", env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "1" } });
    for (let i = 0; i < 150; i++) { if (await fetch(`${url}__umbra/status`).then((r) => r.ok, () => false)) return () => new Promise((r) => { child.once("exit", r); process.kill(-child.pid); }); await new Promise((r) => setTimeout(r, 200)); }
    process.kill(-child.pid); throw new Error("The website did not start");
  };
  let stop = await run();
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=test", "-keyout", path.join(certs, "k"), "-out", path.join(certs, "c")], { stdio: "ignore" });
  // the phone maker's notification service
  const front = https.createServer({ key: readFileSync(path.join(certs, "k")), cert: readFileSync(path.join(certs, "c")) }, (req, res) => { const body = []; req.on("data", (d) => body.push(d)).on("end", () => { pushed.push({ headers: req.headers, size: Buffer.concat(body).length }); res.writeHead(201).end(); }); });
  await new Promise((r) => front.listen(0, "127.0.0.1", r));
  const net = [`--host-resolver-rules=MAP fcm.googleapis.com 127.0.0.1:${front.address().port}`, "--ignore-certificate-errors", "--no-proxy-server"];
  let release; const gate = new Promise((r) => { release = r; });
  const ai = await mock(async (text) => { seen.push(text); if (text.includes("slowly")) await gate; return "Hello from your Mac."; });
  const x = await launch("site", dir, { layout: "ai", providers: [ai.provider], activeProvider: "qwen" }, started, { HTTPS_PROXY: "", https_proxy: "", HTTP_PROXY: "", http_proxy: "" }, {
    "phones.json": JSON.stringify({ port }),
  }, net), { page, menu, until, shot } = x;
  await page.locator(".chat-empty").first().waitFor(); await menu("phone.open"); await page.getByRole("switch", { name: "Allow my iPhone" }).click();
  // before the Mac is connected the website says what to do
  const first = await fetch(url); assert.equal(first.status, 503); assert.match(await first.text(), /Now connect your Mac/); assert.equal((await fetch(`${url}api/hello`)).status, 503);
  // its logo and app settings are there without the Mac, for a page that is put on the Home Screen early
  for (const f of ["icon.png", "apple-touch-icon.png"]) { const res = await fetch(url + f); assert.equal(res.status, 200); assert.equal(res.headers.get("content-type"), "image/png"); assert.ok((await res.arrayBuffer()).byteLength > 2000); }
  assert.equal((await (await fetch(`${url}app.webmanifest`)).json()).display, "standalone");
  if (shots) { const b = await chromium.launch({ args: ["--no-proxy-server"] }), q = await (await b.newContext(devices["iPhone 15"])).newPage(); await q.goto(url); assert.ok(await q.evaluate(() => document.images[0].naturalWidth === 180)); await q.screenshot({ path: path.join(shots, "iphone-waiting.png") }); await b.close(); }
  await page.getByRole("tab", { name: "Anywhere: Cloudflare" }).click(); await page.getByLabel("Website address").fill(url); await page.getByRole("button", { name: "Connect", exact: true }).click();
  await page.locator(".pairing .address", { hasText: `localhost:${port + 1}` }).waitFor(); await shot("phone-cloud");
  // it now belongs to this Mac
  assert.deepEqual(await (await fetch(`${url}__umbra/status`)).json(), { umbra: 1, claimed: true, mine: false });
  assert.equal((await fetch(`${url}__umbra/mac`, { headers: { "sec-websocket-protocol": `umbra, ${"x".repeat(43)}` } })).status, 400);
  await new Promise((ok, no) => { const w = new WebSocket(`${url.replace("http", "ws")}__umbra/mac`, ["umbra", "x".repeat(43)]); w.onopen = () => no(new Error("another Mac got in")); w.onerror = () => ok(); });
  const code = (await page.locator(".pairing .code").innerText()).replace("-", "").trim();
  const local = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/_proxy$/i.test(k))), browser = await chromium.launch({ args: net, env: local }); x.browser = browser;
  const context = await browser.newContext({ ...devices["iPhone 15"], permissions: ["notifications"] }), p = await context.newPage(); p.setDefaultTimeout(12000); x.phone = p;
  p.on("pageerror", (e) => x.problems.push(`phone: ${e.stack}`));
  const snap = async (n) => { if (shots) { await p.waitForTimeout(300); await p.screenshot({ path: path.join(shots, `iphone-${n}.png`) }); } };
  // The browser's own subscription would need the real service; everything after it is real.
  await context.addInitScript(() => {
    try { Object.defineProperty(navigator, "standalone", { value: true }); } catch { /* there already */ }
    if (!window.PushManager) return;
    const at = "https://fcm.googleapis.com/fcm/send/x", make = () => ({ toJSON: () => ({ endpoint: at, keys: { p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", auth: "BTBZMqHH6r4Tts7J_aSIgg" } }), unsubscribe: async () => { localStorage.removeItem("sub"); return true; } });
    PushManager.prototype.getSubscription = async () => localStorage.getItem("sub") ? make() : null; PushManager.prototype.subscribe = async () => { localStorage.setItem("sub", "1"); return make(); };
    Notification.requestPermission = async () => "granted"; Object.defineProperty(Notification, "permission", { get: () => "granted" });
  });
  await p.goto(`${url}#${code}`);
  const into = async (n) => { await p.locator(".project", { hasText: n }).locator(".name").click(); await p.locator(".where", { hasText: n }).waitFor(); }, back = async () => { await p.getByRole("button", { name: "All projects" }).click(); await p.locator(".home").waitFor(); };
  const switchAi = async (n) => { await p.getByRole("button", { name: "Menu" }).click(); await p.locator(".line-row", { hasText: "Switch AI" }).click(); if (n) await p.locator(".sheet .line-row", { hasText: n }).click(); };
  await into(name); await p.locator(".hello h1", { hasText: "Qwen" }).waitFor(); assert.equal(new URL(p.url()).hash, "");
  const [cookie] = await context.cookies(url); assert.ok(cookie.secure && cookie.httpOnly && cookie.sameSite === "Strict");
  await p.getByText("Know when it is done").waitFor(); await snap("tip"); await p.locator(".tip").getByRole("button", { name: "Turn on" }).click(); await p.locator(".tip").waitFor({ state: "detached" });
  await until("a first notification", () => pushed.length === 1); assert.match(pushed[0].headers.authorization, /^vapid t=.+, k=/); assert.equal(pushed[0].headers["content-encoding"], "aes128gcm");
  await p.getByRole("button", { name: "Menu" }).click(); await p.locator(".line-row", { hasText: "This phone" }).click(); await p.locator(".switch.on").waitFor(); await snap("this-phone"); await p.getByRole("button", { name: "Close" }).click();
  // a picture goes into the project and to the AI
  await p.getByLabel("Photo", { exact: true }).setInputFiles(path.join(root, "src/phone/icon.png")); await p.locator(".chips", { hasText: ".jpg" }).waitFor(); await snap("photo");
  await p.getByLabel("Message", { exact: true }).fill("put this photo on my page"); await p.getByRole("button", { name: "Send" }).click(); await p.locator(".reply", { hasText: "Hello from your Mac." }).waitFor();
  assert.equal(readdirSync(path.join(dir, "photos")).length, 1); assert.ok(seen.some((t) => /<picture path="photos\/.+\.jpg">/.test(t)));
  assert.equal(pushed.length, 1); // it was looking
  // away: a notification says when the AI is done
  await p.getByLabel("Message", { exact: true }).fill("build it slowly"); await p.getByRole("button", { name: "Send" }).click(); await until("asked", () => seen.some((t) => t.includes("slowly")));
  await until("streaming", async () => (await p.locator(".activity").count()) === 1); await p.goto("about:blank"); await page.locator(".device:not(.online)", { hasText: "iPhone" }).waitFor(); await x.app.evaluate(({ powerMonitor }) => { powerMonitor.getSystemIdleTime = () => 100; }); release(); await until("a notification", () => pushed.length === 2);
  await p.goto(`${url}?go=${encodeURIComponent(dir)}`); await p.locator(".where", { hasText: name }).waitFor(); assert.equal(new URL(p.url()).search, "");
  // a real terminal through the website, and more than fits into one message
  await p.getByRole("button", { name: "terminal", exact: true }).click(); await p.getByRole("button", { name: "Open a terminal" }).click(); await p.getByLabel("Type a command").fill("seq 1 90000 | tail -n 60000; echo far$((40+2))"); await p.keyboard.press("Enter");
  await until("output", async () => /far42/.test(await p.locator(".xterm-rows").innerText()));
  // a piece of a new version, as large as they get
  assert.match(await p.evaluate(async () => (await (await fetch("/api/update?at=0", { method: "POST", headers: { "content-type": "application/octet-stream" }, body: new Uint8Array(4000000) })).json()).error), /Choose the file again/);
  // the website restarts: both sides come back by themselves
  await stop(); await p.getByText("Reconnecting to your Mac").waitFor(); stop = await run(); await p.getByText("Reconnecting to your Mac").waitFor({ state: "detached", timeout: 40000 });
  // the Mac is gone: the app still opens and says so
  await page.getByRole("button", { name: "Disconnect", exact: true }).click(); await page.getByText("Your own website, on Cloudflare").waitFor();
  await p.reload(); await p.getByText("Your Mac does not answer").waitFor(); await p.getByRole("link", { name: "Open over Wi-Fi" }).waitFor(); await snap("away"); const away = await (await fetch(url)).text(); assert.match(away, /Your Mac does not answer/);
  await page.getByRole("button", { name: "Connect", exact: true }).click(); await p.locator(".where", { hasText: name }).waitFor();
  // no internet at all: the same app opens from what it kept, and goes on over the home network, signed in
  await stop(); stop = async () => {}; await p.reload(); await p.getByRole("link", { name: "Open over Wi-Fi" }).click(); await into(name);
  const at = new URL(p.url()); assert.equal(at.protocol, "http:"); assert.equal(at.port, String(port)); assert.equal(at.hash, ""); await snap("over-wifi");
  await p.getByLabel("Message", { exact: true }).fill("hello at home"); await p.getByRole("button", { name: "Send" }).click(); await until("answer at home", () => seen.some((t) => t.includes("hello at home")));
  assert.equal((await page.evaluate(() => window.umbra.invoke("remote:status", []))).value.devices.length, 1); // still one phone
  await context.close(); await browser.close(); await stop(); front.closeAllConnections(); front.close(); ai.close(); return x;
};

// Themes, and Settings as a page of its own.
scenarios.looks = async (started) => {
  const ai = await mock(async (text, last) => last.role === "tool" ? "Done. `add` now has a **comment**." : text.includes("comment") ? [["edit_file", { path: "src/math.ts", old_text: "  return a + b;", new_text: "  // plus\n  return a + b;" }]] : "Hello."), dir = project(FILES);
  const x = await launch("looks", dir, { layout: "ai", editMode: "auto", recents: [dir], providers: [ai.provider], activeProvider: "qwen" }, started), { page, menu, until, shot, app, data } = x;
  const ask = async (t) => { await page.getByLabel("Message", { exact: true }).fill(t); await page.keyboard.press("Enter"); }, saved = () => JSON.parse(readFileSync(path.join(data, "settings.json"), "utf8"));
  const ground = (sel = ".body.ai") => page.locator(sel).evaluate((e) => getComputedStyle(e).backgroundColor), rgb = (hex) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(", ")})`;
  await page.locator(".hail").waitFor(); await page.waitForTimeout(300); await shot("looks-start");
  await ask("add a comment"); await page.getByText("now has a").first().waitFor(); await page.locator(".edited .add").first().waitFor();
  // Settings take the whole window and leave everything behind them as it was
  await menu("settings.open"); await page.getByRole("heading", { name: "Appearance" }).waitFor(); assert.equal(await page.locator(".body.ai").isVisible(), false); await page.waitForTimeout(200); await shot("looks-appearance");
  const themes = page.getByRole("radiogroup", { name: "Theme", exact: true }).getByRole("radio"); assert.ok(await themes.count() >= 30, "many themes");
  for (const [name, id, bg] of [["Nord", "nord", "#2e3440"], ["Paper", "paper", "#f7f1e3"], ["Phosphor", "phosphor", "#030a04"], ["Dracula", "dracula", "#282a36"], ["Solarized Light", "solarized-light", "#fdf6e3"], ["Ember", "ember", "#140d0a"], ["Sakura", "sakura", "#fdf2f5"]]) {
    await page.getByRole("radio", { name, exact: true }).click(); await until(name, async () => await ground(".settings") === rgb(bg)); assert.equal(saved().theme, id);
    if (["nord", "paper"].includes(id)) await shot(`looks-appearance-${id}`);
    await page.keyboard.press("Escape"); await page.locator(".body.ai").waitFor(); assert.equal(await ground(), rgb(bg)); await page.waitForTimeout(60); await shot(`looks-chat-${id}`); await menu("settings.open"); await page.locator(".settings").waitFor();
  }
  await page.getByRole("button", { name: "light", exact: true }).click(); assert.ok(await page.getByRole("radio", { name: "Paper" }).isVisible()); assert.equal(await page.getByRole("radio", { name: "Nord" }).count(), 0); await page.getByRole("button", { name: "all", exact: true }).click();
  // an accent colour goes with every theme
  const tone = () => page.locator(".settings [role=tab].active").evaluate((e) => getComputedStyle(e).color), before = await tone(); await page.getByRole("radio", { name: "Green", exact: true }).click(); await until("accent", async () => await tone() !== before); assert.equal(saved().accent, "green"); await page.getByRole("radio", { name: "The theme's own" }).click(); await until("own accent", async () => await tone() === before);
  // like the device: one theme for its light and one for its dark mode
  await page.getByRole("switch", { name: "Like the device" }).click(); await page.getByRole("radio", { name: "Mint" }).click(); await page.getByRole("radio", { name: "Tokyo Night" }).click(); await page.emulateMedia({ colorScheme: "light" }); await until("light mode", async () => await ground(".settings") === rgb("#f1f8f3")); await page.emulateMedia({ colorScheme: "dark" }); await until("dark mode", async () => await ground(".settings") === rgb("#1a1b26")); await shot("looks-auto"); await page.emulateMedia({ colorScheme: null });
  await page.getByRole("switch", { name: "Like the device" }).click(); await page.getByRole("radio", { name: "Dark", exact: true }).click();
  // text size, search, and every page
  await page.getByRole("button", { name: "Larger text" }).click(); await page.getByRole("button", { name: "Larger text" }).click(); await until("text size", async () => await page.locator(".chat.tty").evaluate((e) => getComputedStyle(e).fontSize) === "15px"); await page.getByRole("button", { name: "Smaller text" }).click(); await page.getByRole("button", { name: "Smaller text" }).click();
  await page.getByLabel("Find a setting").fill("secret"); await page.locator(".settings-hits button", { hasText: "Protected files" }).click(); await page.getByRole("heading", { name: "Permissions" }).waitFor(); await page.locator(".setting.found", { hasText: "Protected files" }).waitFor();
  for (const name of ["Chat", "Permissions", "AI providers", "Prompts", "Tasks", "Editor", "iPhone", "About"]) { await page.getByRole("tab", { name, exact: true }).click(); await page.getByRole("heading", { name, exact: true, level: 1 }).waitFor(); await page.waitForTimeout(120); await shot(`looks-settings-${name.replace(" ", "-").toLowerCase()}`); const wide = await page.locator(".settings-body").evaluate((e) => e.scrollWidth - e.clientWidth); assert.ok(wide <= 0, `${name} is ${wide}px too wide`); }
  // opening something else puts them away
  await page.getByRole("tab", { name: "Appearance" }).click(); await menu("view.explorer"); await page.locator(".tree-row", { hasText: "hello.py" }).click(); await page.locator(".view-line").first().waitFor(); await shot("looks-files");
  await page.evaluate(() => window.umbra.invoke("settings:set", [{ theme: "latte", dayTheme: "bad", accent: "nonsense" }])).then((r) => { assert.equal(r.value.theme, "latte"); assert.equal(r.value.dayTheme, "light"); assert.equal(r.value.accent, ""); });
  await menu("palette.commands"); await page.locator(".palette-item").first().waitFor(); await page.waitForTimeout(200); await shot("looks-palette"); await page.keyboard.press("Escape"); await menu("view.layout"); await page.locator(".body.code").waitFor(); await page.waitForTimeout(300); await shot("looks-code");
  await page.evaluate(() => window.umbra.invoke("settings:set", [{ theme: "gruvbox" }])); await menu("editor.zoomIn"); await page.waitForTimeout(300); await shot("looks-code-gruvbox"); await menu("folder.close"); await page.locator(".welcome").waitFor(); await page.waitForTimeout(200); await shot("looks-welcome-gruvbox"); await menu("settings.open"); await page.getByRole("radio", { name: "Dark", exact: true }).click(); await page.keyboard.press("Escape"); await page.locator(".welcome").waitFor(); await page.waitForTimeout(200); await shot("looks-welcome");
  // the window starts in the theme's own background, before the page is there
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "dark"); ai.close(); return x;
};

const wanted = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(scenarios);
const results = await Promise.all(wanted.map(async (name) => {
  const started = Date.now(); let x;
  const guard = setTimeout(() => { console.error(`${name}: stuck`); process.exit(1); }, 100000);
  try {
    await scenarios[name]((v) => x = v);
    if (x.problems.length) throw new Error(x.problems.join("\n"));
    console.log(`ok   ${name} (${((Date.now() - started) / 1000).toFixed(1)}s)`); return true;
  } catch (error) { if (shots) { await x?.page.screenshot({ path: path.join(shots, `FAIL-${name}.png`) }).catch(() => {}); await x?.phone?.screenshot({ path: path.join(shots, `FAIL-${name}-iphone.png`) }).catch(() => {}); } console.log(`FAIL ${name}: ${error.stack}`); return false; }
  finally { clearTimeout(guard); x?.end?.(); await x?.browser?.close().catch(() => {}); await Promise.race([x?.app.evaluate(({ app }) => app.exit(0)).catch(() => {}), new Promise((r) => setTimeout(r, 2000))]); }
}));
process.exit(results.every(Boolean) ? 0 : 1);
