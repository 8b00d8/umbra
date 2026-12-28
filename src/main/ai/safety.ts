import path from "node:path";
import { matchesAny } from "../../shared/glob";
import { promises as fs } from "node:fs";
import os from "node:os";
import type { Workspace } from "../workspace";
import { isSecret } from "./tools";

/**
 * Decides whether a command is harmless enough to run without asking. It is plain code and not the model's opinion,
 * because a model can be wrong or be talked into something by a file it reads. It only knows commands that look, or
 * that create something new inside the project. In the terminal the user sees, the current folder is not known, so
 * nothing that prints a file is let through there. Anything it does not fully understand is a question for the user.
 */
export async function isSafe(command: string, ws: Workspace, protectedPatterns: string[], terminal = false): Promise<boolean> {
  // Variables, substitutions, redirections, escapes, background jobs and patterns can hide what really happens.
  const parts = split(command);
  if (!parts) return false;
  // When one command decides whether the next runs, a folder change can be skipped, and later paths would mean other files.
  const moves = parts.findLastIndex((w) => w[0] === "cd");
  if (moves >= 0 && (command.includes("|") || parts.slice(0, moves).some((w) => w[0] !== "cd"))) return false;
  let cwd = ws.root;
  const inside = async (arg: string): Promise<string | null> => {
    const abs = path.resolve(cwd, arg);
    try { await ws.resolve(path.relative(ws.root, abs) || "."); return ws.rel(abs); } catch { return null; }
  };
  if (terminal && parts.some((w) => READS.has(w[0]!))) return false;
  for (const words of parts) {
    const [name = "", ...args] = words, flags = args.filter((a) => a.startsWith("-") && a !== "-"), rest = args.filter((a) => !a.startsWith("-"));
    const only = (allowed: RegExp) => flags.every((f) => allowed.test(f));
    /** Files whose contents would be read: inside the project, and not likely to hold secrets. */
    const readable = async (files: string[]) => {
      for (const f of files) {
        const rel = await inside(f);
        if (!rel) return false;
        const abs = path.join(ws.root, rel), real = await fs.realpath(abs).catch(() => abs);
        if ([rel, path.relative(ws.root, real)].some((p) => isSecret(p) || p.split("/").includes(".git"))) return false;
        if (await fs.stat(abs).then((s) => !s.isFile(), () => false)) return false; // comparing folders prints every file in them
      }
      return files.length > 0;
    };
    const first = parts[0] === words;
    switch (name) {
      case "cd": {
        if (flags.length || args.includes("-") || rest.length > 1) return false;
        const to = rest[0] === undefined ? os.homedir() : path.resolve(cwd, rest[0]);
        // A folder that is not there leaves the shell where it was.
        if (parts.length > 1 && !await fs.stat(to).then((s) => s.isDirectory(), () => false)) return false;
        cwd = to;
        break;
      }
      case "pwd": case "date": case "whoami": case "uname": case "uptime": case "sw_vers": case "true": case "clear":
        if (rest.length || !only(/^-[a-zA-Z]$/)) return false; break;
      case "ls": case "du": case "df": if (!only(/^-{1,2}[a-zA-Z0-9=-]+$/)) return false; break;
      case "echo": case "basename": case "dirname": break;
      case "which": case "type": if (flags.length) return false; break;
      case "cat": case "head": case "tail": case "wc": case "nl": case "file": case "stat": case "diff": case "cmp": {
        if (!only(/^-(n|c)?\d+$|^-[a-eg-zABD-EG-Z]{1,3}$/)) return false; // not -f, which never ends
        const files = args.filter((a, i) => !a.startsWith("-") && !(/^\d+$/.test(a) && /^-[nc]$/.test(args[i - 1] ?? "")));
        if (files.length ? !await readable(files) : first) return false;
        break;
      }
      case "sort": case "uniq": case "tr": case "cut": if (first || rest.some((a) => name !== "tr" && !(name === "sort" && /^\d+$/.test(a))) || !only(/^-[a-np-su-zA-SU-Z0-9,:.]+$/)) return false; break;
      case "grep": {
        if (!only(/^-[inwclvEFohH]+$|^-[ABCm]\d+$/)) return false; // searching folders could print secrets
        if (rest.length > 1 ? !await readable(rest.slice(1)) : first) return false;
        break;
      }
      case "find": {
        if (/^-(exec|execdir|ok|okdir|delete|fprint|fprintf|fprint0|fls|files0-from)$/m.test(flags.join("\n"))) return false;
        break;
      }
      case "tree": if (!only(/^-[adL]$/)) return false; break;
      case "git": {
        // A list of what is allowed, because git also accepts shortened options ("--outp" writes a file).
        const [sub = "", ...more] = args;
        const allowed: Record<string, RegExp> = {
          status: /^(-s|-b|-sb|-uno|--short|--branch|--porcelain|--ignored)$/,
          log: /^(-\d+|-n\d+|--oneline|--stat|--graph|--all|--decorate|--name-only|--name-status|--(since|until|after|before|author|max-count|format|pretty)=.*)$/,
          branch: /^(-a|-r|-v|-vv|--all|--list|--show-current)$/, remote: /^(-v)$/, "rev-parse": /^(--abbrev-ref|--show-toplevel|--short|HEAD)$/,
        };
        if (!Object.hasOwn(allowed, sub) || !more.every((a) => allowed[sub]!.test(a))) return false;
        break;
      }
      case "node": case "npm": case "npx": case "python3": case "python": case "swift": case "xcodebuild": case "go": case "cargo": case "ruby": case "java": case "pnpm": case "yarn": case "brew": case "pip3": case "ollama": case "claude":
        if (!(args.length === 1 && /^(-v|-V|--version|-version)$/.test(args[0]!)) && !(name === "go" && args.join() === "version")) return false; break;
      case "mkdir": case "touch": {
        if (!rest.length || !only(name === "mkdir" ? /^-[pv]+$/ : /^$/)) return false;
        for (const f of rest) { const rel = await inside(f); if (!rel || isSecret(rel) || rel.split("/")[0] === ".git" || matchesAny(rel, protectedPatterns)) return false; }
        break;
      }
      default: return false;
    }
  }
  return parts.length > 0;
}

/**
 * Commands that can destroy what cannot be brought back, reach outside the project, or give away secrets. They are asked
 * about even when the user lets everything else run. This catches accidents; it is no wall against a hostile program.
 */
export function isRisky(command: string, folders: string[] = []): boolean {
  if (/^Open https?:\/\/\S*?(\?|[^\s/]\/\S{80})/.test(command)) return true; // an address the AI made up can carry something out
  const c = command.replace(/["'\\]/g, " ").replace(/[ \t]+/g, " ");
  /** The same line, with folders the user allowed written like folders of the project. */
  const home = os.homedir(), names = folders.flatMap((f) => [f, ...(f.startsWith(`${home}/`) ? [`~${f.slice(home.length)}`] : [])]);
  const open = c.replace(/(^|[ =>])([~/]\S*)/g, (all, before: string, p: string) => !p.includes("..") && names.some((n) => p.startsWith(`${n}/`)) ? `${before}allowed` : all);
  /** A program, not the same word in a file name. */
  const runs = (names: string) => new RegExp(`(^|[;&|(\\n\`]|\\b(xargs|env|nohup|exec|command|then|do)\\b)\\s*(\\S*/)?(${names})( |$)`).test(c);
  return runs("sudo|doas|su|dd|mkfs\\S*|diskutil|fdisk|shutdown|reboot|halt|launchctl|defaults|tccutil|networksetup|systemsetup|pmset|profiles|scutil|systemctl|csrutil|nvram|security|crontab|dscl|spctl|xattr|osascript|srm|shred|killall|pkill|eval|scp|rsync|sftp|ssh|nc|netcat|telnet")
    || /\brm\b.* (-\w*[rR]|--recursive|\/|~|\$|\.\.|\.( |$)|\S*\*)/.test(c) || /\bfind\b.* -(delete|exec)/.test(c)
    || /\bgit\b.*\b(push|reset --hard|clean|filter-\w+|checkout (-f|--|\.)|restore|branch -D|stash (drop|clear))/.test(c) || /\b(npm|pnpm|yarn|cargo|gem) (publish|unpublish)\b/.test(c)
    || /\b(curl|wget)\b.*\|/.test(c) || /\b(curl|wget)\b.* (-d|--data|-F|--form|-T|--upload-file|--post-)/.test(c)
    || /\b(chmod|chown) .*-R/.test(c) || /(^|[ /~])(\.env\b|\.ssh\b|\.aws\b|\.netrc\b|\.npmrc\b|id_rsa|\.gnupg|Keychains|Library\/(Messages|Mail|Safari|Cookies|Accounts|Containers|Group|Application))/.test(c)
    || />{1,2} ?(\/(?!dev\/null)|~|\$|\.\.)/.test(open) || /\b(mv|cp|tee|ln|truncate)\b.* (\/|~|\.\.\/)/.test(open) || /:\(\) ?\{/.test(c) || /\b(ba|z|)sh -c\b/.test(c);
}

const READS = new Set(["cat", "head", "tail", "wc", "nl", "file", "stat", "diff", "cmp", "grep"]);

/** Words of each command in a simple chain. Null when the line uses anything beyond plain words and quotes. */
function split(command: string): string[][] | null {
  const out: string[][] = [[]];
  let word: string | null = null, quote = "";
  const end = () => { if (word !== null) { out.at(-1)!.push(word); word = null; } };
  const line = command.trim();
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quote) {
      if (c === quote) { quote = ""; continue; }
      if (quote === '"' && /[$`\\!]/.test(c)) return null;
      word += c; continue;
    }
    if (c === "'" || c === '"') { quote = c; word ??= ""; continue; }
    if (/[ \t]/.test(c)) { end(); continue; }
    if (c === ";" || c === "|" || (c === "&" && line[i + 1] === "&")) {
      end();
      if (!out.at(-1)!.length) return null;
      if (line[i + 1] === c) i++;
      out.push([]); continue;
    }
    if (/[$`\\<>(){}&#!*?[\]\r\n\0]/.test(c)) return null;
    if (c === "~") { if (word !== null || !/^~(\/|\s|$)/.test(line.slice(i))) return null; word = process.env.HOME ?? "~"; continue; }
    word = (word ?? "") + c;
  }
  if (quote) return null;
  end();
  if (!out.at(-1)!.length) out.pop();
  if (!out.length || out.some((w) => !w.length || w[0]!.includes("="))) return null;
  return out;
}
