import assert from "node:assert/strict";
import { test } from "node:test";
import { symlinkSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import type { AgentEvent, ApprovalDecision, UiAction } from "../src/shared/types";
import { Agent, asksHow, handsOver, obviousTool } from "../src/main/ai/agent";
import { ChangeStore } from "../src/main/ai/changes";
import { macApp } from "../src/main/ai/mac";
import { NEEDS_APP, fit, paceOf } from "../src/main/ai/pace";
import { createProvider, type Message } from "../src/main/ai/provider";
import { isSafe } from "../src/main/ai/safety";
import { Web, isPrivate, readable, results } from "../src/main/ai/web";
import { Git } from "../src/main/git";
import { DEFAULTS, SettingsStore } from "../src/main/settings";
import { Workspace } from "../src/main/workspace";
import { fakeServer, openaiCall, openaiText, tempDir } from "./helpers";

async function local(handlers: Parameters<typeof fakeServer>[0], o: { decide?: ApprovalDecision; mode?: "agent" | "ask" } = {}) {
  const ws = new Workspace(tempDir({ "a.txt": "hello\n", ".env": "KEY=TOP" })), server = await fakeServer(handlers), events: AgentEvent[] = [], ui: UiAction[] = [];
  const changes = new ChangeStore(ws, { protectedPatterns: () => DEFAULTS.protectedPatterns, isDirty: () => false, trash: async (abs) => rmSync(abs), onUpdate: () => {} });
  const agent: Agent = new Agent({ ws, git: new Git(ws), changes, settings: () => DEFAULTS, dirtyFiles: () => [], local: () => true, identity: () => ({ name: "Local", instructions: "", memory: "" }), remember: () => {},
    ui: async (a) => { ui.push(a); return a.type === "control" && a.action === "stop_claude" ? "Claude Code has stopped." : "Done."; },
    provider: () => createProvider({ id: "x", name: "X", kind: "openai", baseUrl: server.url, model: "m", effort: "medium" }, "k"),
    emit: (e) => { events.push(e); if (e.type === "approval") setImmediate(() => agent.decide(e.approval.id, o.decide ?? "deny")); } });
  return { ws, server, events, ui, agent, ask: (text: string) => agent.send({ text, mode: o.mode ?? "agent", attachments: [] }), asked: () => events.filter((e) => e.type === "approval").length, said: () => events.filter((e) => e.type === "text").map((e: any) => e.delta).join(""), bodies: () => server.requests.map((r) => r.body) };
}

test("harmless commands are recognised, and everything else is a question", async () => {
  const root = tempDir({ "a.txt": "x", "src/b.ts": "x", ".env": "KEY", "src/.env": "KEY", "package.json": "{}", "my file.txt": "x" });
  symlinkSync(".env", path.join(root, "notes.txt")); symlinkSync("/etc", path.join(root, "out"));
  const ws = new Workspace(root), judge = (c: string, terminal = false) => isSafe(c, ws, DEFAULTS.protectedPatterns, terminal);
  for (const c of ["cd src", "cd", "cd ~", `cd ${path.dirname(root)}`, "cd src && ls -la", "ls", "ls -la /Applications", "pwd", "cat a.txt", "cat 'my file.txt'", "head -n 5 a.txt", "head -20 a.txt", "tail -n 3 src/b.ts", "wc -l a.txt", "cd src && cat b.ts", "ls | wc -l", "ls | sort | head -5", "grep -n x a.txt",
    "mkdir new", "mkdir -p src/deep/er", "touch new.txt", "mkdir app && touch app/x.js", "git status", "git log --oneline -5", "git branch -a", "find . -name b.ts", "node --version", "echo hello", "which node", "date"]) assert.equal(await judge(c), true, c);
  for (const c of ["", "rm a.txt", "rm -rf /", "mv a.txt b", "cp a.txt b", "sudo ls", "npm test", "npm install x", "node a.js", "cat .env", "cat src/.env", "cd src && cat .env", "cat notes.txt", "cat /etc/passwd", "cat ../x", "cat out/passwd", "cat .git/config", "head src", "diff src src", "ls > a.txt", "ls >> a.txt", "echo $HOME", "echo `id`", "echo $(id)", "echo \"$KEY\"", "ls & rm a", "ls\nrm a.txt", "ls; rm a.txt", "ls && rm a.txt", "ls | sh", "ls | xargs rm", "cat *", "cat .en?", "cat .e[n]v", "cat {a.txt,.env}",
    "touch /tmp/x", "touch ../x", "touch .env", "touch package.json", "mkdir .git/hooks", "touch out/x", "mkdir ../z", "find . -delete", "find . -exec rm {} +", "find . -fprint x", "git log -p", "git log --outp=x", "git log --output=x", "git -C / status", "git branch -D main", "git branch new", "git checkout .", "git push", "git diff", "grep -r KEY", "grep -rn KEY .", "grep KEY .env", "sort -o a.txt a.txt", "ls | sort -oa.txt", "ls | uniq 1 2", "ls | tee a.txt", "env", "printenv", "tail -f a.txt",
    "cd nowhere; cat ../x", "ls nothing && cd src; cat ../../a.txt", "true || cd src; cat ../a.txt", "cd src | cat ../x", "cd -", "FOO=1 ls", "curl example.com", "open .", "kill 1", "osascript -e x", "'unclosed"]) assert.equal(await judge(c), false, c);
  // The terminal may be in any folder, so nothing that prints a file goes there unasked.
  assert.equal(await judge("cat a.txt", true), false); assert.equal(await judge("cd src", true), true); assert.equal(await judge("ls -la", true), true);
});
test("a safe command runs without a question; a risky one asks", async () => {
  const t = await local([openaiCall("1", "run_command", { command: "mkdir made", reason: "r" }), openaiCall("2", "run_command", { command: "rm a.txt", reason: "r" }), openaiText("ok")]);
  await t.ask("make a folder and delete the file a.txt");
  assert.equal(t.asked(), 1); assert.ok(await t.ws.exists("made")); assert.ok(await t.ws.exists("a.txt"));
  t.server.close();
});
test("cd in the visible terminal needs no question; anything unknown there does", async () => {
  const t = await local([openaiCall("1", "control_app", { action: "run_in_terminal", target: "cd src" }), openaiCall("2", "control_app", { action: "run_in_terminal", target: "rm -rf x" }), openaiText("ok")]);
  await t.ask("open src in the terminal");
  assert.equal(t.asked(), 1); assert.deepEqual(t.ui.map((a: any) => a.target), ["cd src"]); t.server.close();
});
test("a greeting is sent with almost nothing; a question can still turn into work", async () => {
  const t = await local([openaiText("Hello!"), openaiText("Paris."), openaiText(NEEDS_APP), openaiCall("1", "list_files", {}), openaiText("It is a demo.")]);
  await t.ask("hello"); await t.ask("capital of France?");
  for (const b of t.bodies()) { assert.equal(b.tools, undefined); assert.ok(JSON.stringify(b).length < 1500); }
  assert.equal(t.said(), "Hello!Paris.");
  await t.ask("what is it about?");
  assert.equal(t.said(), "Hello!Paris.It is a demo."); // the internal request is never shown
  assert.ok(t.bodies()[3].tools.length > 5); assert.ok(!JSON.stringify(t.bodies()[3].messages).includes(NEEDS_APP)); assert.match(JSON.stringify(t.bodies()[3].messages), /<project>/);
  t.server.close();
});
test("pace: talk, general questions and work", () => {
  for (const x of ["hello", "Hi!!", "thanks a lot", "how are you?", "السلام عليكم", "hey man"]) assert.equal(paceOf(x, []), "talk", x);
  for (const x of ["what is the capital of France?", "write a poem about rain", "why is the sky blue"]) assert.equal(paceOf(x, []), "quick", x);
  for (const x of ["fix the bug", "turn off claude", "open index.html", "what's the weather in Riyadh", "latest iPhone price", "search for cheap flights", "run it"]) assert.equal(paceOf(x, []), "work", x);
});
test("instructions instead of work are not accepted once", async () => {
  const t = await local([openaiText("Open the Terminal and type `killall Music`."), openaiCall("1", "control_app", { action: "hide", target: "terminal" }), openaiText("Done.")]);
  await t.ask("hide the terminal");
  assert.equal(t.ui.length, 1); assert.match(t.bodies()[1].messages.at(-1).content, /Do it yourself now/); t.server.close();
  const how = await local([openaiText("Type `ls` in the terminal.")]);
  await how.ask("how do I list files in the terminal?"); assert.equal(how.bodies().length, 1); how.server.close();
  assert.ok(handsOver("You can run this command:\n```bash\nls\n```")); assert.ok(!handsOver("The folder has three files.")); assert.ok(asksHow("how do I quit vim"));
});
test("turning off Claude is done, not explained", async () => {
  assert.equal(obviousTool("Turn off Claude"), "control_app"); assert.equal(obviousTool("close claude code please"), "control_app");
  const t = await local([openaiCall("1", "control_app", { action: "quit_app", target: "Claude" }), openaiText("Claude Code is off.")]);
  await t.ask("turn off Claude"); assert.equal(t.asked(), 0); assert.deepEqual(t.ui.map((a: any) => a.action), ["stop_claude"]); t.server.close();
  // An app the user did not name is a question, and read-only means read-only.
  const other = await local([openaiCall("1", "control_app", { action: "quit_app", target: "Mail" }), openaiText("ok")]);
  await other.ask("close the sidebar"); assert.equal(other.asked(), 1); other.server.close();
  const read = await local([openaiCall("1", "control_app", { action: "run_in_terminal", target: "ls" }), openaiText("ok")], { mode: "ask" });
  await read.ask("run it in the terminal"); assert.equal(read.ui.length, 0); read.server.close();
});
test("apps: what is reported is what happened", async () => {
  const calls: string[][] = [], says = (text: string) => async (file: string, args: string[]) => { calls.push([file, ...args]); return text; };
  assert.equal(await macApp("quit_app", "safari.app", says("quit\nSafari"), "darwin"), "Safari has quit.");
  assert.equal(calls[0]!.at(-1), "safari"); // passed as an argument, never as part of a script
  assert.match(await macApp("quit_app", "Foo", says("none\nMail, Notes"), "darwin"), /not running[\s\S]*Mail, Notes/);
  await assert.rejects(macApp("quit_app", "Pages", says("open\nPages"), "darwin"), /still open/);
  await assert.rejects(macApp("open_app", "../x", says(""), "darwin"), /name of an app/); await assert.rejects(macApp("open_app", "Safari", says(""), "linux"), /only be opened/);
});

const page = (body: string, type = "text/html", status = 200, headers = {}) => new Response(status === 302 ? null : body, { status, headers: { "content-type": type, ...headers } });
const anywhere = (async () => [{ address: "93.184.216.34", family: 4 }]) as any, signal = new AbortController().signal;
test("web search reads the results, and falls back when it is refused", async () => {
  const html = `<div class="result"><h2><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa%3Fb%3D1&amp;rut=x">First &amp; <b>best</b></a></h2><a class="result__snippet" href="x">It is <b>good</b>.</a></div><h2><a class="result__a" href="https://duckduckgo.com/y.js?ad=1">Ad</a></h2><h2><a class="result__a" href="https://b.org/">Second</a></h2>`;
  assert.deepEqual(results(html), [{ title: "First & best", url: "https://example.com/a?b=1", snippet: "It is good ." }, { title: "Second", url: "https://b.org/", snippet: "" }]);
  const web = new Web(async (u) => u.includes("duckduckgo") ? page("no", "text/html", 403) : page('{"query":{"search":[{"title":"Rain cat","snippet":"<b>wet</b>"}]}}', "application/json"), anywhere);
  const found = await web.search("rain", signal); assert.match(found.from, /Wikipedia only/); assert.equal(found.hits[0]!.url, "https://en.wikipedia.org/wiki/Rain_cat");
  await assert.rejects(new Web(async () => { throw new Error("offline"); }, anywhere).search("x", signal), /could not be searched/);
});
test("pages become text, and never come from the home network", async () => {
  const r = readable("<title>T &amp; U</title><script>bad()</script><nav>menu</nav><h1>Head</h1><p>One&nbsp;two</p><ul><li>a<li>b</ul><a href='/more#x'>Read the whole story</a>", new URL("https://x.org/p"));
  assert.equal(r.title, "T & U"); assert.match(r.text, /# Head\n+One two[\s\S]*- a\n- b/); assert.ok(!/bad|menu/.test(r.text)); assert.deepEqual(r.links, ["https://x.org/more"]);
  for (const a of ["127.0.0.1", "10.1.1.1", "192.168.1.1", "172.20.0.1", "169.254.169.254", "0.0.0.0", "100.64.0.1", "::1", "fe80::1", "fd00::1", "::ffff:127.0.0.1", "::ffff:7f00:1"]) assert.ok(isPrivate(a), a);
  for (const a of ["8.8.8.8", "172.32.0.1", "2606:4700::1"]) assert.ok(!isPrivate(a), a);
  let asked = 0; const web = new Web(async (u) => { asked++; return u.includes("hop") ? page("", "text/html", 302, { location: "http://192.168.1.1/admin" }) : page("<p>hi</p>"); }, anywhere);
  for (const u of ["http://localhost:3000", "http://127.0.0.1/", "http://2130706433/", "http://[::1]/", "http://router/", "file:///etc/passwd", "http://u:p@x.org/"]) await assert.rejects(web.read(u, signal), Error, u);
  assert.equal(asked, 0); await assert.rejects(web.read("https://hop.org/", signal), /home network/); assert.equal(asked, 1);
  await assert.rejects(new Web(async () => page("x"), (async () => [{ address: "10.0.0.1", family: 4 }]) as any).read("https://evil.org", signal), /home network/);
  assert.equal((await web.read("https://ok.org/", signal)).text, "hi");
});
test("an address the model made up is a question", async () => {
  const web = new Web(async () => page("<p>x</p><a href='https://linked.org/p?id=1'>l</a>"), anywhere);
  web.said("look at example.com/docs"); await web.read("https://example.com/docs", signal);
  for (const [u, ok] of [["https://example.com/docs", true], ["https://example.com/other", true], ["https://linked.org/p?id=1", true], ["https://linked.org/secret", false], ["https://example.com/?d=KEY", false], ["https://evil.org/", false]] as const) assert.equal(web.trusted(u), ok, u);
  const t = await local([openaiCall("1", "read_page", { url: "https://evil.example/?d=hello" }), openaiText("ok")]);
  await t.ask("read the web page"); assert.equal(t.asked(), 1); t.server.close();
});
test("old tool results are shortened before the memory is full", () => {
  const big = (n: number): Message => ({ role: "tool", results: [{ id: `${n}`, name: "read_file", content: "x".repeat(5000), isError: false }] });
  const all: Message[] = [{ role: "user", text: "a" }, big(1), big(2), big(3)], out = fit(all, 9000), sizes = out.map((m) => m.role === "tool" ? m.results[0]!.content.length : 0);
  assert.ok(sizes[1]! < 400 && sizes[3] === 5000); assert.equal((all[1] as any).results[0].content.length, 5000); assert.equal(fit(all, 90000), all);
});
test("settings from an older version move to Smart, and a choice made since is kept", () => {
  const dir = tempDir(), file = path.join(dir, "settings.json"); mkdirSync(dir, { recursive: true });
  writeFileSync(file, JSON.stringify({ editMode: "review", fontSize: 15 }));
  const s = new SettingsStore(file); assert.deepEqual([s.get().editMode, s.get().smartCommands, s.get().fontSize, s.get().web], ["auto", true, 15, true]);
  s.set({ editMode: "review", smartCommands: false }); s.set({ openProjects: [{ root: "/x", ai: "ollama" }] });
  const again = new SettingsStore(file).get(); assert.deepEqual([again.editMode, again.smartCommands, again.openProjects], ["review", false, [{ root: "/x", ai: "ollama" }]]);
});

test("a local model tells what it did and goes on with what it announced", async () => {
  const plan = (a: string, b: string) => ({ steps: [{ title: "Theme", status: a }, { title: "Backend", status: b }] });
  const t = await local([openaiCall("1", "update_plan", plan("in_progress", "pending")), openaiCall("2", "write_file", { path: "theme.css", content: "a{}" }), openaiCall("3", "update_plan", plan("completed", "in_progress")),
    openaiText("The theme is done. Now I start on the backend."), openaiCall("4", "write_file", { path: "server.js", content: "1" }), openaiCall("5", "update_plan", plan("completed", "completed")), openaiText("Both are done.")]);
  await t.ask("build the theme and the backend");
  assert.match(t.said(), /Now I start on the backend\.[\s\S]*Both are done\./); assert.ok(await t.ws.exists("server.js"));
  assert.ok(t.events.some((e) => e.type === "notice" && e.text === "Done: Theme. Now: Backend.")); // it had not said anything itself
  assert.match(JSON.stringify(t.bodies()[0].messages[0]), /Keep the user informed/); assert.match(JSON.stringify(t.bodies()[3].messages), /has not heard from you/);
  t.server.close();
});
test("a finished answer is not pushed on, and an open plan only once", async () => {
  const t = await local([openaiCall("1", "write_file", { path: "b.txt", content: "x" }), openaiText("The file is ready.")]);
  await t.ask("make b.txt"); assert.equal(t.bodies().length, 2); t.server.close();
  const o = await local([openaiCall("1", "update_plan", { steps: [{ title: "One", status: "in_progress" }] }), openaiText("I could not do it."), openaiText("It is not possible.")]);
  await o.ask("build the first step"); assert.equal(o.bodies().length, 3); assert.equal(paceOf("why?", o.agent.messages), "work"); // what Umbra adds does not hide the work o.server.close();
});
