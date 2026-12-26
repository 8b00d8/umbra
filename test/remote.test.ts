import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createPublicKey, verify } from "node:crypto";
import http from "node:http";
import path from "node:path";
import { goesOn } from "../src/main/ai/agent";
import { addresses, ownHost, Remote } from "../src/main/remote";
import { DEFAULTS } from "../src/main/settings";
import { diff } from "../src/shared/diff";
import { Cloudflare, quickName, routedName, signInPage, tokenOf } from "../src/main/cloudflare";
import { authorization, encrypt, newKeys, push, subscription } from "../src/main/push";
import { tempDir } from "./helpers";

const CIPHER = { available: () => true, encrypt: (t: string) => Buffer.from(t.split("").reverse().join("")), decrypt: (b: Buffer) => String(b).split("").reverse().join("") };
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
  const remote = new Remote(data, path.join(ui, "phone"), main, CIPHER), status = await remote.set({ on: true }), base = `http://127.0.0.1:${status.port}`;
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

test("a notification is encrypted as the standard's own example (RFC 8291)", () => {
  const to = { endpoint: "https://web.push.apple.com/x", p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", auth: "BTBZMqHH6r4Tts7J_aSIgg" };
  const body = encrypt("When I grow up, I want to be a watermelon", to, Buffer.from("DGv6ra1nlYgDCS1FRnbzlw", "base64url"), Buffer.from("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw", "base64url"));
  assert.equal(body.toString("base64url"), "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN");
});
test("notifications are signed, go only to the browser makers, and end when the phone does not want them", async () => {
  const keys = newKeys(), [, t, k] = /^vapid t=(.+), k=(.+)$/.exec(authorization("https://web.push.apple.com/abc", keys, 1e12))!, [h, p, sig] = t!.split("."), pub = Buffer.from(k!, "base64url");
  const key = createPublicKey({ format: "jwk", key: { kty: "EC", crv: "P-256", x: pub.subarray(1, 33).toString("base64url"), y: pub.subarray(33).toString("base64url") } });
  assert.ok(verify("sha256", Buffer.from(`${h}.${p}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(sig!, "base64url")));
  assert.deepEqual(JSON.parse(Buffer.from(p!, "base64url").toString()), { aud: "https://web.push.apple.com", exp: 1e9 + 43200, sub: "https://github.com/8b00d8/umbra" });
  const sub = (endpoint: string) => subscription({ endpoint, keys: { p256dh: keys.publicKey, auth: "BTBZMqHH6r4Tts7J_aSIgg" } });
  assert.ok(sub("https://web.push.apple.com/QX")); for (const bad of ["http://web.push.apple.com/x", "https://127.0.0.1/x", "https://evil.example/web.push.apple.com", "https://xpush.apple.com/", "https://web.push.apple.com:8443/x", "nothing"]) assert.equal(sub(bad), null, bad);
  const answer = (status: number) => (async () => new Response("why", { status })) as unknown as typeof fetch;
  assert.equal(await push(sub("https://web.push.apple.com/QX")!, {}, keys, "t", answer(201)), true); assert.equal(await push(sub("https://web.push.apple.com/QX")!, {}, keys, "t", answer(410)), false);
  await assert.rejects(push(sub("https://web.push.apple.com/QX")!, {}, keys, "t", answer(403)), /403: why/);
});
test("where streams do not pass, the phone asks for its messages", async () => {
  const t = await start(), cookie = await t.pair(), other = await t.pair(), box = "abcdefghijklmnop", get = (u: string, c = cookie) => fetch(t.base + u, { headers: { cookie: c } });
  const [[first]] = [await (await get(`/api/events?project=/known&box=${box}`)).json() as any[]]; assert.equal(first[0], "sync");
  assert.equal((await get(`/api/poll?box=${box}`, other)).status, 404); // somebody else's
  const wait = get(`/api/poll?box=${box}`); await new Promise((r) => setTimeout(r, 50));
  for (const d of ["a", "b"]) t.remote.publish(t.app, "ai:event", { type: "text", delta: d } as any);
  assert.deepEqual((await (await wait).json() as any[]).filter((m) => m[0] === "ai:event").map((m) => m[1].delta), ["a", "b"]);
  t.remote.publish(t.app, "ai:event", { type: "text", delta: "c" } as any); assert.equal((await (await get(`/api/poll?box=${box}`)).json() as any[]).at(-1)[1].delta, "c");
  t.remote.stop(); assert.equal(t.remote.status().devices.some((d) => d.online), false);
});
test("the Home Screen app brings a pass of its own, good once", async () => {
  const t = await start(), manifest = async (cookie = "") => (await (await fetch(t.base + "/app.webmanifest", { headers: { cookie } })).json() as any).start_url as string;
  assert.equal(await manifest(), "/"); const pass = new URL(await manifest(await t.pair()), t.base).searchParams.get("pass");
  const res = await t.post("/api/pair", { pass, name: "iPhone" }); assert.equal(res.status, 200); assert.match(res.headers.get("set-cookie")!, /^umbra_phone=/);
  assert.equal((await t.post("/api/pair", { pass })).status, 403); assert.equal((await t.post("/api/pair", { pass: "made up" })).status, 403); t.remote.stop();
});
test("what Cloudflare's connector says is understood", () => {
  assert.equal(signInPage("Please open the following URL and log in with your Cloudflare account:\n\nhttps://dash.cloudflare.com/argotunnel?aud=&callback=https%3A%2F%2Flogin.cloudflareaccess.org%2Fabc%3D\n\nLeave"), "https://dash.cloudflare.com/argotunnel?aud=&callback=https%3A%2F%2Flogin.cloudflareaccess.org%2Fabc%3D");
  assert.equal(signInPage("https://evil.example/argotunnel?x=https://dash.cloudflare.com/"), null);
  assert.equal(routedName("2026-12-26T10:00:00Z INF Added CNAME umbra.example.com which will route to this tunnel tunnelID=1"), "umbra.example.com");
  assert.equal(routedName("2026-12-26T10:00:00Z INF umbra.my-site.co.uk is already configured to route to your tunnel tunnelID=1"), "umbra.my-site.co.uk"); assert.equal(routedName("Added CNAME umbra which will route"), null);
  assert.equal(quickName('Post "https://api.trycloudflare.com/tunnel": no'), null); assert.equal(quickName("|  https://two-words-here.trycloudflare.com  |"), "two-words-here.trycloudflare.com");
  assert.deepEqual(JSON.parse(Buffer.from(tokenOf('{"AccountTag":"a","TunnelSecret":"cw==","TunnelID":"t","Endpoint":""}'), "base64").toString()), { a: "a", s: "cw==", t: "t" });
});
/** Stands in for Cloudflare's connector. */
const CONNECTOR = `#!${process.execPath}
const fs = require("fs"), a = process.argv.slice(2), home = process.env.HOME, log = home + "/log"; fs.appendFileSync(log, JSON.stringify([a.filter((x) => !x.startsWith("/")), process.env.TUNNEL_TOKEN ? "token" : "", process.env.PATH]) + "\\n");
if (a.includes("login")) { console.error("Please open https://dash.cloudflare.com/argotunnel?callback=1"); fs.mkdirSync(home + "/.cloudflared", { recursive: true }); fs.writeFileSync(home + "/.cloudflared/cert.pem", "ACCOUNT KEY"); }
else if (a.includes("create")) fs.writeFileSync(a[a.indexOf("--credentials-file") + 1], JSON.stringify({ AccountTag: "acc", TunnelSecret: "SECRET", TunnelID: "id-1" }));
else if (a.includes("route")) { if (a.at(-1) === "umbra") { console.error("2026-01-01T00:00:00Z ERR Failed: record already exists"); process.exit(1); } console.error("INF Added CNAME " + a.at(-1) + ".example.com which will route to this tunnel"); }
else if (a.includes("run")) { console.error("INF Registered tunnel connection"); setInterval(() => {}, 1000); }
`;
test("a lasting address: signed in once, the account's key is gone afterwards", async () => {
  const data = tempDir(), dir = path.join(data, "cloudflare"), opened: string[] = []; mkdirSync(dir); writeFileSync(path.join(dir, "cloudflared-2026.12.2"), CONNECTOR, { mode: 0o755 });
  const make = () => { const c: Cloudflare = new Cloudflare(data, { cipher: CIPHER, port: () => 7315, open: (u) => opened.push(u), changed: () => {}, fetch: (async () => new Response('{"error":"not connected to Umbra"}', { status: 401 })) as unknown as typeof fetch }); return c; };
  const until = async (c: Cloudflare, step: string) => { for (let i = 0; i < 80 && c.state().step !== step; i++) await new Promise((r) => setTimeout(r, 50)); assert.equal(c.state().step, step, c.state().error); };
  const c = make(); await c.domain(); await until(c, "on");
  assert.match(c.host!, /^umbra-[\da-f]{6}\.example\.com$/); assert.deepEqual(opened, ["https://dash.cloudflare.com/argotunnel?callback=1"]);
  assert.ok(!existsSync(path.join(dir, ".cloudflared/cert.pem")) && !readdirSync(dir).includes("tunnel.json"));
  const file = path.join(data, "cloudflare.json"); assert.ok(!/SECRET|acc"/.test(readFileSync(file, "utf8"))); assert.equal(statSync(file).mode & 0o777, 0o600);
  const runs = readFileSync(path.join(dir, "log"), "utf8").trim().split("\n").map((l) => JSON.parse(l)); assert.equal(runs.at(-1)[1], "token"); assert.ok(!JSON.stringify(runs).includes("SECRET")); assert.ok(runs.every((r) => r[2] === ""));
  c.pause(); assert.equal(c.host, null); const again = make(); again.resume(); await until(again, "on"); assert.equal(opened.length, 1); again.off(); const off = make(); off.resume(); assert.equal(off.state().step, "off"); assert.ok(off.state().name);
});
test("a download that is not the original is not used", async () => {
  const data = tempDir(), c = new Cloudflare(data, { cipher: CIPHER, port: () => 1, open: () => {}, changed: () => {}, fetch: (async () => new Response("something else")) as unknown as typeof fetch });
  await c.link(); assert.equal(c.state().step, "error"); assert.match(c.state().error!, /not the expected file/); assert.deepEqual(readdirSync(path.join(data, "cloudflare")), ["config.yml"]);
});
