import type { UiAction } from "../shared/types";
import { call, on } from "./api";
import { ownOrigin, previewFile, previewUrl, url } from "./panels/preview-store";
import { showTerminal } from "./panels/terminal-store";
import { run } from "./commands";
import { activeTab, closeAll, closeTab, activeId, openFileOrFail, openImage, pageInFront, tabs } from "./editor/tabs";
import { layout, openView, settings, sidebar, updateSettings, workspace, type SidebarView } from "./state";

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
  const tab = activeTab.value, ai = settings.value?.layout !== "code", stage = !ai || layout.stage.value;
  return [
    `Folder: ${workspace.value?.root ?? "none"}`,
    `Layout: ${ai ? "ai (chat in the middle)" : "code (editor in the middle)"}`,
    `Open tabs: ${tabs.value.map((t) => t.path + (t.kind === "image" ? " (picture)" : t.kind === "change" ? " (proposed change)" : "")).join(", ") || "none"}`,
    `Tab in front: ${!stage ? "none" : pageInFront.value ? "the web preview" : tab?.path ?? "none"}`,
    `Sidebar: ${sidebar.open.value ? label(sidebar.view.value) : "hidden"}`,
    `Terminal: ${layout.bottom.value && stage ? "visible" : "hidden"}`,
    `Web preview: ${layout.preview.value && stage ? `${ai && !pageInFront.value ? "open behind the tabs, " : ""}showing ${ownOrigin.value ? url.value.replace(ownOrigin.value + "/", "") || "the project" : url.value}` : "hidden"}`,
  ].join("\n");
}

/** Does what an AI asked and says what happened. Throws when it did not work. */
export async function perform(action: UiAction): Promise<string> {
  if (action.type === "open-file") {
    await openFileOrFail(action.path, action.line ? { lineNumber: action.line, column: 1 } : undefined);
    return `Opened ${action.path} in a tab. The user can see it now.`;
  }
  if (action.type === "show-image") { await openImage(action.path); return `The user can see ${action.path} now.`; }
  const target = (action.target ?? "").trim(), key = target.toLowerCase();
  switch (action.action) {
    case "look": return describe();
    case "show": case "hide": {
      const on = action.action === "show";
      if (VIEWS[key]) { if (on) openView(VIEWS[key]!); else if (sidebar.view.value === VIEWS[key]) sidebar.open.value = false; }
      else if (key === "sidebar") sidebar.open.value = on;
      else if (key === "terminal") { if (on) showTerminal(); else layout.bottom.value = false; }
      else if (key === "preview") { if (on) await previewFile(activeTab.value?.path); else layout.preview.value = false; }
      else if (key === "settings") { if (on) run("settings.open"); else await closeTab("settings"); }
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

on("ui:action", ({ id, action }) => {
  void perform(action).then((text) => call("ui:result", id, true, text), (error) => call("ui:result", id, false, (error as Error).message));
});
