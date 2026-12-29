import { nameOf, THEMES } from "../shared/palettes";
import type { UiAction } from "../shared/types";
import { call, on } from "./api";
import { messages, ownOrigin, previewFile, previewUrl, url } from "./panels/preview-store";
import { claudeSession, runInTerminal, sessions, stopClaude, showTerminal, terminalText } from "./panels/terminal-store";
import { COMMANDS, run } from "./commands";
import { cursor } from "./editor/EditorArea";
import { closeDialog, confirm } from "./ui/overlays";
import { monaco, pathOf } from "./editor/monaco";
import { projects } from "./projects";
import { activeTab, closeAll, closeTab, dirty, docs, selection, activeId, openFileOrFail, openImage, pageInFront, tabs } from "./editor/tabs";
import { settingsOpen, gitStatus, layout, openView, settings, sidebar, updateSettings, workspace, type SidebarView } from "./state";

const VIEWS: Record<string, SidebarView> = { files: "explorer", explorer: "explorer", search: "search", git: "git", chats: "chats" };
const label = (view: SidebarView) => view === "explorer" ? "files" : view;
/** The tab an AI means: its path, its file name, or a part of the name that fits only one tab. */
function findTab(target: string) {
  const want = target.toLowerCase(), all = tabs.value.map((t) => ({ t, p: t.path.toLowerCase() }));
  const exact = all.find(({ p }) => p === want) ?? all.find(({ p }) => p.endsWith(`/${want}`));
  const part = all.filter(({ p }) => want && p.split("/").pop()!.includes(want));
  return (exact ?? (part.length === 1 ? part[0] : undefined))?.t;
}

function describe(): string {
  const selected = selection(), git = gitStatus.value, tab = activeTab.value;
  const problems = monaco.editor.getModelMarkers({}).filter((m) => m.severity >= monaco.MarkerSeverity.Warning && docs.has(pathOf(m.resource))).map((m) => `${pathOf(m.resource)}:${m.startLineNumber}: ${m.message}`);
  const ai = settings.value?.layout !== "code", stage = !ai || layout.stage.value;
  return [
    `Folder: ${workspace.value?.root ?? "none"}`,
    `Layout: ${ai ? "ai (chat in the middle)" : "code (editor in the middle)"}`,
    `Open tabs: ${tabs.value.map((t) => t.path + (t.kind === "image" ? " (picture)" : t.kind === "change" ? " (proposed change)" : "")).join(", ") || "none"}`,
    `Tab in front: ${!stage ? "none" : pageInFront.value ? "the web preview" : tab?.path ?? "none"}`,
    `Sidebar: ${sidebar.open.value ? label(sidebar.view.value) : "hidden"}`,
    ...(selected ? [`Selected in ${selected.path}, lines ${selected.startLine}-${selected.endLine}:\n${selected.text.slice(0, 1500)}`] : tab?.kind === "file" && cursor.value ? [`Cursor: line ${cursor.value.line}`] : []),
    ...(dirty.value.size ? [`Unsaved: ${[...dirty.value].join(", ")}`] : []),
    ...(problems.length ? [`Problems in open files:\n${problems.slice(0, 15).join("\n")}`] : []),
    ...(git?.isRepo ? [`Git: branch ${git.branch ?? "(detached)"}, ${git.files.length} changed ${git.files.length === 1 ? "file" : "files"}`] : []),
    ...(projects.value.length > 1 ? [`Open projects: ${projects.value.map((p) => p.name + (p.active ? " (this one)" : "")).join(", ")}`] : []),
    ...(settingsOpen.value ? ["Settings fill the window"] : []),
    `Terminal: ${layout.bottom.value && stage ? "visible" : "hidden"}`,
    `Web preview: ${layout.preview.value && stage ? `${ai && !pageInFront.value ? "open behind the tabs, " : ""}showing ${ownOrigin.value ? url.value.replace(ownOrigin.value + "/", "") || "the project" : url.value}` : "hidden"}`,
    ...(terminalText(12) ? [`End of the terminal:\n${terminalText(12)}`] : []),
  ].join("\n");
}
/** App commands an AI may run. Those that answer for the user, such as accepting edits, are not among them. */
const ALLOWED = ["terminal.new", "file.save", "file.saveAll", "palette.files", "editor.find", "editor.format", "view.search", "view.git", "view.explorer", "view.sidebar", "view.stage", "view.terminal", "view.preview", "view.chats"];

/** Does what an AI asked and says what happened. Throws when it did not work. */
export async function perform(action: UiAction, id = ""): Promise<string> {
  if (action.type === "open-file") {
    await openFileOrFail(action.path, action.line ? { lineNumber: action.line, column: 1 } : undefined);
    return `Opened ${action.path} in a tab. The user can see it now.`;
  }
  if (action.type === "show-image") { await openImage(action.path); return `The user can see ${action.path} now.`; }
  if (action.type === "confirm") { if (!await confirm("Run this command?", action.command, "Run", false, id)) throw new Error("The user declined"); return "yes"; }
  const target = (action.target ?? "").trim(), key = target.toLowerCase();
  if (["show", "open_preview", "switch_tab", "layout", "switch_project"].includes(action.action)) settingsOpen.value = false;
  switch (action.action) {
    case "look": return describe();
    case "stop_claude": { const on = !!claudeSession.value && !claudeSession.value.exited; if (on) stopClaude(); return on ? "Claude Code has stopped." : ""; }
    case "read_terminal": return terminalText(150) || (sessions.value.length ? "The terminal is empty." : "No terminal is open.");
    case "run_in_terminal": {
      await runInTerminal(target, true, { quiet: !!action.quiet });
      const before = Date.now();
      let last = "", same = 0;
      while (Date.now() - before < 8000 && same < 3) { await new Promise((r) => setTimeout(r, 300)); const now = terminalText(40); same = now === last ? same + 1 : 0; last = now; }
      return `${action.quiet ? "Run in the hidden terminal" : "Typed into the terminal and run"}. It shows now:\n${last || "(nothing)"}${same < 3 ? "\n[It is still running.]" : ""}`;
    }
    case "read_preview": {
      if (!layout.preview.value) return "The web preview is closed.";
      return `Showing ${url.value || "nothing"}\n${messages.value.slice(-30).map((m) => `${m.level}: ${m.text}`).join("\n") || "No messages or errors from the page."}`;
    }
    case "switch_project": {
      const known = [...projects.value.map((p) => p.root), ...(settings.value?.recents ?? [])], name = (r: string) => r.split("/").pop()!.toLowerCase();
      const hits = [...new Set(known.filter((r) => r === target || name(r) === key))], near = hits.length ? hits : [...new Set(known.filter((r) => name(r).includes(key)))];
      if (!near.length && action.folder) near.push(action.folder);
      if (near.length !== 1) throw new Error(`${near.length ? "Several projects match" : "No known project matches"} "${target}". Known: ${[...new Set(known)].map((r) => r.split("/").pop()).join(", ") || "none"}. The user can open any folder with Open Folder.`);
      await call("projects:open", near[0]!);
      return `The user sees ${near[0]!.split("/").pop()} now. You stay in ${workspace.value?.name}: your tools still work on this project. ${near[0]!.split("/").pop()} has its own chat.`;
    }
    case "command": {
      const allowed = COMMANDS.filter((c) => ALLOWED.includes(c.id)), plain = (s: string) => s.toLowerCase().replace(/[^a-z]/g, "");
      const cmd = allowed.find((c) => c.id === key || plain(c.label) === plain(target));
      if (!cmd) throw new Error(`There is no such command for you. Commands: ${allowed.map((c) => c.label.replace("…", "")).join(", ")}`);
      if (cmd.when && !cmd.when()) throw new Error(`${cmd.label} cannot be used right now`);
      await cmd.run();
      return `Ran "${cmd.label}".`;
    }
    case "set": {
      const theme = /^\s*theme\s*(?:=|:|to|\s)\s*([\p{L}\w -]+?)\s*$/iu.exec(target)?.[1]?.toLowerCase();
      if (theme) { const to = THEMES.find((t) => t === theme) ?? THEMES.find((t) => nameOf(t).toLowerCase() === theme) ?? THEMES.find((t) => nameOf(t).toLowerCase().includes(theme)); if (!to) throw new Error(`The themes are ${THEMES.join(", ")}`); await updateSettings({ theme: to }); return `The theme is ${to} now.`; }
      const [, name = "", value = ""] = /^\s*(\w+)\s*(?:=|:|to|\s)\s*(\w+)\s*$/.exec(target) ?? [], option = (["fontSize", "tabSize", "wordWrap", "minimap"] as const).find((o) => o.toLowerCase() === name.toLowerCase());
      if (!option) throw new Error("Only theme, fontSize, tabSize, wordWrap and minimap can be set, such as fontSize=16 or theme=light. The user changes everything else in Settings.");
      const number = option === "fontSize" || option === "tabSize";
      if (number ? !/^\d+$/.test(value) : !/^(true|false|on|off)$/i.test(value)) throw new Error(`${option} needs ${number ? "a number" : "true or false"}`);
      if (!await updateSettings({ [option]: number ? Number(value) : /^(true|on)$/i.test(value) })) throw new Error("The setting could not be changed");
      return `${option} is ${settings.value![option]} now.`;
    }
    case "show": case "hide": {
      const on = action.action === "show";
      if (VIEWS[key]) { if (on) openView(VIEWS[key]!); else if (sidebar.view.value === VIEWS[key]) sidebar.open.value = false; }
      else if (key === "sidebar") sidebar.open.value = on;
      else if (key === "terminal") { if (on) showTerminal(); else layout.bottom.value = false; }
      else if (key === "preview") { if (on) await previewFile(activeTab.value?.path); else layout.preview.value = false; }
      else if (key === "settings") { if (on) run("settings.open"); else settingsOpen.value = false; }
      else throw new Error(`There is no panel named "${target}". Panels: files, search, git, chats, terminal, preview, settings.`);
      return `${key} is ${on ? "visible" : "hidden"} now.${on && key === "terminal" ? " You cannot see what is written in it, so do not describe it." : ""}`;
    }
    case "open_preview":
      if (/^https?:/.test(target)) previewUrl(target); else await previewFile(target);
      return `The preview shows ${target} now. This does not tell you whether the page works; the user sees it.`;
    case "switch_tab": case "close_tab": {
      const tab = findTab(target);
      if (!tab) throw new Error(`No tab is open for "${target}". Open tabs: ${tabs.value.map((t) => t.path).join(", ") || "none"}`);
      if (action.action === "switch_tab") { activeId.value = tab.id; layout.stage.value = true; layout.front.value = "tabs"; return `${tab.path} is in front now.`; }
      if (!await closeTab(tab.id)) throw new Error(`The user chose to keep ${tab.path} open because it has unsaved changes.`);
      return `Closed ${tab.path}.`;
    }
    case "close_all_tabs": {
      const count = tabs.value.length;
      if (!await closeAll()) throw new Error("The user chose to keep the tabs open because of unsaved changes.");
      return count ? `Closed ${count} ${count === 1 ? "tab" : "tabs"}.` : "No tabs were open.";
    }
    case "layout":
      if (key !== "ai" && key !== "code") throw new Error('The layout must be "ai" or "code"');
      if (!await updateSettings({ layout: key })) throw new Error("The layout could not be changed");
      return `The ${key} layout is active now.`;
  }
  throw new Error(`Unknown action "${action.action}"`);
}

on("ui:answered", ({ id }) => closeDialog(id));
on("ui:action", ({ id, action }) => {
  void perform(action, id).then((text) => call("ui:result", id, true, text), (error) => call("ui:result", id, false, (error as Error).message));
});
