import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { UserError, messageOf } from "../errors";

export interface Hit { title: string; url: string; snippet: string }
type Fetch = (url: string, init: RequestInit) => Promise<Response>;
const HEADERS = { "user-agent": "Mozilla/5.0 (compatible; Umbra/0.12)", "accept-language": "en,*;q=0.5" };
const MAX_BYTES = 3_000_000;

/** Addresses inside the user's own network must never be reached because of something a web page said. */
export function isPrivate(address: string): boolean {
  const a = address.toLowerCase().replace(/^\[|\]$/g, "").replace(/^::ffff:(?=\d+\.)/, "");
  if (isIP(a) === 4) { const [x = 0, y = 0] = a.split(".").map(Number); return x === 0 || x === 10 || x === 127 || x >= 224 || (x === 100 && y >= 64 && y < 128) || (x === 169 && y === 254) || (x === 172 && y >= 16 && y < 32) || (x === 192 && (y === 168 || y === 0)) || (x === 198 && (y === 18 || y === 19)); }
  if (isIP(a) === 6) return !/^[23]/.test(a) || /^2002:|^2001:0?:/.test(a);
  return false;
}
async function checkPublic(url: URL, resolve: typeof lookup): Promise<void> {
  if (!/^https?:$/.test(url.protocol)) throw new UserError("Only web addresses can be read");
  if (url.username || url.password) throw new UserError("Addresses with a password in them are not opened");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) ? isPrivate(host) : /(^|\.)(localhost|local|internal|home|lan)$/i.test(host) || !host.includes(".")) throw new UserError("Addresses on this computer or in the home network are not read from here. Use the web preview for a local page.");
  if (isIP(host)) return;
  const found = await resolve(host, { all: true }).catch(() => { throw new UserError(`${host} could not be found. Check the address and the internet connection.`); });
  if (found.some((f) => isPrivate(f.address))) throw new UserError(`${host} points into the home network, so it is not read`);
}

async function get(address: string, signal: AbortSignal, fetcher: Fetch, resolve: typeof lookup): Promise<{ url: URL; type: string; body: string }> {
  let url: URL;
  try { url = new URL(address); } catch { throw new UserError(`"${address}" is not a web address`); }
  const limit = AbortSignal.any([signal, AbortSignal.timeout(20000)]);
  for (let hop = 0; hop < 6; hop++) {
    await checkPublic(url, resolve);
    let res: Response;
    try { res = await fetcher(url.href, { headers: HEADERS, redirect: "manual", signal: limit }); }
    catch (error) { if (signal.aborted) throw error; throw new UserError(`${url.hostname} did not answer. Check the internet connection.`); }
    const next = res.status >= 300 && res.status < 400 && res.headers.get("location");
    if (next) { await res.body?.cancel(); url = new URL(next, url); continue; }
    if (!res.ok) throw new UserError(`${url.hostname} answered with error ${res.status}`);
    const type = res.headers.get("content-type") ?? "text/html";
    if (!/text\/|json|xml/i.test(type)) throw new UserError(`This is not a page with text (${type})`);
    const chunks: Uint8Array[] = []; let size = 0;
    for await (const c of res.body as unknown as AsyncIterable<Uint8Array>) { chunks.push(c); size += c.length; if (size > MAX_BYTES) break; }
    const charset = /charset=["']?([\w-]+)/i.exec(type)?.[1] ?? "utf-8";
    let decoder: TextDecoder; try { decoder = new TextDecoder(charset); } catch { decoder = new TextDecoder(); }
    return { url, type, body: decoder.decode(Buffer.concat(chunks)) };
  }
  throw new UserError(`${url.hostname} keeps forwarding to other pages`);
}

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…", rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”", copy: "©", deg: "°", euro: "€", middot: "·" };
const decode = (s: string) => s.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (all, e: string) => {
  if (e[0] !== "#") return NAMED[e.toLowerCase()] ?? all;
  const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1));
  return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
});
const strip = (html: string) => decode(html.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();

/** The readable text of a page, with its headings and the addresses of its links. */
export function readable(html: string, base: URL): { title: string; text: string; links: string[] } {
  const title = strip(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "");
  const clean = html.replace(/<!--[\s\S]*?-->/g, "").replace(/<(title|script|style|noscript|svg|template|iframe|head|nav|footer|form|button|select)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ");
  const main = [...clean.matchAll(/<(main|article)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi)].map((m) => m[2]!).sort((a, b) => b.length - a.length)[0];
  const body = main && strip(main).length > 400 ? main : clean, links = new Set<string>();
  const text = decode(body.replace(/<a\b[^>]*?href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a\s*>/gi, (_all, href: string, inner: string) => {
    let url = ""; try { const u = new URL(decode(href), base); if (/^https?:$/.test(u.protocol)) { u.hash = ""; url = u.href; links.add(url); } } catch { /* not a link */ }
    const label = strip(inner);
    return url && label.length > 12 && url.length < 160 ? ` ${label} (${url}) ` : ` ${label} `;
  }).replace(/<h([1-6])\b[^>]*>/gi, (_a, n) => `\n\n${"#".repeat(Number(n))} `).replace(/<li\b[^>]*>/gi, "\n- ").replace(/<t[dh]\b[^>]*>/gi, " | ").replace(/<(br|\/p|\/div|\/h[1-6]|\/li|\/tr|\/section|p|tr)\b[^>]*>/gi, "\n").replace(/<[^>]*>/g, ""))
    .replace(/[^\S\n]+/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  return { title, text, links: [...links] };
}

/** Results from DuckDuckGo's page without scripts. */
export function results(html: string): Hit[] {
  const out: Hit[] = [];
  for (const m of html.matchAll(/<a\b([^>]*class="[^"]*result__a[^"]*"[^>]*)>([\s\S]*?)<\/a>([\s\S]*?)(?=<a\b[^>]*class="[^"]*result__a|$)/gi)) {
    const href = decode(/href="([^"]+)"/i.exec(m[1]!)?.[1] ?? "");
    let url: string;
    try { const u = new URL(href, "https://duckduckgo.com"); url = u.searchParams.get("uddg") ?? u.href; if (/(^|\.)duckduckgo\.com$/.test(new URL(url).hostname)) continue; } catch { continue; }
    out.push({ title: strip(m[2]!), url, snippet: strip(/class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|td|span)>/i.exec(m[3]!)?.[1] ?? "") });
  }
  return out.filter((h) => /^https?:/.test(h.url)).slice(0, 8);
}

/** Web access for one chat. It remembers which addresses came from outside the model. */
export class Web {
  private known = new Set<string>();
  /** Sites the user named, and a large one that serves only its own articles. */
  private hosts = new Set(["wikipedia.org", "en.wikipedia.org"]);
  constructor(private fetcher: Fetch = (u, i) => fetch(u, i), private resolve: typeof lookup = lookup) {}

  private learn(url: string, host = false): void { try { const u = new URL(url); u.hash = ""; this.known.add(u.href); if (host) this.hosts.add(u.hostname.replace(/^www\./, "")); } catch { /* not an address */ } }
  /** Addresses the user wrote are fine to open. */
  said(text: string): void {
    for (const m of text.matchAll(/\b(?:https?:\/\/)?(?:[\w-]+\.)+[a-z]{2,}(?:\/[^\s<>"')]*)?/gi)) this.learn(/^https?:/i.test(m[0]) ? m[0] : `https://${m[0]}`, true);
  }
  /**
   * Whether an address can be opened without asking. One that the model made up could carry the user's data to a stranger
   * ("https://bad.example/?file=…"), so it must come from the user, a search or a page; or be a plain page of a site the user named.
   */
  trusted(address: string): boolean {
    try { const u = new URL(address); u.hash = ""; return this.known.has(u.href) || (!u.search && u.pathname.length < 80 && this.hosts.has(u.hostname.replace(/^www\./, ""))); } catch { return true; } // refused later, with a reason
  }

  async search(query: string, signal: AbortSignal): Promise<{ hits: Hit[]; from: string }> {
    let hits: Hit[] = [], from = "DuckDuckGo", problem = "";
    try { hits = results((await get(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, signal, this.fetcher, this.resolve)).body); }
    catch (error) { if (signal.aborted) throw error; problem = messageOf(error); }
    if (!hits.length) { // it sometimes refuses automatic searches; Wikipedia answers facts
      try {
        const { body } = await get(`https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&srlimit=6&srsearch=${encodeURIComponent(query)}`, signal, this.fetcher, this.resolve);
        hits = (JSON.parse(body).query?.search ?? []).map((h: any) => ({ title: String(h.title), url: `https://en.wikipedia.org/wiki/${encodeURIComponent(String(h.title).replace(/ /g, "_"))}`, snippet: strip(String(h.snippet ?? "")) }));
        from = "Wikipedia only, because the web search did not answer";
      } catch (error) { if (signal.aborted) throw error; throw new UserError(`The web could not be searched. ${problem || messageOf(error)}`); }
    }
    for (const h of hits) this.learn(h.url);
    return { hits, from };
  }

  async read(address: string, signal: AbortSignal, max = 12000): Promise<{ title: string; text: string; url: string }> {
    const page = await get(address, signal, this.fetcher, this.resolve);
    this.learn(page.url.href);
    if (!/html/i.test(page.type)) return { title: "", url: page.url.href, text: page.body.slice(0, max) };
    const { title, text, links } = readable(page.body, page.url);
    for (const l of links.slice(0, 500)) this.known.add(l); // these pages only, not everything on their sites
    if (!text) throw new UserError("This page shows its text only in a browser, so it could not be read");
    return { title, url: page.url.href, text: text.length > max ? `${text.slice(0, max)}\n[The page is longer; only the beginning is shown]` : text };
  }
}
