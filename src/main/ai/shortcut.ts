import type { Intent } from "../../shared/guide";
import type { Settings } from "../../shared/types";
import { pageOf } from "./app-tools";

export interface Step { name: "control_app" | "open_file" | "show_image"; input: Record<string, unknown>; /** What the user reads when it worked. */ done: string }

const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
/** Words that say what to do or fill the sentence, but name nothing. */
const FILLER = /\b(please|can|could|would|will|you|hey|hi|ok|okay|so|now|just|then|and|umm?|for me|thanks|i|want|wanna|need|to|see|let|me|us|it|its|it's|is|this|that|the|a|an|my|our|open|show|launch|start|bring|pull|view|display|preview|load|up|go|take|look|at|of|in|on|with|right|again|quickly|here|how|looks?|like|quit|close|turn|off|exit|kill|stop|shut|down|force|end|switch|change|move|jump|back|project|folder|app|application|work|works|over|return|lets|let's|called|named|mac|program|into)\b/gi;
const rest = (text: string) => text.toLowerCase().replace(/\u2019/g, "'").replace(/[?!,]|\.(?=\s|$)/g, " ").replace(FILLER, " ").replace(/\s+/g, " ").trim();
const SITE = /^((web ?)?(site|page)|website|home ?page|html|result|one|made|just|\s)*$/;
/** More than one thing is asked for: that is the big model's work. */
const several = (t: string) => /\b(then|also|after|but|because|if)\b|\band (?!(show|tell) me\b)\w/.test(t.replace(/^((ok(ay)?|and|then|now|so|also)[, ]+)+/, "")) || t.split(/\s+/).length > 14;
const MAKES = /\b(add|change|fix|create|build|write|remove|delete|edit|improve|install|commit)\b/;

const PANELS: [RegExp, string, string][] = [[/\b(terminal|console)\b/, "terminal", "terminal"], [/\bpreview\b/, "preview", "preview"], [/\b(settings|preferences)\b/, "settings", "settings"], [/\bchats?( list)?\b/, "chats", "chats"], [/\bgit\b/, "git", "changes"], [/\bsearch\b/, "search", "search"], [/\b(file list|files( panel)?|explorer)\b/, "files", "files"]];

/** Files and folders of the project whose names are in the message. */
export function namedIn(text: string, files: string[]): string[] {
  const said = ` ${text.toLowerCase().replace(/[^\p{L}\p{N}./_-]+/gu, " ")} `, out = new Set<string>();
  for (const f of files) { const name = f.toLowerCase(), base = name.split("/").at(-1)!; if (said.includes(` ${name} `) || said.includes(` ${base} `) || said.includes(` ${base}. `)) out.add(f); }
  return [...out].sort((a, b) => a.split("/").length - b.split("/").length).slice(0, 4);
}

/** Does a clear and simple request without the big model. Null when anything about it is open. */
export function shortcut(intent: Intent, text: string, ctx: { files: string[]; settings: Settings; lastPage?: string }): Step | null {
  const t = text.toLowerCase().replace(/\u2019/g, "'").trim(), control = (action: string, target: string | undefined, done: string): Step => ({ name: "control_app", input: { action, ...(target !== undefined && { target }) }, done });
  if (/\b(don'?t|do not|never)\b/.test(t) && intent !== "unshare" && !/want to see/.test(t)) return null;
  const pages = ctx.files.filter((f) => /\.html?$/i.test(f)), tops = new Set(pages.map((f) => f.split("/").slice(0, -1).join("/")));
  /** The one website there is, or the one that was open last. */
  const theSite = () => ctx.lastPage && ctx.files.includes(ctx.lastPage) ? ctx.lastPage : pages.includes("index.html") || tops.size === 1 ? pageOf(ctx.files, "") : null;
  /** A website whose folder is named in the message. */
  const site = () => { const words = t.split(/[^\p{L}\p{N}-]+/u).map(plain).filter((w) => w.length > 2 && !/^(the|website|site|page|open|show|wifi|phone|iphone|web|app|home|project)$/.test(w)); const dirs = new Set(pages.flatMap((p) => p.split("/").slice(0, -1))); const hit = [...dirs].find((d) => words.includes(plain(d))) ?? [...dirs].find((d) => words.some((w) => w.length > 3 && plain(d).startsWith(w))); return hit ? pageOf(ctx.files, hit) : null; };
  switch (intent) {
    case "unshare": return MAKES.test(t.replace(/\bremove (it|the \w+|my \w+) from\b/, "")) ? null : control("stop_sharing", undefined, "");
    case "share": {
      const page = MAKES.test(t) ? null : namedIn(text, pages)[0] ?? site() ?? theSite();
      return page ? control("share_wifi", page, "") : null;
    }
    case "open": {
      if (several(t) || MAKES.test(t)) return null;
      const file = namedIn(text, ctx.files);
      if (file.length === 1) return /\.(png|jpe?g|gif|webp|avif|bmp|ico|svg)$/i.test(file[0]!) ? { name: "show_image", input: { path: file[0]! }, done: `Here is **${file[0]}**.` } : { name: "open_file", input: { path: file[0]! }, done: `**${file[0]}** is open.` };
      if (file.length) return null;
      const what = rest(text), page = SITE.test(what) ? theSite() : site();
      return page && (SITE.test(what) || what.replace(/\b(web ?)?(site|page)|website\b/g, "").trim().split(" ").length <= 3) ? control("open_preview", page, `**${page}** is open in the preview.`) : null;
    }
    case "project": { const name = rest(text); return several(t) || !name || name.split(" ").length > 4 || /\b(other|another|last|previous|next|different)\b/.test(name) ? null : control("switch_project", name, `You are in **${name}** now.`); }
    case "mac": {
      const name = rest(text), quit = /\b(quit|close|exit|kill|stop|shut|end)\b|\bturn\b.*\boff\b|\bswitch\b.*\boff\b/.test(t);
      if (several(t) || !name || name.split(" ").length > 3 || /\b(restart|all|apps|which|memory|slow|browser)\b/.test(t)) return null;
      const shown = name.replace(/(^| )\p{L}/gu, (c) => c.toUpperCase());
      return control(quit ? "quit_app" : "open_app", shown, `${shown} is ${quit ? "closed" : "open"}.`);
    }
    case "ui": {
      if (several(t) || MAKES.test(t.replace(/change the (font|text)/, ""))) return null;
      const size = /\b(font|text|letters?|size|code)\b/.test(t), number = Number(/\b(\d{1,2})\b/.exec(t)?.[1]), on = !/\b(off|disable|hide|no)\b/.test(t);
      if (/\bclose (all|every|everything)|\bclear my tabs\b/.test(t) && !/\bother\b|\bapps\b/.test(t)) return control("close_all_tabs", undefined, "All tabs are closed.");
      if (/\b(word ?wrap|wrap)\b/.test(t)) return control("set", `wordWrap=${on}`, `Long lines ${on ? "wrap" : "do not wrap"} now.`);
      if (/\bminimap\b/.test(t)) return control("set", `minimap=${on}`, `The minimap is ${on ? "shown" : "hidden"}.`);
      if (/\btab size\b/.test(t)) return number >= 1 && number <= 8 ? control("set", `tabSize=${number}`, `The tab size is ${number}.`) : null;
      if (size && !/\bterminal\b/.test(t)) {
        const to = number >= 8 && number <= 32 ? number : /\b(bigger|larger|increase|tiny|too small|read)\b/.test(t) ? Math.min(32, ctx.settings.fontSize + 2) : /\b(smaller|decrease|too big)\b/.test(t) ? Math.max(8, ctx.settings.fontSize - 2) : 0;
        return to ? control("set", `fontSize=${to}`, `The text size is ${to} now.`) : null;
      }
      if (/\b(layout|editor mode|editor view|chat view|middle)\b/.test(t)) { const code = /\b(editor|code)\b/.test(t); return code !== /\bchat\b/.test(t) ? control("layout", code ? "code" : "ai", `The ${code ? "editor" : "chat"} is in the middle now.`) : null; }
      const panel = PANELS.find(([re]) => re.test(t));
      if (!panel || /\b(new|toggle|where)\b/.test(t)) return null;
      const hide = /\b(hide|close|get rid|remove|away|off|don'?t want|dont want|in the way|annoying)\b/.test(t);
      return control(hide ? "hide" : "show", panel[1], `The ${panel[2]} ${/s$/.test(panel[2]) ? "are" : "is"} ${hide ? "hidden" : "open"}.`);
    }
    default: return null;
  }
}

/** Says what a shared website's address is, from the tool's result. */
export function shared(result: string): string {
  const url = /https?:\/\/\S+/.exec(result)?.[0], name = result.split(" is on the user's")[0];
  return `**${name}** is on your Wi-Fi. Open this address in Safari on your iPhone:\n\n${url}\n\nIt works while Umbra is open and both are in the same Wi-Fi. If your Mac asks whether Umbra may accept incoming connections, click **Allow**.${/from a backup\. The site itself is (\S+):/.test(result) ? `\n\nThis one is from a backup. The site itself is **${/The site itself is (\S+):/.exec(result)![1]}**.` : ""}`;
}
