import { execFile, spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { CloudState } from "../shared/phone";
import { UserError, messageOf } from "./errors";
import type { Cipher } from "./settings";

/** Cloudflare's own connector, one exact version, checked before it runs for the first time. */
const VERSION = "2026.12.2", RELEASE = `https://github.com/cloudflare/cloudflared/releases/download/${VERSION}/`;
const BUILDS: Record<string, { file: string; sha256: string }> = {
  "darwin-arm64": { file: "cloudflared-darwin-arm64.tgz", sha256: "9a01239dc2fbdb1af4b7ea7230db612069ae2e6a2ca4466ee70e18b04b7156e3" },
  "linux-x64": { file: "cloudflared-linux-amd64", sha256: "758796d8fdea3c095a6899865e50a7a80b99d12d63a6e0e881ac14dcb1da51c2" },
};
interface Saved { on?: boolean; host?: string; token?: string }
export interface CloudDeps { cipher: Cipher; port(): number; open(url: string): void; changed(): void; fetch: typeof fetch }

/** The page where the user signs in, from what the connector prints. Nothing but Cloudflare's own page is ever opened. */
export const signInPage = (text: string): string | null => /https:\/\/dash\.cloudflare\.com\/argotunnel\?\S+/.exec(text)?.[0] ?? null;
/** The address Cloudflare made, from the answer of `route dns`. */
export const routedName = (text: string): string | null => /(?:CNAME |\s|^)((?:[a-z\d-]+\.)+[a-z\d-]{2,})\s+(?:which will route|updated to route|is already configured)/im.exec(text)?.[1]?.toLowerCase() ?? null;
export const quickName = (text: string): string | null => /https:\/\/((?!api\.)[a-z\d-]+\.trycloudflare\.com)/.exec(text)?.[1] ?? null;
/** What the connector needs to serve one address, and nothing else of the account. */
export const tokenOf = (credentials: string): string => {
  const c = JSON.parse(credentials);
  if (!c.AccountTag || !c.TunnelSecret || !c.TunnelID) throw new UserError("Cloudflare's answer was not complete. Try again.");
  return Buffer.from(JSON.stringify({ a: c.AccountTag, s: c.TunnelSecret, t: c.TunnelID, ...(c.Endpoint && { e: c.Endpoint }) })).toString("base64");
};
/** The part of the connector's log that says what went wrong. */
const reason = (log: string): string => {
  const lines = log.split("\n").map((l) => l.replace(/^\d{4}-\S+Z\s+/, "").trim()).filter((l) => /^(ERR|FTL)\b|fail|error/i.test(l));
  return (lines.at(-1) ?? log.trim().split("\n").at(-1) ?? "").replace(/^(ERR|FTL)\s+/, "").slice(0, 300);
};

/**
 * An address on the internet for the phone page, through the user's own Cloudflare account. The Mac only connects
 * outwards; no port is opened. The account's key is used once to create the address and then deleted.
 */
export class Cloudflare {
  private dir: string; private file: string; private saved: Saved = {};
  private step: CloudState["step"] = "off"; private error: string | undefined; private percent = 0; private quick: string | null = null; private slow = false;
  private child: ChildProcess | null = null; private run = 0; private again: NodeJS.Timeout | undefined; private failures = 0;
  constructor(data: string, private deps: CloudDeps) {
    this.dir = path.join(data, "cloudflare"); this.file = path.join(data, "cloudflare.json");
    try { this.saved = JSON.parse(readFileSync(this.file, "utf8")); } catch { /* never used */ }
  }
  state(): CloudState { return { step: this.step, host: this.host, name: this.saved.host ?? null, temporary: !!this.quick, percent: this.percent, slow: this.slow, error: this.error }; }
  /** The name the phone page may be asked for right now. */
  get host(): string | null { return this.step === "connecting" || this.step === "on" ? this.quick ?? this.saved.host ?? null : null; }
  private save(): void { writeFileSync(this.file + ".tmp", JSON.stringify(this.saved, null, 2), { mode: 0o600 }); renameSync(this.file + ".tmp", this.file); }
  private set(step: CloudState["step"], error?: string): void { this.step = step; this.error = error; this.deps.changed(); }

  /** Connects again after a start of the app, if the user left it on. */
  resume(): void { if (this.saved.on && this.saved.host && this.saved.token && !this.child) void this.connect().catch((e) => this.set("error", messageOf(e))); }
  /** Uses the address from before, or makes one: the user signs in at Cloudflare and picks a domain there. */
  async domain(fresh = false): Promise<void> {
    if (!fresh && this.saved.host && this.saved.token) { this.saved.on = true; this.save(); return this.connect(); }
    if (!this.deps.cipher.available()) throw new UserError("This computer has no secure place for Cloudflare's key, so this address cannot be set up.");
    this.end(); const run = this.run;
    try {
      await this.install(run); if (run !== this.run) return;
      const cert = path.join(this.dir, ".cloudflared", "cert.pem"), made = path.join(this.dir, "tunnel.json");
      rmSync(cert, { force: true }); rmSync(made, { force: true });
      try {
        this.set("signin");
        let opened = false;
        await this.tool(["tunnel", "login"], 11 * 60000, (text) => { const url = signInPage(text); if (url && !opened) { opened = true; this.deps.open(url); } });
        if (run !== this.run) return;
        if (!existsSync(cert)) throw new UserError("The sign-in at Cloudflare was not finished.");
        this.set("creating");
        const id = randomBytes(3).toString("hex");
        await this.tool(["tunnel", "--origincert", cert, "create", "--credentials-file", made, `umbra-${id}`]);
        const credentials = readFileSync(made, "utf8"), tunnel = JSON.parse(credentials).TunnelID as string;
        // Cloudflare adds the domain that was picked. A name that is taken is never overwritten.
        const route = (name: string) => this.tool(["tunnel", "--origincert", cert, "route", "dns", tunnel, name]);
        const host = routedName(await route("umbra").catch(() => route(`umbra-${id}`)));
        if (run !== this.run) return;
        if (!host) throw new UserError("Cloudflare did not say which address it made. Try again.");
        this.saved = { on: true, host, token: this.deps.cipher.encrypt(tokenOf(credentials)).toString("base64") }; this.save();
      } finally { rmSync(cert, { force: true }); rmSync(made, { force: true }); }
      await this.connect();
    } catch (error) { if (run === this.run) this.set("error", messageOf(error)); }
  }
  /** An address without a domain. It is a different one each time. */
  async link(): Promise<void> {
    this.end(); const run = this.run;
    if (this.saved.on) { this.saved.on = false; this.save(); }
    try { await this.install(run); if (run === this.run) this.serve(run, true); } catch (error) { if (run === this.run) this.set("error", messageOf(error)); }
  }
  /** Stops now and does not come back by itself. The address stays the user's. */
  off(): void { this.end(); if (this.saved.on) { this.saved.on = false; this.save(); } this.set("off"); }
  /** Stops, but comes back with the phone page. */
  pause(): void { this.end(); this.step = "off"; this.error = undefined; }
  private end(): void { this.run++; clearTimeout(this.again); this.child?.kill(); this.child = null; this.quick = null; this.failures = 0; this.slow = false; }

  private async connect(): Promise<void> { this.end(); const run = this.run; await this.install(run); if (run === this.run) this.serve(run, false); }
  private get binary(): string { return path.join(this.dir, `cloudflared-${VERSION}`); }
  private async install(run: number): Promise<void> {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 }); writeFileSync(path.join(this.dir, "config.yml"), "{}\n");
    if (existsSync(this.binary)) return;
    const build = BUILDS[`${process.platform}-${process.arch}`];
    if (!build) throw new UserError("Cloudflare is not available for this kind of computer in Umbra.");
    this.percent = 0; this.set("downloading");
    let res: Response; try { res = await this.deps.fetch(RELEASE + build.file); } catch { throw new UserError("Cloudflare's connector could not be downloaded. Is this Mac online?"); }
    if (!res.ok || !res.body) throw new UserError(`Cloudflare's connector could not be downloaded (${res.status}).`);
    const total = Number(res.headers.get("content-length")) || 0, parts: Uint8Array[] = []; let size = 0;
    for await (const part of res.body as unknown as AsyncIterable<Uint8Array>) {
      if (run !== this.run) { void res.body.cancel().catch(() => {}); return; }
      parts.push(part); size += part.length;
      const now = total ? Math.min(99, Math.floor(size / total * 100)) : 0; if (now >= this.percent + 5) { this.percent = now; this.deps.changed(); }
    }
    const data = Buffer.concat(parts);
    if (createHash("sha256").update(data).digest("hex") !== build.sha256) throw new UserError("The downloaded connector is not the expected file, so it was not used. Try again.");
    const temp = path.join(this.dir, "download"); rmSync(temp, { recursive: true, force: true }); mkdirSync(temp);
    try {
      writeFileSync(path.join(temp, "file"), data);
      if (build.file.endsWith(".tgz")) await promisify(execFile)("/usr/bin/tar", ["-xzf", path.join(temp, "file"), "-C", temp, "cloudflared"]); else renameSync(path.join(temp, "file"), path.join(temp, "cloudflared"));
      chmodSync(path.join(temp, "cloudflared"), 0o700); renameSync(path.join(temp, "cloudflared"), this.binary);
    } finally { rmSync(temp, { recursive: true, force: true }); }
  }
  // Its own home folder keeps it away from a setup the user may already have. Without a PATH it cannot open a browser by itself.
  private start(args: string[], env: Record<string, string> = {}): ChildProcess {
    return this.child = spawn(this.binary, args, { cwd: this.dir, env: { HOME: this.dir, PATH: "", ...env }, stdio: ["ignore", "pipe", "pipe"] });
  }
  private tool(args: string[], limit = 90000, seen?: (text: string) => void): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = this.start(args); let out = "";
      const timer = setTimeout(() => child.kill(), limit), more = (d: Buffer) => { out = (out + d).slice(-20000); seen?.(out); };
      child.stdout!.on("data", more); child.stderr!.on("data", more);
      child.once("error", (e) => { clearTimeout(timer); reject(new UserError(`Cloudflare's connector could not start: ${e.message}`)); });
      child.once("close", (code) => { clearTimeout(timer); if (this.child === child) this.child = null; if (code === 0) resolve(out); else reject(new UserError(`Cloudflare: ${reason(out) || "this was not finished"}`)); });
    });
  }
  private serve(run: number, quick: boolean): void {
    let token = "";
    if (!quick) { try { token = this.deps.cipher.decrypt(Buffer.from(this.saved.token!, "base64")); } catch { this.set("error", "The saved Cloudflare key could not be read. Set the address up again."); return; } }
    this.set("connecting");
    const common = ["tunnel", "--config", path.join(this.dir, "config.yml"), "--no-autoupdate", "--metrics", "127.0.0.1:0"], url = `http://127.0.0.1:${this.deps.port()}`;
    const child = quick ? this.start([...common, "--url", url]) : this.start([...common, "run", "--url", url], { TUNNEL_TOKEN: token });
    let log = "", up = false;
    const more = (d: Buffer) => {
      log = (log + d).slice(-20000); if (run !== this.run || up) return;
      if (quick && !this.quick) { this.quick = quickName(log); if (this.quick) this.deps.changed(); }
      if (/Registered tunnel connection/.test(log) && (!quick || this.quick)) { up = true; this.failures = 0; void this.check(run); }
    };
    child.stdout!.on("data", more); child.stderr!.on("data", more);
    let ended = false;
    const gone = (why: string) => {
      if (ended || run !== this.run) return; ended = true; this.child = null; this.quick = null; this.slow = false;
      if (quick) return this.set("error", `The temporary link ended${why ? `: ${why}` : ""}. Make a new one.`);
      this.set("connecting", why ? `Cloudflare: ${why}. Trying again.` : undefined);
      this.again = setTimeout(() => { if (run === this.run) this.serve(run, false); }, Math.min(60000, 2000 * 2 ** this.failures++));
    };
    child.once("error", (e) => gone(e.message)); child.once("close", () => gone(reason(log)));
  }
  /** It counts as on when the address really leads here, which can take a minute for a new name. */
  private async check(run: number): Promise<void> {
    for (let n = 0; run === this.run && this.host; n++) {
      await new Promise((r) => setTimeout(r, n ? 4000 : 1500));
      const host = this.host; if (run !== this.run || !host) return;
      const ok = await this.deps.fetch(`https://${host}/api/hello`, { redirect: "manual", signal: AbortSignal.timeout(10000) }).then(async (r) => r.status === 401 && (await r.text()).includes("Umbra"), () => false);
      if (run !== this.run) return;
      if (ok) { this.slow = false; this.set("on"); return; }
      if (n === 15 && !this.slow) { this.slow = true; this.deps.changed(); }
    }
  }
}
