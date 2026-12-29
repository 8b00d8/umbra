import { settingsPage } from "./panels/Settings";
import { call, isMac } from "./api";
import { aiLayout, layout, openView, settings, settingsOpen, showView, sidebar, updateSettings, workspace } from "./state";
import { attempt, confirm, prompt, toast } from "./ui/overlays";
import { activeTab, closeAll, closeTab, hasStage, live, openFile, save, saveActive, saveAll, selection, activeId } from "./editor/tabs";
import { focusRequest, pending, resolveChanges, newChat, askAbout } from "./chat/store";
import { newGroup } from "./chat/group";
import { speaking, stopReading } from "./chat/speech";
import { palette } from "./ui/palette-state";
import { runInTerminal, newTerminal, showTerminal } from "./panels/terminal-store";
import { previewFile } from "./panels/preview-store";
import { focusSearch } from "./panels/search-store";

export interface Command { id: string; label: string; key?: string; run(): unknown; when?(): boolean }
const hasWs = () => workspace.value !== null;
const hasFile = () => activeTab.value?.kind === "file";
const editorAction = (id: string) => { live.editor?.focus(); return live.editor?.getAction(id)?.run(); };

/** Asks about anything that leaving the project would lose. */
async function leaveProject(): Promise<boolean> {
  const n = pending.value.length;
  if (n && !await confirm(`Discard ${n} unreviewed ${n === 1 ? "change" : "changes"}?`, "The AI's edits that you have not accepted are lost when you leave this folder.", "Discard", true)) return false;
  return closeAll();
}
export async function openFolder(path?: string): Promise<void> {
  await attempt(() => path ? call("ws:open", path) : call("ws:pick"));
}

/** Umbra's own folder in the user's home, for chatting without choosing a project first. */
export async function openHome(): Promise<void> {
  await attempt(() => call("ws:home"));
}

export const COMMANDS: Command[] = [
  { id: "folder.home", label: "Open the Umbra Folder", run: openHome },
  { id: "view.stage", label: "Show or Hide the Workspace", key: "Mod+\\", when: () => hasWs() && aiLayout.value, run: () => {
    if (hasStage.value) layout.stage.value = !layout.stage.value; else palette.value = "files";
  } },
  { id: "folder.open", label: "Open Folder…", key: "Mod+O", run: () => openFolder() },
  { id: "folder.close", label: "Close Folder", when: hasWs, run: async () => { if (await leaveProject()) await call("ws:close"); } },
  { id: "project.open", label: "Open Another Project…", run: () => openFolder() },
  { id: "project.close", label: "Close Project", when: hasWs, run: () => run("folder.close") },
  { id: "palette.projects", label: "Switch Project…", key: "Mod+Shift+J", run: () => { palette.value = "projects"; } },
  { id: "file.new", label: "New File…", key: "Mod+N", when: hasWs, run: async () => {
    const path = await prompt("New file", { placeholder: "src/example.ts", label: "Create", detail: "Folders in the path are created automatically." });
    if (path) { await call("fs:create", path, "file"); await openFile(path); }
  } },
  { id: "file.save", label: "Save", key: "Mod+S", when: hasFile, run: saveActive },
  { id: "file.saveAll", label: "Save All", key: "Mod+Alt+S", when: hasWs, run: saveAll },
  { id: "tab.close", label: "Close Tab", key: "Mod+W", when: () => settingsOpen.value || activeId.value !== null, run: () => { if (settingsOpen.value) settingsOpen.value = false; else return closeTab(activeId.value!); } },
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
  { id: "view.explorer", label: "Show Explorer", key: "Mod+Shift+E", when: hasWs, run: () => openView("explorer") },
  { id: "view.search", label: "Search Project", key: "Mod+Shift+F", when: hasWs, run: () => { openView("search"); focusSearch(selection()?.text); } },
  { id: "view.git", label: "Show Source Control", key: "Mod+Shift+G", when: hasWs, run: () => showView("git") },
  { id: "view.sidebar", label: "Toggle Sidebar", key: "Mod+B", run: () => { sidebar.open.value = !sidebar.open.value; } },
  { id: "view.terminal", label: "Toggle Terminal", key: "Mod+J", when: hasWs, run: () => { if (layout.bottom.value && (!aiLayout.value || layout.stage.value)) layout.bottom.value = false; else showTerminal(); } },
  { id: "view.preview", label: "Toggle Preview", key: "Mod+Shift+V", when: hasWs, run: async () => {
    if (layout.preview.value && (!aiLayout.value || layout.stage.value)) layout.preview.value = false; else await previewFile(activeTab.value?.path);
  } },
  { id: "view.chat", label: "Go to the AI", key: "Mod+L", when: hasWs, run: () => {
    if (!aiLayout.value && layout.chat.value) { layout.chat.value = false; return; }
    layout.chat.value = true; layout.screen.value = "chat"; focusRequest.value++;
  } },
  { id: "view.layout", label: "Switch Between AI and Code Layout", key: "Mod+Shift+L", run: () => updateSettings({ layout: aiLayout.value ? "code" : "ai" }) },
  { id: "view.chats", label: "Show AIs and Chats", when: hasWs, run: () => openView("chats") },
  { id: "together", label: "Ask All AIs Together", key: "Mod+Shift+A", when: hasWs, run: () => { layout.screen.value = "together"; layout.chat.value = true; } },
  { id: "claude.code", label: "Open Claude Code", when: hasWs, run: () => { layout.screen.value = "claude"; layout.chat.value = true; } },
  { id: "run.file", label: "Run Current File", key: "Mod+R", when: hasFile, run: async () => {
    const path = activeTab.value!.path;
    if (!await save(path)) return;
    if (/\.html?$/i.test(path)) return previewFile(path);
    await runInTerminal(await call("app:runCommand", path));
  } },
  { id: "terminal.new", label: "New Terminal", when: hasWs, run: async () => { showTerminal(); await newTerminal(); } },
  { id: "phone.open", label: "Use on iPhone…", run: async () => { settingsPage.value = "iPhone"; await run("settings.open"); } },
  { id: "tasks.open", label: "Tasks…", run: async () => { settingsPage.value = "Tasks"; await run("settings.open"); } },
  { id: "providers.open", label: "AI Providers…", run: async () => { settingsPage.value = "AI providers"; await run("settings.open"); } },
  { id: "themes.open", label: "Themes…", run: async () => { settingsPage.value = "Appearance"; await run("settings.open"); } },
  { id: "models.open", label: "Local Models…", run: async () => { settingsPage.value = "Models"; await run("settings.open"); } },
  { id: "settings.open", label: "Settings", key: "Mod+,", run: () => { settingsOpen.value = true; } },
  { id: "ai.new", label: "New Chat", key: "Mod+Shift+N", when: hasWs, run: () => layout.screen.value === "together" ? newGroup() : newChat() },
  { id: "ai.focus", label: "Write to the AI", when: hasWs, run: () => { layout.chat.value = true; focusRequest.value++; } },
  { id: "palette.chats", label: "Search Chats…", key: "Mod+Shift+O", when: hasWs, run: () => { palette.value = "chats"; } },
  { id: "ai.stopReading", label: "Stop Reading Aloud", when: () => speaking.value !== null, run: stopReading },
  { id: "ai.selection", label: "Ask the AI About Selection", key: "Mod+K", when: hasWs, run: () => askAbout() },
  { id: "ai.explain", label: "AI: Explain", when: hasFile, run: () => askAbout("Explain this code: what it does, how it fits into the project, and anything surprising.", "ask") },
  { id: "ai.fix", label: "AI: Fix Problems", when: hasFile, run: () => askAbout("Find and fix the bugs in this code. Explain the cause of each one briefly.", "agent") },
  { id: "ai.refactor", label: "AI: Refactor", when: hasFile, run: () => askAbout("Refactor this code to be clearer and simpler without changing its behaviour. Update other files if they are affected.", "agent") },
  { id: "ai.improve", label: "AI: Suggest Improvements", when: hasFile, run: () => askAbout("Suggest improvements to this code, most valuable first. Do not change anything yet.", "ask") },
  { id: "ai.acceptAll", label: "AI: Accept All Changes", when: () => pending.value.length > 0, run: () => resolveChanges("apply", pending.value.map((c) => c.id)) },
  { id: "ai.rejectAll", label: "AI: Reject All Changes", when: () => pending.value.length > 0, run: () => resolveChanges("reject", pending.value.map((c) => c.id)) },
];

/** These work with Settings open. Everything else shows something that is behind them. */
const BESIDE = /^(settings|phone|tasks|providers|themes|models|editor\.zoom|palette|tab\.close|ai\.stop)/;
export function run(id: string): void {
  const command = COMMANDS.find((c) => c.id === id);
  if (!BESIDE.test(id)) settingsOpen.value = false;
  if (command && (!command.when || command.when())) void attempt(() => command.run());
}
