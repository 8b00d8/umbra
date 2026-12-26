import type { UiAction } from "../../shared/types";
import { UserError } from "../errors";
import type { Workspace } from "../workspace";
import type { ChangeStore } from "./changes";
import type { ToolDef } from "./provider";

/** Tools that operate Umbra itself. The chat AIs and Claude Code both get exactly these. */
export const APP_TOOLS: ToolDef[] = [
  { name: "open_file", description: "Open a file in a tab, so that the user sees it. Images open as pictures. It does not return the content to you.", schema: { type: "object", required: ["path"], properties: { path: { type: "string", description: "Path relative to the project root" }, line: { type: "integer", description: "Optional line to jump to" } } } },
  { name: "show_image", description: "Show the user an image from the project (png, jpg, gif, webp, avif, bmp, ico or svg).", schema: { type: "object", required: ["path"], properties: { path: { type: "string", description: "Path relative to the project root" }, caption: { type: "string", description: "Optional short caption" } } } },
  { name: "control_app", description: [
    "Operate the Umbra window. Actions:",
    "look: report what is open and visible now (no target).",
    "show / hide: show or hide a panel. target: files, search, git, chats, terminal, preview or settings.",
    "open_preview: show a web page. target: an .html file of the project, or a http://localhost address of a running server.",
    "switch_tab / close_tab: target is the tab's path. close_all_tabs: no target.",
    "layout: target ai (chat in the middle) or code (editor in the middle).",
  ].join("\n"), schema: { type: "object", required: ["action"], properties: { action: { type: "string", enum: ["look", "show", "hide", "open_preview", "switch_tab", "close_tab", "close_all_tabs", "layout"], description: "What to do" }, target: { type: "string", description: "What to do it to" } } } },
];

export interface AppToolContext {
  ws: Workspace; changes: ChangeStore;
  /** Performs the action in the window and resolves to a description of the result. */
  ui(action: UiAction): Promise<string>;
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
    if (!["look", "close_all_tabs"].includes(action) && !target) throw new UserError(`${action} needs a target`);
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
