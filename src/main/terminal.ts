import * as pty from "node-pty";
import { randomUUID } from "node:crypto";
import path from "node:path";
import type { TermInfo } from "../shared/phone";
import { userShell } from "./exec";
import { UserError } from "./errors";

export class Terminals {
  private all = new Map<string, pty.IPty>();
  private known = new Map<string, TermInfo & { log: string }>();
  /** Terminals that a phone is looking at. They have its size until it leaves. */
  readonly held = new Map<string, number>();
  constructor(private onData: (id: string, data: string) => void, private onExit: (id: string, code: number) => void) {}

  /** Starts the user's shell, or another program in its place. */
  create(cwd: string, cols: number, rows: number, program?: { file: string; args: string[] }, kind: TermInfo["kind"] = "shell"): { id: string; shell: string } {
    const shell = program?.file ?? userShell();
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith("ELECTRON_")) env[k] = v;
    Object.assign(env, { TERM_PROGRAM: "Umbra", COLORTERM: "truecolor" });
    if (!env.LANG) env.LANG = "en_US.UTF-8"; // Finder launches have no locale
    let term: pty.IPty;
    try {
      term = pty.spawn(shell, program?.args ?? (process.platform === "darwin" ? ["-l"] : []), { name: "xterm-256color", cwd, cols: clamp(cols), rows: clamp(rows), env });
    } catch (error) { throw new UserError(`Could not start ${shell}: ${(error as Error).message}`); }
    const id = randomUUID();
    this.all.set(id, term);
    const info = { id, kind, title: kind === "claude" ? "Claude Code" : path.basename(shell), log: "" };
    this.known.set(id, info);
    // Batch output so a noisy program cannot flood the UI with messages.
    let buffer = "", timer: NodeJS.Timeout | null = null;
    const flush = () => { timer = null; if (buffer) { info.log = (info.log + buffer).slice(-200000); this.onData(id, buffer); buffer = ""; } };
    term.onData((data) => {
      buffer += data;
      if (buffer.length > 65536) { if (timer) clearTimeout(timer); flush(); } else timer ??= setTimeout(flush, 8);
    });
    term.onExit(({ exitCode }) => { if (timer) clearTimeout(timer); flush(); this.all.delete(id); this.onExit(id, exitCode); this.known.delete(id); this.held.delete(id); });
    return { id, shell: path.basename(shell) };
  }
  list(): TermInfo[] { return [...this.known.values()].map(({ id, kind, title }) => ({ id, kind, title })); }
  /** What the terminal printed so far, for a screen that joins later. */
  log(id: string): string | null { return this.known.get(id)?.log ?? null; }
  /** Whether a program, and not the shell itself, has the terminal now. */
  busy(id: string): boolean {
    const t = this.all.get(id); if (!t) return false;
    const now = path.basename(t.process).replace(/^-/, "");
    return !!now && !/^(ba|z|fi|da|k|tc|c)?sh$/.test(now);
  }
  write(id: string, data: string) { this.all.get(id)?.write(data); }
  resize(id: string, cols: number, rows: number) {
    try { this.all.get(id)?.resize(clamp(cols), clamp(rows)); } catch { /* exited between the event and the call */ }
  }
  kill(id: string) { this.all.get(id)?.kill(); }
  killAll() { for (const term of this.all.values()) { try { term.kill(); } catch { /* gone */ } } this.all.clear(); this.known.clear(); this.held.clear(); }
}

const clamp = (n: number) => Math.max(2, Math.min(1000, Math.floor(n) || 80));

const quote = (p: string) => `'${p.replace(/'/g, `'\\''`)}'`;

/** Shell command that runs a source file. */
export function runCommandFor(file: string): string {
  const f = quote(file.startsWith("-") ? `./${file}` : file);
  const ext = path.extname(file).toLowerCase();
  const simple: Record<string, string> = {
    ".py": "python3", ".js": "node", ".mjs": "node", ".cjs": "node", ".ts": "node", ".mts": "node", ".tsx": "npx tsx", ".jsx": "npx tsx",
    ".swift": "swift", ".rb": "ruby", ".php": "php", ".go": "go run", ".sh": "bash", ".zsh": "zsh", ".pl": "perl", ".lua": "lua", ".java": "java", ".r": "Rscript", ".jl": "julia", ".dart": "dart run",
  };
  if (simple[ext]) return `${simple[ext]} ${f}`;
  const compilers: Record<string, string> = { ".c": "cc", ".cpp": "c++ -std=c++20", ".cc": "c++ -std=c++20", ".rs": "rustc" };
  if (compilers[ext]) return `_o=$(mktemp -d)/a && ${compilers[ext]} ${f} -o "$_o" && "$_o"`;
  throw new UserError(`Umbra does not know how to run ${ext || "this kind of"} files. Use the terminal instead.`);
}
