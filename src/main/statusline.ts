import { spawn } from "node:child_process";
import { userShell } from "./exec";

/** Runs the user's own command for the status line. It gets what is going on as JSON and prints the line. Null when it failed. */
export function statusLine(command: string, info: unknown, cwd: string, timeoutMs = 5000): Promise<string | null> {
  return new Promise((resolve) => {
    const child = spawn(userShell(), ["-c", command], { cwd, detached: true, stdio: ["pipe", "pipe", "ignore"], env: { ...process.env, TERM: "xterm-256color" } });
    let out = "", done = false;
    const end = (text: string | null) => { if (done) return; done = true; clearTimeout(timer); child.stdout.destroy(); resolve(text); };
    const timer = setTimeout(() => { try { process.kill(-child.pid!, "SIGKILL"); } catch { /* already gone */ } end(null); }, timeoutMs);
    child.stdout.setEncoding("utf8").on("data", (c: string) => { if (out.length < 8000) out += c; });
    child.on("error", () => end(null)); child.stdin.on("error", () => { /* it does not read what it gets */ });
    child.on("close", (code) => end(code === 0 ? out.replace(/\s+$/, "").split("\n").slice(0, 3).join("\n") : null));
    child.stdin.end(JSON.stringify(info));
  });
}
