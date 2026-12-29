import type { AccentName, PaletteName, ThemeName } from "./palettes";
import type { Intent, Understood } from "./guide";
// Data contracts shared by the main process, preload bridge and renderer.
// All paths crossing this boundary are POSIX-style and relative to the open folder.

export interface Entry { name: string; path: string; kind: "file" | "dir" }

export interface FileData {
  path: string;
  content: string;
  mtime: number;
  /** Set when the file cannot be edited as text. */
  unsupported?: "binary" | "too-large";
  /** data: URL when the file is a displayable image. */
  image?: string;
  size: number;
}

export interface Workspace { root: string; name: string }

export interface SearchOptions {
  query: string;
  regex?: boolean;
  caseSensitive?: boolean;
  wholeWord?: boolean;
  glob?: string;
}
export interface SearchMatch { line: number; column: number; length: number; text: string }
export interface SearchFile { path: string; matches: SearchMatch[] }
export interface SearchResult { files: SearchFile[]; total: number; truncated: boolean }
export interface ReplaceResult { files: number; replacements: number; failed: { path: string; error: string }[] }

// ---- git -------------------------------------------------------------------
export interface GitFile {
  path: string;
  origPath?: string;
  /** Staged status letter, "." when unchanged in the index. */
  index: string;
  /** Working tree status letter, "." when unchanged, "?" when untracked. */
  work: string;
  conflicted: boolean;
}
export interface GitStatus {
  available: boolean;
  isRepo: boolean;
  branch: string | null;
  detached: boolean;
  upstream: string | null;
  ahead: number;
  behind: number;
  files: GitFile[];
}
export interface GitBranch { name: string; current: boolean; remote: boolean; upstream: string; subject: string }
export interface GitCommit { hash: string; short: string; author: string; date: string; subject: string }
export interface DiffContent { original: string; modified: string; binary: boolean }

// ---- settings --------------------------------------------------------------
export type ProviderKind = "anthropic" | "openai";
export type Effort = "low" | "medium" | "high" | "xhigh" | "max";
export interface ProviderConfig {
  id: string;
  name: string;
  kind: ProviderKind;
  /** Empty for Anthropic's default endpoint. */
  baseUrl: string;
  model: string;
  effort: Effort;
  /** Local models: think before answering. Better on hard work, but slower. Without a value: when the message needs it. */
  think?: Think;
}
export type Think = "auto" | "always" | "never";
export interface AiProfile { instructions: string; memory: string }
/** A model that is in Umbra. `fits`: whether this computer has the memory for it. */
export interface OwnModel { name: string; size: number; parameters: string; quality: string; loaded: boolean; fits: "yes" | "tight" | "no" }
/** A model of another app that can move in. */
export interface FoundModel { id: string; from: "LM Studio" | "Ollama"; name: string; size: number; /** Why it cannot. */ problem?: string; /** What to search for instead. */ look?: string }
export interface ModelHit { source: "ollama" | "huggingface"; id: string; about: string; tags: string[]; downloads: string }
export interface ModelSize { name: string; label: string; size: number; fits: OwnModel["fits"]; /** The largest that this computer holds easily. */ best?: boolean }
export interface ModelJob { name: string; kind: "move" | "download"; done: number; total: number; step: string; error?: string }
export interface ModelInfo { id: string; /** In memory and ready to answer. Only local servers report it. */ loaded?: boolean }
export interface Settings {
  providers: ProviderConfig[];
  activeProvider: string;
  /** "review": every edit waits for approval. "auto": only protected files wait. */
  editMode: "review" | "auto";
  /** Local models run in Umbra alone; LM Studio and Ollama are not used. */
  ownOnly: boolean;
  /** Harmless commands run without asking. The rest always asks. */
  smartCommands: boolean;
  /** Commands run without asking, except those that could do damage that cannot be undone. */
  trust: boolean;
  /** Folders outside the project that AIs may read and change without asking. */
  folders: string[];
  /** Something that changed with an update and that the user has not been told yet. */
  news: "" | "own";
  /** Local AIs tell what they have done and what comes next while they work. */
  narrate: boolean;
  /** Umbra's own small model reads messages to local AIs first and tells them what to do. */
  guide: boolean;
  /** AIs may search the internet and read web pages. */
  web: boolean;
  /** Folders that are open, each with the AI last used in it. */
  openProjects: OpenProject[];
  protectedPatterns: string[];
  inlineCompletions: boolean;
  fontSize: number;
  tabSize: number;
  wordWrap: boolean;
  minimap: boolean;
  /** "ai": the chat is the main view. "code": the editor is. */
  layout: "ai" | "code";
  /** What each AI has been told about how to behave, and what it noted for later chats. By provider id. */
  profiles: Record<string, AiProfile>;
  /** Texts the user reuses, offered after typing "/". */
  prompts: SavedPrompt[];
  /** Which redesign the settings know, for moving to a new look once. */
  look: number;
  /** The chat shows what is finished and what comes next. Single steps are folded into one line. */
  simple: boolean;
  theme: ThemeName;
  /** The two themes that "auto" changes between. */
  dayTheme: PaletteName; nightTheme: PaletteName;
  /** An accent colour in place of the theme's own. Empty for the theme's. */
  accent: AccentName;
  /** Size of the text in conversations. */
  textSize: number;
  /** The user's own shell command, whose output is shown under the message box. Empty for none. */
  statusLine: string;
  /** The next message is suggested in grey. */
  suggestions: boolean;
  /** A key that brings Umbra to the front from any app. */
  quickKey: boolean;
  recents: string[];
}
/** Something Umbra does at a set time. */
export interface Task {
  id: string;
  /** "ask": an AI does what `text` says, in the folder `root`. "whatsapp": `text` is sent to the number `to`. */
  kind: "ask" | "whatsapp";
  text: string; to?: string; root?: string;
  /** HH:MM */
  time: string;
  /** 0 is Sunday. Empty means every day. */
  days: number[];
  /** Only once, on this day (YYYY-MM-DD). */
  date?: string;
  on: boolean;
  /** Everything up to here is done or does not count. */
  seen: number;
  last?: { at: number; ok: boolean; text: string };
}
export type TaskInput = Pick<Task, "kind" | "text" | "to" | "root" | "time" | "days" | "date"> & { id?: string };
export interface OpenProject { root: string; ai: string }
/** An open folder, as its tab shows it. */
export interface ProjectTab { root: string; name: string; active: boolean; state: "idle" | "working" | "waiting" | "done" }
export interface SavedPrompt { name: string; text: string }
export interface ChatHit { meta: ChatMeta; /** The words around the match, or empty when the title matched. */ snippet: string }
export type KeyState = "none" | "stored" | "session" | "environment";

// ---- AI --------------------------------------------------------------------
/** "plan": it looks around and proposes a plan, and changes nothing until the user agrees. */
export type ChatMode = "agent" | "ask" | "plan";
/** A command that goes on while the AI does something else. */
export interface JobInfo { id: string; command: string; state: "running" | "done" | "failed" | "stopped"; since: number; ms?: number; summary: string }
export interface Attachment { path: string; startLine?: number; endLine?: number; text?: string }
export interface ChatRequest {
  text: string;
  mode: ChatMode;
  activeFile?: string;
  attachments: Attachment[];
  problems?: string[];
  /** What the user says the message is about, after it was understood wrongly. */
  intent?: Intent;
  /** How the message is shown, when it has long pasted text in it. */
  shown?: string;
  /** Marks this message, so that the edits made after it can be undone together. */
  turn?: string;
}
export interface PlanStep { title: string; status: "pending" | "in_progress" | "completed" }

export type ChangeState = "pending" | "applied" | "rejected" | "undone";
export interface Change {
  id: string;
  path: string;
  kind: "create" | "modify" | "delete";
  state: ChangeState;
  /** The message that led to this edit. */
  turn?: string;
  protected: boolean;
  additions: number;
  deletions: number;
  /** Why the last attempt to apply or undo failed. */
  error?: string;
}
export interface ChangeContent { change: Change; before: string; after: string }

export type ApprovalDecision = "allow" | "allow-session" | "apply-and-allow" | "deny";
export interface Approval {
  id: string;
  kind: "command" | "read-secret" | "ask-ai" | "folder" | "task" | "plan";
  /** ask-ai: who is asked. */
  target?: string;
  detail: string;
  reason?: string;
  /** The command could do lasting damage, so it is asked about every time. */
  risky?: boolean;
}

export type ToolStatus = "running" | "ok" | "error" | "denied" | "cancelled";
export type StopReason = "done" | "cancelled" | "step-limit" | "refused" | "truncated" | "error";
export type AgentEvent =
  | ({ type: "understood" } & Understood)
  | { type: "text"; delta: string }
  | { type: "thinking"; delta: string }
  | { type: "notice"; text: string }
  | { type: "tool-start"; id: string; name: string; title: string }
  | { type: "tool-output"; id: string; chunk: string }
  | { type: "tool-end"; id: string; status: ToolStatus; title: string; summary: string }
  | { type: "image"; path: string; caption?: string }
  | { type: "plan"; steps: PlanStep[] }
  | { type: "approval"; approval: Approval }
  | { type: "approval-closed"; id: string }
  /** The user agreed to a plan, so the AI may work now. */
  | { type: "mode"; mode: ChatMode }
  /** `room` is how much a local model can hold. */
  | { type: "usage"; input: number; output: number; room?: number }
  /** `ms` is how long the AI worked on the message. */
  | { type: "end"; reason: StopReason; message?: string; ms?: number; tokens?: number };

/** One entry of a visible conversation. */
export type ChatItem =
  | { kind: "user"; text: string; attachments: Attachment[]; turn?: string; understood?: Understood; /** See ChatRequest. */ shown?: string; /** When it was sent, and to which model. */ at?: number; model?: string }
  | { kind: "text"; text: string }
  | { kind: "thinking"; text: string; at?: number; ms?: number }
  | { kind: "notice"; text: string }
  | { kind: "image"; path: string; caption?: string }
  | { kind: "tool"; id: string; name: string; title: string; status: ToolStatus; summary: string; output: string; at?: number; ms?: number }
  /** The end of a finished answer. */
  | { kind: "took"; ms: number; tokens: number }
  | { kind: "end"; reason: Exclude<StopReason, "done">; message?: string };
export interface ChatMeta { id: string; /** The AI this chat belongs to. */ provider: string; title: string; updated: number }
/** One AI's answer in a group chat. */
export interface GroupAnswer { ai: string; name: string; state: "working" | "done" | "error" | "stopped"; text: string; /** What it is doing now. */ step: string; ms?: number; error?: string }
export interface GroupRound { question: string; answers: GroupAnswer[]; /** The answers combined by one of the AIs. */ best?: GroupAnswer }
export interface GroupChat { meta: ChatMeta; rounds: GroupRound[]; /** What each AI needs to go on: its history, or Claude Code's session id. */ memory: Record<string, any> }
export interface GroupView { meta: ChatMeta | null; rounds: GroupRound[]; busy: boolean }
export interface ChatView { meta: ChatMeta | null; items: ChatItem[] }

/** Something an AI asks the window to do. */
export type UiAction =
  | { type: "open-file"; path: string; line?: number }
  | { type: "show-image"; path: string }
  | { type: "confirm"; command: string }
  | { type: "control"; action: string; target?: string; /** Set by Umbra: the user did not ask to see it. */ quiet?: boolean; /** Set by Umbra: a folder the user named. */ folder?: string };
export interface ClaudeCodeStatus { path: string | null }

export interface PreviewMessage { level: "error" | "warn" | "log"; text: string }

/** A website that other devices in the network can open now. */
export interface ShareState { url: string; name: string }

/** A newer Umbra that was found in the Downloads folder. */
export interface UpdateState {
  /** Only the packaged app on a Mac can replace itself. */
  able: boolean;
  /** The version that is running. */
  now: string;
  version: string | null; file: string | null;
  /** False after "Later". */
  show: boolean;
  step: "idle" | "preparing" | "restarting";
  error?: string;
  /** Set after the start that followed an update. */
  updated?: string;
  /** macOS does not let Umbra look into the folder. */
  blocked: boolean;
}
