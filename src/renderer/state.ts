import { batch, computed, effect, signal, type Signal } from "@preact/signals";
import type { GitStatus, Settings, Workspace } from "../shared/types";
import { call } from "./api";
import { toastError } from "./ui/overlays";

export type SidebarView = "chats" | "explorer" | "search" | "git";

function persisted<T>(key: string, fallback: T): Signal<T> {
  let start = fallback;
  try { const raw = localStorage.getItem(key); if (raw !== null) start = JSON.parse(raw); } catch { /* use the default */ }
  const s = signal<T>(start);
  effect(() => { localStorage.setItem(key, JSON.stringify(s.value)); });
  return s;
}

export const workspace = signal<Workspace | null>(null);
export const settings = signal<Settings | null>(null);
export const gitStatus = signal<GitStatus | null>(null);

export const layout = {
  codeView: persisted<SidebarView>("view", "explorer"),
  codeSidebar: persisted("sidebar", true),
  aiView: persisted<SidebarView>("aiView", "chats"),
  aiSidebar: persisted("aiPanel", false),
  /** The AI's list of steps is shown under what it does. */
  steps: persisted("steps", true),
  /** AI layout: whether the workspace beside the chat is shown when it has something in it. */
  stage: persisted("stage", true),
  /** AI layout: files and the web page share one panel; this one is in front. */
  front: signal<"tabs" | "page">("tabs"),
  stageWidth: persisted("stageWidth", 620),
  /** What fills the chat's place: the chat with one AI, Claude Code's own screen, or all AIs together. */
  screen: persisted<"chat" | "claude" | "together">("screen", "chat"),
  /** AIs the user left out of the group. */
  leftOut: persisted<string[]>("leftOut", []),
  chat: persisted("chat", true),
  bottom: persisted("bottom", false),
  preview: signal(false),
  sidebarWidth: persisted("sidebarWidth", 250),
  chatWidth: persisted("chatWidth", 390),
  bottomHeight: persisted("bottomHeight", 250),
  previewWidth: persisted("previewWidth", 420),
};

/** Settings fill the window until something else is opened. */
export const settingsOpen = signal(false);

/** path -> strongest git letter, for colouring the file tree. */
export const gitMarks = computed(() => {
  const marks = new Map<string, string>();
  for (const f of gitStatus.value?.files ?? []) {
    const letter = f.conflicted ? "!" : f.work === "?" ? "U" : f.work !== "." ? f.work : f.index;
    marks.set(f.path, letter);
    for (let i = f.path.lastIndexOf("/"); i > 0; i = f.path.lastIndexOf("/", i - 1)) marks.set(f.path.slice(0, i), "•");
  }
  return marks;
});

let gitTimer = 0;
export function refreshGit(delay = 150): void {
  clearTimeout(gitTimer);
  gitTimer = window.setTimeout(async () => {
    if (!workspace.value) { gitStatus.value = null; return; }
    const root = workspace.value.root;
    try {
      const status = await call("git:status");
      if (workspace.value?.root === root) gitStatus.value = status;
    } catch (error) { toastError(error); }
  }, delay);
}

export async function updateSettings(patch: Partial<Settings>): Promise<boolean> {
  try { settings.value = await call("settings:set", patch); return true; } catch (error) { toastError(error); return false; }
}

export const aiLayout = computed(() => settings.value?.layout !== "code");
/** Each layout remembers its own sidebar. */
export const sidebar = {
  get open() { return aiLayout.value ? layout.aiSidebar : layout.codeSidebar; },
  get view() { return aiLayout.value ? layout.aiView : layout.codeView; },
};
export const openView = (view: SidebarView) => batch(() => { sidebar.view.value = view; sidebar.open.value = true; });
export const showView = (view: SidebarView) => { if (sidebar.open.value && sidebar.view.value === view) sidebar.open.value = false; else openView(view); };
/** The AI layout's list of AIs is visible, so the chat need not repeat whose it is. */
export const rosterOpen = computed(() => aiLayout.value && sidebar.open.value && sidebar.view.value === "chats");
