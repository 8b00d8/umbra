import { DurableObject } from "cloudflare:workers";
import { icon } from "./icon.js";

const MAX_BODY = 8_000_000, MAX_WAITING = 8_000_000, PIECE = 256 * 1024, OWN = "/__umbra/";
const json = (status, value) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const digest = async (text) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");

let logo;
const MANIFEST = { id: "/", name: "Umbra", short_name: "Umbra", start_url: "/", scope: "/", display: "standalone", background_color: "#000000", theme_color: "#000000", icons: [{ src: "/icon.png", sizes: "180x180", type: "image/png" }] };

export default { fetch: (request, env) => env.MAC.get(env.MAC.idFromName("mac")).fetch(request) };

/** Holds the call from the Mac, and passes the phone's requests through it. */
export class Mac extends DurableObject {
  waiting = new Map(); last = 0;
  constructor(ctx, env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong")); // answered without waking this up
  }
  mac() { return this.ctx.getWebSockets().filter((s) => s.readyState === 1).at(-1); }

  async fetch(request) {
    const url = new URL(request.url);
    // Drawn here and not above, where the free plan allows very little computing.
    if (/^\/(icon|apple-touch-icon(-\d+x\d+)?(-precomposed)?)\.png$|^\/favicon\.ico$/.test(url.pathname)) return new Response(logo ??= await icon(), { headers: { "content-type": "image/png", "cache-control": "public, max-age=3600" } });
    if (url.pathname === OWN + "status") {
      const owner = await this.ctx.storage.get("owner"), key = request.headers.get("x-umbra-key") ?? "";
      return json(200, { umbra: 1, claimed: !!owner, mine: !!owner && owner === hex(await digest(key)) });
    }
    if (url.pathname === OWN + "mac") return this.join(request);
    if (url.pathname.startsWith(OWN)) return json(404, { error: "Not found" });
    return this.pass(request, url);
  }

  /** The first Mac that connects owns this website from then on. */
  async join(request) {
    const [name, key] = (request.headers.get("sec-websocket-protocol") ?? "").split(",").map((s) => s.trim());
    if (request.headers.get("upgrade") !== "websocket" || name !== "umbra" || !/^[\w-]{43}$/.test(key ?? "")) return json(400, { error: "Only for Umbra on a Mac" });
    const mine = hex(await digest(key));
    const owner = await this.ctx.storage.transaction(async (t) => { const o = await t.get("owner"); if (!o) await t.put("owner", mine); return o ?? mine; });
    if (owner !== mine) return json(403, { error: "This website belongs to another Mac" });
    for (const old of this.ctx.getWebSockets()) old.close(1000, "Replaced");
    this.fail();
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client, headers: { "sec-websocket-protocol": "umbra" } });
  }

  async pass(request, url) {
    const mac = this.mac();
    if (!mac) return this.absent(request);
    const headers = {};
    for (const h of ["cookie", "origin", "content-type"]) { const v = request.headers.get(h); if (v) headers[h] = v; }
    let body = null;
    if (request.body) {
      if (Number(request.headers.get("content-length")) > MAX_BODY) return json(413, { error: "This is too large to send" });
      body = new Uint8Array(await request.arrayBuffer()); if (body.length > MAX_BODY) return json(413, { error: "This is too large to send" });
    }
    const id = this.last = (this.last + 1) % 0xffffffff;
    request.signal.addEventListener("abort", () => this.drop(id));
    const answer = new Promise((resolve) => {
      const timer = setTimeout(() => { this.drop(id); resolve(this.absent(request)); }, 60_000);
      this.waiting.set(id, { controller: null, resolve: (r) => { clearTimeout(timer); resolve(r); }, gone: () => { clearTimeout(timer); resolve(this.absent(request)); } });
    });
    try {
      mac.send(JSON.stringify({ t: "ask", id, method: request.method, path: url.pathname + url.search, headers }));
      if (body) for (let i = 0; i < body.length; i += PIECE) mac.send(frame(id, body.subarray(i, i + PIECE)));
      mac.send(JSON.stringify({ t: "end", id }));
    } catch { this.fail(id); }
    return answer;
  }
  /** The phone hung up, or does not keep up: the Mac need not go on. */
  drop(id) { if (this.waiting.delete(id)) try { this.mac()?.send(JSON.stringify({ t: "drop", id })); } catch { /* gone as well */ } }
  fail(only) {
    for (const [id, w] of this.waiting) if (only === undefined || only === id) { this.waiting.delete(id); if (w.controller) try { w.controller.error(new Error("The Mac is gone")); } catch { /* closed */ } else w.gone(); }
  }

  webSocketMessage(ws, message) {
    if (typeof message !== "string") {
      const id = new DataView(message).getUint32(0), w = this.waiting.get(id);
      if (!w?.controller) return;
      try { w.controller.enqueue(new Uint8Array(message, 4)); if (w.controller.desiredSize < -MAX_WAITING) { w.controller.error(new Error("Too slow")); this.drop(id); } } catch { this.drop(id); }
      return;
    }
    let m; try { m = JSON.parse(message); } catch { return; }
    const w = this.waiting.get(m.id); if (!w) return;
    if (m.t === "answer") {
      const none = m.status === 204 || m.status === 304;
      const stream = none ? null : new ReadableStream({ start: (c) => { w.controller = c; }, cancel: () => this.drop(m.id) }, { highWaterMark: 0, size: (c) => c.byteLength });
      w.resolve(new Response(stream, { status: m.status, headers: m.headers }));
    } else if (m.t === "done") { this.waiting.delete(m.id); try { w.controller?.close(); } catch { /* closed */ } }
    else if (m.t === "failed") this.fail(m.id);
  }
  webSocketClose(ws) { if (!this.mac()) this.fail(); try { ws.close(); } catch { /* closed */ } }
  webSocketError() { if (!this.mac()) this.fail(); }

  async absent(request) {
    const at = new URL(request.url).pathname;
    if (at === "/app.webmanifest") return new Response(JSON.stringify(MANIFEST), { headers: { "content-type": "application/manifest+json", "cache-control": "no-store" } });
    if (at.startsWith("/api/")) return json(503, { error: "Your Mac cannot be reached right now" });
    const owned = !!await this.ctx.storage.get("owner"), host = new URL(request.url).host.replace(/[^\w.:-]/g, "");
    const [title, text] = owned ? ["Your Mac does not answer", "It must be on and online, with Umbra open. This page tries again by itself."]
      : ["Now connect your Mac", `Open Umbra on your Mac, then Settings, iPhone, Anywhere: Cloudflare. Enter this address there:<br><code>${host}</code>`];
    return new Response(PAGE.replaceAll("{title}", title).replace("{text}", () => text), { status: 503, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; manifest-src 'self'", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" } });
  }
}
function frame(id, data) { const out = new Uint8Array(4 + data.length); new DataView(out.buffer).setUint32(0, id); out.set(data, 4); return out; }

const PAGE = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="theme-color" content="#000000"><meta http-equiv="refresh" content="8"><title>Umbra</title><meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-title" content="Umbra"><meta name="apple-mobile-web-app-status-bar-style" content="black-translucent"><link rel="apple-touch-icon" href="/icon.png"><link rel="icon" href="/icon.png"><link rel="manifest" href="/app.webmanifest">
<style>html{color-scheme:dark;background:#000}body{margin:0;min-height:100dvh;display:grid;place-content:center;justify-items:center;gap:10px;padding:28px;box-sizing:border-box;text-align:center;color:#a0a0b0;font:16px/1.55 -apple-system,system-ui,sans-serif}img{border-radius:17px;margin-bottom:8px}h1{margin:0;color:#fff;font-size:21px}p{margin:0;max-width:34ch}code{display:inline-block;margin-top:12px;padding:8px 12px;border:1px solid #2a2a34;border-radius:8px;color:#a78bfa;font:14px ui-monospace,Menlo,monospace;user-select:all;overflow-wrap:anywhere}</style>
<img src="/icon.png" width="76" height="76" alt=""><h1>{title}</h1><p>{text}</p></html>`;
