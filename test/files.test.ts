import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, readFileSync, readdirSync, statSync, symlinkSync, chmodSync, writeFileSync } from "node:fs";
import path from "node:path";
import { globToRegExp, matchesAny } from "../src/shared/glob";
import { replaceAll, search } from "../src/main/search";
import { DEFAULTS, KeyStore, SettingsStore } from "../src/main/settings";
import { Workspace } from "../src/main/workspace";
import { runCommandFor } from "../src/main/terminal";
import { PreviewServer } from "../src/main/preview";
import { tempDir } from "./helpers";
import http from "node:http";

test("paths cannot leave the project", async () => {
  const outside = tempDir({ "secret.txt": "x" }), ws = new Workspace(tempDir({ "a.txt": "a" }));
  symlinkSync(outside, path.join(ws.root, "link"));
  symlinkSync(path.join(outside, "nothing"), path.join(ws.root, "dangling"));
  for (const p of ["../x", "/etc/passwd", "a/../../x", "x\0y"]) await assert.rejects(ws.read(p), /outside|Invalid/, p);
  await assert.rejects(ws.read("link/secret.txt"), /outside/);
  await assert.rejects(ws.write("link/new.txt", "x"), /outside/);
  await assert.rejects(ws.write("dangling", "x"), /Broken/);
  await assert.rejects(ws.write(".git/config", "x"), /managed by Git/);
  await assert.rejects(ws.resolveForDelete(""), /project folder/);
  assert.equal(readdirSync(outside).length, 1);
});
test("writes are atomic, keep permissions and detect conflicts", async () => {
  const ws = new Workspace(tempDir({ "run.sh": "1" }));
  chmodSync(path.join(ws.root, "run.sh"), 0o755);
  const { mtime } = await ws.read("run.sh");
  const next = await ws.write("run.sh", "2", mtime);
  assert.equal(statSync(path.join(ws.root, "run.sh")).mode & 0o777, 0o755);
  await new Promise((r) => setTimeout(r, 15));
  writeFileSync(path.join(ws.root, "run.sh"), "other program");
  await assert.rejects(ws.write("run.sh", "3", next), (e: any) => e.code === "CONFLICT");
  assert.equal(readFileSync(path.join(ws.root, "run.sh"), "utf8"), "other program");
  assert.deepEqual(readdirSync(ws.root), ["run.sh"]);
});
test("binary and non-UTF-8 files are not opened as text", async () => {
  const ws = new Workspace(tempDir());
  writeFileSync(path.join(ws.root, "a.bin"), Buffer.from([0, 1, 2]));
  writeFileSync(path.join(ws.root, "latin.txt"), Buffer.from([0x63, 0x61, 0x66, 0xe9]));
  assert.equal((await ws.read("a.bin")).unsupported, "binary");
  assert.equal((await ws.read("latin.txt")).unsupported, "binary");
});
test("create, move and import never overwrite", async () => {
  const src = tempDir({ "b.txt": "imported" }), ws = new Workspace(tempDir({ "a.txt": "a", "b.txt": "b", "d/x.txt": "x" }));
  await assert.rejects(ws.create("a.txt", "file"), /already exists/);
  await assert.rejects(ws.move("a.txt", "b.txt"), /already exists/);
  await assert.rejects(ws.move("d", "d/inner"), /into itself/);
  await assert.rejects(ws.import([path.join(src, "b.txt")], ""), /already exists/);
  await ws.move("a.txt", "d/deep/a.txt");
  assert.ok(existsSync(path.join(ws.root, "d/deep/a.txt")));
  assert.deepEqual(await ws.import([path.join(src, "b.txt")], "d"), ["d/b.txt"]);
});
test("search and replace", async () => {
  const ws = new Workspace(tempDir({ "a.ts": "foo(1);\r\nFoo(2);\r\n", "b.md": "foo", "node_modules/x.js": "foo" }));
  const r = await search(ws, { query: "foo" });
  assert.deepEqual([r.total, r.files.map((f) => f.path)], [3, ["a.ts", "b.md"]]);
  assert.equal((await search(ws, { query: "foo", caseSensitive: true, glob: "*.ts" })).total, 1);
  await assert.rejects(search(ws, { query: "(", regex: true }), /Invalid regular expression/);
  assert.deepEqual(await replaceAll(ws, { query: "foo\\((\\d)\\)", regex: true }, "bar[$1]", ["a.ts"]), { files: 1, replacements: 2, failed: [] });
  assert.equal(readFileSync(path.join(ws.root, "a.ts"), "utf8"), "bar[1];\r\nbar[2];\r\n");
  await replaceAll(ws, { query: "foo" }, "$&$1", ["b.md"]);
  assert.equal(readFileSync(path.join(ws.root, "b.md"), "utf8"), "$&$1");
});
test("globs", () => {
  assert.ok(globToRegExp("src/**/*.ts").test("src/a/b.ts") && globToRegExp("src/**/*.ts").test("src/b.ts"));
  assert.ok(!globToRegExp("src/*.ts").test("src/a/b.ts"));
  assert.ok(matchesAny("pkg/.env.local", [".env*"]) && matchesAny("a/b.tsx", ["*.{ts,tsx}"]) && !matchesAny("environment.ts", [".env*"]));
});
test("API keys are never written in plain text", () => {
  const dir = tempDir(), file = path.join(dir, "keys.json"), p = DEFAULTS.providers.find((x) => x.id === "openai")!;
  const cipher = { available: () => true, encrypt: (t: string) => Buffer.from([...t].reverse().join("")), decrypt: (b: Buffer) => [...b.toString()].reverse().join("") };
  const keys = new KeyStore(file, cipher);
  assert.equal(keys.set(p.id, " sk-secret-123 "), "stored");
  assert.ok(!readFileSync(file, "utf8").includes("sk-secret"));
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(new KeyStore(file, cipher).get(p), "sk-secret-123");
  const weak = new KeyStore(path.join(dir, "k2.json"), { ...cipher, available: () => false });
  assert.equal(weak.set(p.id, "sk-x"), "session");
  assert.ok(!existsSync(path.join(dir, "k2.json")));
});
test("environment keys are only used with the vendor's own address", () => {
  process.env.OPENAI_API_KEY = "env-key";
  const keys = new KeyStore(path.join(tempDir(), "k"), { available: () => false, encrypt: () => Buffer.alloc(0), decrypt: () => "" }), p = DEFAULTS.providers.find((x) => x.id === "openai")!;
  assert.equal(keys.get(p), "env-key");
  assert.equal(keys.get({ ...p, baseUrl: "https://evil.example/v1" }), null);
  delete process.env.OPENAI_API_KEY;
});
test("settings survive damage and refuse insecure addresses", () => {
  const file = path.join(tempDir({ "s.json": '{"fontSize":"big","tabSize":4,"providers":[{"id":1}]}' }), "s.json");
  const store = new SettingsStore(file);
  assert.equal(store.get().fontSize, 13); assert.equal(store.get().tabSize, 4);
  assert.ok(store.get().providers.length >= 6);
  const providers = store.get().providers.map((p) => p.id === "openai" ? { ...p, baseUrl: "http://example.com/v1" } : p);
  assert.throws(() => store.set({ providers }), /https/);
});
test("run commands quote file names", () => {
  assert.equal(runCommandFor("a b's.py"), `python3 'a b'\\''s.py'`);
  assert.equal(runCommandFor("-x.js"), "node './-x.js'");
  assert.equal(runCommandFor("App.swift"), "swift 'App.swift'");
  assert.throws(() => runCommandFor("notes.txt"), /does not know/);
});
test("preview serves the project but not hidden files or foreign hosts", async () => {
  const ws = new Workspace(tempDir({ "public/index.html": "<head></head>hi", "public/style.css": "x", ".env": "KEY=1", "sub/.git/config": "x" }));
  const server = new PreviewServer(ws), url = await server.start();
  const html = await (await fetch(`${url}/public/index.html`)).text();
  assert.match(html, /__umbra\/client\.js.*hi/s);
  assert.equal((await fetch(`${url}/style.css`, { headers: { referer: `${url}/public/index.html` } })).status, 200);
  for (const p of ["/.env", "/sub/.git/config", "/%2e%2e/%2e%2e/etc/passwd", "/nope"]) assert.equal((await fetch(url + p)).status, 404, p);
  const status = await new Promise((resolve) => http.get(url, { headers: { host: "evil.example" } }, (r) => resolve(r.statusCode)));
  assert.equal(status, 403);
  server.stop();
});
