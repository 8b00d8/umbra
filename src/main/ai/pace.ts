import os from "node:os";
import type { ProviderConfig } from "../../shared/types";
import type { Message, TurnRequest } from "./provider";

/**
 * How much a local model gets for a message. Everything it is sent has to be read before the first word appears, which
 * takes a computer long, so a greeting must not come with the rules, tools and documents that work on files needs.
 * - "talk": small talk. Nothing but the conversation.
 * - "quick": a question that looks general. No tools; the model can ask for them with `NEEDS_APP`.
 * - "work": something in the folder or the app.
 */
export type Pace = "talk" | "quick" | "work";

export const NEEDS_APP = "[[APP]]";

const tidy = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}' ]+/gu, " ").replace(/\s+/g, " ").trim();
const TALK = /^((h+i+|h+e+l+o+|h+e+y+|yo|hiya|howdy|sup|salam|salaam|salam alaikum|assalamu? alaikum|hola|bonjour|ciao|hallo|good (morning|afternoon|evening|night)|thanks?( you)?( so much| a lot)?|thx|ty|bye|goodbye|see you|ok(ay)?|cool|nice|great|perfect|awesome|lol|haha+|yes|no|sure|how are (you|u)( doing| today)*|how('s| is) it going|what'?s up|who are you|what('s| is) your name|are you there|you there|there|again|man|bro|buddy|friend|everyone|مرحبا|اهلا|أهلا|هلا|هلا والله|السلام عليكم|سلام|شكرا|كيف حالك|كيفك|صباح الخير|مساء الخير)( |$))+$/u;

/** Things that exist only in the folder or the app. */
const THINGS = /\b(wi ?fi|files?|folders?|director(y|ies)|projects?|repo(sitory)?|codebase|readme|source code|terminal|console|tabs?|preview|sidebar|panels?|screen|window|layout|settings|workspace|claude|ollama|lm studio|git|commits?|branch(es)?|diffs?|npm|localhost|umbra|internet|online|google|web|websites?|url|links?|news|weather|forecast|latest|currently|today'?s?|tonight|tomorrow|yesterday|this (week|month|year)|prices?|stocks?|score|look up|search for|release date|(19|20)\d\d)\b/;
const PLACE = /\b(where (are|r|am) (you|u|i|we)|(in|inside|on) here|this (app|code|page|site|website|image|picture|error|bug|function|class|script|one)|my (app|apps|code|site|website|page|game|script)|the (app|code|site|website|page|function|class|button|script|error|bug|header|footer|title|heading|menu|logo|icon|colou?rs?|background|text|font|images?|pictures?|theme|design|shop|store|cart|form|list|database|server|tests?|name)|what('s| is) open|what (do|can) you see|remember (that|this|my|i))\b/;
/** A request that starts by telling the AI to do something to the work. */
const DO = /^(please |can you |could you |would you |ok |okay |now |then |and |also |go |just |i want you to |i need you to |let's )*(open|close|show|hide|run|start|stop|turn|quit|exit|kill|shut|launch|restart|type|enter|put|set|clean|clear|organi[sz]e|download|copy|list|count|test|build|install|deploy|fix|debug|refactor|rename|delete|remove|move|edit|change|update|replace|add|insert|create|make|implement|continue|go to|go in(to|side)?|look|check|search|find|read|scan|save|switch|undo|try again|do it|keep going)\b/;
/** Texts that are answered in the chat, even though they are "made" or "written". */
const WORDS = /\b(poem|story|joke|jokes|email|e-mail|letter|message|essay|captions?|tweet|lyrics|song|recipe|speech|slogan|bio|names?|ideas?|summary of (the )?(book|movie|film)|synonyms?|translation|quiz|riddle|workout|meal plan)\b/;
const PATH = /(^|[\s"'`(])[\w@.-]*\/[\w@./-]+|\b[\w-]+\.(tsx?|jsx?|mjs|py|swift|html?|css|json|md|txt|ya?ml|toml|sh|rb|go|rs|java|kt|c|cpp|h|php|sql|png|jpe?g|svg|gif|webp|pdf|csv|env)\b/i;

/** A slash that is no folder: 80 km/h, 5 SAR/kg, 1/2, 24/7, and/or. */
const UNIT = /(?<![\w./-])(\d+([.,]\d+)?\/\d+(\/\d+)?|(\d+ ?)?(km|m|mi|miles?|ft|l|ml|g|kg|mb|gb|kb|mbit|gbit|kcal|w|kw|kwh|sar|usd|eur|\$|€)\/(h|hr|hour|s|sec|min|day|d|week|month|mo|year|yr|kg|g|l|m|m2|km|100)|and\/or|he\/she|w\/o)(?![\w/-]|\.\w)/gi;

/** A question about the world, or a text to write or translate: the only things that go without the folder and the tools. */
const ASKS = /^(so |ok |okay |hey |hi |and |but |please |tell me |do you know |can you tell me |i want to know )*(what|what's|whats|who|who's|whom|whose|when|where|which|why|how|is|are|was|were|does|do|did|can|could|should|would|will|has|have|if|explain|define|describe|compare|translate|give me|write|tell me|suggest|recommend|ما|ماذا|من|متى|أين|اين|كيف|لماذا|ليش|كم|هل|وش|ايش)(?= |$)/u;
/** Something is not as it should be: that is about the user's own work. */
const TROUBLE = /\b(wrong|broken|breaks?|crash(es|ed)?|stuck|missing|fails?|failed|failing|bugs?|errors?|not working|(does|do|did|is|are|was|were|can|won|wo)( not|n't)|weird|too (big|small|slow|dark|bright|long|wide))\b/;
/** Needs working out before the answer: sums, puzzles, comparisons, advice. */
const HARD = /\b(why|how many|how much|how long|how far|how old|calculate|compute|solve|prove|puzzle|riddle|logic|compare|better|best|worst|difference|pros and cons|should i|plan|strategy|design|decide|probability|percent(age)?|average|faster|cheaper|algorithm|optimi[sz]e|analy[sz]e|step by step|think|each|if)\b/;

/** Whether a file or folder is written out in a message. */
export const NAMES_PATH = (text: string): boolean => PATH.test(text.replace(UNIT, " "));

/** Whether a message deserves thinking before the answer. Everything else is answered at once. */
export function isHard(text: string): boolean {
  const t = tidy(text);
  return HARD.test(t) || TROUBLE.test(t) || t.length > 240 || (text.match(/\d+/g) ?? []).length >= 2;
}

/** Sums and riddles, where a first impression is often wrong. */
export function isPuzzle(text: string): boolean {
  const numbers = (tidy(text).match(/\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten|twelve|half|twice|double)\b/g) ?? []).length;
  return numbers >= 2 && (/[?؟]/.test(text) || ASKS.test(tidy(text)) || HARD.test(tidy(text)));
}

/** Whether a message is an order, such as "turn off the music", and not a question. */
export const isOrder = (text: string): boolean => { const t = tidy(text); return DO.test(t) && !WORDS.test(t); };

export function paceOf(text: string, history: Message[], openFile = false): Pace {
  const t = tidy(text);
  if (t.length < 80 && TALK.test(t)) return "talk";
  if (NAMES_PATH(text) || THINGS.test(t) || PLACE.test(t)) return "work";
  if (DO.test(t) && !WORDS.test(t)) return "work";
  // With a file open, "explain this" is about that file.
  if (openFile && t.length < 200 && /\b(this|it|that)\b/.test(t) && !WORDS.test(t)) return "work";
  // A follow-up to work ("why?", "and the other one?") is about the same work.
  const last = history.findLastIndex((m) => m.role === "user" && !m.own);
  if (last >= 0 && history.slice(last).some((m) => m.role === "tool") && t.length < 200) return "work";
  // Taking work for a general question is the worse mistake: the AI then cannot see or do anything, and guesses.
  return !TROUBLE.test(t) && (ASKS.test(t) || WORDS.test(t) || /[?؟]\s*$/.test(text)) ? "quick" : "work";
}

/** Whether the user expects something to be changed, as opposed to answered or shown. */
export function wantsWork(text: string): boolean {
  const t = tidy(text), question = ASKS.test(t) && !/^(can|could|would|will) you\b|^(ok|okay|and|so|please) (can|could) you\b/.test(t);
  return !question && (!WORDS.test(t) || /\b(change|rename|fix|replace)\b/.test(t)) && (TROUBLE.test(t) || /\b(add|change|edit|fix|rename|remove|delete|make|create|update|replace|insert|improve|build|implement|refactor|write|convert|translate|move|put|turn it into|should (be|have|say|show))\b/.test(t));
}

/** Whether an answer says that something was changed or done. Only believable when a tool did it. */
export const claimsDone = (text: string): boolean => /\b(i('ve| have)( now| just| also| already)?|(has|have) (now |just |also |already )?been|(is|are) now|i( just| also)?) (successfully )?(updated|changed|renamed|fixed|added|removed|deleted|created|replaced|edited|saved|corrected|written|made|moved|opened|closed|installed)\b/i.test(text);

/** Whether text so far could still become the request for tools. */
export const maybeNeedsApp = (text: string): boolean => { const t = text.trimStart(); return NEEDS_APP.startsWith(t) || t.startsWith(NEEDS_APP); };

/** Memory of a local model, in tokens. More than this costs several gigabytes, so it depends on the computer. */
export const LOCAL_CONTEXT = os.totalmem() > 30e9 ? 32768 : 16384;

/** Characters of conversation that fit beside the rules, the tools and an answer. Paths and code need a token for every 2 to 3. */
export const spaceFor = (room: number, rules: number): number => Math.max(3000, Math.round((room - Math.min(2000, room / 6) - rules / 3.3) * 2.2));
/** What a server says when it was sent more than the model can hold. */
export const tooLong = (message: string): boolean => /exceeds? the (available )?context|context (size|length|window)|maximum context|prompt is too long|n_ctx|input length/i.test(message);

/**
 * Keeps a conversation within a local model's memory: old tool results are shortened first, then what is oldest is left
 * out, then the newest results are cut. Without this the server refuses the request, or silently drops the beginning,
 * instructions included. The stored conversation is not changed.
 */
export function fit(messages: Message[], budget = LOCAL_CONTEXT * 2.4): Message[] {
  const size = (m: Message) => m.role === "tool" ? m.results.reduce((n, r) => n + r.content.length, 0) : m.text.length + (m.role === "assistant" ? JSON.stringify(m.calls).length + (m.native?.kind === "ollama" ? String(m.native.content).length : 0) : 0);
  const sum = (list: Message[]) => list.reduce((n, m) => n + size(m), 0);
  let total = sum(messages);
  if (total <= budget) return messages;
  const newest = messages.findLastIndex((m) => m.role === "tool");
  let out = messages.map((m, i) => {
    if (total <= budget * 0.6 || m.role !== "tool" || i === newest) return m;
    return { ...m, results: m.results.map((r) => {
      if (r.content.length < 500) return r;
      const content = `${r.content.slice(0, 200)}\n[The rest of this older result was removed to save memory. Call the tool again if you need it.]`;
      total -= r.content.length - content.length;
      return { ...r, content };
    }) };
  });
  // Whole exchanges go, so that no result is left without its call. The current one always stays.
  const now = Math.max(0, out.findLastIndex((m) => m.role === "user" && !m.own));
  let from = 0;
  while (from < now && sum(out.slice(from)) > budget) { from++; while (from < now && !(out[from]!.role === "user" && !(out[from] as { own?: boolean }).own)) from++; }
  out = out.slice(from);
  // Within one request the oldest steps go as well, but never the request itself.
  const left = () => sum(out) - budget;
  if (left() > 0) out = cut(out, left(), (m, i) => m.role === "tool" && i !== out.findLastIndex((x) => x.role === "tool"));
  if (left() > 0) out = cut(out, left(), (m) => m.role === "tool");
  if (left() > 0) out = cut(out, left(), (m) => m.role === "user");
  return out;
}
/** Shortens the longest texts of some messages until `over` characters are gone, as far as possible. */
function cut(messages: Message[], over: number, which: (m: Message, i: number) => boolean): Message[] {
  const texts = messages.flatMap((m, i) => !which(m, i) ? [] : m.role === "tool" ? m.results.map((r) => r.content.length) : [m.text.length]), total = texts.reduce((a, b) => a + b, 0), aim = Math.max(0, total - over);
  // One common limit: what is short stays whole.
  let limit = 0, rest = aim, n = texts.length;
  for (const t of texts.sort((a, b) => a - b)) { limit = rest / n; if (t > limit) break; rest -= t; n--; }
  limit = Math.max(400, Math.floor(limit) - 120);
  const short = (t: string, end: number) => t.length <= limit + 120 ? t : `${t.slice(0, limit - end)}\n[${(t.length - limit).toLocaleString("en-US")} characters left out here, because they do not fit into your memory. Ask for a smaller part.]\n${end ? t.slice(-end) : ""}`;
  return messages.map((m, i) => !which(m, i) ? m : m.role === "tool" ? { ...m, results: m.results.map((r) => ({ ...r, content: short(r.content, 0) })) } : { ...m, text: short(m.text, Math.floor(limit * 0.6)) }); // the request itself is at the end
}

/** Whether a local model should think before this answer. */
export const thinksNow = (config: ProviderConfig, request: TurnRequest): boolean => request.effort !== "none" && (config.think ?? "auto") !== "never" && (config.think === "always" || request.effort === "hard");
