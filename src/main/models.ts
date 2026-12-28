import { execFile, spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, promises as fs, statfsSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import type { FoundModel, ModelHit, ModelJob, ModelSize, OwnModel } from "../shared/types";
import { UserError, messageOf } from "./errors";

/** The port Umbra's own engine likes to have. Ollama's own is 11434. */
export const ENGINE_PORT = 11435;
export interface ModelsDeps {
  /** The folder with the engine inside the app. */
  engine: string;
  /** Where the models are kept. */
  data: string;
  home: string;
  memory: number;
  changed(jobs: ModelJob[]): void;
  fetch?: typeof fetch;
  ollamaModels?: string;
}
interface Manifest { config: { digest: string; size: number }; layers: { mediaType: string; digest: string; size: number }[] }
const isDigest = (d: unknown): d is string => typeof d === "string" && /^sha256:[0-9a-f]{64}$/.test(d);
const blobName = (digest: string) => digest.replace(":", "-");
const SPLIT = /-(\d{5})-of-(\d{5})\.gguf$/i;

/** Umbra's own local models: the engine that runs them, moving them in from other apps, and downloading new ones. */
export class Models {
  private child: ChildProcess | null = null;
  private starting: Promise<string> | null = null;
  private jobs = new Map<string, ModelJob>();
  private stops = new Map<string, AbortController>();
  private lastTold = 0; private later: NodeJS.Timeout | undefined;
  private stopped = false;
  readonly dir: string;
  constructor(private deps: ModelsDeps) { this.dir = path.join(deps.data, "models"); }
  private get fetch(): typeof fetch { return this.deps.fetch ?? fetch; }
  private get binary(): string { return path.join(this.deps.engine, "bin", "ollama"); }

  // --- The engine

  /** The address of the engine, which is started when it is not running. */
  ready(): Promise<string> {
    if (this.stopped) return Promise.reject(new UserError("Umbra is closing")); // else it could still get the address of an engine that is ending
    return this.starting ??= this.start().catch((e) => { this.starting = null; throw e; });
  }
  get running(): boolean { return !!this.child; }
  private async start(): Promise<string> {
    if (this.stopped) throw new UserError("Umbra is closing");
    if (!existsSync(this.binary)) throw new UserError("This copy of Umbra does not contain the engine for its own models");
    await fs.mkdir(path.join(this.dir, "blobs"), { recursive: true, mode: 0o700 });
    const port = await freePort(ENGINE_PORT), base = `http://127.0.0.1:${port}`, home = path.join(this.deps.data, "engine");
    await fs.mkdir(home, { recursive: true, mode: 0o700 });
    // An engine that outlived a crash of Umbra would keep a model in memory for nothing.
    const note = path.join(home, "pid"), before = Number(await fs.readFile(note, "utf8").catch(() => ""));
    if (before > 1 && (await new Promise<string>((r) => execFile("ps", ["-p", String(before), "-o", "command="], (_e, out) => r(out ?? "")))).startsWith(this.binary)) try { process.kill(before); } catch { /* it just ended */ }
    const keep = Object.fromEntries(["PATH", "TMPDIR", "LANG", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "SSL_CERT_FILE"].flatMap((k) => process.env[k] ? [[k, process.env[k]!]] : []));
    const child = this.child = spawn(this.binary, ["serve"], {
      cwd: home, stdio: ["ignore", "ignore", "pipe"],
      // One model at a time and one answer at a time, so that the computer stays usable. Nothing goes to Ollama's cloud.
      env: { ...keep, HOME: home, OLLAMA_HOST: `127.0.0.1:${port}`, OLLAMA_MODELS: this.dir, OLLAMA_NO_CLOUD: "1", OLLAMA_NOPRUNE: "1", OLLAMA_MAX_LOADED_MODELS: "1", OLLAMA_NUM_PARALLEL: "1" },
    });
    let log = "", failed: string | null = null;
    child.stderr!.on("data", (d: Buffer) => { log = (log + d.toString()).slice(-2000); });
    child.on("error", (e) => { failed = e.message; });
    child.on("exit", (code) => { failed ??= `it ended with code ${code}`; if (this.child === child) { this.child = null; this.starting = null; } });
    if (child.pid) await fs.writeFile(note, String(child.pid));
    for (let i = 0; i < 150; i++) {
      if (failed) throw new UserError(`Umbra's model engine did not start: ${failed}. ${log.trim().split("\n").at(-1)?.slice(0, 200) ?? ""}`);
      if (await this.fetch(`${base}/api/version`, { signal: AbortSignal.timeout(1000) }).then((r) => r.ok, () => false) && !failed) return base;
      await new Promise((r) => setTimeout(r, 100));
    }
    child.kill(); throw new UserError("Umbra's model engine did not answer in time");
  }
  stop(): void { this.stopped = true; for (const s of this.stops.values()) s.abort(); this.child?.kill(); clearTimeout(this.later); }

  private async ask(route: string, body?: unknown, signal: AbortSignal = AbortSignal.timeout(60000), method?: string): Promise<Response> {
    const res = await this.fetch((await this.ready()) + route, { method: method ?? (body ? "POST" : "GET"), signal, ...(body ? { body: JSON.stringify(body) } : {}) });
    if (!res.ok) { const text = await res.text(); let why = text.slice(0, 300); try { why = JSON.parse(text).error ?? why; } catch { /* plain text */ } throw new UserError(why || `Error ${res.status}`); }
    return res;
  }

  // --- What is here

  /** Whether there is any model, without starting the engine for it. */
  async any(): Promise<boolean> { return this.running || (await fs.readdir(path.join(this.dir, "manifests")).catch(() => [])).length > 0; }

  async list(): Promise<OwnModel[]> {
    const [tags, ps] = await Promise.all([this.ask("/api/tags").then((r) => r.json() as any), this.ask("/api/ps").then((r) => r.json() as any)]);
    const loaded = new Set((ps.models ?? []).map((m: any) => m.model ?? m.name));
    return (tags.models ?? []).map((m: any): OwnModel => ({ name: m.model ?? m.name, size: m.size ?? 0, parameters: m.details?.parameter_size ?? "", quality: m.details?.quantization_level ?? "", loaded: loaded.has(m.model ?? m.name), fits: this.fits(m.size ?? 0) }))
      .sort((a: OwnModel, b: OwnModel) => a.name.localeCompare(b.name));
  }
  async remove(name: string): Promise<void> { await this.ask("/api/delete", { model: name }, undefined, "DELETE"); }

  /** Whether a model of this size leaves room for the rest of the computer. */
  private fits(size: number): OwnModel["fits"] { return size + 2e9 < this.deps.memory * 0.67 ? "yes" : size + 1.5e9 < this.deps.memory * 0.85 ? "tight" : "no"; }

  // --- Moving in from LM Studio and Ollama

  private ollamaDir(): string { return this.deps.ollamaModels ?? process.env.OLLAMA_MODELS ?? path.join(this.deps.home, ".ollama", "models"); }
  private async studioDirs(): Promise<string[]> {
    const { home } = this.deps, out = [path.join(home, ".lmstudio", "models"), path.join(home, ".cache", "lm-studio", "models")];
    for (const f of [path.join(home, ".lmstudio", "settings.json"), path.join(home, ".cache", "lm-studio", "settings.json")])
      try { const d = JSON.parse(await fs.readFile(f, "utf8")).downloadsFolder; if (typeof d === "string" && path.isAbsolute(d)) out.push(d); } catch { /* the usual place */ }
    const real = await Promise.all(out.map((d) => fs.realpath(d).catch(() => null)));
    return [...new Set(real.filter((d): d is string => !!d && d !== home && d !== "/"))];
  }

  async found(): Promise<FoundModel[]> { return [...await this.inStudio(), ...await this.inOllama()]; }

  private async inStudio(): Promise<FoundModel[]> {
    const out: FoundModel[] = [];
    for (const root of await this.studioDirs()) for (const maker of await folders(root)) for (const repo of await folders(path.join(root, maker))) {
      const dir = path.join(root, maker, repo), files = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
      const names = files.filter((f) => f.isFile() && !f.name.startsWith(".")).map((f) => f.name), size = async (n: string) => (await fs.stat(path.join(dir, n))).size;
      const ggufs = names.filter((n) => /\.gguf$/i.test(n)), extra = ggufs.filter((n) => /mmproj/i.test(n)).sort((a, b) => Number(/f16/i.test(b)) - Number(/f16/i.test(a)))[0];
      for (const file of ggufs) {
        if (/mmproj/i.test(file)) continue;
        const part = SPLIT.exec(file);
        if (part && Number(part[1]) !== 1) continue;
        out.push({ id: path.join(dir, file), from: "LM Studio", name: studioName(maker, repo, file), size: await size(file) + (extra ? await size(extra) : 0), ...(part && { problem: "It is split into several files, which Umbra cannot move. Download it again below." }) });
      }
      if (!ggufs.length && names.some((n) => /\.safetensors$/i.test(n))) {
        const sizes = await Promise.all(names.map(size));
        out.push({ id: dir, from: "LM Studio", name: `${maker}/${repo}`, size: sizes.reduce((a, b) => a + b, 0), problem: "It is in Apple's MLX format, which Umbra cannot run. Find the same model in GGUF format.", look: repo.replace(/[-_](mlx|gguf|[2-8]-?bit|\dbit|bf16|fp16|dwq|qat)\b.*$/i, "").replace(/[-_]+/g, " ").trim() });
      }
    }
    return out;
  }
  private async manifests(): Promise<{ file: string; name: string; manifest: Manifest }[]> {
    const root = path.join(this.ollamaDir(), "manifests"), out: { file: string; name: string; manifest: Manifest }[] = [];
    for (const f of await fs.readdir(root, { recursive: true, withFileTypes: true }).catch(() => [])) {
      if (!f.isFile() || f.name.startsWith(".")) continue;
      const file = path.join(f.parentPath, f.name), at = path.relative(root, file).split(path.sep);
      if (at.length < 4) continue;
      try {
        const manifest = JSON.parse(await fs.readFile(file, "utf8")) as Manifest;
        if (!isDigest(manifest.config?.digest) || !Array.isArray(manifest.layers) || !manifest.layers.every((l) => isDigest(l.digest))) continue;
        const [host, space, ...rest] = at, tag = rest.pop()!;
        out.push({ file, manifest, name: `${host === "registry.ollama.ai" ? space === "library" ? "" : `${space}/` : `${host}/${space}/`}${rest.join("/")}:${tag}` });
      } catch { /* not a model */ }
    }
    return out;
  }
  private async inOllama(): Promise<FoundModel[]> {
    return (await this.manifests()).filter((m) => m.manifest.layers.some((l) => /image\.(model|tensor)$/.test(l.mediaType))) // a cloud model has none
      .map((m) => ({ id: m.file, from: "Ollama" as const, name: m.name, size: m.manifest.layers.reduce((n, l) => n + l.size, 0),
        ...(m.manifest.layers.some((l) => /image\.tensor$/.test(l.mediaType)) && { problem: "It is in Apple's MLX format, which Umbra cannot run. Find the same model in GGUF format.", look: m.name.split(":")[0]!.split("/").pop()! }) }));
  }

  /** Moves one model in. The other app loses it only after it is here and can be read. */
  async bring(id: string): Promise<string> {
    const found = (await this.found()).find((f) => f.id === id);
    if (!found) throw new UserError("This model is not there any more");
    if (found.problem) throw new UserError(found.problem);
    return this.job(found.name, "move", found.size, (step, signal) => found.from === "Ollama" ? this.bringOllama(id, step, signal) : this.bringStudio(found, step, signal));
  }
  private async bringOllama(file: string, step: Step, signal: AbortSignal): Promise<string> {
    await this.ready();
    const all = await this.manifests(), mine = all.find((m) => m.file === file)!, blobs = path.join(this.ollamaDir(), "blobs"), digests = [...new Set([mine.manifest.config.digest, ...mine.manifest.layers.map((l) => l.digest)])];
    let done = 0;
    for (const d of digests) {
      const from = path.join(blobs, blobName(d)), size = (await fs.stat(from).catch(() => { throw new UserError(`${mine.name} is not complete in Ollama. Download it again below.`); })).size;
      await this.place(from, path.join(this.dir, "blobs", blobName(d)), (n) => step(done + n, "Moving"), signal); done += size;
    }
    const to = path.join(this.dir, "manifests", path.relative(path.join(this.ollamaDir(), "manifests"), file));
    await fs.mkdir(path.dirname(to), { recursive: true }); await fs.copyFile(file, to);
    if (!(await this.list()).some((m) => m.name === mine.name)) { await fs.rm(to, { force: true }); throw new UserError(`${mine.name} could not be read after the move, so it stays in Ollama`); }
    await fs.rm(file);
    const still = new Set((await this.manifests()).flatMap((m) => [m.manifest.config.digest, ...m.manifest.layers.map((l) => l.digest)]));
    for (const d of digests) if (!still.has(d)) await fs.rm(path.join(blobs, blobName(d)), { force: true });
    return mine.name;
  }
  private async bringStudio(found: FoundModel, step: Step, signal: AbortSignal): Promise<string> {
    await this.ready();
    const dir = path.dirname(found.id), names = await fs.readdir(dir), others = names.filter((n) => /\.gguf$/i.test(n) && !/mmproj/i.test(n)).length > 1;
    const extra = names.filter((n) => /mmproj.*\.gguf$/i.test(n)).sort((a, b) => Number(/f16/i.test(b)) - Number(/f16/i.test(a)))[0], files: Record<string, string> = {};
    let done = 0;
    const placed: string[] = [];
    for (const name of [path.basename(found.id), ...(extra ? [extra] : [])]) {
      const from = path.join(dir, name), size = (await fs.stat(from)).size, digest = await digestOf(from, (n) => step(done + n, "Checking"), signal), to = path.join(this.dir, "blobs", blobName(digest));
      if (!existsSync(to)) placed.push(to);
      await this.place(from, to, (n) => step(done + n, "Moving"), signal);
      files[name] = digest; done += size;
    }
    const have = new Set((await this.list()).map((m) => m.name)); let name = found.name;
    for (let i = 2; have.has(name); i++) name = `${found.name}-${i}`;
    try {
      const last = await this.follow(await this.ask("/api/create", { model: name, files }, signal), () => {});
      const shown = last === "success" ? await this.ask("/api/show", { model: name }).then((r) => r.json() as any) : null;
      if (!shown?.details?.family) throw new UserError("the engine does not know this kind of model");
    } catch (error) {
      await this.remove(name).catch(() => {}); for (const p of placed) await fs.rm(p, { force: true });
      throw new UserError(`${found.name} could not be added, so it stays in LM Studio: ${messageOf(error)}`);
    }
    await fs.rm(found.id); if (extra && !others) await fs.rm(path.join(dir, extra));
    for (const d of [dir, path.dirname(dir)]) await fs.rmdir(d).catch(() => {}); // only when nothing is left in it
    return name;
  }
  /** The same file at a second place. On one disk that takes no time and no space; otherwise it is copied. */
  private async place(from: string, to: string, step: (n: number) => void, signal: AbortSignal): Promise<void> {
    const real = await fs.realpath(from), { size } = await fs.stat(real);
    if (await fs.stat(to).then((s) => s.size === size, () => false)) return;
    await fs.mkdir(path.dirname(to), { recursive: true });
    try { await fs.link(real, to); return; } catch (error) { if (!["EXDEV", "EPERM", "ENOTSUP", "EMLINK"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error; }
    const free = statfsSync(path.dirname(to)); if (Number(free.bavail) * Number(free.bsize) < size + 2e9) throw new UserError(`There is not enough free space on this disk: ${Math.ceil(size / 1e9)} GB are needed`);
    const part = `${to}-moving`, out = await fs.open(part, "w", 0o600);
    try { let n = 0; for await (const chunk of createReadStream(real, { highWaterMark: 4 << 20, signal })) { await out.write(chunk as Buffer); step(n += (chunk as Buffer).length); } await out.sync(); await out.close(); }
    catch (error) { await out.close().catch(() => {}); await fs.rm(part, { force: true }); throw error; }
    if ((await fs.stat(part)).size !== size) { await fs.rm(part, { force: true }); throw new UserError("The copy was not complete"); }
    await fs.rename(part, to);
  }

  // --- Getting more

  async search(source: ModelHit["source"], query: string): Promise<ModelHit[]> {
    const q = query.trim();
    if (source === "ollama") return parseLibrary(await this.page(`https://ollama.com/search?${new URLSearchParams({ q })}`));
    const list = JSON.parse(await this.page(`https://huggingface.co/api/models?${new URLSearchParams({ search: q, filter: "gguf", sort: "downloads", direction: "-1", limit: "30" })}`));
    return (Array.isArray(list) ? list : []).filter((m) => !m.gated && !m.private && /^[\w.-]+\/[\w.-]+$/.test(m.id)).map((m) => ({ source, id: m.id, about: "", tags: [], downloads: compact(Number(m.downloads) || 0) }));
  }
  /** The versions of a model that can be downloaded, with what this computer can hold. */
  async sizes(source: ModelHit["source"], id: string): Promise<ModelSize[]> {
    const list = source === "ollama" ? parseTags(id, await this.page(`https://ollama.com/${id.includes("/") ? id : `library/${id}`}/tags`)) : parseFiles(id, JSON.parse(await this.page(`https://huggingface.co/api/models/${id.split("/").map(encodeURIComponent).join("/")}/tree/main`)));
    const all = list.map((s) => ({ ...s, fits: this.fits(s.size) })), best = all.filter((s) => s.fits === "yes" && !/fp16|f16|bf16/i.test(s.name)).sort((a, b) => b.size - a.size)[0];
    return all.sort((a, b) => a.size - b.size).map((s) => ({ ...s, ...(s === best && { best: true }) }));
  }
  private async page(url: string): Promise<string> {
    let res: Response;
    try { res = await this.fetch(url, { signal: AbortSignal.timeout(20000), headers: { "user-agent": "Umbra" } }); } catch { throw new UserError(`${new URL(url).hostname} could not be reached. Check the internet connection.`); }
    if (!res.ok) throw new UserError(`${new URL(url).hostname} answered with error ${res.status}`);
    return res.text();
  }
  /** Downloads a model. What is already here is kept when it is stopped, so it goes on from there. */
  download(name: string): Promise<string> {
    if (!/^[\w.-]+(\/[\w.-]+){0,2}(:[\w.-]+)?$/.test(name)) throw new UserError("That is not the name of a model");
    return this.job(name, "download", 0, async (step, signal) => {
      if (await this.follow(await this.ask("/api/pull", { model: name }, signal), step) !== "success") throw new UserError("The download ended early. Try again, it goes on where it stopped.");
      const kind = (await this.ask("/api/show", { model: name }).then((r) => r.json() as any)).details?.format;
      if (kind && kind !== "gguf") { await this.remove(name); throw new UserError("This version is made for Apple's MLX format, which Umbra cannot run. Choose another one."); }
      return name;
    });
  }
  private async follow(res: Response, step: Step): Promise<string> {
    const parts = new Map<string, { total: number; done: number }>(), decoder = new TextDecoder(); let rest = "", status = "";
    const read = (line: string) => {
      if (!line.trim()) return;
      const x = JSON.parse(line); if (x.error) throw new UserError(String(x.error));
      status = x.status ?? status;
      if (x.digest && x.total) parts.set(x.digest, { total: x.total, done: x.completed ?? 0 });
      const all = [...parts.values()]; step(all.reduce((n, p) => n + p.done, 0), /^verifying/.test(status) ? "Checking" : "Downloading", all.reduce((n, p) => n + p.total, 0));
    };
    for await (const bytes of res.body as unknown as AsyncIterable<Uint8Array>) { rest += decoder.decode(bytes, { stream: true }); const lines = rest.split("\n"); rest = lines.pop()!; lines.forEach(read); }
    read(rest); return status;
  }

  // --- Work that takes a while

  current(): ModelJob[] { return [...this.jobs.values()]; }
  cancel(name: string): void { this.stops.get(name)?.abort(); if (this.jobs.get(name)?.error) { this.jobs.delete(name); this.tell(true); } }
  private async job(name: string, kind: ModelJob["kind"], total: number, run: (step: Step, signal: AbortSignal) => Promise<string>): Promise<string> {
    if (this.stops.has(name)) throw new UserError(`${name} is already being worked on`);
    const stop = new AbortController(), job: ModelJob = { name, kind, done: 0, total, step: "Starting" };
    this.stops.set(name, stop); this.jobs.set(name, job); this.tell(true);
    try {
      const result = await run((done, step, all) => { job.done = done; job.step = step; if (all) job.total = all; this.tell(); }, stop.signal);
      this.jobs.delete(name); return result;
    } catch (error) {
      if (stop.signal.aborted) { this.jobs.delete(name); throw new UserError("Stopped"); }
      job.error = messageOf(error); throw error;
    } finally { this.stops.delete(name); this.tell(true); }
  }
  private tell(now = false): void {
    clearTimeout(this.later);
    if (this.stopped) return;
    if (now || Date.now() - this.lastTold > 250) { this.lastTold = Date.now(); this.deps.changed(this.current().map((j) => ({ ...j }))); }
    else this.later = setTimeout(() => this.tell(true), 250);
  }
}
type Step = (done: number, step: string, total?: number) => void;

const folders = async (dir: string) => (await fs.readdir(dir, { withFileTypes: true }).catch(() => [])).filter((d) => d.isDirectory() && !d.name.startsWith(".")).map((d) => d.name);
const compact = (n: number) => n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n);

/** "lmstudio-community/Qwen3-8B-GGUF/Qwen3-8B-Q4_K_M.gguf" becomes "qwen3-8b:q4_k_m". */
export function studioName(_maker: string, repo: string, file: string): string {
  const base = file.replace(/\.gguf$/i, "").replace(/-\d{5}-of-\d{5}$/, ""), quality = /[-._]((?:i\d-)?(?:i?q\d\w*|bf16|f16|f32|fp16|mxfp\d\w*))$/i.exec(base);
  const clean = (s: string) => s.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "").slice(0, 70);
  return `${clean(quality ? base.slice(0, quality.index) : base) || clean(repo) || "model"}:${quality ? clean(quality[1]!) : "latest"}`;
}
async function digestOf(file: string, step: (n: number) => void, signal: AbortSignal): Promise<string> {
  const hash = createHash("sha256"); let n = 0;
  for await (const chunk of createReadStream(file, { highWaterMark: 4 << 20, signal })) { hash.update(chunk as Buffer); step(n += (chunk as Buffer).length); }
  return `sha256:${hash.digest("hex")}`;
}
async function freePort(wanted: number): Promise<number> {
  const attempt = (port: number) => new Promise<number | null>((done) => { const s = net.createServer(); s.once("error", () => done(null)); s.listen(port, "127.0.0.1", () => { const p = (s.address() as net.AddressInfo).port; s.close(() => done(p)); }); });
  return await attempt(wanted) ?? await attempt(0) ?? wanted;
}

const text = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&quot;/g, '"').replace(/&#x27;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
/** Ollama has no search for programs, so its web page is read. */
export function parseLibrary(html: string): ModelHit[] {
  return html.split(/<li[\s>]/).slice(1).flatMap((item) => {
    const id = /<a href="\/(?:library\/)?([\w.-]+(?:\/[\w.-]+)?)"/.exec(item)?.[1];
    if (!id || !/<h2/.test(item)) return [];
    const chips = [...item.matchAll(/<span\s+class="[^"]*rounded-md[^"]*"[^>]*>([\s\S]*?)<\/span>/g)].map((m) => text(m[1]!)).filter(Boolean);
    if (chips.length && chips.every((c) => /^cloud$/i.test(c))) return [];
    return [{ source: "ollama" as const, id, about: text(/<p[^>]*>([\s\S]*?)<\/p>/.exec(item)?.[1] ?? "").slice(0, 300), tags: chips.slice(0, 12), downloads: /title="[\d,]+ downloads"[\s\S]*?<span\s*>([\d.]+[KMB]?)<\/span>/.exec(item)?.[1] ?? "" }];
  });
}
export function parseTags(id: string, html: string): Omit<ModelSize, "fits">[] {
  const out = new Map<string, Omit<ModelSize, "fits">>(), safe = id.replace(/[.]/g, "\\.");
  for (const m of html.matchAll(new RegExp(`href="/(?:library/)?(${safe}:[\\w.-]+)"[\\s\\S]*?([\\d.]+)\\s?(MB|GB|TB)\\b`, "g"))) {
    const name = m[1]!, between = m[0].slice(6 + name.length);
    if (out.has(name) || /mlx|cloud|nvfp\d|dflash/i.test(name.split(":")[1]!) || new RegExp(`href="/(?:library/)?${safe}:(?!${name.split(":")[1]!.replace(/[.]/g, "\\.")}")`).test(between)) continue;
    out.set(name, { name, label: name.split(":")[1]!, size: Number(m[2]) * { MB: 1e6, GB: 1e9, TB: 1e12 }[m[3] as "MB" | "GB" | "TB"] });
  }
  return [...out.values()];
}
export function parseFiles(id: string, files: unknown): Omit<ModelSize, "fits">[] {
  return (Array.isArray(files) ? files : []).filter((f) => f?.type === "file" && /\.gguf$/i.test(f.path) && !/mmproj|imatrix/i.test(f.path) && !SPLIT.test(f.path) && !f.path.includes("/")).flatMap((f) => {
    const quality = /[-._]((?:i?q\d\w*|bf16|f16|f32))\.gguf$/i.exec(f.path)?.[1];
    return quality ? [{ name: `hf.co/${id}:${quality}`, label: quality, size: Number(f.lfs?.size ?? f.size) || 0 }] : [];
  });
}
