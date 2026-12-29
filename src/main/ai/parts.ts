import type { Message } from "./provider";

/**
 * Big work is done part by part. Umbra keeps the list, gives the model one part at a time with only what it needs, looks
 * whether the part works, and tells the user in a sentence when it is finished. Small models lose the thread when they
 * have to do all of that by themselves.
 */
export interface Part { title: string; what: string }

const MAKE = /\b(build|create|make|develop|design|code|program|set ?up|add|implement|redesign|rebuild|improve|finish|write|need|want)\b/;
const WHOLE = /\b(app|application|web ?site|site|web ?app|shop|store|game|system|platform|dashboard|project|program|portfolio|tool|clone|bot|backend|frontend|landing page)\b/;
const LARGE = /\b(big|full|whole|complete|entire|large|huge|from scratch|everything|all of (it|them))\b/;

/** Whether a request is several pieces of work, and not one change. */
export function isBig(text: string): boolean {
  const t = text.toLowerCase().replace(/\s+/g, " ").trim();
  if (!MAKE.test(t) || /^(what|who|when|where|which|why|how|is|are|does|do|did)\b/.test(t)) return false;
  const lines = (text.match(/^\s*([-*•]|\d+[.)])\s+\S/gm) ?? []).length;
  const wishes = lines || (t.match(/,|;|\band\b|\balso\b|\bthen\b|\bwith\b|\bplus\b/g) ?? []).length;
  if (WHOLE.test(t) && LARGE.test(t) && t.length > 24) return true;
  return lines >= 3 || (WHOLE.test(t) ? wishes >= 3 && t.length > 60 : wishes >= 5 && t.length > 160);
}

export const SPLIT = `You split work into parts for an AI that builds software. The user often dictates, so words can be misheard and sentences can run together: work out what is meant.

Answer with nothing but a list in this form. This example is about other work, so do not copy its words:

GOAL: An app for a gym where members book a class
1. Class list | All classes with day, time and trainer, on a page that opens and looks finished
2. Booking | A member picks a class, sees the free places and gets a confirmation
3. Reminders | Members are reminded one hour before, and can turn it off

Rules: between 2 and 6 parts, in the order in which they are built, each one something the user can see or use. The first part makes something that already works. Every wish of the user is in exactly one part. A title is a thing of one to three words that a person who does not write code understands, such as "Start page", "Login" or "Themes". No parts for planning, testing or setting up. If files exist already, the parts are only about what is new. Write in the user's language.`;

/** Reads the answer to SPLIT. Null when it is not a usable list. */
export function readParts(text: string): { goal: string; parts: Part[] } | null {
  const parts: Part[] = [], plain = text.replace(/<think>[\s\S]*?<\/think>/g, "").replace(/\*\*|__|`/g, "");
  for (const line of plain.split("\n")) {
    const m = /^\s*(?:(?:part|step)\s*)?\d+\s*[.):-]\s*(.+?)\s*(?:\||:| [–—-] )\s*(\S.*)$/i.exec(line) ?? /^\s*\d+\s*[.)]\s+(\S.{1,40}?)[.:]?\s*$/.exec(line);
    if (!m) continue;
    const title = m[1]!.replace(/^(title|part)\s*:?\s*/i, "").replace(/^["'“]|["'”.]$/g, "").trim();
    if (!title || title.length > 48 || parts.some((p) => p.title.toLowerCase() === title.toLowerCase())) continue;
    parts.push({ title: title.replace(/\s*\(.*\)$/, ""), what: m[2]?.trim().slice(0, 600) ?? about(title) });
  }
  if (parts.length < 2) return null;
  return { goal: (/^\s*goal\s*:\s*(.+)$/im.exec(plain)?.[1] ?? "").trim().slice(0, 300), parts: parts.slice(0, 7) };
}
const about = (title: string): string => `Everything the user said about this: ${title.toLowerCase()}. It works, and it looks finished`;
const AREAS: [string, RegExp][] = [
  ["Start page", /\b(start|home|main|landing|front) ?page|homepage|website|web ?site|\bsite\b/], ["System", /\b(system|backend|back end|server|database|api)\b/], ["Menu", /\b(menu|navigation)\b/],
  ["Products", /\b(products?|prices?|catalog(ue)?|items|shop|store)\b/], ["Cart", /\b(cart|basket|orders?|checkout)\b/], ["Payment", /\b(pay|payments?|stripe|paypal)\b/], ["Booking", /\b(book|bookings?|appointments?|reservations?|calendar)\b/],
  ["Login", /\b(log ?in|sign ?(in|up)|accounts?|passwords?|users can register)\b/], ["Security", /\b(security|protected|encrypt\w*)\b/], ["Search", /\b(search|filters?)\b/], ["Gallery", /\b(gallery|photos?|pictures)\b/], ["Chat", /\b(chat|messages|messaging)\b/],
  ["Contact", /\b(contact|map|opening hours|about page)\b/], ["Admin page", /\b(admin|dashboard)\b/], ["Settings", /\b(settings|preferences)\b/], ["Languages", /\b(languages|translations?|arabic and english)\b/], ["Themes", /\b(themes?|dark mode|light mode|dark and light)\b/],
];
/** The parts that the user named, for when a small model cannot make the list. */
export function partsOfWords(text: string): { goal: string; parts: Part[] } | null {
  const t = text.toLowerCase(), parts = AREAS.filter(([, words]) => words.test(t)).map(([title]) => ({ title, what: about(title) }));
  return parts.length < 3 ? null : { goal: text.replace(/\s+/g, " ").trim().slice(0, 300), parts: parts.slice(0, 7) };
}
/** Adds what the user named and the list left out. */
export function complete(list: { goal: string; parts: Part[] }, text: string): { goal: string; parts: Part[] } {
  const said = text.toLowerCase(), has = list.parts.map((p) => `${p.title} ${p.what}`).join("\n").toLowerCase();
  const left = AREAS.filter(([title, words]) => words.test(said) && !words.test(has) && !has.includes(title.toLowerCase()) && title !== "Start page" && title !== "System").map(([title]) => ({ title, what: about(title) }));
  return { goal: list.goal, parts: [...list.parts.slice(0, Math.max(2, 7 - left.length)), ...left].slice(0, 8) };
}
/** The numbered steps of a plan that the user agreed to. */
export function partsOfPlan(plan: string): Part[] {
  const out: Part[] = [];
  for (const line of plain(plan).split("\n")) {
    const m = /^(?:#{1,4}\s*)?(?:step\s*)?\d+\s*[.):]\s+(\S.*)$/i.exec(line);
    if (m) { const [title, ...rest] = m[1]!.split(/(?<=[^.\s]{2})(?::|\.)\s|\s[–—|]\s/); out.push({ title: title!.replace(/[.:]$/, "").trim(), what: rest.join(". ").trim() || m[1]!.trim() }); }
    else if (out.length && /^\s+\S/.test(line)) out.at(-1)!.what += ` ${line.trim()}`;
  }
  return out;
}
const plain = (t: string) => t.replace(/\*\*|__|`/g, "");

// ---- how it is said --------------------------------------------------------
const ENGLISH = /\b(the|and|a|to|is|it|with|for|my|of|in|make|add|want|can|you|that|this|please)\b/gi;
/** Whether sentences by Umbra itself fit the conversation. Otherwise they are kept to signs and the model's own words. */
export const inEnglish = (text: string): boolean => (text.match(ENGLISH) ?? []).length >= Math.max(1, text.split(/\s+/).length / 12);

const VERBS: Record<string, [string, string]> = {
  add: ["added", "adding"], build: ["built", "building"], change: ["changed", "changing"], check: ["checked", "checking"], clean: ["cleaned", "cleaning"], connect: ["connected", "connecting"], create: ["created", "creating"], define: ["defined", "defining"], design: ["designed", "designing"], display: ["added the display of", "adding the display of"],
  fix: ["fixed", "fixing"], implement: ["built", "building"], improve: ["improved", "improving"], integrate: ["connected", "connecting"], look: ["looked", "looking"], make: ["made", "making"], move: ["moved", "moving"], read: ["read", "reading"], refactor: ["reworked", "reworking"], remove: ["removed", "removing"], rename: ["renamed", "renaming"], replace: ["replaced", "replacing"],
  adjust: ["adjusted", "adjusting"], analyze: ["looked into", "looking into"], apply: ["applied", "applying"], convert: ["converted", "converting"], delete: ["deleted", "deleting"], deploy: ["put online", "putting online"], download: ["downloaded", "downloading"], find: ["found", "looking for"], finish: ["finished", "finishing"], get: ["got", "getting"], inspect: ["looked at", "looking at"], install: ["installed", "installing"], open: ["opened", "opening"], optimize: ["improved", "improving"], organize: ["sorted", "sorting"], polish: ["polished", "polishing"], prepare: ["prepared", "preparing"], publish: ["published", "publishing"], put: ["put", "putting"], redesign: ["redesigned", "redesigning"], save: ["saved", "saving"], search: ["searched", "searching"], secure: ["secured", "securing"], start: ["started", "starting"], translate: ["translated", "translating"],
  review: ["checked", "checking"], run: ["ran", "running"], set: ["set", "setting"], show: ["added", "adding"], style: ["styled", "styling"], test: ["tested", "testing"], update: ["updated", "updating"], verify: ["checked", "checking"], write: ["written", "writing"],
};
const small = (t: string) => /^[A-Z][a-z]/.test(t) && !/^[A-Z][a-z]*[A-Z\d]/.test(t.split(/\s/)[0]!) ? t[0]!.toLowerCase() + t.slice(1) : t;
/** "Start page" is a thing, "start the server" is something to do. */
const BOTH = /^(start|search|open|download|test|design|display|style|review|update|change|set|show|run|look|move|get|check|find|read|save|put|polish|install)$/i;
const verb = (title: string): [string, [string, string]] | null => { const [first, ...rest] = title.split(" "), v = rest.length && (!BOTH.test(first!) || /^(the|a|an|it|its|my|your|our|this|that|all|every|up|for|in|on|at|to|and|with|\S+s)$/i.test(rest[0]!)) ? VERBS[first!.toLowerCase()] : undefined; return v ? [rest.join(" "), v] : null; };
const named = (title: string) => /^(the|a|an|my|your|our)\s/i.test(title) ? small(title) : `the ${small(title)}`;
const many = (title: string) => { const head = title.split(/\s(?:with|for|of|on|in|from)\s/i)[0]!; return /\sand\s|&|,/.test(head) || (/[^su]s$/i.test(head) && !/(is|news|settings page)$/i.test(head)); };
const up = (t: string) => t[0]!.toUpperCase() + t.slice(1);

/** "The start page is finished." or "I've added the login." */
export function finished(title: string): string {
  const v = verb(title);
  return v ? `I've ${v[1][0]} ${small(v[0])}.` : `${up(named(title))} ${many(title) ? "are" : "is"} finished.`;
}
/** "Now I'm starting on the security." */
export function starting(title: string, first = false): string {
  const v = verb(title);
  return v ? `${first ? "I'm" : "Now I'm"} ${v[1][1]} ${small(v[0])}${first ? " first" : ""}.` : `${first ? "I'm starting with" : "Now I'm starting on"} ${named(title)}.`;
}
/** What the user reads when parts are done and the next one begins. */
export function milestone(done: string[], next: string | undefined, english: boolean): string {
  if (!english) return `${done.map((d) => `✔ ${d}`).join("\n")}${next ? `\n→ ${next}` : ""}`;
  return [...done.map(finished), ...(next ? [starting(next)] : [])].join(" ");
}
/** The first words about big work: what was understood, and the parts. */
export function opening(goal: string, parts: Part[], english: boolean): string {
  const list = parts.map((p, i) => `${i + 1}. ${p.title}`).join("\n");
  return english ? `${goal ? `${goal.replace(/[.\s]*$/, ".")} ` : ""}I'll do it in ${parts.length} parts:\n\n${list}\n\n${starting(parts[0]!.title, true)}` : `${goal ? `${goal}\n\n` : ""}${list}`;
}
/** The one or two sentences of the model's own words that say something about the part. Claims to be done and offers go; Umbra says the first. */
export function gist(text: string): string {
  const clean = text.replace(/```[\s\S]*?(```|$)/g, " ").replace(/<think>[\s\S]*?<\/think>/g, " ").split("\n").filter((l) => !/^\s*([-*•#|]|\d+[.)])/.test(l)).join(" ").replace(/\s+/g, " ").trim();
  const good = clean.split(/(?<=[.!?])\s+(?=[\p{Lu}\d`*])/u).filter((s) => s.length > 12 && !/\?$/.test(s) && /[.!]$/.test(s)
    && !/\b(let me know|feel free|if you|you can now|would you|next(,| part| step)|part \d|i('ll| will)|let's|now i|sure|great|certainly|umbra|successfully)\b/i.test(s)
    && !/^(done|finished|completed?|all (done|set))\b/i.test(s) && !/\b(part|step|task) (is|has been|was|are) (now )?(done|finished|complete|completed|ready)\b/i.test(s) && !/\b(edit_file|write_file|read_file|run_command)\b/.test(s));
  return good.slice(0, 2).join(" ").slice(0, 320);
}

/** What the model hears at the start of a part. It holds everything it needs, because older steps may have to leave its memory. */
export function brief(request: string, goal: string, parts: Part[], at: number, files: string): string {
  const p = parts[at]!, done = parts.slice(0, at), later = parts.slice(at + 1);
  return `${goal ? `The whole work: ${goal}\n` : ""}What I said about it: "${request.slice(0, 1500)}"\n${done.length ? `\nAlready finished: ${done.map((d) => d.title).join(", ")}. Keep it working and build on it.\n` : ""}\nDo part ${at + 1} of ${parts.length} now, and only this part: ${p.title}\nWhat has to be there: ${p.what}\n${later.length ? `Later, not now: ${later.map((l) => l.title).join(", ")}.\n` : ""}${files ? `\nThe files as they are now:\n${files}\n` : "\nThe folder has no files yet, so do not look for any. Create them with write_file, and name a first web page index.html.\n"}
Work completely and carefully: write real, finished code with no placeholders, and connect it, so that it can be seen and used. Decide yourself what fits best, do not ask. Umbra keeps the list of parts and tells the user what is finished. When this part works, stop calling tools and say in one or two short, plain sentences what the user has now because of it, without file names or code words.`;
}
/** Leaves out the steps of finished parts, which only take up memory: what they made is in the files. */
export function forPart(history: Message[], from: number): Message[] {
  const start = history.findLastIndex((m, i) => i < from && m.role === "user" && !m.own);
  return start < 0 ? history : [...history.slice(0, start + 1), ...history.slice(from)];
}
