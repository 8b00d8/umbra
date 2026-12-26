// Drives the built app the way a person would. Needs Playwright: `node test/e2e.mjs [scenario...]`
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
const { _electron } = require("playwright");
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
async function launch(name, dir, settings = {}, onStart) {
  const data = temp("data");
  writeFileSync(path.join(data, "settings.json"), JSON.stringify(settings));
  const app = await _electron.launch({
    executablePath: process.env.UMBRA_BIN ?? require("electron"), args: [...(process.env.UMBRA_BIN ? [] : [root]), ...(dir ? [dir] : []), ...(process.platform === "linux" ? ["--no-sandbox"] : [])],
    env: { ...process.env, UMBRA_USER_DATA: data, SHELL: "/bin/bash" },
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
    assert.ok(await page.locator(".view-line span[class*=mtk]").evaluateAll((els) => new Set(els.map((e) => getComputedStyle(e).color)).size) > 3, "syntax colours");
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
    await row("index.html").click(); await menu("run.file");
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
      say("Renamed `add` to `sum` in `src/math.ts:1` and `src/app.ts`.\n\n1. **Two files** changed\n2. One added\n\n```ts\nsum(1, 2);\n```\n<img src=x onerror=alert(1)>"),
      calls(["read_file", { path: ".env" }]), say("I could not read it."),
      (res) => res.writeHead(400).end('{"error":{"message":"model exploded"}}'),
    ];
    let loaded = "mock-1";
    const ai = http.createServer((q, r) => { let b = ""; q.on("data", (d) => { b += d; }).on("end", () => { if (q.method === "GET") { const v = { "/v1/models": '{"data":[{"id":"mock-1"},{"id":"mock-2"}]}', "/api/v0/models": JSON.stringify({ data: ["mock-1", "mock-2"].map((id) => ({ id, type: "llm", state: id === loaded ? "loaded" : "not-loaded" })) }) }[q.url]; return r.writeHead(v ? 200 : 404).end(v); } bodies.push({ auth: q.headers.authorization, ...JSON.parse(b) }); (script.shift() ?? ((s) => s.writeHead(500).end()))(r); }); }).listen(0, "127.0.0.1");
    await new Promise((r) => ai.once("listening", r));
    const provider = { id: "mock", name: "Mock", kind: "openai", baseUrl: `http://127.0.0.1:${ai.address().port}/v1`, model: "", effort: "medium" };
    const x = await launch("assistant", dir, { providers: [provider], activeProvider: "mock" }, started), { page, menu, until, shot, data } = x;
    const ask = async (t) => { await page.getByLabel("Message", { exact: true }).fill(t); await page.keyboard.press("Enter"); };
    // no model yet: an honest failure
    await ask("hi"); await page.getByText("Choose a Mock model in Settings first.").waitFor();
    await page.locator(".end").getByRole("button", { name: "Open Settings" }).click();
    await page.getByPlaceholder("Paste your key").fill("sk-test-key"); await page.getByRole("button", { name: "Save key" }).click(); await page.getByText(/Key (saved, encrypted|kept until you quit)/).first().waitFor();
    for (const f of ["settings.json", "keys.json"]) if (existsSync(path.join(data, f))) assert.ok(!readFileSync(path.join(data, f), "utf8").includes("sk-test-key"));
    // the loaded model was found and chosen without being asked for
    await page.locator(".model", { hasText: "mock-1" }).waitFor(); await page.locator(".model-list .active", { hasText: "mock-1" }).getByText("Loaded").waitFor(); await shot("settings");
    loaded = "mock-2"; await page.locator(".model").click(); await page.getByRole("menuitem", { name: /mock-2.*loaded/ }).click(); await page.locator(".model", { hasText: "mock-2" }).waitFor();
    await menu("ai.new");
    // coordinated edit across files, reviewed before anything is written
    await page.locator(".tree-row", { hasText: "src" }).click(); await page.locator(".tree-row", { hasText: "app.ts" }).click(); await page.locator(".view-line", { hasText: "total" }).first().waitFor();
    await page.keyboard.press("Control+Home"); await page.keyboard.press("Shift+End"); await menu("ai.selection"); await page.locator(".composer .chip", { hasText: "app.ts:1" }).waitFor();
    await ask("Rename add to sum everywhere");
    await page.getByText("Run this command?").waitFor(); await page.getByText("3 changes to review").waitFor(); await page.getByText("1 of 3").waitFor();
    await page.getByText(/3 unapplied edits are not on disk/).waitFor(); assert.ok(read("src/app.ts").includes("add(1, 2)")); assert.ok(!existsSync(path.join(dir, "src/new.ts")));
    assert.equal(bodies[0].auth, "Bearer sk-test-key"); const sent = bodies[0].messages[1].content; for (const part of ["<project>", "Call list_files", '<selection path="src/app.ts" lines="1-1">', "Open file: src/app.ts"]) assert.ok(sent.includes(part), part);
    await page.locator(".change-name", { hasText: "src/app.ts" }).click(); await page.locator(".monaco-diff-editor .line-insert").first().waitFor(); await page.waitForTimeout(400); await shot("review");
    await page.getByRole("button", { name: "Reject src/new.ts" }).click(); await page.getByText("2 changes to review").waitFor();
    await page.getByRole("button", { name: "Accept edits and run" }).click(); await page.getByText("2 written to disk").waitFor();
    assert.ok(read("src/app.ts").includes("sum(1, 2)") && read("src/math.ts").includes("function sum") && !existsSync(path.join(dir, "src/new.ts")));
    await page.locator(".tool-head", { hasText: "Exit code 0" }).waitFor(); await page.locator(".codeblock").waitFor(); assert.equal(await page.locator(".md img").count(), 0);
    assert.match(bodies[3].messages.at(-1).content, /Exit code 0\n2/);
    // the open editor follows the file, and undo restores it
    await page.locator(".code-link, code.file-link", { hasText: "src/math.ts:1" }).click(); await page.locator(".view-line", { hasText: "function sum" }).waitFor(); await shot("chat");
    await page.getByRole("button", { name: /2 written to disk/ }).click(); await page.getByRole("button", { name: "Undo src/math.ts" }).click(); await until("undo", () => read("src/math.ts").includes("function add"));
    // secrets need permission; declining is respected
    await ask("what is my key?"); await page.getByText("Let the assistant read this file?").waitFor(); await page.getByRole("button", { name: "Don't allow" }).click(); await page.getByText("I could not read it.").waitFor(); assert.ok(!JSON.stringify(bodies).includes("TOPSECRET"));
    await ask("again"); await page.getByText("model exploded").waitFor(); await page.getByRole("button", { name: "Try again" }).waitFor();
    script.push(calls(["open_file", { path: "src/app.ts" }]), say("Opened it.")); await ask("go to app"); await page.locator(".tab.active", { hasText: "app.ts" }).waitFor(); await page.getByText("Opened it.").waitFor();
    // AI commit message and grey inline suggestion
    const reply = (t) => (s) => s.end(JSON.stringify({ choices: [{ message: { content: t } }] }));
    script.push(reply("Rename add to sum")); await menu("view.git"); await page.getByRole("button", { name: "Write message with AI" }).click(); await until("commit message", async () => await page.getByLabel("Commit message").inputValue() === "Rename add to sum");
    await page.evaluate(() => window.umbra.invoke("settings:set", [{ inlineCompletions: true }])); await menu("editor.zoomIn"); // zoom makes the UI re-read settings
    script.push(reply("completedByAi();"), reply("")); await page.locator(".tab", { hasText: "math.ts" }).last().click(); await page.keyboard.press("Control+End"); await type(page, "\nzz");
    await page.locator(".ghost-text, .ghost-text-decoration", { hasText: "completedByAi" }).first().waitFor(); await page.keyboard.press("Tab"); await page.locator(".view-line", { hasText: "zzcompletedByAi();" }).waitFor(); await menu("file.save");
    ai.closeAllConnections(); ai.close();
    return x;
  },

  async welcome(started) {
    const x = await launch("welcome", null, { recents: [project({ "a.txt": "x" })] }, started), { page, app, shot } = x;
    await page.getByRole("button", { name: /Open Folder/ }).waitFor(); await page.waitForTimeout(500); await shot("welcome");
    const target = project({ "opened.txt": "yes" });
    await app.evaluate(({ dialog }, p) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] }); }, target);
    await page.getByRole("button", { name: /Open Folder/ }).click(); await page.locator(".tree-row", { hasText: "opened.txt" }).click(); await page.locator(".view-line", { hasText: "yes" }).waitFor();
    // unsaved work blocks closing until the user decides
    await type(page, "more"); await page.locator(".tab.dirty").waitFor();
    await app.evaluate(({ dialog, BrowserWindow }) => { dialog.showMessageBoxSync = () => { globalThis.asked = true; return 0; }; BrowserWindow.getAllWindows()[0].close(); });
    for (let i = 0; i < 50 && !readFileSync(path.join(target, "opened.txt"), "utf8").includes("more"); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(readFileSync(path.join(target, "opened.txt"), "utf8").includes("more"));
    return x;
  },
};

const wanted = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(scenarios);
const results = await Promise.all(wanted.map(async (name) => {
  const started = Date.now(); let x;
  const guard = setTimeout(() => { console.error(`${name}: stuck`); process.exit(1); }, 100000);
  try {
    await scenarios[name]((v) => x = v);
    if (x.problems.length) throw new Error(x.problems.join("\n"));
    console.log(`ok   ${name} (${((Date.now() - started) / 1000).toFixed(1)}s)`); return true;
  } catch (error) { if (shots) await x?.page.screenshot({ path: path.join(shots, `FAIL-${name}.png`) }).catch(() => {}); console.log(`FAIL ${name}: ${error.stack}`); return false; }
  finally { clearTimeout(guard); await Promise.race([x?.app.evaluate(({ app }) => app.exit(0)).catch(() => {}), new Promise((r) => setTimeout(r, 2000))]); }
}));
process.exit(results.every(Boolean) ? 0 : 1);
