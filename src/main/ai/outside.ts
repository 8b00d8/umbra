import { promises as fs, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { UserError } from "../errors";
import type { Workspace } from "../workspace";
import { HIDDEN } from "./chats";

/** Places that hold passwords, messages, sign-ins or settings of the Mac. They are asked about every time. */
const PRIVATE = /(^|\/)(\.ssh|\.aws|\.gnupg|\.kube|\.docker|\.azure|\.config|\.netrc|\.npmrc|\.pypirc|\.git-credentials|\.\w*_history|\.\w*(rc|profile))(\/|$)|\/Library\/|\/Library$|^\/(private\/)?(etc|var\/(db|root))(\/|$)|^\/(System|usr|bin|sbin|opt|Applications|dev|proc|sys|boot)(\/|$)/;
export const isPrivate = (abs: string): boolean => PRIVATE.test(abs);
export const within = (dir: string, p: string): boolean => p === dir || p.startsWith(dir.endsWith("/") ? dir : `${dir}/`);
/** Too wide to allow for good: everything of the user is below it. */
export const isWide = (dir: string): boolean => within(dir, os.homedir()) || dir.split("/").filter(Boolean).length < 2;

/**
 * The full path when an AI means something outside the open folder, else null. Models often write "/src/app.js" for a
 * file of the project, so a path only counts as outside when it, or the folder it would be in, is really there.
 */
export function outside(ws: Workspace, given: unknown, creates = false): string | null {
  if (typeof given !== "string" || given.includes("\0")) return null;
  const text = given.trim(), home = /^~(?=\/|$)/.test(text) ? os.homedir() + text.slice(1) : text;
  if (!path.isAbsolute(home) && !home.startsWith("..")) return null;
  const abs = path.resolve(ws.root, home);
  if (within(ws.root, abs) || abs === "/") return null;
  return existsSync(abs) || home !== text || (creates && path.dirname(abs) !== "/" && existsSync(path.dirname(abs))) ? abs : null;
}

/** Where a path really leads, so that a link cannot hide a private place. */
export async function realOf(abs: string): Promise<string> {
  for (let at = abs, rest = ""; ; rest = path.join(path.basename(at), rest), at = path.dirname(at)) {
    try { return path.join(await fs.realpath(at), rest).replace(/(.)\/$/, "$1"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      if (await fs.lstat(at).then(() => true, () => false)) throw new UserError(`Broken symbolic link: ${at}`);
    }
  }
}

export async function readOutside(abs: string): Promise<string | null> {
  const stat = await fs.stat(abs).catch(() => null);
  if (!stat) return null;
  if (stat.isDirectory()) throw new UserError(`${abs} is a folder. Call list_files with glob "${abs}" to see what is in it`);
  if (!stat.isFile()) throw new UserError(`${abs} is not a file`);
  if (stat.size > 5 * 1024 * 1024) throw new UserError(`${abs} is larger than 5 MB`);
  const data = await fs.readFile(abs);
  if (data.subarray(0, 8000).includes(0)) throw new UserError(`${abs} is not a text file`);
  return data.toString("utf8");
}

export async function listOutside(abs: string): Promise<string[]> {
  if (!await fs.stat(abs).then((s) => s.isDirectory(), () => false)) throw new UserError(`${abs} is not a folder`);
  const all = (await fs.readdir(abs, { withFileTypes: true })).filter((e) => e.name !== ".DS_Store").map((e) => e.name + (e.isDirectory() ? "/" : "")).sort((a, b) => a.localeCompare(b));
  return all.length > 1000 ? [...all.slice(0, 1000), `… and ${all.length - 1000} more`] : all;
}

/** Writes at once. What was there before is kept in the project's hidden folder. Returns that copy's name. */
export async function writeOutside(ws: Workspace, abs: string, content: string): Promise<string | null> {
  let kept: string | null = null;
  const old = await fs.stat(abs).catch(() => null);
  if (old && !old.isFile()) throw new UserError(`${abs} is not a file`);
  if (old) {
    kept = `${HIDDEN}/before/${new Date().toISOString().replace(/[:.]/g, "-")}-${path.basename(abs)}`;
    const copy = path.join(ws.root, kept);
    await fs.mkdir(path.dirname(copy), { recursive: true });
    await fs.copyFile(abs, copy);
  } else await fs.mkdir(path.dirname(abs), { recursive: true });
  const tmp = path.join(path.dirname(abs), `.${path.basename(abs)}.${process.pid}${Date.now().toString(36)}.tmp`);
  try { await fs.writeFile(tmp, content, { mode: old ? old.mode & 0o777 : 0o644, flag: "wx" }); await fs.rename(tmp, abs); }
  catch (error) { await fs.rm(tmp, { force: true }); throw error; }
  return kept;
}
