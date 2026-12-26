import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync, statSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { goesOn } from "../src/main/ai/agent";
import { addresses, ownHost, Remote } from "../src/main/remote";
import { DEFAULTS } from "../src/main/settings";
import { diff } from "../src/shared/diff";
import { tempDir } from "./helpers";

async function start() {
  const ui = tempDir({ "phone/index.html": "<p>phone</p>", "phone/app.js": "1", "secret.html": "SECRET" }), data = tempDir(), calls: unknown[][] = [];
  let log = "earlier output";
  const handler = (name: string) => (...a: any[]) => { calls.push([name, ...a]); return name === "chats:open" ? { meta: null, items: [] } : null; };
  const settings = { get: () => ({ ...DEFAULTS, recents: ["/known"] }), set: (p: unknown) => { calls.push(["set", p]); } };
  const app: any = {
    project: { ws: { root: "/known", info: { name: "known" } }, chats: { list: () => [] }, agent: { busy: true }, changes: { list: () => [] } }, ready: Promise.resolve(), settings, plan: [], asking: new Map([["q", { id: "q", kind: "command", detail: "rm x" }]]),
    terminals: { list: () => [{ id: "t1", kind: "shell", title: "zsh" }], log: (id: string) => id === "t1" ? log : null, resize: () => {}, held: new Map() },
    view: () => ({ meta: null, items: [{ kind: "text", text: "hi" }] }), groupView: () => ({ meta: null, rounds: [], busy: false }), tell: () => {}, handlers: new Proxy({}, { get: (_t, k) => handler(String(k)) }),
  };
  const main: any = { active: app, tabs: [{ root: "/known", space: app }], settings, keys: { get: () => "sk-very-secret" }, list: () => [{ root: "/known", name: "known", state: "idle" }], share: () => {}, spaceOf: () => app };
  const { default: fs } = await import("node:fs");
  fs.writeFileSync(path.join(data, "phones.json"), JSON.stringify({ port: 20000 + Math.floor(Math.random() * 30000), awake: false }));
  const remote = new Remote(data, path.join(ui, "phone"), main), status = await remote.set({ on: true }), base = `http://127.0.0.1:${status.port}`;
  const post = (url: string, body: unknown, headers: Record<string, string> = {}) => fetch(base + url, { method: "POST", headers: { "content-type": "application/json", origin: base, ...headers }, body: JSON.stringify(body) });
  const pair = async () => (await post("/api/pair", { code: remote.status().code, name: "iPhone" })).headers.get("set-cookie")!.split(";")[0]!;
  const call = async (cookie: string, channel: string, args: unknown[] = [], project = "/known") => (await post("/api/call", { project, channel, args }, { cookie })).json() as any;
  return { remote, data, base, post, pair, call, calls, app, setLog: (l: string) => { log = l; } };
}
/** Reads the first messages of a stream. */
async function stream(url: string, cookie: string, act: () => void, count: number): Promise<any[]> {
  const res = await fetch(url, { headers: { cookie } }), reader = res.body!.getReader(), found: any[] = []; let text = "", acted = false;
  while (found.length < count) {
    const { value, done } = await reader.read(); if (done) break;
    text += new TextDecoder().decode(value);
    for (let i; (i = text.indexOf("\n\n")) >= 0; text = text.slice(i + 2)) if (text.startsWith("data: ")) found.push(JSON.parse(text.slice(6, i)));
    if (!acted && found.length) { acted = true; act(); }
  }
  await reader.cancel(); return found;
}

test("a phone gets in with the code, once, and only its hash is kept", async () => {
  const t = await start(), code = t.remote.status().code;
  assert.equal((await fetch(t.base + "/api/events")).status, 401); assert.equal((await t.post("/api/call", { channel: "ai:cancel" })).status, 401);
  assert.equal((await t.post("/api/pair", { code: "WRONGONE" })).status, 403);
  const cookie = await t.pair(); assert.match(cookie, /^umbra_phone=[\w-]{43}$/);
  assert.notEqual(t.remote.status().code, code); assert.equal((await t.post("/api/pair", { code })).status, 403);
  const file = path.join(t.data, "phones.json"), saved = readFileSync(file, "utf8"); assert.ok(!saved.includes(cookie.split("=")[1]!)); assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal((await t.call(cookie, "ai:cancel")).ok, true);
  t.remote.remove(t.remote.status().devices[0]!.id); assert.equal((await t.post("/api/call", { channel: "ai:cancel" }, { cookie })).status, 401);
  t.remote.stop();
});
test("guessing the code ends after a few tries", async () => {
  const t = await start(), code = t.remote.status().code;
  await Promise.all(Array.from({ length: 8 }, () => t.post("/api/pair", { code: "AAAAAAAA" })));
  assert.notEqual(t.remote.status().code, code); assert.equal((await t.post("/api/pair", { code })).status, 403); t.remote.stop();
});
test("other web sites and other names cannot use it", async () => {
  const t = await start(), cookie = await t.pair();
  assert.equal((await t.post("/api/call", { channel: "ai:cancel" }, { cookie, origin: "http://evil.example" })).status, 403);
  assert.equal((await t.post("/api/call", { channel: "ai:cancel" }, { cookie, "content-type": "text/plain" })).status, 403);
  const status = await new Promise((r) => http.get(t.base, { headers: { host: "evil.example" } }, (res) => { res.resume(); r(res.statusCode); })); assert.equal(status, 403);
  for (const h of ["192.168.1.5:7315", "macbook.local:7315", "mac.tail1234.ts.net", "[::1]:7315", "localhost"]) assert.ok(ownHost(h), h);
  for (const h of [undefined, "", "evil.example", "a.local.evil.example", "192.168.1.5.evil.example", "x.ts.net.evil.example"]) assert.ok(!ownHost(h), String(h));
  t.remote.stop();
});
test("only listed calls, known projects and its own files", async () => {
  const t = await start(), cookie = await t.pair();
  for (const c of ["keys:set", "settings:set", "settings:get", "remote:set", "ui:result", "app:closeReady", "fs:write", "ws:open", "constructor", "__proto__"]) assert.equal((await t.call(cookie, c, ["x"])).ok, false, c);
  assert.equal((await t.call(cookie, "fs:list", ["."], "/etc")).ok, false); assert.deepEqual(t.calls, []);
  await t.call(cookie, "ai:send", [{ text: "hi", mode: "root", turn: "1", attachments: [{ path: "a", text: "x", extra: 1 }] }]);
  assert.deepEqual(t.calls[0], ["ai:send", { text: "hi", mode: "agent", turn: "1", attachments: [{ path: "a" }] }]);
  assert.equal(await (await fetch(t.base + "/")).text(), "<p>phone</p>");
  for (const p of ["/..%2fsecret.html", "/%2e%2e/secret.html", "/app.txt", "/none.js"]) assert.equal((await fetch(t.base + p)).status, 404, p);
  t.remote.stop();
});
test("a phone starts from the current state, then hears what happens", async () => {
  const t = await start(), cookie = await t.pair();
  const [first, second] = await stream(`${t.base}/api/events?project=/known`, cookie, () => t.remote.publish(t.app, "ai:event", { type: "text", delta: "more" } as any), 2);
  assert.equal(first[0], "sync"); assert.equal(first[1].busy, true); assert.equal(first[1].approvals[0].detail, "rm x"); assert.equal(first[1].view.items[0].text, "hi");
  assert.ok(!JSON.stringify(first).includes("sk-very-secret")); assert.deepEqual(second, ["ai:event", { type: "text", delta: "more" }]);
  const term = await stream(`${t.base}/api/term?project=/known&id=t1&cols=48&rows=30`, cookie, () => t.remote.publish(t.app, "term:data", { id: "t1", data: "new" }), 2);
  assert.deepEqual(term.map((m) => m[1].data), ["earlier output", "new"]);
  assert.equal((await fetch(`${t.base}/api/term?project=/known&id=nope`, { headers: { cookie } })).status, 404);
  t.remote.stop();
});
test("addresses at home and in a Tailscale network are told apart", () => {
  const net = (address: string) => [{ address, family: "IPv4", internal: false }] as any;
  assert.deepEqual(addresses({ en0: net("192.168.1.20"), utun4: net("100.101.1.2"), utun5: net("10.8.0.2") }), { home: ["192.168.1.20"], away: "100.101.1.2" });
  assert.deepEqual(addresses({}), { home: [], away: null });
});
test("an answer that only announces the next step is noticed", () => {
  for (const s of ["The theme is done. Now I start on the backend.", "Done with the page.\n\nNext, I'll add the styles:", "Let me check the tests.", "I'll create the file now."]) assert.ok(goesOn(s), s);
  for (const s of ["The theme is done.", "Everything works. Let me know if you want changes.", "Now you can start the app.", "Shall I start on the backend now?", "Next time, check the port."]) assert.ok(!goesOn(s), s);
});
test("changed lines are shown with their surroundings", () => {
  const kinds = (a: string, b: string) => diff(a, b).map((r) => r.kind[0]).join("");
  assert.equal(kinds("a\nb\nc", "a\nx\nc"), "sdas"); assert.equal(kinds("", "a\nb"), "aa"); assert.equal(kinds("same", "same"), "");
  assert.equal(kinds("1\n2\n3\n4\n5\n6\n7\n8\n9", "1\n2\n3\n4\n5\n6\n7\n8\nX"), "gsssda");
});
