import { batch } from "@preact/signals";
import { call, isMac } from "./api";
import { layout, settings, showView, updateSettings, workspace } from "./state";
import { attempt, confirm, prompt, toast } from "./ui/overlays";
import { activeTab, closeAll, closeTab, live, openFile, save, saveActive, saveAll, selection, show, activeId } from "./editor/tabs";
import { pending, resolveChanges, newChat, askAbout } from "./chat/store";
import { palette } from "./ui/palette-state";
import { runInTerminal, newTerminal } from "./panels/terminal-store";
import { previewFile } from "./panels/preview-store";
import { focusSearch } from "./panels/search-store";

export interface Command { id: string; label: string; key?: string; run(): unknown; when?(): boolean }
const hasWs = () => workspace.value !== null;
const hasFile = () => activeTab.value?.kind === "file";
const editorAction = (id: string) => { live.editor?.focus(); return live.editor?.getAction(id)?.run(); };

/** Asks about anything that leaving the project would lose. */
async function leaveProject(): Promise<boolean> {
  const n = pending.value.length;
  if (n && !await confirm(`Discard ${n} unreviewed ${n === 1 ? "change" : "changes"}?`, "The assistant's edits that you have not accepted are lost when you leave this folder.", "Discard", true)) return false;
  return closeAll();
}
export async function openFolder(path?: string): Promise<void> {
  if (!await leaveProject()) return;
  await attempt(() => path ? call("ws:open", path) : call("ws:pick"));
}
const toggle = (s: { value: boolean }) => () => { s.value = !s.value; };

export const COMMANDS: Command[] = [
  { id: "folder.open", label: "Open Folder…", key: "Mod+O", run: () => openFolder() },
  { id: "folder.close", label: "Close Folder", when: hasWs, run: async () => { if (await leaveProject()) await call("ws:close"); } },
  { id: "file.new", label: "New File…", key: "Mod+N", when: hasWs, run: async () => {
    const path = await prompt("New file", { placeholder: "src/example.ts", label: "Create", detail: "Folders in the path are created automatically." });
    if (path) { await call("fs:create", path, "file"); await openFile(path); }
  } },
  { id: "file.save", label: "Save", key: "Mod+S", when: hasFile, run: saveActive },
  { id: "file.saveAll", label: "Save All", key: "Mod+Alt+S", when: hasWs, run: saveAll },
  { id: "tab.close", label: "Close Tab", key: "Mod+W", when: () => activeId.value !== null, run: () => closeTab(activeId.value!) },
  { id: "editor.find", label: "Find in File", key: "Mod+F", when: hasFile, run: () => editorAction("actions.find") },
  { id: "editor.replace", label: "Replace in File", key: isMac ? "Mod+Alt+F" : "Mod+H", when: hasFile, run: () => editorAction("editor.action.startFindReplaceAction") },
  { id: "editor.format", label: "Format Document", key: "Shift+Alt+F", when: hasFile, run: async () => {
    const action = live.editor?.getAction("editor.action.formatDocument");
    if (!action?.isSupported()) { toast("There is no formatter for this language"); return; }
    await action.run();
  } },
  { id: "editor.zoomIn", label: "Increase Font Size", key: "Mod+=", run: () => updateSettings({ fontSize: (settings.value?.fontSize ?? 13) + 1 }) },
  { id: "editor.zoomOut", label: "Decrease Font Size", key: "Mod+-", run: () => updateSettings({ fontSize: (settings.value?.fontSize ?? 13) - 1 }) },
  { id: "palette.commands", label: "Show All Commands", key: "Mod+Shift+P", run: () => { palette.value = "commands"; } },
  { id: "palette.files", label: "Go to File…", key: "Mod+P", when: hasWs, run: () => { palette.value = "files"; } },
  { id: "view.explorer", label: "Show Explorer", key: "Mod+Shift+E", when: hasWs, run: () => batch(() => { layout.sidebar.value = true; layout.view.value = "explorer"; }) },
  { id: "view.search", label: "Search Project", key: "Mod+Shift+F", when: hasWs, run: () => { layout.sidebar.value = true; layout.view.value = "search"; focusSearch(selection()?.text); } },
  { id: "view.git", label: "Show Source Control", key: "Mod+Shift+G", when: hasWs, run: () => showView("git") },
  { id: "view.sidebar", label: "Toggle Sidebar", key: "Mod+B", run: toggle(layout.sidebar) },
  { id: "view.terminal", label: "Toggle Terminal", key: "Mod+J", when: hasWs, run: toggle(layout.bottom) },
  { id: "view.preview", label: "Toggle Preview", key: "Mod+Shift+V", when: hasWs, run: async () => {
    if (layout.preview.value) layout.preview.value = false; else await previewFile(activeTab.value?.path);
  } },
  { id: "view.chat", label: "Toggle Assistant", key: "Mod+L", run: toggle(layout.chat) },
  { id: "run.file", label: "Run Current File", key: "Mod+R", when: hasFile, run: async () => {
    const path = activeTab.value!.path;
    if (!await save(path)) return;
    if (/\.html?$/i.test(path)) return previewFile(path);
    await runInTerminal(await call("app:runCommand", path));
  } },
  { id: "terminal.new", label: "New Terminal", when: hasWs, run: async () => { layout.bottom.value = true; await newTerminal(); } },
  { id: "settings.open", label: "Settings", key: "Mod+,", run: () => show({ id: "settings", kind: "settings", path: "Settings" }) },
  { id: "ai.new", label: "New Chat", key: "Mod+Shift+N", when: hasWs, run: newChat },
  { id: "ai.selection", label: "Ask Assistant About Selection", key: "Mod+K", when: hasWs, run: () => askAbout() },
  { id: "ai.explain", label: "Assistant: Explain", when: hasFile, run: () => askAbout("Explain this code: what it does, how it fits into the project, and anything surprising.", "ask") },
  { id: "ai.fix", label: "Assistant: Fix Problems", when: hasFile, run: () => askAbout("Find and fix the bugs in this code. Explain the cause of each one briefly.", "agent") },
  { id: "ai.refactor", label: "Assistant: Refactor", when: hasFile, run: () => askAbout("Refactor this code to be clearer and simpler without changing its behaviour. Update other files if they are affected.", "agent") },
  { id: "ai.improve", label: "Assistant: Suggest Improvements", when: hasFile, run: () => askAbout("Suggest improvements to this code, most valuable first. Do not change anything yet.", "ask") },
  { id: "ai.acceptAll", label: "Assistant: Accept All Changes", when: () => pending.value.length > 0, run: () => resolveChanges("apply", pending.value.map((c) => c.id)) },
  { id: "ai.rejectAll", label: "Assistant: Reject All Changes", when: () => pending.value.length > 0, run: () => resolveChanges("reject", pending.value.map((c) => c.id)) },
];

export function run(id: string): void {
  const command = COMMANDS.find((c) => c.id === id);
  if (command && (!command.when || command.when())) void attempt(() => command.run());
}
