import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Agent } from "../src/main/ai/agent";
import { ChangeStore } from "../src/main/ai/changes";
import { Guide, namesTheWeb, notTheWeb } from "../src/main/ai/guide";
import { createProvider } from "../src/main/ai/provider";
import { namedIn, opensSite, shortcut } from "../src/main/ai/shortcut";
import { Git } from "../src/main/git";
import { DEFAULTS } from "../src/main/settings";
import { Workspace } from "../src/main/workspace";
import type { Intent } from "../src/shared/guide";
import type { AgentEvent, UiAction } from "../src/shared/types";
import { fakeServer, openaiCall, openaiText, tempDir } from "./helpers";

const MODEL = path.join(process.cwd(), "src/main/ai/guide.bin");
const guide = new Guide(MODEL);
const lines = (f: string) => readFileSync(path.join(process.cwd(), "guide", f), "utf8").split("\n").filter((l) => l.includes("|") && !l.startsWith("#")).map((l) => l.split("|").map((x) => x.trim()) as [Intent, string]);

test("Umbra's own model understands messages it was not trained on, fast", () => {
  for (const [file, least] of [["held-out.txt", 0.9], ["held-out-2.txt", 0.9], ["held-out-3.txt", 0.9], ["held-out-4.txt", 0.83]] as const) {
    const all = lines(file), read = all.map(([, t]) => guide.read(t)!), right = read.filter((r, i) => r.intent === all[i]![0]).length / all.length;
    const sure = read.map((r, i) => [r, all[i]![0]] as const).filter(([r]) => r.sure >= 0.7), good = sure.filter(([r, k]) => r.intent === k).length / sure.length;
    console.log(`${file}: ${(right * 100).toFixed(1)}% right, ${(sure.length / all.length * 100).toFixed(0)}% sure, of those ${(good * 100).toFixed(1)}% right`);
    assert.ok(right >= least, `${file} ${right}`);
  }
  const from = performance.now(); for (let i = 0; i < 100; i++) guide.read("make the header of my website blue and put the logo in the middle please"); const ms = (performance.now() - from) / 100;
  console.log(`${ms.toFixed(2)} ms for each message`); assert.ok(ms < 30);
});
test("general knowledge never goes to the internet, and fresh things do", () => {
  for (const x of ["what is the capital of japan", "how tall is the eiffel tower", "who was the first king of england", "how do volcanoes form", "what does a lawyer do", "how do airplanes stay in the air", "how do submarines go up and down", "who painted the starry night", "what is the biggest desert", "how many bones do humans have", "why do leaves turn red", "is coffee good for you", "what is a black hole", "how old was mozart when he died"]) assert.notEqual(guide.read(x)!.intent, "web", x);
  for (const x of ["whats the weather in riyadh tomorrow", "bitcoin price", "who won the match yesterday", "latest news about apple", "search the web for a nice font", "cheap flights to cairo", "is the pharmacy open now"]) assert.equal(guide.read(x)!.intent, "web", x);
});
test("it says that it cannot read another language, so the older rules decide", () => {
  for (const x of ["ما هو الطقس اليوم", "這是什麼", "", "؟؟"]) assert.equal(guide.read(x), null, x);
});
test("it learns from a correction, for alike messages too, and forgets when asked", () => {
  const file = path.join(tempDir({}), "learned.json"), g = new Guide(MODEL, file), was = g.read("bring the dashboard to life")!;
  g.learn("bring the dashboard to life", "run"); assert.equal(g.read("Bring the dashboard to life")!.intent, "run"); assert.equal(g.read("please bring the dashboard to life")!.intent, "run");
  assert.equal(g.read("make the header blue")!.intent, "change"); assert.equal(g.read("hello")!.intent, "talk"); // the rest stays
  assert.equal(statSync(file).mode & 0o777, 0o600); assert.equal(new Guide(MODEL, file).read("bring the dashboard to life")!.intent, "run");
  g.learn("bring the dashboard to life", "open", 0.5); assert.equal(g.read("bring the dashboard to life")!.intent, "run"); // seen counts less than said
  g.learn("what is the bitcoin price", "web", 1, true); assert.notEqual(g.read("what is the bitcoin price")!.intent, "web");
  g.forget(); assert.equal(g.learned, 0); assert.deepEqual(new Guide(MODEL, file).read("bring the dashboard to life"), was);
  writeFileSync(file, "{broken"); assert.equal(new Guide(MODEL, file).learned, 0);
  for (let i = 0; i < 420; i++) g.learn(`message number ${i}`, "open", i === 0 ? 1 : 0.5); assert.equal(g.learned, 400); assert.equal(g.read("message number 0")!.intent, "open");
});
test("what the user says about the internet", () => {
  for (const x of ["don't search the web", "I didn’t ask you to search", "stop googling", "why did you search the internet", "no need to look up anything"]) assert.ok(notTheWeb(x), x);
  for (const x of ["search the web for fonts", "don't change the website", "stop the web page", "look in my files"]) assert.ok(!notTheWeb(x), x);
  assert.ok(namesTheWeb("find a font online and add it")); assert.ok(!namesTheWeb("make the website blue")); assert.ok(!namesTheWeb("do it without the internet")); assert.ok(!namesTheWeb("open http://localhost:3000"));
});
test("simple requests become one step; anything open is left to the big model", () => {
  const files = ["index.html", "app.js", "assets/logo.png"], two = ["Bakery-new/index.html", "Bakery-new/a.css", "shop/index.html", "README.md"], go = (i: Intent, t: string, f = files, lastPage?: string) => { const s = shortcut(i, t, { files: f, settings: DEFAULTS, lastPage }); return s && [s.name, s.input.action ?? "", s.input.target ?? s.input.path ?? ""].filter(Boolean).join(" "); };
  assert.equal(go("open", "open the website please"), "control_app open_preview index.html"); assert.equal(go("open", "its a website open it"), "control_app open_preview index.html"); assert.equal(go("open", "open app.js"), "open_file app.js"); assert.equal(go("open", "show me logo.png"), "show_image assets/logo.png");
  assert.equal(go("open", "open the bakery website", two), "control_app open_preview Bakery-new/index.html"); assert.equal(go("open", "open the website", two), null); assert.equal(go("open", "open the website", two, "shop/index.html"), "control_app open_preview shop/index.html");
  // a slip of the fingers, and "the new one" among several
  const many = ["Bakery/index.html", "Bakery/about.html", "Bakery-backup/index.html", "work/Bakery v2/site/index.html", "shop/index.html"], pick = (t: string, times: Record<string, number> = {}, f = many) => shortcut("open", t, { files: f, settings: DEFAULTS, changed: (p) => times[p] ?? 1 })?.input.target ?? null;
  assert.equal(pick("open bakrey website"), "Bakery/index.html"); assert.equal(pick("open bakrey website its in this folder i want the new one", { "work/Bakery v2/site/index.html": 9, "shop/index.html": 20, "Bakery-backup/index.html": 30 }), "work/Bakery v2/site/index.html");
  assert.equal(pick("open the new bakery website", { "Bakery/index.html": 5 }), "Bakery/index.html"); assert.equal(pick("open the newest website", { "shop/index.html": 5 }), "shop/index.html"); assert.equal(pick("open the new bakery site", {}, ["Bakery/index.html", "Bakery-new/index.html"]), "Bakery-new/index.html");
  assert.equal(pick("open the new florist website"), null); assert.equal(pick("open the florist website"), null);
  for (const x of ["open bakrey website its in this folder i want the new one", "show me the shop site"]) assert.ok(opensSite(x), x); for (const x of ["open the google website", "why does the website open slowly?", "open the website and make it blue", "open spotify", "add a page to the site"]) assert.ok(!opensSite(x), x);
  for (const x of ["open the website and make it blue", "open the contact page", "don't open the website", "open the thing from yesterday"]) assert.equal(go("open", x), null, x);
  assert.equal(go("share", "put it online only on my wifi so i can access it from my iphone"), "control_app share_wifi index.html"); assert.equal(go("share", "put the shop on my wifi", two), "control_app share_wifi shop/index.html"); assert.equal(go("share", "put it on my wifi", two), null); assert.equal(go("share", "add a page and put it on my wifi"), null);
  assert.equal(go("unshare", "stop sharing the website"), "control_app stop_sharing");
  assert.equal(go("ui", "hide the terminal i dont want to see it"), "control_app hide terminal"); assert.equal(go("ui", "i want to see the terminal"), "control_app show terminal"); assert.equal(go("ui", "close all tabs"), "control_app close_all_tabs"); assert.equal(go("ui", "make the text bigger"), "control_app set fontSize=15"); assert.equal(go("ui", "set the font size to 18"), "control_app set fontSize=18"); assert.equal(go("ui", "turn off word wrap"), "control_app set wordWrap=false"); assert.equal(go("ui", "open settings"), "control_app show settings");
  assert.equal(go("mac", "turn off spotify"), "control_app quit_app Spotify"); assert.equal(go("mac", "can you open google chrome for me"), "control_app open_app Google Chrome"); assert.equal(go("mac", "close all my apps"), null);
  assert.equal(go("project", "switch to the bakery project"), "control_app switch_project bakery"); assert.equal(go("project", "go to my other project"), null);
  assert.equal(go("change", "make it blue"), null); assert.deepEqual(namedIn("what does App.js do?", files), ["app.js"]);
});

async function chat(handlers: Parameters<typeof fakeServer>[0], o: { files?: Record<string, string>; ui?: (a: UiAction) => string } = {}) {
  const ws = new Workspace(tempDir(o.files ?? { "index.html": "<h1>Hi</h1>", "app.js": "1" })), server = await fakeServer(handlers), events: AgentEvent[] = [], ui: UiAction[] = [], g = new Guide(MODEL);
  const changes = new ChangeStore(ws, { protectedPatterns: () => [], isDirty: () => false, trash: async () => {}, onUpdate: () => {} });
  const agent = new Agent({ ws, git: new Git(ws), changes, settings: () => DEFAULTS, dirtyFiles: () => [], local: () => true, identity: () => ({ name: "Local", instructions: "", memory: "" }), remember: () => {}, guide: () => g,
    share: { start: async (_r, page) => ({ url: "http://192.168.1.5:8080/", name: page }), stop: () => true },
    ui: async (a) => { ui.push(a); return o.ui?.(a) ?? "Done."; }, provider: () => createProvider({ id: "x", name: "X", kind: "openai", baseUrl: server.url, model: "m", effort: "medium" }, "k"), emit: (e) => { events.push(e); if (e.type === "approval") setImmediate(() => agent.decide(e.approval.id, "deny")); } });
  const bodies = () => server.requests.map((r) => r.body), tools = (i: number): string[] => (bodies()[i]?.tools ?? []).map((t: any) => t.function.name);
  return { g, ws, agent, ui, events, bodies, tools, server, ask: (text: string, intent?: Intent) => agent.send({ text, mode: "agent", attachments: [], ...(intent && { intent }) }), said: () => events.filter((e) => e.type === "text").map((e: any) => e.delta).join("") };
}
test("simple things in the app are done without asking the big model at all", async () => {
  const t = await chat([openaiText("It is a page.")]);
  await t.ask("open the website"); assert.deepEqual(t.ui.map((a: any) => [a.action, a.target]), [["open_preview", "index.html"]]); assert.match(t.said(), /index\.html\*\* is open/);
  await t.ask("put it on my wifi so i can open it on my iphone"); assert.match(t.said(), /http:\/\/192\.168\.1\.5:8080\//); await t.ask("stop sharing"); assert.match(t.said(), /not on the Wi-Fi any more/);
  await t.ask("hide the terminal"); assert.equal(t.bodies().length, 0); assert.ok(t.events.filter((e) => e.type === "end").every((e: any) => e.reason === "done"));
  await t.ask("what does this website do"); assert.equal(t.bodies().length, 1); t.server.close(); // and the conversation goes on normally
});
test("when a direct step fails, the big model hears why and takes over", async () => {
  const t = await chat([openaiCall("1", "list_files", {}), openaiText("There is no such project.")], { ui: () => { throw new Error("No known project matches"); } });
  await t.ask("switch to the falcon project"); assert.match(JSON.stringify(t.bodies()[0].messages), /No known project matches/); assert.match(t.said(), /no such project/); t.server.close();
});
test("work gets no web search, a question gets no tools, and a web question gets only the web", async () => {
  const t = await chat([openaiCall("1", "web_search", { query: "blue" }), openaiText("ok"), openaiText("Tokyo."), openaiText("Sunny."), openaiText("Because."), openaiText("Done.")]);
  await t.ask("make the header of the page blue"); assert.ok(t.tools(0).includes("edit_file")); assert.ok(!t.tools(0).includes("web_search")); assert.match(JSON.stringify(t.bodies()[0].messages.at(-1)), /<guide>[\s\S]*wants something in the project changed/);
  assert.match(JSON.stringify(t.bodies()[1].messages.at(-1)), /Not searched/); // it tried anyway
  const n = t.bodies().length; await t.ask("what is the capital of japan"); assert.deepEqual(t.tools(n), []); t.server.close();
  const w = await chat([openaiText("Sunny.")]); await w.ask("whats the weather in riyadh tomorrow"); assert.deepEqual(w.tools(0).sort(), ["read_page", "web_search"]); assert.ok(JSON.stringify(w.bodies()[0].messages).length < 1500); w.server.close();
});
test("a correction asks again the right way and is remembered; a complaint about searching too", async () => {
  const t = await chat([openaiText("a"), openaiText("b"), openaiText("c"), openaiText("d"), openaiText("e"), openaiText("f")]);
  await t.ask("whats new with the bakery", "explain"); assert.ok(t.tools(0).includes("read_file")); assert.ok(!t.tools(0).includes("web_search")); assert.equal(t.g.read("whats new with the bakery")!.intent, "explain");
  assert.deepEqual(t.events.find((e) => e.type === "understood"), { type: "understood", intent: "explain", sure: true, chosen: true });
  const n = t.bodies().length; await t.ask("latest news about coffee"); assert.ok(t.tools(n).includes("web_search")); await t.ask("i didn't ask you to search the internet"); assert.notEqual(t.g.read("latest news about coffee")!.intent, "web"); t.server.close();
});
