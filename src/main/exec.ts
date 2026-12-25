import { execFile, spawn } from "node:child_process";
import os from "node:os";

/** Apps started from Finder get a minimal PATH; ask the login shell for the real one (Homebrew, nvm, ...). */
export async function loadShellPath(): Promise<void> {
  if (process.platform !== "darwin") return;
  const mark = "__UMBRA_PATH__";
  await new Promise<void>((resolve) => {
    execFile(userShell(), ["-ilc", `printf '${mark}%s${mark}' "$PATH"`], { timeout: 5000 }, (_err, stdout) => {
      const found = stdout?.split(mark)[1];
      if (found) process.env.PATH = found;
      resolve();
    });
  });
}

export function userShell(): string {
  if (process.env.SHELL) return process.env.SHELL;
  try { const shell = os.userInfo().shell; if (shell) return shell; } catch { /* no passwd entry */ }
  return process.platform === "darwin" ? "/bin/zsh" : "/bin/sh";
}

export interface GitError extends Error { stderr: string; exitCode: number | string }

export function git(cwd: string, args: string[], options: { timeout?: number; input?: string } = {}): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    // core.fsmonitor can name a program, so an untrusted repository must not be able to set it.
    const child = execFile("git", ["-c", "core.fsmonitor=false", "-c", "core.quotepath=false", ...args], {
      cwd, maxBuffer: 64 * 1024 * 1024, timeout: options.timeout ?? 30000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" },
    }, (error, stdout, stderr) => {
      if (!error) return resolve({ stdout, stderr });
      const text = error.killed ? "Git took too long and was stopped" : (stderr || stdout || error.message).trim();
      reject(Object.assign(new Error(text), { stderr, exitCode: error.code ?? 1 }) as GitError);
    });
    if (options.input !== undefined) child.stdin?.end(options.input);
  });
}

export interface RunResult { code: number | null; signal: string | null; output: string; omitted: number; timedOut: boolean; cancelled: boolean }

/** Runs a shell command in its own process group so that cancelling also stops its children. */
export function runShell(command: string, cwd: string, options: { timeoutMs: number; signal: AbortSignal; onOutput: (chunk: string) => void }): Promise<RunResult> {
  const HEAD = 20000, TAIL = 40000;
  return new Promise((resolve, reject) => {
    const child = spawn(userShell(), ["-c", command], {
      cwd, detached: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, TERM: "dumb", NO_COLOR: "1", CI: "1" },
    });
    let head = "", tail = "", total = 0, timedOut = false, cancelled = false;
    const collect = (chunk: string) => {
      total += chunk.length;
      const room = HEAD - head.length;
      head += chunk.slice(0, Math.max(0, room));
      if (chunk.length > room) tail = (tail + chunk.slice(Math.max(0, room))).slice(-TAIL);
      options.onOutput(chunk);
    };
    child.stdout.setEncoding("utf8").on("data", collect);
    child.stderr.setEncoding("utf8").on("data", collect);
    let hard: NodeJS.Timeout | undefined;
    const kill = () => {
      const send = (s: NodeJS.Signals) => { try { process.kill(-child.pid!, s); } catch { /* already gone */ } };
      send("SIGTERM");
      hard = setTimeout(() => send("SIGKILL"), 2000);
    };
    const timer = setTimeout(() => { timedOut = true; kill(); }, options.timeoutMs);
    const onAbort = () => { cancelled = true; kill(); };
    if (options.signal.aborted) onAbort(); else options.signal.addEventListener("abort", onAbort, { once: true });
    const cleanup = () => { clearTimeout(timer); options.signal.removeEventListener("abort", onAbort); };
    child.on("error", (error) => { cleanup(); clearTimeout(hard); reject(error); });
    // "exit", not "close": a background child holding the pipe open must not hang the agent.
    child.on("exit", (code, signal) => setTimeout(() => {
      cleanup();
      if (!timedOut && !cancelled) clearTimeout(hard);
      child.stdout.destroy(); child.stderr.destroy();
      const omitted = Math.max(0, total - head.length - tail.length);
      resolve({ code, signal, output: head + (omitted ? `\n[... ${omitted} characters omitted ...]\n` : "") + tail, omitted, timedOut, cancelled });
    }, 60));
  });
}
