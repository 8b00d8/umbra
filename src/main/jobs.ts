import { runShell, type RunResult } from "./exec";
import type { JobInfo } from "../shared/types";
import { UserError } from "./errors";

const KEPT = 60000, NEVER = 2 ** 31 - 1;
interface Job extends JobInfo { output: string; stop: AbortController; move: ((id: string) => void) | null }

/** The commands of one project. One that takes long can go on in the background while the AI does something else. */
export class Jobs {
  private now: Job | null = null;
  private moved: Job[] = [];
  private count = 0;
  constructor(private root: string, private on: { changed(): void; ended(job: JobInfo): void }) {}

  /** Runs a command and waits for it, or until it is moved to the background. */
  run(command: string, o: { timeoutMs: number; signal: AbortSignal; onOutput(chunk: string): void }): Promise<RunResult | { moved: string }> {
    const stop = new AbortController(), job: Job = { id: "", command, state: "running", since: Date.now(), summary: "", output: "", stop, move: null };
    let late = false;
    const timer = setTimeout(() => { late = true; stop.abort(); }, o.timeoutMs), cancel = () => stop.abort(), free = () => { clearTimeout(timer); o.signal.removeEventListener("abort", cancel); };
    if (o.signal.aborted) stop.abort(); else o.signal.addEventListener("abort", cancel, { once: true });
    const ran = runShell(command, this.root, { timeoutMs: NEVER, signal: stop.signal, onOutput: (chunk) => { job.output = (job.output + chunk).slice(-KEPT); if (!job.id) o.onOutput(chunk); } });
    return new Promise((resolve, reject) => {
      job.move = (id) => { job.id = id; job.move = null; free(); this.now = null; this.moved.push(job); if (this.moved.length > 30) { const old = this.moved.findIndex((j) => j.state !== "running"); if (old >= 0) this.moved.splice(old, 1); } this.on.changed(); resolve({ moved: id }); };
      this.now = job; this.on.changed(); // from here on it can be moved
      const end = () => { free(); job.move = null; if (this.now === job) this.now = null; };
      ran.then((r) => {
        end();
        if (!job.id) { this.on.changed(); return resolve(late ? { ...r, timedOut: true, cancelled: false } : r); }
        job.state = r.cancelled ? "stopped" : r.code === 0 ? "done" : "failed"; job.ms = Date.now() - job.since;
        job.summary = r.cancelled ? "Stopped" : r.signal ? `Killed by ${r.signal}` : `Exit code ${r.code}`;
        this.on.changed(); this.on.ended(info(job));
      }, (error) => { end(); if (job.id) { job.state = "failed"; job.summary = String(error?.message ?? error); this.on.ended(info(job)); } this.on.changed(); reject(error); });
    });
  }
  /** Whether a command is being waited for. */
  get waiting(): boolean { return !!this.now?.move; }
  /** The command that is being waited for goes on in the background. */
  background(): string {
    if (!this.now?.move) throw new UserError("No command is running");
    const id = String(++this.count); this.now.move(id); return id;
  }
  list(): JobInfo[] { return this.moved.map(info); }
  private find(id: string): Job { const j = this.moved.find((x) => x.id === String(id)); if (!j) throw new UserError(`There is no background command ${id}. ${this.moved.length ? `There is: ${this.moved.map((x) => `${x.id} (${x.command.slice(0, 60)})`).join(", ")}` : "None was started."}`); return j; }
  output(id: string): string { return this.find(id).output; }
  stop(id: string): void { this.find(id).stop.abort(); }
  end(): void { this.now?.stop.abort(); for (const j of this.moved) j.stop.abort(); }
}
const info = ({ id, command, state, since, ms, summary }: Job): JobInfo => ({ id, command, state, since, ...(ms !== undefined && { ms }), summary });
