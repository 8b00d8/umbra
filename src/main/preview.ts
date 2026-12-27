import http from "node:http";
import { createReadStream, promises as fs } from "node:fs";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { Workspace } from "./workspace";
import { isSecret } from "./ai/tools";
import { ownHost } from "./remote";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8", ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".avif": "image/avif", ".ico": "image/x-icon", ".woff": "font/woff", ".woff2": "font/woff2",
  ".ttf": "font/ttf", ".otf": "font/otf", ".txt": "text/plain; charset=utf-8", ".md": "text/plain; charset=utf-8", ".wasm": "application/wasm",
  ".mp4": "video/mp4", ".webm": "video/webm", ".mp3": "audio/mpeg", ".wav": "audio/wav", ".pdf": "application/pdf", ".xml": "application/xml",
};

// Injected into HTML pages: live reload plus error reporting to the preview panel.
const CLIENT = `(() => {
  const send = (level, text) => parent.postMessage({ umbraPreview: true, level, text: String(text).slice(0, 2000) }, "*");
  send("reset", "");
  addEventListener("error", (e) => send("error", e.message ? e.message + " (" + (e.filename || "").split("/").pop() + ":" + e.lineno + ")" : "Could not load " + (e.target.src || e.target.href)), true);
  addEventListener("unhandledrejection", (e) => send("error", "Unhandled rejection: " + (e.reason && e.reason.message || e.reason)));
  for (const level of ["error", "warn", "log"]) {
    const original = console[level];
    console[level] = (...args) => { original.apply(console, args); send(level, args.map((a) => { try { return a instanceof Error ? a.message : typeof a === "object" ? JSON.stringify(a) : String(a); } catch { return String(a); } }).join(" ")); };
  }
  new EventSource("/__umbra/events").onmessage = (e) => {
    if (e.data !== "css") return location.reload();
    for (const link of document.querySelectorAll('link[rel~="stylesheet"]')) {
      const url = new URL(link.href);
      if (url.origin === location.origin) { url.searchParams.set("__umbra", Date.now()); link.href = url; }
    }
  };
})();`;

/** Static server for a folder. Read only, hidden files are never served. Loopback only, except for a site the user shares. */
export class PreviewServer {
  private server: http.Server | null = null;
  private clients = new Set<http.ServerResponse>();
  private port = 0;
  /** `shared`: for other devices. Pages are sent as they are, and files that may hold secrets are not sent. */
  constructor(private ws: Workspace, private shared = false) {}

  async start(): Promise<string> {
    if (!this.server) {
      await this.listen(0, "127.0.0.1");
    }
    return `http://127.0.0.1:${this.port}`;
  }
  async listen(port: number, host: string): Promise<number> {
    const server = http.createServer((req, res) => {
      this.handle(req, res).catch(() => { if (!res.headersSent) res.writeHead(500); res.end("Preview error"); });
    });
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(port, host, resolve); });
    this.server = server;
    return this.port = (server.address() as AddressInfo).port;
  }

  stop(): void {
    for (const c of this.clients) c.end();
    this.clients.clear();
    this.server?.close(); this.server?.closeAllConnections();
    this.server = null;
  }

  changed(paths: string[], bulk: boolean): void {
    if (!this.clients.size) return;
    const css = !bulk && paths.every((p) => p.endsWith(".css"));
    for (const c of this.clients) c.write(`data: ${css ? "css" : "reload"}\n\n`);
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    // A foreign Host header means DNS rebinding: another site trying to read local files.
    if (this.shared ? !ownHost(req.headers.host) : req.headers.host !== `127.0.0.1:${this.port}` && req.headers.host !== `localhost:${this.port}`) { res.writeHead(403).end(); return; }
    if (req.method !== "GET" && req.method !== "HEAD") { res.writeHead(405).end(); return; }
    const url = new URL(req.url ?? "/", "http://localhost");
    if (this.shared && url.pathname.startsWith("/__umbra")) { res.writeHead(404).end(); return; }
    if (url.pathname === "/__umbra/client.js") { res.writeHead(200, { "content-type": MIME[".js"], "cache-control": "no-store" }).end(CLIENT); return; }
    if (url.pathname === "/__umbra/events") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" }).write(": connected\n\n");
      this.clients.add(res);
      req.on("close", () => this.clients.delete(res));
      return;
    }
    let pathname: string;
    try { pathname = decodeURIComponent(url.pathname); } catch { res.writeHead(400).end("Bad URL"); return; }
    const file = await this.find(pathname, req.headers.referer);
    if (!file) { res.writeHead(404, { "content-type": MIME[".html"] }).end(notFound(pathname)); return; }
    if (file.redirect) { res.writeHead(302, { location: file.redirect }).end(); return; }
    const type = MIME[path.extname(file.abs).toLowerCase()] ?? "application/octet-stream";
    const headers = { "content-type": type, "cache-control": "no-store" };
    if (type.startsWith("text/html") && !this.shared) {
      const html = await fs.readFile(file.abs, "utf8");
      const tag = `<script src="/__umbra/client.js"></script>`;
      const head = /<head[^>]*>/i.exec(html);
      res.writeHead(200, headers).end(head ? html.replace(head[0], () => head[0] + tag) : tag + html);
      return;
    }
    const size = (await fs.stat(file.abs)).size;
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? ""); // Safari-style media seeking
    const start = range ? Number(range[1]) : 0;
    const end = range?.[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (range && start > end) { res.writeHead(416, { "content-range": `bytes */${size}` }).end(); return; }
    res.writeHead(range ? 206 : 200, { ...headers, "content-length": size ? end - start + 1 : 0, "accept-ranges": "bytes", ...(range && { "content-range": `bytes ${start}-${end}/${size}` }) });
    if (req.method === "HEAD" || !size) { res.end(); return; }
    createReadStream(file.abs, { start, end }).on("error", () => res.destroy()).pipe(res);
  }

  /** A link must not lead a visitor to a hidden or secret file. */
  private async open(abs: string): Promise<boolean> {
    if (!this.shared) return true;
    const real = path.relative(await fs.realpath(this.ws.root), await fs.realpath(abs)).split(path.sep).join("/");
    return !real.split("/").some((s) => s.startsWith(".")) && !isSecret(real);
  }

  private async find(pathname: string, referer?: string): Promise<{ abs: string; redirect?: string } | null> {
    const bases = [""];
    // A page in public/ may use "/style.css": look next to the referring page too.
    if (referer) try {
      const dirs = decodeURIComponent(new URL(referer).pathname).split("/").slice(1, -1);
      for (; dirs.length; dirs.pop()) bases.push(dirs.join("/"));
    } catch { /* unusable referer */ }
    for (const base of bases) {
      const rel = path.posix.join(base, "." + path.posix.normalize("/" + pathname));
      if (rel.split("/").some((s) => s.startsWith(".") && s !== ".") || (this.shared && isSecret(rel))) return null;
      try {
        const abs = await this.ws.resolve(rel);
        const stat = await fs.stat(abs);
        if (stat.isFile()) return await this.open(abs) ? { abs } : null;
        if (stat.isDirectory()) {
          const index = path.join(abs, "index.html");
          if (await fs.stat(index).then((s) => s.isFile(), () => false)) return !await this.open(index) ? null : { abs: index, redirect: pathname.endsWith("/") ? undefined : encodeURI(pathname) + "/" };
        }
      } catch { /* try the next base */ }
    }
    return null;
  }
}

function notFound(pathname: string): string {
  const safe = pathname.replace(/[<>&"]/g, (c) => `&#${c.charCodeAt(0)};`);
  return `<!doctype html><meta charset="utf-8"><body style="font:14px system-ui;background:#0b0b0d;color:#a1a1aa;display:grid;place-items:center;height:90vh"><div><b style="color:#fff">Nothing at ${safe}</b><p>Open an HTML file and press Preview, or enter your dev server address above.</p></div><script src="/__umbra/client.js"></script>`;
}
