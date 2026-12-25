import type { Change, PlanStep, ToolStatus } from "../../shared/types";
import { matchesAny } from "../../shared/glob";
import { UserError, messageOf } from "../errors";
import { runShell } from "../exec";
import type { Git } from "../git";
import { search } from "../search";
import type { Workspace } from "../workspace";
import type { ChangeStore } from "./changes";
import type { JsonSchema, ToolCall, ToolDef } from "./provider";

/** Files whose contents may be credentials: the AI needs permission to read them. */
export const SECRET_FILES = [".env", ".env.*", "*.pem", "*.key", "*.p12", "id_rsa*", "id_ed25519*", ".npmrc", ".netrc", "credentials*", "secrets*"];
const isSecret = (path: string) => matchesAny(path, SECRET_FILES) && !/\.(example|sample|template)$/i.test(path);

const MAX_OUTPUT = 60000;
const str = (description: string) => ({ type: "string", description });
const schema = (properties: JsonSchema["properties"], required: string[]): JsonSchema => ({ type: "object", properties, required });

export const TOOLS: ToolDef[] = [
  { name: "list_files", description: "List project files (git-ignored files are omitted). Use a glob to narrow the list, e.g. \"src/**/*.ts\".", schema: schema({ glob: str("Optional glob; a pattern without a slash matches file names at any depth") }, []) },
  { name: "read_file", description: "Read a text file with line numbers. Returns up to 2000 lines per call; use start_line to continue. Reflects your own pending edits.", schema: schema({ path: str("Path relative to the project root"), start_line: { type: "integer", description: "First line, from 1" }, end_line: { type: "integer", description: "Last line, inclusive" } }, ["path"]) },
  { name: "search", description: "Search file contents across the project. Returns path:line: text.", schema: schema({ query: str("Text or regular expression"), regex: { type: "boolean", description: "Treat query as a JavaScript regular expression" }, glob: str("Only search files matching this glob") }, ["query"]) },
  { name: "edit_file", description: "Replace an exact piece of text in an existing file. old_text must match the file exactly, including whitespace and without line numbers, and must be unique unless replace_all is true.", schema: schema({ path: str("Path relative to the project root"), old_text: str("Exact text to replace"), new_text: str("Replacement text"), replace_all: { type: "boolean", description: "Replace every occurrence" } }, ["path", "old_text", "new_text"]) },
  { name: "write_file", description: "Create a file, or replace the whole content of an existing one. Prefer edit_file for changes to existing files.", schema: schema({ path: str("Path relative to the project root"), content: str("Complete file content") }, ["path", "content"]) },
  { name: "delete_file", description: "Delete a file.", schema: schema({ path: str("Path relative to the project root") }, ["path"]) },
  { name: "run_command", description: "Run a shell command in the project root, such as tests, builds or linters. The user must approve it. Do not start servers or other programs that never exit, and do not edit files with it.", schema: schema({ command: str("Shell command"), reason: str("One short sentence telling the user why this is needed"), timeout_seconds: { type: "integer", description: "Default 120, maximum 600" } }, ["command", "reason"]) },
  { name: "git_diff", description: "Show git status and the uncommitted diff on disk.", schema: schema({}, []) },
  { name: "update_plan", description: "Show the user your task list. Use it for work with several steps: call it once at the start and again whenever a step's status changes. Exactly one step should be in_progress while you work.", schema: schema({ steps: { type: "array", description: "Every step, in order", items: { type: "object", properties: { title: { type: "string" }, status: { type: "string", enum: ["pending", "in_progress", "completed"] } }, required: ["title", "status"] } } }, ["steps"]) },
];
const WRITES = new Set(["edit_file", "write_file", "delete_file", "run_command"]);

export interface ToolContext {
  ws: Workspace; git: Git; changes: ChangeStore;
  mode: "agent" | "ask";
  autoApply: boolean;
  signal: AbortSignal;
  /** Resolves to false when the user declines. */
  approveCommand(command: string, reason: string): Promise<boolean>;
  approveSecret(path: string): Promise<boolean>;
  onOutput(chunk: string): void;
  onPlan(steps: PlanStep[]): void;
}
export interface ToolOutcome { status: ToolStatus; content: string; summary: string }

/** Heading for a tool call in the chat, e.g. "Edit src/app.ts". */
export function titleOf(call: ToolCall): string {
  const i = call.input as Record<string, string>;
  switch (call.name) {
    case "list_files": return `List files${i.glob ? ` ${i.glob}` : ""}`;
    case "read_file": return `Read ${i.path ?? ""}`;
    case "search": return `Search "${i.query ?? ""}"`;
    case "edit_file": return `Edit ${i.path ?? ""}`;
    case "write_file": return `Write ${i.path ?? ""}`;
    case "delete_file": return `Delete ${i.path ?? ""}`;
    case "run_command": return i.command ?? "Run command";
    case "git_diff": return "Read git changes";
    case "update_plan": return "Update plan";
    default: return call.name || "Unknown tool";
  }
}

/** Minimal check of model output against the tool's schema. Returns a problem or null. */
export function validate(input: Record<string, unknown>, s: JsonSchema): string | null {
  for (const key of s.required) if (input[key] === undefined || input[key] === null) return `Missing required field "${key}"`;
  for (const [key, value] of Object.entries(input)) {
    const type = s.properties[key]?.type;
    if (!type) return `Unknown field "${key}"`;
    if (value === null) { delete input[key]; continue; }
    const ok = type === "array" ? Array.isArray(value) : type === "integer" ? Number.isInteger(value) : typeof value === type;
    if (!ok) return `Field "${key}" must be ${type === "array" || type === "integer" ? "an" : "a"} ${type}`;
  }
  return null;
}

export async function runTool(call: ToolCall, ctx: ToolContext): Promise<ToolOutcome> {
  const fail = (message: string): ToolOutcome => ({ status: "error", content: message, summary: message });
  if (call.invalid !== undefined) return fail(`The arguments were not valid JSON, so nothing was done. Received: ${call.invalid.slice(0, 2000)}`);
  const tool = TOOLS.find((t) => t.name === call.name);
  if (!tool) return fail(`There is no tool named "${call.name}"`);
  const problem = validate(call.input, tool.schema);
  if (problem) return fail(problem);
  if (ctx.mode === "ask" && WRITES.has(call.name)) return fail("The user is in Ask mode, which is read-only. Describe the change instead, or suggest switching to Agent mode.");
  try { return await execute(call, ctx); }
  catch (error) {
    if (ctx.signal.aborted) return { status: "cancelled", content: "Cancelled by the user", summary: "Cancelled" };
    return fail(messageOf(error));
  }
}

const ok = (content: string, summary: string): ToolOutcome => ({ status: "ok", content: clip(content), summary });
const clip = (text: string) => text.length <= MAX_OUTPUT ? text : `${text.slice(0, MAX_OUTPUT)}\n[Output cut: ${text.length - MAX_OUTPUT} more characters. Narrow the request to see the rest.]`;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : word.endsWith("h") ? "es" : "s"}`;

async function execute(call: ToolCall, ctx: ToolContext): Promise<ToolOutcome> {
  const input = call.input as any;
  switch (call.name) {
    case "list_files": {
      const names = new Set(await ctx.ws.files());
      for (const c of ctx.changes.pending()) if (c.kind === "create") names.add(c.path); else if (c.kind === "delete") names.delete(c.path);
      const list = [...names].filter((n) => !input.glob || matchesAny(n, [input.glob])).sort();
      return ok(list.join("\n") || "No matching files", plural(list.length, "file"));
    }
    case "read_file": {
      const path = ctx.ws.rel(input.path);
      if (isSecret(path) && !await ctx.approveSecret(path)) return { status: "denied", content: "The user did not allow reading this file because it may contain secrets.", summary: "Not allowed" };
      const text = await ctx.changes.read(path);
      if (text === null) throw new UserError(`File not found: ${path}`);
      if (text === "") return ok("(the file is empty)", "Empty file");
      const lines = text.split("\n");
      if (lines.length > 1 && lines.at(-1) === "") lines.pop(); // the final newline is not a line
      const start = Math.max(1, input.start_line ?? 1);
      if (start > lines.length) throw new UserError(`The file has only ${lines.length} lines`);
      const end = Math.min(lines.length, input.end_line ?? lines.length, start + 1999);
      const body = lines.slice(start - 1, end).map((l, i) => `${start + i}\t${l}`).join("\n");
      return ok(body + (end < lines.length ? `\n[Showing lines ${start}-${end} of ${lines.length}]` : ""), start === 1 && end === lines.length ? plural(lines.length, "line") : `Lines ${start}–${end} of ${lines.length}`);
    }
    case "search": {
      // Searches disk; files with pending edits are reported so results are never silently stale.
      const result = await search(ctx.ws, { query: input.query, regex: input.regex, glob: input.glob }, isSecret);
      const out = result.files.flatMap((f) => f.matches.map((m) => `${f.path}:${m.line}: ${m.text.trim()}`));
      const pending = ctx.changes.pending().map((c) => c.path);
      const note = pending.length ? `\n[Pending edits not reflected here: ${pending.join(", ")}]` : "";
      return ok((out.slice(0, 300).join("\n") || "No matches") + (out.length > 300 ? `\n[${out.length - 300} more matches; narrow the search]` : "") + note, `${plural(result.total, "match")} in ${plural(result.files.length, "file")}`);
    }
    case "edit_file": {
      const text = await ctx.changes.read(input.path);
      if (text === null) throw new UserError(`File not found: ${input.path}. Use write_file to create it.`);
      if (!input.old_text) throw new UserError("old_text must not be empty");
      const crlf = text.includes("\r\n");
      const fix = (s: string) => crlf ? s.replace(/\r?\n/g, "\r\n") : s;
      const from = fix(input.old_text), to = fix(input.new_text);
      const count = text.split(from).length - 1;
      if (count === 0) throw new UserError("old_text was not found in the file. Read the file again and copy the text exactly.");
      if (count > 1 && !input.replace_all) throw new UserError(`old_text appears ${count} times. Include more surrounding text, or set replace_all.`);
      return stage(ctx, input.path, input.replace_all ? text.split(from).join(to) : text.replace(from, () => to));
    }
    case "write_file": return stage(ctx, input.path, input.content);
    case "delete_file": {
      if (await ctx.changes.read(input.path) === null) throw new UserError(`File not found: ${input.path}`);
      return stage(ctx, input.path, null);
    }
    case "run_command": {
      if (!input.command.trim()) throw new UserError("The command is empty");
      if (!await ctx.approveCommand(input.command, input.reason)) return { status: "denied", content: "The user declined to run this command. Do not retry it; continue without it or ask what they prefer.", summary: "Declined" };
      const pending = ctx.changes.pending().map((c) => c.path);
      const seconds = Math.min(600, Math.max(1, input.timeout_seconds ?? 120));
      const run = await runShell(input.command, ctx.ws.root, { timeoutMs: seconds * 1000, signal: ctx.signal, onOutput: ctx.onOutput });
      const state = run.cancelled ? "Cancelled by the user" : run.timedOut ? `Stopped after ${seconds} seconds` : run.signal ? `Killed by ${run.signal}` : `Exit code ${run.code}`;
      const note = pending.length ? `\n[This ran without your pending edits to: ${pending.join(", ")}]` : "";
      return {
        status: run.cancelled ? "cancelled" : !run.timedOut && run.code === 0 ? "ok" : "error",
        content: `${state}${note}\n${clip(run.output) || "(no output)"}`, summary: state,
      };
    }
    case "git_diff": {
      const status = await ctx.git.status();
      if (!status.isRepo) return ok("This project is not a git repository.", "Not a repository");
      const files = status.files.filter((f) => !isSecret(f.path));
      const head = `Branch: ${status.branch ?? "(detached)"}\n${files.map((f) => `${f.index}${f.work} ${f.path}`).join("\n") || "No changes"}`;
      const patch = (await ctx.git.patch()).split(/(?=^diff --git )/m).filter((part) => !isSecret(/^diff --git a\/.* b\/(.*)$/m.exec(part)?.[1] ?? "")).join("");
      return ok(`${head}\n\n${patch}`, plural(status.files.length, "changed file"));
    }
    case "update_plan": {
      const steps = input.steps as any[];
      if (!steps.every((s) => typeof s?.title === "string" && ["pending", "in_progress", "completed"].includes(s.status))) throw new UserError("Each step needs a title and a status of pending, in_progress or completed");
      ctx.onPlan(steps.map((s) => ({ title: s.title, status: s.status })));
      return ok("Plan updated", `${steps.filter((s) => s.status === "completed").length} of ${steps.length} done`);
    }
  }
  throw new UserError(`Tool "${call.name}" is not implemented`);
}

/** Stages an edit, applies it in auto mode, and tells the model exactly which of the two happened. */
async function stage(ctx: ToolContext, path: string, after: string | null): Promise<ToolOutcome> {
  const change = await ctx.changes.stage(path, after);
  if (!change) return ok("The file already has this content. Nothing changed.", "No change");
  const stats = describe(change);
  if (ctx.autoApply && !change.protected) {
    const [done] = await ctx.changes.apply([change.id], false);
    if (done!.state !== "applied") return { status: "error", content: `The edit was NOT written: ${done!.error}. It is waiting for the user's review.`, summary: `Not written: ${done!.error}` };
    return ok(`Written to disk (${stats}).`, `${stats} · written`);
  }
  return ok(`Proposed (${stats}). It is waiting for the user's review and is NOT on disk yet. Your read_file calls already show it.`, `${stats} · waiting for review`);
}
const describe = (c: Change) => c.kind === "delete" ? "delete file" : c.kind === "create" ? `new file, +${c.additions}` : `+${c.additions} −${c.deletions}`;
