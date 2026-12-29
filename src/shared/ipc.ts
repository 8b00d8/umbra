import type { RemoteStatus, Started } from "./phone";
import type * as T from "./types";

/** Request/response channels. The preload script only forwards names listed in CHANNELS. */
export interface Api {
  "ws:pick"(): T.Workspace | null;
  "ws:open"(path: string): T.Workspace;
  "ws:current"(): T.Workspace | null;
  "ws:close"(): void;
  /** Opens Umbra's own folder, for chatting without a project. */
  "ws:home"(): T.Workspace;
  "projects:list"(): T.ProjectTab[];
  /** Shows a project, opening it first if needed. The others keep working. */
  "projects:open"(root: string): void;
  /** Asks the project itself, which may have unsaved work. */
  "projects:close"(root: string): void;

  "fs:list"(dir: string): T.Entry[];
  "fs:read"(path: string): T.FileData;
  /** Fails with a CONFLICT error when the file changed on disk since `expectedMtime`. */
  "fs:write"(path: string, content: string, expectedMtime: number | null): number;
  "fs:create"(path: string, kind: "file" | "dir"): void;
  "fs:move"(from: string, to: string): void;
  "fs:trash"(path: string): void;
  "fs:import"(sources: string[], targetDir: string): string[];
  "fs:reveal"(path: string): void;
  "fs:files"(): string[];
  /** An image as a data: URL, including one the AI has only proposed. */
  "fs:image"(path: string): string;
  "fs:search"(options: T.SearchOptions): T.SearchResult;
  "fs:replace"(options: T.SearchOptions, replacement: string, paths: string[]): T.ReplaceResult;

  "git:status"(): T.GitStatus;
  "git:init"(): void;
  "git:diff"(path: string, staged: boolean, origPath?: string): T.DiffContent;
  "git:stage"(paths: string[]): void;
  "git:unstage"(paths: string[]): void;
  "git:discard"(path: string, untracked: boolean): void;
  "git:commit"(message: string, all: boolean): string;
  "git:branches"(): T.GitBranch[];
  "git:switch"(name: string, remote: boolean): void;
  "git:createBranch"(name: string): void;
  "git:deleteBranch"(name: string, force: boolean): void;
  "git:log"(): T.GitCommit[];
  "git:sync"(action: "push" | "pull" | "fetch"): string;
  "git:suggestMessage"(): string;

  "term:create"(cols: number, rows: number): { id: string; shell: string };
  "term:write"(id: string, data: string): void;
  "term:resize"(id: string, cols: number, rows: number): void;
  "term:busy"(id: string): boolean;
  "term:kill"(id: string): void;

  "preview:start"(): string;
  "preview:external"(url: string): void;
  /** How many messages Umbra's own model has learned from. */
  "guide:learned"(): number;
  "guide:forget"(): void;
  /** The website that is open to the Wi-Fi now. */
  "share:state"(): T.ShareState | null;
  "share:stop"(): void;

  "settings:get"(): T.Settings;
  "settings:set"(patch: Partial<T.Settings>): T.Settings;
  "keys:state"(): Record<string, T.KeyState>;
  "keys:set"(provider: string, key: string): T.KeyState;
  "keys:clear"(provider: string): void;
  "keys:secure"(): boolean;

  "ai:send"(request: T.ChatRequest): void;
  /** Runs a command that the user typed, and shows it in the chat. */
  "ai:shell"(command: string): void;
  "ai:continue"(): void;
  "ai:cancel"(): void;
  /** With what the user wants to say about it, if anything. */
  "ai:approve"(id: string, decision: T.ApprovalDecision, comment?: string): void;
  /** A question on the side. The answer comes in "aside" events with this id. */
  "ai:aside"(id: string, question: string): void;
  "ai:asideStop"(id: string): void;
  /** What the user may want to say next, or null. */
  "ai:suggest"(): string | null;
  "jobs:list"(): { waiting: boolean; jobs: T.JobInfo[] };
  /** Moves the command that runs now to the background. */
  "jobs:move"(): string;
  "jobs:output"(id: string): string;
  "jobs:stop"(id: string): void;
  /** What the user's own command prints for the status line. Null when there is none or it failed. */
  "status:line"(now: { mode: string; used?: number; room?: number; input: number; output: number }): string | null;
  "ai:models"(provider: string): T.ModelInfo[];
  "models:list"(): T.OwnModel[];
  "models:found"(): T.FoundModel[];
  /** Moves a model of LM Studio or Ollama into Umbra and returns its name here. */
  "models:bring"(id: string): string;
  "models:search"(source: T.ModelHit["source"], query: string): T.ModelHit[];
  "models:sizes"(source: T.ModelHit["source"], id: string): T.ModelSize[];
  "models:download"(name: string): string;
  "models:cancel"(name: string): void;
  "models:remove"(name: string): void;
  "models:jobs"(): T.ModelJob[];
  /** Stops using LM Studio and Ollama, or uses them again. */
  "models:only"(on: boolean): void;
  /** Loads the local model in use into memory, so that the first answer comes fast. */
  "ai:warm"(): void;
  "ai:test"(provider: string): string;
  "ai:complete"(path: string, before: string, after: string): string;
  "chats:list"(): T.ChatMeta[];
  /** Switches to an AI and returns its most recent chat. */
  "chats:enter"(provider: string): T.ChatView;
  "chats:open"(id: string): T.ChatView;
  "chats:new"(): T.ChatView;
  /** Takes back a message and everything after it. The files stay. */
  "chats:back"(turn: string): T.ChatView;
  "chats:delete"(id: string): void;
  "chats:rename"(id: string, title: string): void;
  /** Asks where to save, then writes the chat as Markdown. False when the user cancelled. */
  "chats:export"(id: string): boolean;
  /** Looks through everything said in the chats of this folder. */
  "chats:search"(query: string): T.ChatHit[];
  "app:quickKey"(): { key: string; active: boolean };
  "group:get"(): T.GroupView;
  /** Puts one question to several AIs at once. Progress arrives as group:updated. */
  "group:ask"(question: string, ais: string[]): void;
  "group:combine"(by: string): void;
  "group:cancel"(): void;
  "group:open"(id: string | null): T.GroupView;
  /** Goes on with one AI alone: a new chat, or Claude Code's session. */
  "group:continue"(ai: string): { chat?: string; session?: string };
  "ui:result"(id: string, ok: boolean, text: string): void;
  "claude:status"(): T.ClaudeCodeStatus;
  "claude:start"(cols: number, rows: number, resume: boolean | string): { id: string };
  "changes:list"(): T.Change[];
  "changes:content"(id: string): T.ChangeContent;
  "changes:apply"(ids: string[]): T.Change[];
  "changes:reject"(ids: string[]): T.Change[];
  "changes:undo"(id: string): T.Change;

  "tasks:list"(): T.Task[];
  "tasks:put"(task: T.TaskInput): T.Task;
  "tasks:remove"(id: string): void;
  "tasks:turn"(id: string, on: boolean): void;
  "tasks:run"(id: string): void;
  /** Whether macOS lets Umbra press keys, which sending a WhatsApp message needs. Asks the user for it when wanted. */
  "tasks:allowed"(ask: boolean): boolean;

  "remote:status"(): RemoteStatus;
  "remote:set"(patch: { on?: boolean; awake?: boolean }): RemoteStatus;
  "remote:code"(): RemoteStatus;
  "remote:remove"(id: string): RemoteStatus;
  "remote:site"(what: { address?: string; on?: boolean }): RemoteStatus;

  "update:state"(): T.UpdateState;
  "update:look"(): T.UpdateState;
  "update:choose"(): T.UpdateState;
  "update:later"(): void;
  "update:install"(): void;

  "app:dirty"(paths: string[]): void;
  "app:closeReady"(): void;
  "app:runCommand"(path: string): string;
}
export type Channel = keyof Api;

export const CHANNELS: Channel[] = [
  "tasks:list", "tasks:put", "tasks:remove", "tasks:turn", "tasks:run", "tasks:allowed",
  "ws:pick", "ws:open", "ws:current", "ws:close", "ws:home", "projects:list", "projects:open", "projects:close",
  "fs:list", "fs:read", "fs:write", "fs:create", "fs:move", "fs:trash", "fs:import", "fs:reveal", "fs:files", "fs:image", "fs:search", "fs:replace",
  "git:status", "git:init", "git:diff", "git:stage", "git:unstage", "git:discard", "git:commit", "git:branches", "git:switch",
  "git:createBranch", "git:deleteBranch", "git:log", "git:sync", "git:suggestMessage",
  "term:create", "term:write", "term:resize", "term:busy", "term:kill",
  "preview:start", "preview:external", "guide:learned", "guide:forget", "share:state", "share:stop",
  "settings:get", "settings:set", "keys:state", "keys:set", "keys:clear", "keys:secure",
  "ai:send", "ai:shell", "ai:continue", "ai:cancel", "ai:approve", "ai:aside", "ai:asideStop", "ai:suggest", "jobs:list", "jobs:move", "jobs:output", "jobs:stop", "status:line", "chats:back", "ai:models", "models:list", "models:found", "models:bring", "models:search", "models:sizes", "models:download", "models:cancel", "models:remove", "models:jobs", "models:only", "ai:warm", "ai:test", "ai:complete",
  "chats:list", "chats:enter", "chats:open", "chats:new", "chats:delete", "chats:rename", "chats:export", "chats:search", "app:quickKey", "group:get", "group:ask", "group:combine", "group:cancel", "group:open", "group:continue", "ui:result", "claude:status", "claude:start",
  "changes:list", "changes:content", "changes:apply", "changes:reject", "changes:undo",
  "remote:status", "remote:set", "remote:code", "remote:remove", "remote:site",
  "update:state", "update:look", "update:choose", "update:later", "update:install",
  "app:dirty", "app:closeReady", "app:runCommand",
];

/** Main -> renderer pushes. */
export interface Events {
  "fs:changed": { paths: string[]; bulk: boolean };
  "git:changed": null;
  "term:data": { id: string; data: string };
  "term:exit": { id: string; code: number };
  "ai:event": T.AgentEvent;
  /** Part of an answer on the side, or its end. */
  "aside": { id: string; text?: string; done?: boolean; error?: string };
  "jobs:changed": { waiting: boolean; jobs: T.JobInfo[] };
  "changes:updated": T.Change[];
  "chats:changed": T.ChatMeta[];
  "group:updated": T.GroupView;
  "settings:changed": T.Settings;
  "ui:action": { id: string; action: T.UiAction };
  /** A question was answered on a phone, so its dialog goes away. */
  "ui:answered": { id: string };
  "projects:changed": T.ProjectTab[];
  /** Another project finished or needs the user. */
  "projects:news": { root: string; name: string; state: "waiting" | "done" };
  /** A message was sent, perhaps from a phone. */
  "chat:started": Started;
  /** Another screen opened a chat of this project. */
  "chat:opened": { view: T.ChatView; ai: string };
  "term:opened": { id: string; title: string; claude: boolean };
  /** A phone took over the size of a terminal, or gave it back. */
  "term:held": { id: string; cols: number; rows: number } | { id: string; cols: null };
  "remote:changed": RemoteStatus;
  "update:changed": T.UpdateState;
  "models:changed": T.ModelJob[];
  "tasks:changed": T.Task[];
  "share:changed": T.ShareState | null;
  "ws:changed": T.Workspace | null;
  "menu": string;
  /** Full screen has no window buttons, so nothing has to make room for them. */
  "window:full": boolean;
  "app:saveAllAndClose": null;
  "app:error": string;
}
export type EventName = keyof Events;
export const EVENTS: EventName[] = [
  "tasks:changed", "share:changed", "fs:changed", "git:changed", "term:data", "term:exit", "ai:event", "aside", "jobs:changed", "changes:updated", "chats:changed", "group:updated", "settings:changed", "ui:action", "ui:answered", "projects:changed", "projects:news", "chat:started", "chat:opened", "term:opened", "term:held", "remote:changed", "update:changed", "models:changed", "ws:changed", "window:full", "menu", "app:saveAllAndClose", "app:error",
];

export type Envelope = { ok: true; value: unknown } | { ok: false; error: string; code?: string };

export interface Bridge {
  invoke(channel: string, args: unknown[]): Promise<Envelope>;
  on(event: string, listener: (payload: unknown) => void): () => void;
  pathForFile(file: File): string;
  platform: string;
}
