import type { UiAction } from "../../shared/types";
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
    "read_terminal: the last 150 lines of the terminal the user sees (no target).",
    "run_in_terminal: type a command into that terminal and run it. target is the exact command, with the names the user gave.",
    "read_preview: address and errors of the web page that is shown (no target).",
    "show / hide: show or hide a panel. target: files, search, git, chats, terminal, preview or settings.",
    "open_preview: show a web page. target: an .html file of the project, or a http://localhost address of a running server.",
    "switch_tab / close_tab: target is the tab's path. close_all_tabs: no target.",
    "open_app / quit_app: open or quit an app on this Mac. target is its name. To turn off Claude Code inside Umbra, use quit_app with target Claude Code.",
    "switch_project: show another project. target is its name or folder.",
    "command: run an app command. target: New Terminal, Save All, Go to File, Find in File, Format Document, Search Project, Toggle Sidebar or Show or Hide the Workspace.",
    "set: change how the app looks. target: fontSize=8..32, tabSize=1..8, wordWrap=true/false or minimap=true/false.",
    "layout: target ai (chat in the middle) or code (editor in the middle).",
  ].join("\n"), schema: { type: "object", required: ["action"], properties: { action: { type: "string", enum: ["look", "read_terminal", "run_in_terminal", "read_preview", "open_app", "quit_app", "switch_project", "command", "set", "show", "hide", "open_preview", "switch_tab", "close_tab", "close_all_tabs", "layout"], description: "What to do" }, target: { type: "string", description: "What to do it to" } } } },
];

export interface AppToolContext {
  ws: Workspace; changes: ChangeStore;
  /** Performs the action in the window and resolves to a description of the result. */
  ui(action: UiAction): Promise<string>;
  /** Whether a command may run; asks the user when it is not harmless. */
  approveCommand(command: string, reason: string, terminal?: boolean): Promise<boolean>;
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

export async function runAppTool(name: string, input: any, ctx: AppToolContext): Promise<string> {
  if (name === "control_app") {
    const { action, target } = input;
    if (!["look", "close_all_tabs", "read_terminal", "read_preview"].includes(action) && !target) throw new UserError(`${action} needs a target`);
    if (action === "open_preview") {
      if (/^[a-z]+:/i.test(target)) {
        if (!/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(target)) throw new UserError("Only pages of this project or addresses on this computer (http://localhost) can be opened in the preview");
      } else {
        const path = await locate(ctx, target);
        if (!/\.html?$/i.test(path)) throw new UserError(`${path} is not a web page. Open an .html file.`);
        if (!await ctx.ws.exists(path)) throw new UserError(`${path} is waiting for the user's review and is not on disk yet, so it cannot be previewed until they accept it.`);
        return ctx.ui({ type: "control", action, target: path });
      }
    }
    if (action === "run_in_terminal") {
      if (/[\x00-\x1f\x7f]/.test(target)) throw new UserError("Only one plain line can be typed into the terminal");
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
