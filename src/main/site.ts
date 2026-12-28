import { randomBytes } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import type { SiteState } from "../shared/phone";
import { UserError, messageOf } from "./errors";
import type { Cipher } from "./settings";

interface Saved { on?: boolean; address?: string; key?: string }
export interface SiteDeps { cipher: Cipher; port(): number; changed(): void; fetch: typeof fetch }
const OWN = "/__umbra/";

/** What the user typed or pasted, as the address of a website. Only encrypted ones, except on this computer itself. */
export function siteAddress(text: string): string {
  let url: URL; try { url = new URL(/^https?:\/\//i.test(text.trim()) ? text.trim() : `https://${text.trim()}`); } catch { throw new UserError("Enter the address of your website, such as umbra.name.workers.dev"); }
  const here = url.hostname === "localhost";
  if (!(url.protocol === "https:" || here) || url.username || (!here && !url.hostname.includes("."))) throw new UserError("Enter the address of your website, such as umbra.name.workers.dev");
  return url.origin;
}

/**
 * Umbra's website in the user's own Cloudflare account (the folder `web`). The Mac calls it and keeps the call open;
 * what a phone asks there arrives through the call and is answered by the phone page's own server on this Mac.
 */
export class Site {
  private file: string; private saved: Saved = {}; private session: string | null = null; private known: string | null = null;
  private step: SiteState["step"] = "off"; private error: string | undefined;
  private socket: WebSocket | null = null; private run = 0; private failures = 0; private timer: NodeJS.Timeout | undefined; private beat: NodeJS.Timeout | undefined;
  private asks = new Map<number, http.ClientRequest>(); private agent = new http.Agent({ keepAlive: true });
  constructor(data: string, private deps: SiteDeps) {
    this.file = path.join(data, "site.json");
    try { this.saved = JSON.parse(readFileSync(this.file, "utf8")); } catch { /* never used */ }
    rmSync(path.join(data, "cloudflare"), { recursive: true, force: true }); rmSync(path.join(data, "cloudflare.json"), { force: true }); // from 0.8.0, which used a tunnel
  }
  state(): SiteState { return { step: this.step, address: this.saved.address ?? null, error: this.error }; }
  /** The name phones use while the website is connected. */
  get host(): string | null { return this.step === "on" ? new URL(this.saved.address!).hostname : null; }
  private save(): void { writeFileSync(this.file + ".tmp", JSON.stringify(this.saved, null, 2), { mode: 0o600 }); renameSync(this.file + ".tmp", this.file); }
  private set(step: SiteState["step"], error?: string): void { this.step = step; this.error = error; this.deps.changed(); }
  private key(): string {
    const have = this.session ?? this.known; if (have) return have;
    if (!this.saved.key) throw new UserError("Connect the website again.");
    try { return this.known = this.deps.cipher.decrypt(Buffer.from(this.saved.key, "base64")); } catch { throw new UserError("The key for your website could not be read. Delete it in Cloudflare, deploy it again, then connect it here."); }
  }

  /** The key in use, for the Umbra that takes this one's place. */
  held(): string | null { return this.session ?? this.known; }
  take(key: string): void { if (this.saved.key) this.known = key; else if (this.saved.address) this.session = key; }

  async connect(text?: string): Promise<void> {
    const address = text === undefined ? this.saved.address : siteAddress(text);
    if (!address) throw new UserError("Enter the address of your website first");
    if (address !== this.saved.address || (!this.saved.key && !this.session)) {
      // Every website gets a key of its own, so that a wrong address learns nothing useful.
      const key = randomBytes(32).toString("base64url"), safe = this.deps.cipher.available();
      this.session = safe ? null : key; this.known = key; this.saved = { address, ...(safe && { key: this.deps.cipher.encrypt(key).toString("base64") }) };
    }
    this.saved.on = true; this.save(); this.end(); await this.call(this.run);
  }
  /** Connects again after a start of the app, if the user left it on. */
  resume(): void { if (this.saved.on && this.saved.address && this.step === "off") { this.end(); void this.call(this.run); } }
  off(): void { this.end(); this.saved.on = false; this.save(); this.set("off"); }
  /** Stops, but comes back with the phone page. */
  pause(): void { this.end(); this.step = "off"; this.error = undefined; }
  private end(): void { this.run++; clearTimeout(this.timer); clearInterval(this.beat); this.hangUp(); const s = this.socket; this.socket = null; try { s?.close(); } catch { /* not open yet */ } this.failures = 0; }
  private hangUp(): void { for (const r of this.asks.values()) r.destroy(); this.asks.clear(); }

  private async call(run: number): Promise<void> {
    const address = this.saved.address!, name = new URL(address).host;
    if (this.step !== "connecting") this.set("connecting");
    let key = "";
    try {
      key = this.key();
      const res = await this.deps.fetch(`${address}${OWN}status`, { headers: { "x-umbra-key": key }, redirect: "error", signal: AbortSignal.timeout(15000) }).catch(() => null);
      if (run !== this.run) return;
      if (!res || res.status >= 500 || res.status === 429) return this.later(run, `${name} does not answer${res ? ` (${res.status})` : ""}. A new website can take some minutes.`);
      const s = await res.json().catch(() => null) as { umbra?: number; claimed?: boolean; mine?: boolean } | null;
      if (run !== this.run) return;
      if (s?.umbra !== 1) throw new UserError(`${name} is not Umbra's website. Check the address.${res.status === 401 || res.status === 403 || res.status === 302 ? " If Cloudflare Access protects it, turn that off for this name." : ""}`);
      if (s.claimed && !s.mine) throw new UserError("This website already belongs to another Mac, or to an earlier Umbra. Delete it in Cloudflare and deploy it again.");
    } catch (error) { if (run === this.run) this.set("error", messageOf(error)); return; }
    const ws = this.socket = new WebSocket(`${address.replace(/^http/, "ws")}${OWN}mac`, ["umbra", key]); ws.binaryType = "arraybuffer";
    let heard = Date.now();
    ws.onopen = () => {
      if (run !== this.run) { ws.close(); return; }
      this.failures = 0; heard = Date.now(); this.set("on");
      // A call that broke without a word is noticed within a minute.
      this.beat = setInterval(() => { if (Date.now() - heard > 65000) lost(); else ws.send("ping"); }, 25000); this.beat.unref();
    };
    ws.onmessage = ({ data }) => { heard = Date.now(); if (run === this.run && data !== "pong") this.receive(ws, data); };
    const lost = () => { if (this.socket !== ws) return; this.socket = null; clearInterval(this.beat); this.hangUp(); try { ws.close(); } catch { /* closed */ } if (run === this.run) this.later(run, "The website hung up."); };
    ws.onclose = lost; ws.onerror = lost;
  }
  private later(run: number, why: string): void {
    this.set("connecting", `${why} Trying again by itself.`);
    this.timer = setTimeout(() => { if (run === this.run) void this.call(run); }, Math.min(30000, 1000 * 2 ** this.failures++));
  }

  private receive(ws: WebSocket, data: string | ArrayBuffer): void {
    if (typeof data !== "string") { this.asks.get(new DataView(data).getUint32(0))?.write(Buffer.from(data, 4)); return; }
    let m: { t: string; id: number; method: string; path: string; headers: Record<string, string> }; try { m = JSON.parse(data); } catch { return; }
    if (m.t === "end") { this.asks.get(m.id)?.end(); return; }
    if (m.t === "drop") { this.asks.get(m.id)?.destroy(); this.asks.delete(m.id); return; }
    if (m.t !== "ask" || typeof m.path !== "string" || !m.path.startsWith("/")) return;
    const { id } = m, say = (v: string | Uint8Array<ArrayBuffer>) => { if (ws.readyState === ws.OPEN) ws.send(v); };
    const failed = () => { if (this.asks.delete(id)) say(JSON.stringify({ t: "failed", id })); };
    try {
      // The name decides what is allowed, so it is set here and not taken from outside.
      const req = http.request({ host: "127.0.0.1", port: this.deps.port(), agent: this.agent, method: m.method, path: m.path, headers: { ...m.headers, host: new URL(this.saved.address!).host } }, (res) => {
        const { connection: _c, "keep-alive": _k, "transfer-encoding": _t, "content-length": _l, date: _d, "set-cookie": cookies, ...headers } = res.headers;
        say(JSON.stringify({ t: "answer", id, status: res.statusCode, headers: { ...headers, ...(cookies?.[0] && { "set-cookie": cookies[0] }) } }));
        res.on("data", (part: Buffer) => { for (let i = 0; i < part.length; i += 262144) { const p = part.subarray(i, i + 262144), out = new Uint8Array(4 + p.length); new DataView(out.buffer).setUint32(0, id); out.set(p, 4); say(out); } });
        res.on("end", () => { if (this.asks.delete(id)) say(JSON.stringify({ t: "done", id })); }); res.on("error", failed); res.on("aborted", failed);
      });
      req.on("error", failed); this.asks.set(id, req);
    } catch { say(JSON.stringify({ t: "failed", id })); }
  }
}
