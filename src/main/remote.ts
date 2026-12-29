import { isIntent } from "../shared/guide";
import { execFile } from "node:child_process";
import { createHash, createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import http from "node:http";
import { isIP, type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import { net, powerSaveBlocker } from "electron";
import type { Channel, EventName, Events } from "../shared/ipc";
import type { Near, PhoneProject, PhoneState, RemoteStatus } from "../shared/phone";
import { glimpse } from "./ai/chats";
import { findClaude } from "./claude-code";
import { UserError, messageOf } from "./errors";
import type { App, Main } from "./main";
import { newKeys, push, subscription, type PushKeys, type Subscription } from "./push";
import { isLocal, type Cipher } from "./settings";
import { Site } from "./site";

/** What a paired phone may use. Keys, the full settings, dialogs on the Mac and everything not listed stay out of reach. */
const ALLOWED = new Set<Channel>([
  "fs:list", "fs:read", "fs:image", "fs:files", "git:status",
  "ai:send", "ai:shell", "ai:continue", "ai:cancel", "ai:approve", "ai:models", "ai:warm", "ai:aside", "ai:asideStop", "ai:suggest", "jobs:list", "jobs:move", "jobs:output", "jobs:stop",
  "chats:enter", "chats:open", "chats:new", "chats:back", "chats:delete", "chats:rename", "chats:search",
  "group:ask", "group:combine", "group:cancel", "group:open",
  "changes:content", "changes:apply", "changes:reject", "changes:undo",
  "term:create", "term:write", "term:kill", "claude:start",
]);
/** Events a phone gets as they are. For the rest that matters it gets its whole state again. */
const FORWARD = new Set<EventName>(["ai:event", "aside", "jobs:changed", "chat:started", "changes:updated", "chats:changed", "group:updated"]);

interface Device { id: string; name: string; hash: string; added: number; seen: number; push?: Subscription; near?: { key: string; sessions: { hash: string; until: number }[] } }
interface Saved { on: boolean; awake: boolean; port: number; devices: Device[]; push?: PushKeys }
/** Where events for one phone go: a connection that stays open, or a box that the phone empties again and again. */
interface Sink { send(event: string, payload: unknown): void; beat(): void; end(): void; onClose(run: () => void): void }
interface Stream { res: Sink; device: string; app: App | null; id: string | null }

const TOO_SLOW = 8_000_000; // the phone connects again and starts from the current state
function live(res: http.ServerResponse): Sink {
  // no-transform: nothing on the way may hold events back to compress them
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store, no-transform", "x-accel-buffering": "no" });
  return {
    send: (event, payload) => { if (res.writableLength > TOO_SLOW) res.destroy(); else res.write(`data: ${JSON.stringify([event, payload])}\n\n`); },
    beat: () => { res.write("data: [\"here\",0]\n\n"); }, end: () => { res.end(); }, onClose: (run) => { res.on("close", run); },
  };
}
/** For ways that do not pass on an open stream. */
class Box implements Sink {
  private items: string[] = []; private size = 0; private waiting: http.ServerResponse | null = null; private closers: (() => void)[] = []; private closed = false; private timer: NodeJS.Timeout | undefined;
  constructor(readonly device: string) { this.rest(); }
  private rest(ms = 15000): void { clearTimeout(this.timer); this.timer = setTimeout(() => this.end(), ms); this.timer.unref(); }
  send(event: string, payload: unknown): void {
    if (this.closed) return;
    const text = JSON.stringify([event, payload]); this.items.push(text); this.size += text.length;
    if (this.size > TOO_SLOW) return this.end();
    if (this.waiting) setImmediate(() => this.give()); // what belongs together goes out together
  }
  private give(): void {
    const res = this.waiting; if (!res) return;
    this.waiting = null; res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store, no-transform" }).end(`[${this.items.join(",")}]`); this.items = []; this.size = 0; this.rest();
  }
  take(res: http.ServerResponse): void {
    this.give(); clearTimeout(this.timer); this.waiting = res;
    res.on("close", () => { if (this.waiting === res) { this.waiting = null; this.rest(2000); } }); // hung up
    if (this.items.length) this.give(); else setTimeout(() => { if (this.waiting === res) this.give(); }, 25000).unref();
  }
  beat(): void { /* the phone asks by itself */ }
  end(): void { if (this.closed) return; this.closed = true; this.give(); clearTimeout(this.timer); for (const run of this.closers) run(); }
  onClose(run: () => void): void { this.closers.push(run); }
}

const COOKIE = "umbra_phone", LETTERS = "ABCDEFGHJKMNPQRSTVWXYZ23456789", CODE_LIFE = 10 * 60000, PROOF_LIFE = 10 * 60000, HOME_LIFE = 24 * 3600000;
const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".png": "image/png", ".woff2": "font/woff2", ".webmanifest": "application/manifest+json" };
const hash = (token: string) => createHash("sha256").update(token).digest("hex");

/** Addresses of this computer: in the home network, and in a Tailscale network (100.64.0.0/10). */
export function addresses(all: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces()): { home: string[]; away: string | null } {
  const found = Object.entries(all).flatMap(([name, list]) => (list ?? []).filter((a) => a.family === "IPv4" && !a.internal).map((a) => ({ name, address: a.address })));
  const tail = (a: string) => { const [x, y] = a.split(".").map(Number); return x === 100 && y! >= 64 && y! < 128; };
  const home = found.filter((f) => !tail(f.address) && !/^(utun|bridge|docker|veth|vmnet|ppp|ipsec)/.test(f.name));
  const rank = (a: string) => a.startsWith("169.254.") ? 2 : /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(a) ? 0 : 1;
  return { home: home.sort((a, b) => rank(a.address) - rank(b.address) || a.name.localeCompare(b.name)).map((f) => f.address), away: found.find((f) => tail(f.address))?.address ?? null };
}
/** Only names that cannot belong to a web site, so that no site can point its own name at this server. */
export const ownHost = (host: string | undefined): boolean => {
  const name = (host ?? "").replace(/:\d+$/, "").replace(/^\[|\]$/g, "").toLowerCase();
  return isIP(name) !== 0 || name === "localhost" || /^[\w-]+\.local$/.test(name) || /^[\w-]+\.[\w-]+\.ts\.net$/.test(name);
};

/**
 * The app on a phone: a small web server on this Mac, off until the user turns it on. A phone gets in with a code shown
 * on the Mac's screen, once, and then holds a secret of its own, which can be taken away again.
 */
export class Remote {
  private file: string;
  private saved: Saved;
  private server: http.Server | null = null;
  private error: string | undefined;
  private code = ""; private expires = 0; private wrong = 0;
  private streams = new Set<Stream>();
  private boxes = new Map<string, Box>();
  private invites = new Map<string, number>();
  private used = new Map<string, number>();
  readonly site: Site;
  private terms = new Map<Sink, { app: App; id: string; device: string }>();
  private blocker: number | null = null;
  private localName: string | null = null;
  private beat: NodeJS.Timeout | undefined;
  private stale = new Set<App>();
  constructor(data: string, private ui: string, private main: Main, cipher: Cipher) {
    this.site = new Site(data, { cipher, port: () => this.saved.port, changed: () => void this.changed(), fetch: ((url: string, init?: RequestInit) => net.fetch(url, init)) as typeof fetch });
    this.file = path.join(data, "phones.json");
    let old: Partial<Saved> = {};
    try { old = JSON.parse(readFileSync(this.file, "utf8")); } catch { /* first use */ }
    this.saved = {
      on: old.on === true, awake: old.awake !== false, port: Number.isInteger(old.port) && old.port! > 1023 && old.port! < 65536 ? old.port! : 7315,
      devices: Array.isArray(old.devices) ? old.devices.filter((d) => d && typeof d.id === "string" && typeof d.name === "string" && /^[\da-f]{64}$/.test(d.hash)) : [],
      ...(typeof old.push?.publicKey === "string" && typeof old.push.privateKey === "string" && { push: old.push }),
    };
  }
  private save(): void {
    mkdirSync(path.dirname(this.file), { recursive: true });
    writeFileSync(this.file + ".tmp", JSON.stringify(this.saved, null, 2), { mode: 0o600 }); renameSync(this.file + ".tmp", this.file);
  }

  // ---- for the Mac's window ----
  status(): RemoteStatus {
    const { home, away } = addresses(), at = (host: string) => `http://${host}:${this.saved.port}`;
    if (this.server && Date.now() > this.expires) this.freshCode();
    return {
      on: this.saved.on, awake: this.saved.awake, port: this.saved.port, error: this.error, away: away && at(away),
      home: home.length ? [...(this.localName ? [at(`${this.localName}.local`)] : []), ...home.map(at)] : [],
      code: this.code, expires: this.expires, site: this.site.state(),
      devices: this.saved.devices.map((d) => ({ id: d.id, name: d.name, added: d.added, seen: d.seen, notify: !!d.push, online: [...this.streams].some((s) => s.device === d.id) })),
    };
  }
  private changed(): RemoteStatus { const s = this.status(); for (const { space } of this.main.tabs) space?.tell("remote:changed", s); return s; }
  async set(patch: { on?: boolean; awake?: boolean }): Promise<RemoteStatus> {
    if (typeof patch.awake === "boolean") this.saved.awake = patch.awake;
    if (typeof patch.on === "boolean") this.saved.on = patch.on;
    this.save();
    if (this.saved.on && !this.server) await this.start(); else if (!this.saved.on) this.stop();
    this.stayAwake();
    return this.changed();
  }
  /** Umbra's website in the user's Cloudflare account. */
  async setSite(what: { address?: string; on?: boolean }): Promise<RemoteStatus> {
    if (!this.server) throw new UserError("Turn on \"Allow my iPhone\" first");
    if (what.on === false) this.site.off(); else await this.site.connect(what.address);
    return this.changed();
  }
  newCode(): RemoteStatus { this.freshCode(); return this.changed(); }
  private freshCode(): void { this.code = Array.from({ length: 8 }, () => LETTERS[randomInt(LETTERS.length)]).join(""); this.expires = Date.now() + CODE_LIFE; this.wrong = 0; }
  remove(id: string): RemoteStatus {
    this.saved.devices = this.saved.devices.filter((d) => d.id !== id); this.save();
    for (const s of this.streams) if (s.device === id) s.res.end();
    for (const [res, t] of this.terms) if (t.device === id) res.end();
    return this.changed();
  }
  private stayAwake(): void {
    const want = !!this.server && this.saved.awake;
    if (want && this.blocker === null) this.blocker = powerSaveBlocker.start("prevent-app-suspension");
    if (!want && this.blocker !== null) { powerSaveBlocker.stop(this.blocker); this.blocker = null; }
  }

  async start(): Promise<void> {
    if (!this.saved.on || this.server) return;
    this.localName ??= await new Promise<string | null>((done) => {
      if (process.platform !== "darwin") return done(null);
      execFile("scutil", ["--get", "LocalHostName"], { timeout: 3000 }, (e, out) => done(!e && /^[\w-]+$/.test(out.trim()) ? out.trim() : null));
    });
    const server = http.createServer((req, res) => void this.handle(req, res).catch((error) => { if (!res.headersSent) this.json(res, 500, { error: messageOf(error) }); else res.end(); }));
    server.keepAliveTimeout = 60000;
    this.error = await new Promise<string | undefined>((done) => {
      server.once("error", (e: NodeJS.ErrnoException) => done(e.code === "EADDRINUSE" ? `Another app already uses port ${this.saved.port}. Quit it, then turn this on again.` : e.message));
      server.listen(this.saved.port, "0.0.0.0", () => done(undefined));
    });
    if (this.error) return;
    this.saved.port = (server.address() as AddressInfo).port;
    this.server = server; this.freshCode(); this.stayAwake(); this.site.resume();
    // Without this, a phone that lost the network would look connected for a long time.
    clearInterval(this.beat);
    this.beat = setInterval(() => { for (const r of [...[...this.streams].map((s) => s.res), ...this.terms.keys()]) r.beat(); }, 15000);
    this.beat.unref();
  }
  stop(): void { this.site.pause(); for (const b of this.boxes.values()) b.end(); clearInterval(this.beat); this.server?.close(); this.server?.closeAllConnections(); this.server = null; this.error = undefined; this.code = ""; this.stayAwake(); }

  // ---- from the app to phones ----
  private push(res: Sink, event: string, payload: unknown): void { res.send(event, payload); }
  /** Tells phones that do not show the app right now. */
  notify(root: string, name: string, state: "waiting" | "done"): void {
    for (const d of this.saved.devices) if (d.push && ![...this.streams].some((s) => s.device === d.id)) void this.alert(d, { root, title: name, body: state === "waiting" ? "The AI needs your answer" : "The AI is done" }).catch((e) => console.error(messageOf(e)));
  }
  private async alert(d: Device, message: { root: string; title: string; body: string }): Promise<void> {
    if (!this.server || !d.push || !this.saved.push) return;
    const wanted = await push(d.push, message, this.saved.push, hash(message.root).slice(0, 32), ((url: string, init: RequestInit) => net.fetch(url, init)) as typeof fetch);
    if (!wanted) { d.push = undefined; this.save(); this.changed(); }
  }
  announce(event: "projects:changed" | "projects:news", payload: unknown): void { for (const s of this.streams) this.push(s.res, event, payload); }
  publish<E extends EventName>(app: App, event: E, payload: Events[E]): void {
    if (event === "term:data" || event === "term:exit") {
      const { id } = payload as { id: string };
      for (const [res, t] of this.terms) if (t.app === app && t.id === id) this.push(res, event, payload);
      if (event === "term:exit") {
        const { code } = payload as Events["term:exit"], kind = app.terminals.list().find((t) => t.id === id)?.kind;
        // Claude Code that stops with an error says why in its last lines, which would be gone with its screen.
        const last = code && kind === "claude" ? stripVTControlCharacters(app.terminals.log(id) ?? "").trim().split(/\r?\n/).slice(-4).join("\n").slice(-400) : "";
        if (kind === "claude") for (const s of this.streams) if (s.app === app) this.push(s.res, "claude:ended", last);
        this.sync(app);
      }
      return;
    }
    if (event === "settings:changed" || event === "chat:opened" || event === "term:opened") return this.sync(app);
    if (FORWARD.has(event)) for (const s of this.streams) if (s.app === app) this.push(s.res, event, payload);
  }
  /** Something changed that is the same in every project. */
  everyone(): void { for (const app of new Set([...this.streams].map((s) => s.app))) if (app) this.sync(app); else for (const s of this.streams) if (!s.app) this.push(s.res, "sync", this.state(null)); }
  /** Sends the whole state again, once, however many things changed. */
  sync(app: App): void {
    if (!this.streams.size || this.stale.has(app)) return;
    this.stale.add(app);
    setImmediate(() => { this.stale.delete(app); for (const s of this.streams) if (s.app === app) this.push(s.res, "sync", this.state(app)); });
  }
  state(app: App | null): PhoneState {
    const s = (app ?? this.main.active)?.settings.get() ?? this.main.settings.get(), p = app?.project;
    return {
      root: p?.ws.root ?? null, name: p?.ws.info.name ?? "", projects: this.main.list(), recents: s.recents,
      ais: s.providers.map((x) => {
        const local = isLocal(x); let key = local;
        try { key ||= this.main.keys.get(x) !== null; } catch { /* the key cannot be read */ }
        return { id: x.id, name: x.name.replace(" (local)", ""), model: x.model, local, ready: key && !!x.model, think: x.think ?? "auto" };
      }),
      ai: s.activeProvider, power: s.editMode === "review" ? "review" : s.smartCommands ? (s.trust ? "own" : "smart") : "auto", prompts: s.prompts, looks: { theme: s.theme, day: s.dayTheme, night: s.nightTheme, accent: s.accent }, jobs: app?.jobs() ?? { waiting: false, jobs: [] },
      view: app?.view() ?? { meta: null, items: [] }, chats: p?.chats.list() ?? [], busy: p?.agent.busy ?? false, running: p?.agent.running ?? null, plan: app?.plan ?? [], approvals: [...app?.asking.values() ?? []], changes: p?.changes.list() ?? [],
      group: app?.groupView() ?? { meta: null, rounds: [], busy: false }, claude: !!findClaude(), terminals: app?.terminals.list() ?? [], update: this.main.updates.state(),
    };
  }

  // ---- from phones to the app ----
  private device(req: http.IncomingMessage): Device | null {
    const token = new RegExp(`(?:^|;\\s*)${COOKIE}=([\\w-]{40,60})(?:;|$)`).exec(req.headers.cookie ?? "")?.[1];
    if (!token) return null;
    const mine = Buffer.from(hash(token));
    const same = (h: string) => timingSafeEqual(Buffer.from(h), mine);
    // A sign-in made inside the home network, where others could listen, is worth nothing on the website.
    return this.saved.devices.find((d) => same(d.hash) || !this.outside(req) && d.near?.sessions.some((s) => s.until > Date.now() && same(s.hash))) ?? null;
  }
  private outside(req: http.IncomingMessage): boolean { const name = (req.headers.host ?? "").replace(/:\d+$/, "").toLowerCase(); return !!name && name === this.site.host; }
  private json(res: http.ServerResponse, status: number, value: unknown, headers: http.OutgoingHttpHeaders = {}): void {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...headers }).end(JSON.stringify(value));
  }
  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const outside = this.outside(req);
    if (!outside && !ownHost(req.headers.host)) { res.writeHead(403).end(); return; }
    res.setHeader("x-content-type-options", "nosniff"); res.setHeader("referrer-policy", "no-referrer"); res.setHeader("x-frame-options", "DENY");
    const url = new URL(req.url ?? "/", "http://phone");
    if (url.pathname === "/app.webmanifest" && req.method === "GET") return this.manifest(this.device(req), res);
    if (!url.pathname.startsWith("/api/")) return this.asset(url.pathname, req, res);
    if (req.method === "POST") {
      // Only this page itself may send anything; another site in the same browser cannot.
      let from = ""; try { from = new URL(req.headers.origin ?? "").host; } catch { /* none */ }
      if (from !== req.headers.host || !(url.pathname === "/api/update" ? /^application\/octet-stream$/ : /^application\/json/).test(req.headers["content-type"] ?? "")) { res.writeHead(403).end(); return; }
    } else if (req.method !== "GET") { res.writeHead(405).end(); return; }

    if (url.pathname === "/api/pair" && req.method === "POST") return this.pair(await this.body(req), res, outside, req.headers.host ?? "");
    const device = this.device(req);
    if (!device) return this.json(res, 401, { error: "This phone is not connected to Umbra" });
    if (Date.now() - device.seen > 60000) { device.seen = Date.now(); this.save(); }
    if (url.pathname === "/api/events") return this.events(url, device, req, res);
    if (url.pathname === "/api/poll") { const box = this.boxes.get(url.searchParams.get("box") ?? ""); if (box?.device === device.id) return box.take(res); return this.json(res, 404, { error: "Start again" }); }
    if (url.pathname === "/api/bye" && req.method === "POST") {
      const { id } = await this.body(req);
      for (const s of this.streams) if (id && s.id === id && s.device === device.id) { s.res.end(); this.streams.delete(s); this.changed(); }
      res.writeHead(204).end(); return;
    }
    if (url.pathname === "/api/term") return this.term(url, device, req, res);
    if (url.pathname === "/api/call" && req.method === "POST") {
      try { return this.json(res, 200, { ok: true, value: await this.call(await this.body(req), device, outside) ?? null }); }
      catch (error) { return this.json(res, 200, { ok: false, error: messageOf(error) }); }
    }
    if (url.pathname === "/api/update" && req.method === "POST") {
      try { return this.json(res, 200, { ok: true, value: await this.main.updates.add(Number(url.searchParams.get("at")), await this.bytes(req)) }); }
      catch (error) { return this.json(res, 200, { ok: false, error: messageOf(error) }); }
    }
    res.writeHead(404).end();
  }
  private async bytes(req: http.IncomingMessage): Promise<Buffer> {
    const chunks: Buffer[] = []; let size = 0;
    for await (const c of req) { chunks.push(c as Buffer); size += (c as Buffer).length; if (size > 6_000_000) throw new UserError("This is too large to send"); }
    return Buffer.concat(chunks);
  }
  private async body(req: http.IncomingMessage): Promise<any> {
    const data = await this.bytes(req);
    try { return JSON.parse(data.toString("utf8")) ?? {}; } catch { throw new UserError("The message could not be read"); }
  }
  private async asset(name: string, req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const file = path.join(this.ui, path.normalize(name === "/" ? "/index.html" : decodeURIComponent(name))), type = TYPES[path.extname(file)];
    if (req.method !== "GET" || !type || !file.startsWith(this.ui + path.sep)) { res.writeHead(404).end(); return; }
    const data = await readFile(file).catch(() => null);
    if (!data) { res.writeHead(404).end(); return; }
    res.writeHead(200, { "content-type": type, "cache-control": "no-cache", "content-security-policy": "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" }).end(data);
  }
  /** On the Home Screen the app does not share Safari's sign-in. A connected phone therefore installs it with a pass of its own, good once and for half an hour. */
  private manifest(device: Device | null, res: http.ServerResponse): void {
    let start = "/";
    if (device) {
      for (const [k, t] of this.invites) if (t < Date.now()) this.invites.delete(k);
      if (this.invites.size > 50) this.invites.delete(this.invites.keys().next().value!);
      const pass = randomBytes(24).toString("base64url"); this.invites.set(hash(pass), Date.now() + 30 * 60000); start = `/?pass=${pass}`;
    }
    const icon = (size: string) => ({ src: "/icon.png", sizes: size, type: "image/png" });
    res.writeHead(200, { "content-type": TYPES[".webmanifest"]!, "cache-control": "no-store" }).end(JSON.stringify({ id: "/", name: "Umbra", short_name: "Umbra", start_url: start, scope: "/", display: "standalone", background_color: "#000000", theme_color: "#000000", icons: [icon("180x180")] }));
  }
  private async pair(input: any, res: http.ServerResponse, secure: boolean, host: string): Promise<void> {
    if (typeof input.near === "string") return this.comeHome(input.near, res, secure, host);
    await new Promise((r) => setTimeout(r, 400));
    if (typeof input.pass === "string") {
      const until = this.invites.get(hash(input.pass)); this.invites.delete(hash(input.pass));
      if (!until || until < Date.now()) return this.json(res, 403, { error: "" });
      return this.admit(input, res, secure);
    }
    const given = String(input.code ?? "").toUpperCase().replace(/[^A-Z\d]/g, "");
    if (Date.now() > this.expires) { this.freshCode(); this.changed(); return this.json(res, 403, { error: "This code is too old. Use the new one on your Mac." }); }
    if (given.length !== this.code.length || !timingSafeEqual(Buffer.from(given), Buffer.from(this.code))) {
      if (++this.wrong >= 8) { this.freshCode(); this.changed(); return this.json(res, 403, { error: "Too many wrong codes. Your Mac shows a new one." }); }
      return this.json(res, 403, { error: "This code is not right. Look at Settings → iPhone on your Mac." });
    }
    this.freshCode(); // each code lets in one phone
    this.admit(input, res, secure);
  }
  /** The website's app opens this Mac's page in the home network. It proves that it knows its key, for this address, once. */
  private comeHome(proof: string, res: http.ServerResponse, secure: boolean, host: string): void {
    const now = Date.now(), [id, at, once, sign, ...rest] = proof.split("."), device = this.saved.devices.find((d) => d.id === id && d.near);
    for (const [k, t] of this.used) if (t < now) this.used.delete(k);
    const right = createHmac("sha256", device?.near?.key ?? randomBytes(32)).update(`${host} ${id}.${at}.${once}`).digest(), given = Buffer.from(sign ?? "", "base64url");
    if (!device?.near || secure || rest.length || !once || given.length !== right.length || !timingSafeEqual(given, right) || !(Math.abs(now - Number(at)) < PROOF_LIFE) || this.used.has(`${id}.${once}`)) return this.json(res, 403, { error: "Open Umbra from your Home Screen again" });
    this.used.set(`${id}.${once}`, now + 2 * PROOF_LIFE);
    const token = randomBytes(32).toString("base64url");
    device.near.sessions = [...device.near.sessions.filter((s) => s.until > now), { hash: hash(token), until: now + HOME_LIFE }].slice(-5); device.seen = now; this.save();
    this.json(res, 200, { ok: true }, { "set-cookie": `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${HOME_LIFE / 1000}` });
  }
  private admit(input: any, res: http.ServerResponse, secure: boolean): void {
    const token = randomBytes(32).toString("base64url");
    this.saved.devices.push({ id: randomUUID(), name: String(input.name ?? "Phone").replace(/[^\p{L}\p{N} .'-]/gu, "").slice(0, 40) || "Phone", hash: hash(token), added: Date.now(), seen: Date.now() });
    this.save(); this.changed();
    this.json(res, 200, { ok: true }, { "set-cookie": `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000${secure ? "; Secure" : ""}` });
  }

  private open(url: URL, device: Device, res: http.ServerResponse): Sink {
    const id = url.searchParams.get("box") ?? "";
    if (!/^[\w-]{16,40}$/.test(id) || this.boxes.has(id)) return live(res);
    const box = new Box(device.id); this.boxes.set(id, box); box.onClose(() => this.boxes.delete(id)); box.take(res); return box;
  }
  /** A project the user has opened before. A phone cannot open any other folder of the Mac. */
  private space(root: unknown): App | null {
    if (typeof root !== "string" || !root) return this.main.spaceOf(null);
    const s = this.main.settings.get();
    if (![...s.recents, ...this.main.list().map((p) => p.root)].includes(root)) throw new UserError("This project is not in Umbra's list");
    return this.main.spaceOf(root);
  }
  private async events(url: URL, device: Device, req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    let app: App | null = null;
    try { app = this.space(url.searchParams.get("project")); await app?.ready; } catch { app = this.main.spaceOf(null); }
    if (req.destroyed) return;
    const sink = this.open(url, device, res), stream: Stream = { res: sink, device: device.id, app, id: url.searchParams.get("id") };
    this.streams.add(stream);
    sink.onClose(() => { this.streams.delete(stream); this.changed(); });
    // In the same step as joining, so nothing falls between the state and the events after it.
    this.push(sink, "sync", this.state(app)); this.changed();
  }
  private term(url: URL, device: Device, _req: http.IncomingMessage, res: http.ServerResponse): void {
    const app = this.space(url.searchParams.get("project")), id = url.searchParams.get("id") ?? "", log = app?.terminals.log(id);
    if (!app || log === null || log === undefined) return this.json(res, 404, { error: "This terminal is closed" });
    const sink = this.open(url, device, res);
    const size = (n: string, lo: number, hi: number) => Math.min(hi, Math.max(lo, Number(url.searchParams.get(n)) || lo)), cols = size("cols", 20, 300), rows = size("rows", 5, 200);
    this.terms.set(sink, { app, id, device: device.id });
    app.terminals.held.set(id, (app.terminals.held.get(id) ?? 0) + 1);
    this.push(sink, "term:data", { id, data: log });
    app.terminals.resize(id, cols, rows); app.tell("term:held", { id, cols, rows });
    sink.onClose(() => {
      this.terms.delete(sink);
      const left = (app.terminals.held.get(id) ?? 1) - 1;
      if (left > 0) { app.terminals.held.set(id, left); return; }
      app.terminals.held.delete(id); app.tell("term:held", { id, cols: null });
    });
  }

  private async call({ project, channel, args = [] }: { project?: unknown; channel?: string; args?: any[] }, device: Device, outside: boolean): Promise<unknown> {
    if (!Array.isArray(args)) throw new UserError("Not allowed");
    if (channel === "phone:home") { this.main.home(false); return this.main.list().find((p) => path.basename(p.root) === "Umbra")?.root; }
    if (channel === "phone:projects") {
      const open = this.main.list(), here = (root: string) => this.main.tabs.find((t) => t.root === root)?.space?.project, look = (root: string) => (here(root)?.chats.list() ?? glimpse(root, 20)).slice(0, 20);
      return [...open.map((p) => ({ root: p.root, name: p.name, state: p.state, open: true, chats: look(p.root) })),
        ...this.main.settings.get().recents.filter((r) => !open.some((p) => p.root === r)).slice(0, 10).map((r) => ({ root: r, name: path.basename(r), state: "idle" as const, open: false, chats: look(r) }))] satisfies PhoneProject[];
    }
    if (channel === "phone:key") { if (!this.saved.push) { this.saved.push = newKeys(); this.save(); } return this.saved.push.publicKey; }
    if (channel === "phone:notify") {
      const to = args[0] ? subscription(args[0]) : null;
      if (args[0] && !to) throw new UserError("This browser's notifications are not supported");
      device.push = to ?? undefined; this.save(); this.changed();
      if (to) await this.alert(device, { root: "", title: "Umbra", body: "Notifications are on" });
      return !!device.push;
    }
    if (channel === "phone:near") {
      if (!outside) throw new UserError("Not allowed"); // the key is only given over an encrypted connection
      if (!device.near) { device.near = { key: randomBytes(32).toString("base64url"), sessions: [] }; this.save(); }
      return { id: device.id, key: device.near.key, at: this.status().home.filter((a) => !a.includes("//169.254.")).slice(0, 4) } satisfies Near;
    }
    if (channel === "phone:receive") return this.main.updates.receive(String(args[0]), Number(args[1]));
    if (channel === "phone:look") return this.main.updates.look();
    if (channel === "phone:update") { this.main.updateFromAfar(String(args[0])); return null; }
    if (channel === "phone:leave") { this.remove(device.id); return null; }
    const app = this.space(project);
    if (!app?.project) throw new UserError("Open a project first");
    await app.ready;
    const settings = app.settings.get();
    switch (channel) {
      case "phone:power": { const own = args[0] === "own", smart = own || args[0] === "smart"; app.settings.set({ editMode: smart ? "auto" : "review", smartCommands: smart, trust: own }); break; }
      case "phone:theme": { const { theme, day, night, accent } = args[0] ?? {}; app.settings.set({ theme, dayTheme: day, nightTheme: night, accent }); break; }
      case "phone:model": case "phone:think": {
        if (channel === "phone:model" ? typeof args[1] !== "string" : !["auto", "always", "never"].includes(args[1])) throw new UserError("Not allowed");
        app.settings.set({ providers: settings.providers.map((p) => p.id !== args[0] ? p : channel === "phone:model" ? { ...p, model: args[1] } : { ...p, think: args[1] }) }); break;
      }
      case "phone:photo": {
        const data = Buffer.from(String(args[0] ?? ""), "base64");
        if (data.length < 100 || data[0] !== 0xff || data[1] !== 0xd8) throw new UserError("This picture could not be read");
        const now = new Date(), two = (n: number) => String(n).padStart(2, "0");
        return app.project.ws.addPhoto(`photos/${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}-${randomBytes(2).toString("hex")}.jpg`, data);
      }
      default: {
        if (!ALLOWED.has(channel as Channel)) throw new UserError("This cannot be done from a phone");
        if (channel === "ai:send") { const r = args[0] ?? {}; args = [{ text: String(r.text ?? ""), mode: r.mode === "ask" || r.mode === "plan" ? r.mode : "agent", ...(typeof r.shown === "string" && r.shown && { shown: r.shown.slice(0, 8000) }), turn: String(r.turn ?? ""), ...(isIntent(r.intent) && { intent: r.intent }), attachments: (Array.isArray(r.attachments) ? r.attachments : []).map((a: any) => ({ path: String(a?.path ?? "") })) }]; if (!args[0].text.trim()) throw new UserError("The message is empty"); }
        if (channel === "claude:start") for (const t of app.terminals.list()) if (t.kind === "claude") app.terminals.kill(t.id);
        const value: any = await (app.handlers[channel as Channel] as (...a: any[]) => unknown)(...args);
        if (/^chats:(enter|open|new|back|delete)$/.test(channel!)) { app.tell("chat:opened", { view: app.view(), ai: app.settings.get().activeProvider }); this.sync(app); }
        if (channel === "term:create" || channel === "claude:start") { app.tell("term:opened", { id: value.id, title: value.shell ?? "Claude Code", claude: channel === "claude:start" }); this.sync(app); }
        return value;
      }
    }
    app.tell("settings:changed", app.settings.get()); this.main.share(app);
    return null;
  }
}
