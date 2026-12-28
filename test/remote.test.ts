import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createHmac, createPublicKey, randomUUID, verify } from "node:crypto";
import http from "node:http";
import path from "node:path";
import { goesOn } from "../src/main/ai/agent";
import { addresses, ownHost, Remote } from "../src/main/remote";
import { DEFAULTS } from "../src/main/settings";
import { diff } from "../src/shared/diff";
import { Site, siteAddress } from "../src/main/site";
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
    view: () => ({ meta: null, items: [{ kind: "text", text: "hi" }] }), groupView: () => ({ meta: null, rounds: [], busy: false }), jobs: () => ({ waiting: false, jobs: [] }), tell: () => {}, handlers: new Proxy({}, { get: (_t, k) => handler(String(k)) }),
  };
  const main: any = { active: app, tabs: [{ root: "/known", space: app }], settings, keys: { get: () => "sk-very-secret" }, list: () => [{ root: "/known", name: "known", state: "idle" }], share: () => {}, spaceOf: () => app, updates: { state: () => ({ now: "1.0.0", version: null, step: "idle" }), receive: async (n: string, size: number) => { calls.push(["receive", n, size]); return 0; }, add: async (at: number, d: Buffer) => { calls.push(["add", at, String(d)]); return at + d.length; } }, updateFromAfar: (v: string) => { calls.push(["update", v]); throw new Error("2 edits wait"); } };
  const { default: fs } = await import("node:fs");
  fs.writeFileSync(path.join(data, "phones.json"), JSON.stringify({ port: 20000 + Math.floor(Math.random() * 12000), awake: false }));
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
test("the website's app gets in at home with a proof, once, and only there", async () => {
  const t = await start(), cookie = await t.pair(), host = new URL(t.base).host;
  assert.equal((await t.call(cookie, "phone:near")).ok, false); // never over a connection that others can read
  Object.defineProperty(t.remote.site, "host", { get: () => "umbra.example.com" });
  const site = (url: string, body: unknown, c: string) => new Promise<{ status: number; text: string }>((done, no) => { const r = http.request(t.base + url, { method: "POST", headers: { host: "umbra.example.com", origin: "https://umbra.example.com", "content-type": "application/json", cookie: c } }, (res) => { let text = ""; res.on("data", (d) => { text += d; }).on("end", () => done({ status: res.statusCode!, text })); }); r.on("error", no); r.end(JSON.stringify(body)); });
  const { value: near } = JSON.parse((await site("/api/call", { project: "/known", channel: "phone:near" }, cookie)).text); assert.match(near.key, /^[\w-]{43}$/); assert.ok(near.at.every((a: string) => /^http:\/\//.test(a)));
  const proof = (o: { key?: string; host?: string; at?: number; once?: string } = {}) => { const what = `${near.id}.${o.at ?? Date.now()}.${o.once ?? randomUUID()}`; return `${what}.${createHmac("sha256", o.key ?? near.key).update(`${o.host ?? host} ${what}`).digest("base64url")}`; };
  for (const bad of [proof({ key: "wrong" }), proof({ host: "192.168.0.9:7315" }), proof({ at: Date.now() - 11 * 60000 }), proof({ at: NaN }), "", "a.b", `${proof()}.x`]) assert.equal((await t.post("/api/pair", { near: bad })).status, 403, bad);
  const good = proof(), res = await t.post("/api/pair", { near: good }); assert.equal(res.status, 200); assert.equal((await t.post("/api/pair", { near: good })).status, 403);
  const home = res.headers.get("set-cookie")!; assert.match(home, /Max-Age=86400/); const mine = home.split(";")[0]!;
  assert.equal((await t.call(mine, "fs:list")).ok, true); assert.equal((await site("/api/call", { project: "/known", channel: "fs:list" }, mine)).status, 401); // useless on the website
  assert.equal(t.remote.status().devices.length, 1); assert.ok(!JSON.stringify(t.remote.status()).includes(near.key));
  t.remote.remove(near.id); assert.equal((await t.post("/api/pair", { near: proof() })).status, 403); assert.equal((await t.post("/api/call", { project: "/known", channel: "fs:list", args: [] }, { cookie: mine })).status, 401);
  t.remote.stop();
});
test("the website's address is understood, and only an encrypted one is used", () => {
  for (const t of ["umbra.name.workers.dev", " https://umbra.name.workers.dev/ ", "HTTPS://Umbra.Name.workers.dev/#x"]) assert.equal(siteAddress(t), "https://umbra.name.workers.dev");
  for (const t of ["", "umbra", "http://umbra.name.workers.dev", "ftp://a.b", "https://user@a.b", "a b"]) assert.throws(() => siteAddress(t), /Enter the address/, t);
});
test("a website that is not Umbra's or belongs to another Mac is refused", async () => {
  const data = tempDir({ "cloudflare/old": "x", "cloudflare.json": "{}" }), keys: string[] = []; let answer: unknown = { hello: 1 };
  const site = new Site(data, { cipher: CIPHER, port: () => 1, changed: () => {}, fetch: (async (_u: string, o: any) => { keys.push(o.headers["x-umbra-key"]); return new Response(JSON.stringify(answer)); }) as unknown as typeof fetch });
  assert.ok(!existsSync(path.join(data, "cloudflare")) && !existsSync(path.join(data, "cloudflare.json")));
  await site.connect("a.example.com"); assert.match(site.state().error!, /not Umbra's website/); assert.equal(site.host, null);
  answer = { umbra: 1, claimed: true, mine: false }; await site.connect("b.example.com"); assert.equal(site.state().step, "error"); assert.match(site.state().error!, /another Mac/);
  assert.notEqual(keys[0], keys[1]); // each website has a key of its own
  const file = path.join(data, "site.json"); assert.ok(!readFileSync(file, "utf8").includes(keys[1]!)); assert.equal(statSync(file).mode & 0o777, 0o600);
  site.off(); assert.equal(site.state().step, "off");
});

test("only a connected phone can send a new version", async () => {
  const t = await start(), cookie = await t.pair(), send = (h: Record<string, string>) => fetch(`${t.base}/api/update?at=3`, { method: "POST", headers: { origin: t.base, "content-type": "application/octet-stream", cookie, ...h }, body: "abc" });
  assert.equal((await send({ cookie: "" })).status, 401); assert.equal((await send({ origin: "http://evil.example" })).status, 403); assert.equal((await send({ "content-type": "text/plain" })).status, 403); assert.deepEqual(t.calls, []);
  assert.deepEqual(await (await send({})).json(), { ok: true, value: 6 }); await t.call(cookie, "phone:receive", ["Umbra-2.0.0-mac-arm64.zip", 6]);
  assert.deepEqual(await t.call(cookie, "phone:update", ["2.0.0"]), { ok: false, error: "2 edits wait" });
  assert.deepEqual(t.calls, [["add", 3, "abc"], ["receive", "Umbra-2.0.0-mac-arm64.zip", 6], ["update", "2.0.0"]]); t.remote.stop();
});
