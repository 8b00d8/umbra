import os from "node:os";
import type { Message } from "./provider";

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
const THINGS = /\b(files?|folders?|director(y|ies)|projects?|repo(sitory)?|codebase|readme|source code|terminal|console|tabs?|preview|sidebar|panels?|screen|window|layout|settings|workspace|claude|ollama|lm studio|git|commits?|branch(es)?|diffs?|npm|localhost|umbra|internet|online|google|web|websites?|url|links?|news|weather|forecast|latest|currently|today'?s?|tonight|tomorrow|yesterday|this (week|month|year)|prices?|stocks?|score|look up|search for|release date|(19|20)\d\d)\b/;
const PLACE = /\b(where (are|r|am) (you|u|i|we)|(in|inside|on) here|this (app|code|page|site|website|image|picture|error|bug|function|class|script|one)|my (app|apps|code|site|website|page|game|script)|the (app|code|site|website|page|function|class|button|script|error|bug)|what('s| is) open|what (do|can) you see|remember (that|this|my|i))\b/;
/** A request that starts by telling the AI to do something to the work. */
const DO = /^(please |can you |could you |would you |ok |okay |now |then |and |also |go |just |i want you to |i need you to |let's )*(open|close|show|hide|run|start|stop|turn|quit|exit|kill|shut|launch|restart|type|enter|put|set|clean|clear|organi[sz]e|download|copy|list|count|test|build|install|deploy|fix|debug|refactor|rename|delete|remove|move|edit|change|update|replace|add|insert|create|make|implement|continue|go to|go in(to|side)?|look|check|search|find|read|scan|save|switch|undo|try again|do it|keep going)\b/;
/** Texts that are answered in the chat, even though they are "made" or "written". */
const WORDS = /\b(poem|story|joke|jokes|email|e-mail|letter|message|essay|captions?|tweet|lyrics|song|recipe|speech|slogan|bio|names?|ideas?|summary of (the )?(book|movie|film)|synonyms?|translation|quiz|riddle|workout|meal plan)\b/;
const PATH = /(^|[\s"'`(])[\w@.-]*\/[\w@./-]+|\b[\w-]+\.(tsx?|jsx?|mjs|py|swift|html?|css|json|md|txt|ya?ml|toml|sh|rb|go|rs|java|kt|c|cpp|h|php|sql|png|jpe?g|svg|gif|webp|pdf|csv|env)\b/i;

/** Whether a message is an order, such as "turn off the music", and not a question. */
export const isOrder = (text: string): boolean => { const t = tidy(text); return DO.test(t) && !WORDS.test(t); };

export function paceOf(text: string, history: Message[], openFile = false): Pace {
  const t = tidy(text);
  if (t.length < 80 && TALK.test(t)) return "talk";
  if (PATH.test(text) || THINGS.test(t) || PLACE.test(t)) return "work";
  if (DO.test(t) && !WORDS.test(t)) return "work";
  // With a file open, "explain this" is about that file.
  if (openFile && t.length < 200 && /\b(this|it|that)\b/.test(t) && !WORDS.test(t)) return "work";
  // A follow-up to work ("why?", "and the other one?") is about the same work.
  const last = history.findLastIndex((m) => m.role === "user" && !m.own);
  if (last >= 0 && history.slice(last).some((m) => m.role === "tool") && t.length < 200) return "work";
  return "quick";
}

/** Whether text so far could still become the request for tools. */
export const maybeNeedsApp = (text: string): boolean => { const t = text.trimStart(); return NEEDS_APP.startsWith(t) || t.startsWith(NEEDS_APP); };

/** Memory of a local model, in tokens. More than this costs several gigabytes, so it depends on the computer. */
export const LOCAL_CONTEXT = os.totalmem() > 30e9 ? 32768 : 16384;

/**
 * Keeps a long conversation within a local model's memory by shortening old tool results. Without this the server drops
 * the beginning, instructions included. The stored conversation is not changed.
 */
export function fit(messages: Message[], budget = LOCAL_CONTEXT * 2.4): Message[] {
  const size = (m: Message) => m.role === "tool" ? m.results.reduce((n, r) => n + r.content.length, 0) : m.text.length + (m.role === "assistant" ? JSON.stringify(m.calls).length : 0);
  let total = messages.reduce((n, m) => n + size(m), 0);
  if (total <= budget) return messages;
  const newest = messages.findLastIndex((m) => m.role === "tool");
  return messages.map((m, i) => {
    if (total <= budget * 0.6 || m.role !== "tool" || i === newest) return m;
    return { ...m, results: m.results.map((r) => {
      if (r.content.length < 500) return r;
      const content = `${r.content.slice(0, 200)}\n[The rest of this older result was removed to save memory. Call the tool again if you need it.]`;
      total -= r.content.length - content.length;
      return { ...r, content };
    }) };
  });
}
