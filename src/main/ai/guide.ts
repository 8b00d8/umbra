import { chmodSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import type { Intent } from "../../shared/guide";
import { isIntent } from "../../shared/guide";

/**
 * Umbra's own model. It reads a message before the big model does and says what it is about, so that a question gets no
 * files, work gets no web search, and simple things in the app are done at once. It is a transformer with two layers and
 * about four million numbers, trained in guide/, and needs a few milliseconds and no graphics memory.
 */
interface Part { data: Int8Array | Int16Array; scale: number; shape: number[] }
const LEN = 48, HEADS = 4;
/** From here on it is trusted. Below, Umbra's older rules decide. */
export const SURE = 0.7;

class Net {
  readonly intents: Intent[];
  private index = new Map<string, number>();
  private emb: Part;
  private w = new Map<string, Float32Array>();
  private layers: number;
  private D: number;
  constructor(file: string) {
    const raw = readFileSync(file), size = raw.readUInt32LE(0), head = JSON.parse(raw.subarray(4, 4 + size).toString("utf8"));
    const body = raw.buffer.slice(raw.byteOffset + 4 + size, raw.byteOffset + raw.length) as ArrayBuffer;
    const part = (p: any): Part => { const n = p.shape.reduce((a: number, b: number) => a * b, 1); return { data: p.wide ? new Int16Array(body, p.at, n) : new Int8Array(body, p.at, n), scale: p.scale, shape: p.shape }; };
    this.intents = head.intents; (head.tokens as string).split(" ").forEach((t, i) => this.index.set(t, i + 2));
    this.emb = part(head.parts.emb); this.D = this.emb.shape[1]!;
    for (const [k, p] of Object.entries(head.parts)) if (k !== "emb") { const x = part(p); this.w.set(k, Float32Array.from(x.data, (v) => v * x.scale)); }
    this.layers = [...this.w.keys()].filter((k) => k.endsWith(".q")).length;
  }
  /** The numbers of the word pieces. The same steps as in guide/train.py. */
  pieces(text: string): number[] {
    const t = text.toLowerCase().normalize("NFD").replace(/\p{Mn}/gu, "").replace(/['\u2019`]/g, "").replace(/[.!?,;:]+(?=\s|$)/g, " "), out: number[] = [];
    for (const w of t.match(/[a-z0-9]+|[./:%+*=@#-]|[^\s!-~]+/g) ?? []) {
      let got: number[] = [];
      for (let i = 0; i < w.length;) {
        let j = w.length, k: number | undefined;
        for (; j > i; j--) if ((k = this.index.get((i ? "##" : "") + w.slice(i, j)))) break;
        if (!k) { got = [1]; break; }
        got.push(k); i = j;
      }
      out.push(...got);
    }
    return out.length <= LEN ? out : [...out.slice(0, 36), ...out.slice(-12)];
  }
  /** The meaning of the words without their order, for comparing two messages. */
  gist(ids: number[]): Float32Array {
    const { D } = this, v = new Float32Array(D);
    for (const id of ids) for (let d = 0; d < D; d++) v[d]! += this.emb.data[id * D + d]! * this.emb.scale;
    const n = Math.hypot(...v) || 1; return v.map((x) => x / n);
  }
  scores(ids: number[]): number[] {
    const { D, w } = this, n = ids.length, x = new Float32Array(n * D), pos = w.get("pos")!, C = this.intents.length;
    for (let i = 0; i < n; i++) for (let d = 0; d < D; d++) x[i * D + d] = this.emb.data[ids[i]! * D + d]! * this.emb.scale * 4 + pos[i * D + d]!;
    const times = (a: Float32Array, m: Float32Array, wide: number, from = D) => {
      const rows = a.length / from, out = new Float32Array(rows * wide);
      for (let r = 0; r < rows; r++) for (let k = 0; k < from; k++) { const v = a[r * from + k]!; if (v) for (let c = 0; c < wide; c++) out[r * wide + c]! += v * m[k * wide + c]!; }
      return out;
    };
    const norm = (a: Float32Array, g?: Float32Array) => {
      const out = new Float32Array(a.length);
      for (let r = 0; r < a.length; r += D) { let s = 0; for (let d = 0; d < D; d++) s += a[r + d]! ** 2; s = Math.sqrt(s / D + 1e-6); for (let d = 0; d < D; d++) out[r + d] = a[r + d]! / s * (g ? g[d]! : 1); }
      return out;
    };
    const soft = (a: number[]) => { const top = Math.max(...a), e = a.map((v) => Math.exp(v - top)), s = e.reduce((p, q) => p + q, 0); return e.map((v) => v / s); };
    for (let l = 0; l < this.layers; l++) {
      const g = (k: string) => w.get(`l${l}.${k}`)!, h = norm(x, g("n1")), q = times(h, g("q"), D), k = times(h, g("k"), D), v = times(h, g("v"), D), seen = new Float32Array(n * D), size = D / HEADS;
      for (let head = 0; head < HEADS; head++) for (let i = 0; i < n; i++) {
        const o = head * size, a = soft(Array.from({ length: n }, (_, j) => { let s = 0; for (let d = 0; d < size; d++) s += q[i * D + o + d]! * k[j * D + o + d]!; return s / Math.sqrt(size); }));
        for (let j = 0; j < n; j++) for (let d = 0; d < size; d++) seen[i * D + o + d]! += a[j]! * v[j * D + o + d]!;
      }
      const back = times(seen, g("o"), D); for (let i = 0; i < x.length; i++) x[i]! += back[i]!;
      const F = g("ab").length, mid = times(norm(x, g("n2")), g("a"), F); for (let i = 0; i < mid.length; i++) mid[i] = Math.max(0, mid[i]! + g("ab")[i % F]!);
      const more = times(mid, g("b"), D, F); for (let i = 0; i < x.length; i++) x[i]! += more[i]!;
    }
    const pool = w.get("pool")!, share = soft(Array.from({ length: n }, (_, i) => { let s = 0; for (let d = 0; d < D; d++) s += x[i * D + d]! * pool[d]!; return s; })), sum = new Float32Array(D);
    for (let i = 0; i < n; i++) for (let d = 0; d < D; d++) sum[d]! += share[i]! * x[i * D + d]!;
    const out = times(norm(sum), w.get("head")!, C), bias = w.get("bias")!;
    return soft([...out].map((v, i) => v + bias[i]!));
  }
}

/** Something the user taught it: a message, and what it was or was not about. */
interface Lesson { text: string; intent: Intent; not?: true; /** 1 when the user said so, less when Umbra saw it. */ weight: number }
export interface Reading { intent: Intent; sure: number }
const MAX_LESSONS = 400;

export class Guide {
  private net: Net;
  private lessons: (Lesson & { ids: Set<number>; gist: Float32Array })[] = [];
  /** `memory`: where lessons are kept. They stay on this computer. */
  constructor(model: string, private memory: string | null = null) {
    this.net = new Net(model);
    if (memory) try { for (const l of JSON.parse(readFileSync(memory, "utf8"))) if (typeof l.text === "string" && isIntent(l.intent)) this.add({ text: l.text, intent: l.intent, weight: Number(l.weight) || 0.5, ...(l.not && { not: true as const }) }); } catch { /* nothing learned yet */ }
  }
  get learned(): number { return this.lessons.length; }

  /** Null when it cannot read the message, for example in another language. */
  read(text: string): Reading | null {
    // "Ask Claude Code to check this" names an AI, not an app on the Mac. The big model decides what to ask it.
    if (/^\W*(?:please |can you |could you |then |and )*ask (?:claude|gemini|gpt|chatgpt|openai|llama|qwen|mistral|gemma|deepseek|another ai|the other ais?)\b/i.test(text)) return this.exact(text);
    const ids = this.net.pieces(text);
    if (!ids.length || ids.filter((i) => i === 1).length / ids.length > 0.3) return this.exact(text);
    const p = this.net.scores(ids).map((v) => Math.log(v + 1e-6)), set = new Set(ids), gist = this.net.gist(ids);
    const pull = new Map<string, number>();
    for (const l of this.lessons) { // only what is really alike counts, and for each meaning only the closest lesson
      let both = 0, dot = 0; for (const i of l.ids) if (set.has(i)) both++;
      for (let d = 0; d < gist.length; d++) dot += gist[d]! * l.gist[d]!;
      const like = (2 * both / (l.ids.size + set.size) + dot) / 2, force = like > 0.99 ? 14 : like > 0.65 ? 9 * (like - 0.65) / 0.35 : 0, key = `${l.not ? "-" : "+"}${l.intent}`;
      if (force) pull.set(key, Math.max(pull.get(key) ?? 0, force * l.weight));
    }
    for (const [k, v] of pull) p[this.net.intents.indexOf(k.slice(1) as Intent)]! += k[0] === "-" ? -v : v;
    if (SEARCH.test(text) && !pull.has("-web") && !notTheWeb(text) && !/\b(add|put|change|make|create|build|write|use it)\b/i.test(text)) return { intent: "web", sure: 1 };
    const top = Math.max(...p), e = p.map((v) => Math.exp(v - top)), sum = e.reduce((a, b) => a + b, 0), at = p.indexOf(top), of = (i: Intent) => e[this.net.intents.indexOf(i)]! / sum;
    // A search that nobody needs takes minutes, while a quick answer can still ask for the internet. So the web has to be clear,
    // and the message has to name something that changes from day to day, unless the user taught it otherwise.
    if (this.net.intents[at] === "web" && !pull.has("+web") && !namesTheWeb(text) && (!FRESH.test(text) || (of("web") < 0.85 && of("web") + of("know") >= SURE))) return { intent: "know", sure: Math.max(SURE, of("web") + of("know")) };
    return { intent: this.net.intents[at]!, sure: 1 / sum };
  }
  private exact(text: string): Reading | null {
    const l = this.lessons.findLast((l) => !l.not && l.text === text.trim().toLowerCase());
    return l ? { intent: l.intent, sure: 1 } : null;
  }

  learn(text: string, intent: Intent, weight = 1, not = false): void {
    const plain = text.trim().toLowerCase().slice(0, 300);
    if (!plain) return;
    const old = this.lessons.find((l) => l.text === plain && (not ? l.not && l.intent === intent : !l.not));
    if (old && old.weight > weight) return; // what the user said counts more than what was seen
    this.lessons = this.lessons.filter((l) => l !== old && !(l.text === plain && !not && l.not && l.intent === intent));
    this.add({ text: plain, intent, weight, ...(not && { not: true as const }) });
    // The oldest of those it only saw go first.
    while (this.lessons.length > MAX_LESSONS) this.lessons.splice(Math.max(0, this.lessons.findIndex((l) => l.weight < 1)), 1);
    this.save();
  }
  forget(): void { this.lessons = []; if (this.memory) rmSync(this.memory, { force: true }); }
  private add(l: Lesson): void { const ids = this.net.pieces(l.text); this.lessons.push({ ...l, ids: new Set(ids), gist: this.net.gist(ids) }); }
  private save(): void {
    if (!this.memory) return;
    try { writeFileSync(`${this.memory}.tmp`, JSON.stringify(this.lessons.map(({ text, intent, not, weight }) => ({ text, intent, weight, ...(not && { not }) }))), { mode: 0o600 }); chmodSync(`${this.memory}.tmp`, 0o600); renameSync(`${this.memory}.tmp`, this.memory); } catch { /* it still knows it until Umbra quits */ }
  }
}

/** "I didn't ask you to search the web": the message before was not about the internet. */
export const notTheWeb = (text: string): boolean => /\b(don'?t|do not|didn'?t|did not|no need to|stop|without|why (did|do|are) you)\b[^.!?]{0,30}\b(search(ing|ed)?|googl(e|ing)|look(ing)? up|brows(e|ing)|internet|web|online)\b/i.test(text.replace(/\u2019/g, "'")) && !/\bweb ?(site|page|app)|\bfiles?\b/i.test(text);
/** The user names the internet, so it may be used whatever the message is about. */
export const namesTheWeb = (text: string): boolean => !notTheWeb(text) && /\b(internet|online|google|wikipedia|(on|from|search|browse|check|in) the web|web search|https?:\/\/(?!localhost|127\.)|www\.|latest version|current(ly)? (price|version)|news|weather)\b/i.test(text);

/** An order to search the internet leaves nothing to guess. */
const SEARCH = /\b(search|look|find|check|browse|go)\b[^.!?]{0,25}\b(the web|internet|online|google)\b|^\W*(please |can you |ok |now )*google \w/i;

/** Things that are different tomorrow, or in another place. */
const FRESH = /\b(weather|rain(ing)?|snow(ing)?|sunny|hot|cold|humid|umbrella|temperature|forecast|news|headlines?|prices?|costs?|how much (is|are|does|do|for)|cheap(er|est)?|buy|deals?|sale|stock|available|today|tonight|tomorrow|yesterday|now|current(ly)?|latest|newest|newer|recent|this (week|weekend|month|year|morning|evening)|(next|last) (week|weekend|month|year|match|game)|weekend|scores?|won|win(s|ning)?|match|play(s|ing)?|standings|opening|open|closed?|hours|near(est|by)?|flights?|hotels?|restaurants?|tickets?|events?|traffic|directions|how (far|long) (is|does|to|from|until)|exchange|rates?|usd|sar|euros?|dollars?|bitcoin|release[ds]?|version|update[ds]?|look up|reviews?|people (say|think)|announced?|happen(ed|ing)|trending|movies|holidays?|prayer|visa|travel|busy|phone number|(19|20)\d\d|https?:)\b/i;

/** What the big model is told about the message: one or two sentences, so that it starts with the right step. */
export function hint(intent: Intent, named: string[]): string | null {
  const start = named.length ? ` The message seems to be about ${named.join(", ")}.` : "", local = " Everything you need is on this computer: the internet is not needed.";
  switch (intent) {
    case "explain": return `The user wants to understand something in this project. Read the files that matter with read_file, then explain it in plain words. Change nothing.${start}${local}`;
    case "find": return `The user wants to know where something is, or which files there are. Use list_files or search once, then answer. Change nothing.${start}${local}`;
    case "change": return `The user wants something in the project changed or made. Find the file, read it, and change it with edit_file or write_file. Do not only explain.${start}${local}`;
    case "run": return `The user wants something run. Use run_command, or control_app with action run_in_terminal for a server that keeps running, and say what came of it.${start}`;
    case "git": return "This is about git. Use git_diff to see changes and run_command with git for the rest. Nothing else is needed.";
    case "open": return `The user wants to see something. Open it: control_app with action open_preview for a website, open_file for a file, show_image for a picture. Change nothing.${start}`;
    case "share": return `The user wants to open a website of this project on another device. Call control_app with action share_wifi and its folder as target, then give the address. No command is needed.${start}`;
    case "unshare": return "The website should not be on the Wi-Fi any more. Call control_app with action stop_sharing.";
    case "look": return "The user asks about what the app shows now. Call control_app with action look, read_terminal or read_preview, then answer.";
    case "ui": return "This is about Umbra's own window, not about the project's files. Use control_app.";
    case "project": return "The user wants to go to another project. Call control_app with action switch_project and its name as target.";
    case "mac": return "This is about an app on the Mac. Call control_app with action open_app or quit_app and its name as target.";
    default: return null;
  }
}
