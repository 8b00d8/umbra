import { readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Task, UiAction } from "../../shared/types";
import { whenOf } from "../../shared/when";
import { daysOf, type Tasks } from "../tasks";
import { UserError } from "../errors";
import type { Workspace } from "../workspace";
import type { ChangeStore } from "./changes";
import { macApp } from "./mac";
import type { ToolDef } from "./provider";

/** Tools that operate Umbra itself. The chat AIs and Claude Code both get exactly these. */
export const APP_TOOLS: ToolDef[] = [
  { name: "open_file", description: "Open a file in a tab, so that the user sees it. Images open as pictures. It does not return the content to you.", schema: { type: "object", required: ["path"], properties: { path: { type: "string", description: "Path relative to the project root" }, line: { type: "integer", description: "Optional line to jump to" } } } },
  { name: "show_image", description: "Show the user an image from the project (png, jpg, gif, webp, avif, bmp, ico or svg).", schema: { type: "object", required: ["path"], properties: { path: { type: "string", description: "Path relative to the project root" }, caption: { type: "string", description: "Optional short caption" } } } },
  { name: "control_app", description: [
    "Operate the Umbra window. Actions:",
    "look: report what is open, selected and visible now, with problems, git state, open projects and the end of the terminal (no target).",
    "read_terminal: the last 150 lines of the terminal (no target).",
    "run_in_terminal: run a command in the terminal without showing it, for servers and programs that keep running. target is the exact command, with the names the user gave.",
    "read_preview: address and errors of the web page that is shown (no target).",
    "show / hide: show or hide a panel. target: files, search, git, chats, terminal, preview or settings.",
    "open_preview: show a web page. target: an .html file or the folder of a website, or a http://localhost address of a running server.",
    "share_wifi: put a website of the project on the user's Wi-Fi, so that a phone or another computer there can open it. target: its folder or .html file. Needs no command and no password. stop_sharing: end it (no target).",
    "switch_tab / close_tab: target is the tab's path. close_all_tabs: no target.",
    "open_app / quit_app: open or quit an app on this Mac. target is its name. To turn off Claude Code inside Umbra, use quit_app with target Claude Code.",
    "switch_project: show another project. target is its name or folder.",
    "command: run an app command. target: New Terminal, Save All, Go to File, Find in File, Format Document, Search Project, Toggle Sidebar or Show or Hide the Workspace.",
    "set: change how the app looks. target: theme=dark/light/auto or a name such as nord, dracula, gruvbox, forest or paper, fontSize=8..32, tabSize=1..8, wordWrap=true/false or minimap=true/false.",
    "layout: target ai (chat in the middle) or code (editor in the middle).",
  ].join("\n"), schema: { type: "object", required: ["action"], properties: { action: { type: "string", enum: ["look", "read_terminal", "run_in_terminal", "read_preview", "open_app", "quit_app", "switch_project", "command", "set", "show", "hide", "open_preview", "share_wifi", "stop_sharing", "switch_tab", "close_tab", "close_all_tabs", "layout"], description: "What to do" }, target: { type: "string", description: "What to do it to" } } } },
  { name: "schedule", description: "Do something at a set time, once or again and again, as in \"every day at 12\". It runs while Umbra is open. Actions: add, list, remove, pause, resume. For a WhatsApp message give whatsapp, and do is the exact message. For anything else do is the full instruction an AI gets at that time. Umbra asks the user to confirm.", schema: { type: "object", required: ["action"], properties: {
    action: { type: "string", enum: ["add", "list", "remove", "pause", "resume"], description: "What to do" }, do: { type: "string", description: "add: the instruction, or the exact message for WhatsApp" }, time: { type: "string", description: "add: 24 hours, such as 12:00" },
    days: { type: "string", description: "add: every day (default), weekdays, or days such as mon, wed" }, date: { type: "string", description: "add: only for something that happens once: YYYY-MM-DD" }, whatsapp: { type: "string", description: "add: the phone number with country code that gets the message, exactly as the user gave it" }, id: { type: "string", description: "remove, pause, resume: the task's id from list" } } } },
];

export interface AppToolContext {
  /** Things to do at a set time. Not there for AIs that only answer. */
  tasks?: Tasks;
  /** Shows the user a task before it is set up. */
  approveTask?(what: string): Promise<boolean>;
  ws: Workspace; changes: ChangeStore;
  /** Performs the action in the window and resolves to a description of the result. */
  ui(action: UiAction): Promise<string>;
  /** Whether a command may run; asks the user when it is not harmless. */
  approveCommand(command: string, reason: string, terminal?: boolean): Promise<boolean>;
  /** Opens a website to the devices in the network. Not there for AIs that only answer. */
  share?: { start(root: string, page: string): Promise<{ url: string; name: string }>; stop(): boolean };
  /** What the user last wrote. An app they named themselves can be quit without asking again. */
  said?: string;
}

export const IMAGE = /\.(png|jpe?g|gif|webp|avif|bmp|ico|svg)$/i;

/** An image as a data: URL. A drawing the AI has only proposed can be shown before it is accepted. */
export async function imageSource(ws: Workspace, changes: ChangeStore, p: string): Promise<string> {
  const path = ws.rel(p);
  if (!IMAGE.test(path)) throw new UserError(`${path} is not an image that can be shown`);
  if (/\.svg$/i.test(path)) {
    const text = await changes.read(path);
    if (text === null) throw new UserError(`File not found: ${path}`);
    return `data:image/svg+xml;base64,${Buffer.from(text).toString("base64")}`;
  }
  if (!await ws.exists(path)) throw new UserError(`File not found: ${path}`);
  const file = await ws.read(path);
  if (!file.image) throw new UserError(`${path} is too large to show`);
  return file.image;
}

/** Resolves a path an AI gave. A wrong path becomes an error that names the likely file, never a silent substitution. */
export async function locate(ctx: Pick<AppToolContext, "ws" | "changes">, given: string): Promise<string> {
  let refused: unknown = null;
  try {
    const path = ctx.ws.rel(given);
    if (await ctx.ws.exists(path) || ctx.changes.pending().some((c) => c.path === path && c.kind !== "delete")) return path;
  } catch (error) { refused = error; } // outside the project, often an absolute-looking "/src/app.js"
  const want = given.toLowerCase().split("/").filter((p) => p && p !== "." && p !== "..").at(-1) ?? "";
  const stem = want.replace(/\.[^.]+$/, "");
  const files = await ctx.ws.files(), name = (f: string) => f.toLowerCase().split("/").at(-1)!;
  const exact = files.filter((f) => name(f) === want);
  const near = exact.length ? exact : stem.length > 1 ? files.filter((f) => name(f).includes(stem)) : [];
  if (refused && !near.length) throw refused;
  throw new UserError(`File not found: ${given}. ${near.length ? `Did you mean ${near.slice(0, 5).join(" or ")}?` : "Call list_files to see the project's files, or write_file to create it."}`);
}

/** Whether two names are the same but for a slip of the fingers: "bakrey" and "bakery". */
export function alike(a: string, b: string): boolean {
  const most = Math.min(a.length, b.length) >= 5 ? 2 : 1;
  if (Math.min(a.length, b.length) < 4 || a[0] !== b[0] || Math.abs(a.length - b.length) > most) return false;
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i]![j] = Math.min(d[i]![j]!, d[i - 2]![j - 2]! + 1);
  }
  return d[a.length]![b.length]! <= most;
}

export const isPage = (f: string) => /\.html?$/i.test(f) && !/(^|\/)(node_modules|coverage)\//.test(f);
/** The web page that a folder, a file of a site, or the name of a site belongs to. */
export function pageOf(files: string[], target: string): string | null {
  const want = target.replace(/^\.?\/+|\/+$/g, ""), pages = files.filter(isPage);
  const rank = (f: string) => [/(^|\/)index\.html?$/i.test(f) ? 0 : 1, f.split("/").length, f.length] as const;
  const best = (list: string[]) => [...list].sort((a, b) => { const x = rank(a), y = rank(b); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; })[0] ?? null;
  const under = (dir: string) => pages.filter((f) => !dir || f.startsWith(`${dir}/`));
  if (!want || want === ".") return best(pages);
  const isDir = files.some((f) => f.startsWith(`${want}/`));
  if (isDir || files.includes(want)) {
    // From where it is, up to the folder of its site. The top folder may hold many sites, so there only its own page counts.
    for (let dir = isDir ? want : want.split("/").slice(0, -1).join("/"); dir; dir = dir.split("/").slice(0, -1).join("/")) { const page = best(under(dir)); if (page) return page; }
    const tops = new Set(pages.map((f) => f.split("/")[0]!));
    return pages.find((f) => /^index\.html?$/i.test(f)) ?? (tops.size === 1 ? best(pages) : null);
  }
  const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ""), name = plain(want.split("/").at(-1)!.replace(/\.\w+$/, ""));
  if (name.length < 3) return null;
  const dirs = (match: (part: string) => boolean) => pages.filter((f) => f.split("/").slice(0, -1).some((p) => match(plain(p))));
  const near = dirs((p) => p === name), part = near.length ? near : dirs((p) => p.includes(name)), wide = part.length ? part : dirs((p) => alike(p, name)), own = wide.filter((f) => !/backup|copy|old/i.test(f));
  return best(own.length ? own : wide);
}
export const BACKUP = /(^|[-_. (])(backup|bak|copy|old)([-_. )]|\d|$)/i;
/** Says when a page is from a backup and the site itself is there too, unless the user asked for the backup. */
function newer(files: string[], page: string, said = ""): string {
  if (/\b(backup|bak|copy|old)\b/i.test(said) || !page.split("/").slice(0, -1).some((p) => BACKUP.test(p))) return "";
  const parts = page.split("/"), last = parts.findLastIndex((p, i) => i < parts.length - 1 && BACKUP.test(p)), rest = parts.slice(last + 1).join("/");
  const stem = parts[last]!.split(/[-_. (]+(?:backup|bak|copy|old)/i)[0]!, own = [rest, `${stem}/${rest}`].map((p) => [...parts.slice(0, last), p].join("/")).find((p) => p !== page && p.includes("/") && files.includes(p));
  return own ? ` But this is from a backup. The site itself is ${own}: open that one now, because the user did not ask for the backup.` : "";
}
/** Some pages stay empty without the server of their project. */
async function server(ctx: AppToolContext, page: string): Promise<string> {
  const dir = page.split("/").slice(0, -1).join("/"), text = await ctx.changes.read(dir ? `${dir}/package.json` : "package.json").catch(() => null);
  try { const scripts = JSON.parse(text ?? "{}").scripts ?? {}, run = ["dev", "start"].find((s) => scripts[s]); return run ? ` If the page stays empty, it needs its server: npm run ${run}${dir ? ` in ${dir}` : ""}, then open its http://localhost address.` : ""; } catch { return ""; }
}

/** The user has no administrator password, and a hidden command could not ask for one anyway. */
export const needsAdmin = (command: string, said = ""): boolean => /(^|[;&|(]\s*)(sudo|doas|su)\b/.test(command.trim()) && !/\b(sudo|administrator|admin|root)\b/i.test(said.replace(/\b(no|not|without|don.?t|cannot|can.?t)\b[^.!?]*/gi, ""));
export const NO_ADMIN = "This needs an administrator password, which the user does not have. Do not try sudo again and do not ask for a password. Do it without: to open a website on the phone or in the Wi-Fi, call control_app with action share_wifi; to install a tool, install it inside the project, or run it with npx.";

async function schedule(input: any, ctx: AppToolContext): Promise<string> {
  const { tasks } = ctx;
  if (!tasks || !ctx.approveTask) throw new UserError("Tasks cannot be set up from here");
  const line = (t: Task) => `${t.id}: ${whenOf(t)}${t.on ? "" : " (paused)"}: ${t.kind === "whatsapp" ? `WhatsApp to +${t.to}: ` : ""}${t.text}${t.last ? ` [last: ${t.last.ok ? "done" : "failed"}, ${t.last.text}]` : ""}`;
  if (input.action === "list") return tasks.all().map(line).join("\n") || "There are no tasks.";
  if (input.action !== "add") {
    if (!input.id) throw new UserError("Give the id of the task. Call schedule with action list to see it.");
    const t = tasks.find(input.id);
    if (input.action === "remove") { tasks.remove(t.id); return `Removed: ${line(t)}`; }
    if (input.action === "resume" && !await ctx.approveTask(`${whenOf(t)}\n${t.kind === "whatsapp" ? `WhatsApp message to +${t.to}:\n` : ""}${t.text}`)) throw new UserError("The user did not want this");
    tasks.turn(t.id, input.action === "resume"); return `${input.action === "pause" ? "Paused" : "On again"}: ${line(t)}`;
  }
  if (!input.time) throw new UserError("add needs a time, such as 12:00. If the user did not say when, ask.");
  if (!input.do?.trim()) throw new UserError("add needs do: the instruction, or the message");
  if (/whats ?app/i.test(ctx.said ?? "") && !input.whatsapp && !/open whats ?app\W*$/i.test(input.do)) throw new UserError("For a WhatsApp message give whatsapp: the phone number with its country code. If the user did not give the number, ask for it.");
  const given = { kind: input.whatsapp ? "whatsapp" as const : "ask" as const, text: String(input.do), to: input.whatsapp, root: ctx.ws.root, time: String(input.time), days: daysOf(input.days), date: input.date || undefined };
  const t = tasks.prepare(given);
  if (!await ctx.approveTask(`${whenOf(t)}\n${t.kind === "whatsapp" ? `WhatsApp message to +${t.to}:\n` : ""}${t.text}`)) throw new UserError("The user did not want this task");
  const made = tasks.put(given);
  return `Set up. ${line(made)}\nTell the user in one or two sentences: when it runs, that Umbra must be open and the Mac awake then${t.kind === "whatsapp" ? " and unlocked, that macOS may ask once whether Umbra may control the computer (Accessibility), which is needed to press Enter," : ""} and that all tasks are under Tasks in the sidebar.`;
}

export async function runAppTool(name: string, input: any, ctx: AppToolContext): Promise<string> {
  if (name === "schedule") return schedule(input, ctx);
  if (name === "control_app") {
    const { action, target } = input;
    if (!["look", "close_all_tabs", "read_terminal", "read_preview", "share_wifi", "stop_sharing"].includes(action) && !target) throw new UserError(`${action} needs a target`);
    if (action === "open_preview") {
      if (/^[a-z]+:/i.test(target)) {
        if (!/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(target)) throw new UserError("Only pages of this project or addresses on this computer (http://localhost) can be opened in the preview");
      } else {
        const path = /\.html?$/i.test(target) ? await locate(ctx, target) : target;
        if (!/\.html?$/i.test(path)) {
          const file = /\.\w+$/.test(target) ? await locate(ctx, target).catch(() => null) : null;
          // "Open the logo" with the wrong action still means the picture.
          if (file && IMAGE.test(file) && !/\b(web ?)?(site|page|app|preview)s?\b|website/i.test(ctx.said ?? "")) return runAppTool("show_image", { path: file }, ctx);
          const files = await ctx.ws.files(), page = pageOf(files, file ?? target);
          if (!page) {
            const pages = files.filter(isPage).slice(0, 8);
            throw new UserError(`${target} is not a web page, and no page belongs to it. ${pages.length ? `The web pages here are: ${pages.join(", ")}.` : "There is no .html file in this folder. If it is an app that needs a server, start it with run_in_terminal and open its http://localhost address."}`);
          }
          const done = await ctx.ui({ type: "control", action, target: page }), needs = await server(ctx, page);
          return `Opened ${page}, because ${target} is not a web page itself. ${done}${needs}${newer(files, page, ctx.said)}`;
        }
        if (!await ctx.ws.exists(path)) throw new UserError(`${path} is waiting for the user's review and is not on disk yet, so it cannot be previewed until they accept it.`);
        return await ctx.ui({ type: "control", action, target: path }) + newer(await ctx.ws.files(), path, ctx.said);
      }
    }
    if (action === "stop_sharing") return ctx.share?.stop() ? "The website is not on the Wi-Fi any more." : "Nothing was shared.";
    if (action === "share_wifi") {
      if (!ctx.share) throw new UserError("Sharing is not available here");
      const files = await ctx.ws.files(), page = target && /\.html?$/i.test(target) ? await locate(ctx, target) : pageOf(files, target ?? ""), pages = files.filter(isPage).slice(0, 8);
      if (!page || !await ctx.ws.exists(page)) throw new UserError(`No website was found for "${target ?? "this project"}". ${pages.length ? `The web pages here are: ${pages.join(", ")}. Call share_wifi with one of them.` : "There is no .html file in this folder. If it is an app with its own server, start it with run_in_terminal so that it listens on 0.0.0.0."}`);
      // Source that only a build tool understands would be an empty page on the phone.
      const text = await ctx.changes.read(page), dir = page.split("/").slice(0, -1).join("/"), at = (p: string) => dir ? `${dir}/${p}` : p;
      let show = page;
      if (/<script[^>]+src=["'][^"']+\.(tsx?|jsx|vue|svelte)["']/i.test(text ?? "")) {
        const built = ["dist", "build", "out"].map((d) => at(`${d}/index.html`)), found = []; for (const b of built) if (await ctx.ws.exists(b)) found.push(b);
        if (!found.length) throw new UserError(`${page} needs its build tool. Run "${dir ? `cd ${dir} && ` : ""}npm run build" with run_command first, then call share_wifi again.`);
        show = found[0]!;
      }
      const wanted = /wi ?-?fi|network|iphone|ipad|phone|share|online|\blan\b|واي|شبكة|جوال|ايفون|آيفون/i.test(ctx.said ?? "");
      if (!wanted && !await ctx.approveCommand(`Put ${show} on your Wi-Fi`, "Everyone in your network can then open this website")) throw new UserError("The user did not want to share it");
      const s = await ctx.share.start(ctx.ws.root, show);
      return `${s.name} is on the user's Wi-Fi now: ${s.url}\nTell the user to open exactly this address in Safari on the iPhone, in the same Wi-Fi. Only devices in this network can open it, and it works as long as Umbra is open. If the Mac asks whether Umbra may accept incoming connections, the user clicks Allow.${newer(files, show, ctx.said)}`;
    }
    if (action === "run_in_terminal") {
      if (/[\x00-\x1f\x7f]/.test(target)) throw new UserError("Only one plain line can be typed into the terminal");
      if (needsAdmin(target, ctx.said)) throw new UserError(NO_ADMIN);
      if (!await ctx.approveCommand(target, "Run in the terminal", true)) throw new UserError("The user declined to run this command. Do not retry it.");
    }
    if (action === "open_app" || action === "quit_app") {
      const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
      if (action === "quit_app" && !(plain(target).length > 2 && plain(ctx.said ?? "").includes(plain(target))) && !await ctx.approveCommand(`Quit ${target}`, "Quit an app")) throw new UserError("The user did not want this app to quit");
      if (action === "quit_app" && /^claude( ?code)?$/i.test(target.trim())) {
        const stopped = await ctx.ui({ type: "control", action: "stop_claude" });
        if (stopped || /code/i.test(target)) return stopped || "Claude Code is not running in Umbra.";
      }
      return macApp(action, target);
    }
    if (action === "run_in_terminal") return ctx.ui({ type: "control", action, target, quiet: !/\bterminal\b|\bconsole\b/i.test(ctx.said ?? "") });
    if (action === "switch_project") {
      // A folder beside this one that the user named themselves need not have been open before.
      const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ""), want = plain(target.split("/").filter(Boolean).at(-1) ?? ""), up = dirname(ctx.ws.root);
      const beside = want.length > 2 && plain(ctx.said ?? "").includes(want) ? (await readdir(up, { withFileTypes: true }).catch(() => [])).filter((d) => d.isDirectory() && plain(d.name) === want) : [];
      return ctx.ui({ type: "control", action, target, ...(beside.length === 1 && { folder: join(up, beside[0]!.name) }) });
    }
    return ctx.ui({ type: "control", action, target });
  }
  const path = await locate(ctx, input.path);
  if (name === "show_image" || IMAGE.test(path) && !/\.svg$/i.test(path)) {
    await imageSource(ctx.ws, ctx.changes, path); // fails here, with a reason, if it cannot be shown
    return ctx.ui({ type: "show-image", path });
  }
  if (!await ctx.ws.exists(path)) throw new UserError(`${path} is a proposed file that is not on disk yet, so it cannot be opened. The user can see it in the review list.`);
  return ctx.ui({ type: "open-file", path, line: input.line });
}
