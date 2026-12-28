import { test, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { Models, parseFiles, parseLibrary, parseTags, studioName } from "../src/main/models";
import { SettingsStore } from "../src/main/settings";
import { ChatStore } from "../src/main/ai/chats";
import type { ModelJob } from "../src/shared/types";
import { tempDir } from "./helpers";

const engine = path.resolve(`build/engine-${process.platform === "darwin" ? "mac" : "linux"}`), real = { skip: existsSync(path.join(engine, "bin/ollama")) ? false : "node scripts/get-engine.mjs fetches the engine" };
const running: Models[] = []; after(() => running.forEach((m) => m.stop()));
const make = (home: string, extra: object = {}) => { const jobs: ModelJob[][] = [], m = new Models({ engine, data: tempDir({}), home, memory: 32e9, ollamaModels: path.join(home, ".ollama/models"), changed: (j) => jobs.push(j), ...extra }); running.push(m); return Object.assign(m, { seen: jobs }); };
/** The smallest file that is a model as far as the engine is concerned. */
function gguf(name: string): Buffer {
  const str = (s: string) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(Buffer.byteLength(s))); return Buffer.concat([b, Buffer.from(s)]); }, u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; }, u64 = (n: number) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
  const text = (k: string, v: string) => Buffer.concat([str(k), u32(8), str(v)]), num = (k: string, v: number) => Buffer.concat([str(k), u32(4), u32(v)]);
  const kv = [text("general.architecture", "llama"), text("general.name", name), num("llama.context_length", 4096), num("llama.block_count", 1), num("general.file_type", 1)];
  const head = Buffer.concat([Buffer.from("GGUF"), u32(3), u64(1), u64(kv.length), ...kv, str("token_embd.weight"), u32(1), u64(8), u32(0), u64(0)]);
  return Buffer.concat([head, Buffer.alloc((32 - head.length % 32) % 32), Buffer.alloc(32)]);
}
const put = (file: string, data: string | Buffer) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, data); return file; };
const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

test("models of LM Studio move in and are gone there; what cannot move stays and says why", real, async () => {
  const home = tempDir({}), dir = path.join(home, ".lmstudio/models"), file = put(path.join(dir, "maker/Tiny-GGUF/Tiny-Chat-Q4_K_M.gguf"), gguf("tiny")), inode = statSync(file).ino;
  const bad = put(path.join(dir, "maker/Bad-GGUF/Bad-Q8_0.gguf"), "not a model"), mlx = put(path.join(dir, "mlx-community/Qwen3.6-14B-4bit/model.safetensors"), "x"); put(path.join(dir, "maker/Big-GGUF/Big-Q8_0-00001-of-00002.gguf"), "x"); put(path.join(dir, "maker/Big-GGUF/Big-Q8_0-00002-of-00002.gguf"), "x");
  const m = make(home), found = await m.found(); assert.equal(m.running, false); // looking does not start the engine
  assert.deepEqual(found.map((f) => [f.name, f.from, !!f.problem]).sort(), [["bad:q8_0", "LM Studio", false], ["big:q8_0", "LM Studio", true], ["mlx-community/Qwen3.6-14B-4bit", "LM Studio", true], ["tiny-chat:q4_k_m", "LM Studio", false]]);
  assert.equal(found.find((f) => /mlx/.test(f.id))!.look, "Qwen3.6 14B");
  const name = await m.bring(file); assert.equal(name, "tiny-chat:q4_k_m"); assert.ok(!existsSync(file)); assert.ok(!existsSync(path.dirname(file))); assert.equal(statSync(path.join(m.dir, "blobs", `sha256-${sha(gguf("tiny"))}`)).ino, inode); // moved, not copied
  assert.deepEqual((await m.list()).map((x) => [x.name, x.fits]), [["tiny-chat:q4_k_m", "yes"]]);
  await assert.rejects(m.bring(bad), /stays in LM Studio/); assert.equal(readFileSync(bad, "utf8"), "not a model"); assert.ok(!existsSync(path.join(m.dir, "blobs", `sha256-${sha("not a model")}`))); assert.equal((await m.list()).length, 1);
  assert.match(m.current()[0]!.error!, /stays in LM Studio/); m.cancel("bad:q8_0"); assert.equal(m.current().length, 0);
  await assert.rejects(m.bring(mlx), /not there/); await assert.rejects(m.bring(path.dirname(mlx)), /MLX/); assert.ok(existsSync(mlx)); assert.ok(m.seen.length > 3);
  await m.remove(name); assert.equal((await m.list()).length, 0);
});

test("models of Ollama move in with everything they need, and shared parts stay for the ones left behind", real, async () => {
  const home = tempDir({}), dir = path.join(home, ".ollama/models"), blob = (d: string | Buffer) => { put(path.join(dir, "blobs", `sha256-${sha(d)}`), d); return { digest: `sha256:${sha(d)}`, size: d.length }; };
  const layer = (type: string, d: string | Buffer) => ({ mediaType: `application/vnd.ollama.image.${type}`, ...blob(d) }), cfg = (n: string) => blob(JSON.stringify({ model_format: "gguf", model_family: "llama", model_families: ["llama"], model_type: n, file_type: "F16", architecture: "amd64", os: "linux", rootfs: { type: "layers", diff_ids: [] } }));
  const save = (at: string, layers: object[], n: string) => put(path.join(dir, "manifests", at), JSON.stringify({ schemaVersion: 2, mediaType: "application/vnd.docker.distribution.manifest.v2+json", config: { mediaType: "application/vnd.docker.container.image.v1+json", ...cfg(n) }, layers }));
  const shared = layer("license", "shared text"), one = save("registry.ollama.ai/library/one/8b", [layer("model", gguf("one")), shared], "1"), two = save("hf.co/maker/Two-GGUF/Q4_K_M", [layer("model", gguf("two")), shared], "2"); save("registry.ollama.ai/library/far/cloud", [], "3");
  const m = make(home), found = await m.found(); assert.deepEqual(found.map((f) => f.name).sort(), ["hf.co/maker/Two-GGUF:Q4_K_M", "one:8b"]);
  assert.equal(await m.bring(one), "one:8b"); assert.ok(!existsSync(one)); assert.ok(existsSync(two)); assert.ok(existsSync(path.join(dir, "blobs", `sha256-${sha("shared text")}`))); assert.ok(!existsSync(path.join(dir, "blobs", `sha256-${sha(gguf("one"))}`)));
  await m.bring(two); assert.ok(!existsSync(path.join(dir, "blobs", `sha256-${sha("shared text")}`))); assert.deepEqual((await m.list()).map((x) => x.name), ["hf.co/maker/Two-GGUF:Q4_K_M", "one:8b"]);
  // the engine keeps to this computer and can be started again
  const at = await m.ready(); assert.match(at, /^http:\/\/127\.0\.0\.1:\d+$/); m.stop(); await assert.rejects(m.ready().then((b) => fetch(b)), () => true);
});

test("an incomplete model of Ollama stays where it is", real, async () => {
  const home = tempDir({}), dir = path.join(home, ".ollama/models"), at = put(path.join(dir, "manifests/registry.ollama.ai/library/half/1b"), JSON.stringify({ config: { digest: `sha256:${"a".repeat(64)}`, size: 1 }, layers: [{ mediaType: "application/vnd.ollama.image.model", digest: `sha256:${"b".repeat(64)}`, size: 1 }] }));
  await assert.rejects(make(home).bring(at), /not complete/); assert.ok(existsSync(at));
});

test("the libraries are read, and the best size for this computer is named", async () => {
  const hits = parseLibrary('<ul><li class="a"> <a href="/library/qwen3.8" class="g"> <h2 title="qwen3.8"><span >qwen3.8</span></h2><span class="inline-flex rounded-md x">tools</span><p class="p">Good &amp; fast.</p><span title="9,773,778 downloads"><svg></svg><span >9.8M</span></span><span class="rounded-md b">27b</span></a></li><li><a href="/library/far"><h2>far</h2><span class="rounded-md">cloud</span></a></li><li><a href="/someone/thing"><h2>x</h2></a></li></ul>');
  assert.deepEqual(hits, [{ source: "ollama", id: "qwen3.8", about: "Good & fast.", tags: ["tools", "27b"], downloads: "9.8M" }, { source: "ollama", id: "someone/thing", about: "", tags: [], downloads: "" }]);
  const row = (t: string, s: string) => `<a href="/library/q:${t}" class="x"><span>q:${t}</span> <span>1234abc</span> • ${s} • 40K</a><a href="/library/q:${t}">q:${t}</a><p>${s}</p>`;
  const tags = row("8b", "5.2GB") + row("30b", "19GB") + row("8b-mlx", "5GB") + row("70b", "43GB") + row("cloud", "-") + row("0.6b", "523MB");
  assert.deepEqual(parseTags("q", tags).map((t) => [t.label, t.size]), [["8b", 5.2e9], ["30b", 19e9], ["70b", 43e9], ["0.6b", 523e6]]);
  assert.deepEqual(parseFiles("a/B-GGUF", [{ type: "file", path: "B-Q4_K_M.gguf", lfs: { size: 5 } }, { type: "file", path: "mmproj-F16.gguf", size: 1 }, { type: "file", path: "B-Q8_0-00001-of-00002.gguf", size: 1 }, { type: "file", path: "README.md", size: 1 }]), [{ name: "hf.co/a/B-GGUF:Q4_K_M", label: "Q4_K_M", size: 5 }]);
  const asked: string[] = [], m = make(tempDir({}), { fetch: (async (u: string) => { asked.push(String(u)); return new Response(String(u).includes("huggingface") ? JSON.stringify([{ id: "a/b", downloads: 1234 }, { id: "a/c", gated: "manual" }]) : tags); }) as any });
  assert.deepEqual((await m.sizes("ollama", "q")).map((s) => [s.label, s.fits, !!s.best]), [["0.6b", "yes", false], ["8b", "yes", false], ["30b", "yes", true], ["70b", "no", false]]);
  assert.deepEqual(await m.search("huggingface", "x y"), [{ source: "huggingface", id: "a/b", about: "", tags: [], downloads: "1K" }]); assert.match(asked[1]!, /search=x\+y&filter=gguf/);
  assert.throws(() => m.download("../x y"), /not the name/);
});

test("names from files are short and valid", () => {
  assert.equal(studioName("m", "Qwen3-8B-GGUF", "Qwen3-8B-Q4_K_M.gguf"), "qwen3-8b:q4_k_m"); assert.equal(studioName("m", "R", "Mein Modell (neu).gguf"), "mein-modell-neu:latest"); assert.equal(studioName("m", "R", "x.i1-Q5_K_S.gguf"), "x:i1-q5_k_s"); assert.equal(studioName("m", "R", "a-IQ4_XS.gguf"), "a:iq4_xs");
});

test("when only Umbra's own models are used, the other apps stay out and their chats go on", () => {
  const dir = tempDir({}), file = path.join(dir, "s.json"), a = new SettingsStore(file); assert.equal(a.get().providers[0]!.id, "umbra");
  a.set({ ownOnly: true, providers: a.get().providers.filter((p) => !["ollama", "lmstudio"].includes(p.id)), activeProvider: "umbra" }); assert.ok(!new SettingsStore(file).get().providers.some((p) => ["ollama", "lmstudio"].includes(p.id)));
  a.set({ ownOnly: false }); assert.ok(new SettingsStore(file).get().providers.some((p) => p.id === "ollama"));
  const base = tempDir({}), root = tempDir({}), s = new ChatStore(base, root), c = s.create("lmstudio", "Old"); s.save(c); s.adopt(["ollama", "lmstudio"], "umbra"); assert.equal(new ChatStore(base, root).latest("umbra")!.title, "Old"); assert.deepEqual(readdirSync(root), [".umbra"]);
});
