import "@fontsource-variable/jetbrains-mono/wght.css";
import "@xterm/xterm/css/xterm.css";
import "./styles.css";
import { render } from "preact";
import { useSignal, useSignalEffect } from "@preact/signals";
import { useEffect } from "preact/hooks";
import { CLAUDE_CODE, personaOf, refreshKeys, statusOf } from "./ais";
import { Bot, Columns2, Files, Folder, FolderOpen, GitBranch, Globe, MessagesSquare, PanelLeft, Search, Settings2, SquareTerminal } from "lucide-preact";
import { call, isMac, keys, on } from "./api";
import { openFolder, openHome, run } from "./commands";
import "./ui-actions";
import { Chat } from "./chat/Chat";
import { ClaudeCode } from "./chat/ClaudeCode";
import { findLocalModels } from "./chat/models";
import { activity, busy, changes, chats, clearChat, enterAi, enterProject, pending } from "./chat/store";
import { cursor, diffRefresh, EditorArea, Mark } from "./editor/EditorArea";
import { configureTypeScript, monaco, refreshLib, registerInlineAi } from "./editor/monaco";
import { activeTab, docs, hasStage, live, openFile, refreshImages, saveAll, syncFromDisk, tabs, activeId } from "./editor/tabs";
import { Chats } from "./panels/Chats";
import { Explorer, explorerChanged, resetExplorer } from "./panels/Explorer";
import { GitPanel } from "./panels/GitPanel";
import { Preview } from "./panels/Preview";
import { autoReload, isOwn, reloads, resetPreview, url } from "./panels/preview-store";
import { SearchPanel } from "./panels/SearchPanel";
import { results } from "./panels/search-store";
import { TerminalPanel } from "./panels/TerminalPanel";
import { disposeTerminals } from "./panels/terminal-store";
import { aiLayout, gitStatus, layout, refreshGit, settings, showView, sidebar, updateSettings, workspace } from "./state";
import { Avatar } from "./ui/Avatar";
import { attempt, IconButton, Overlays, Resizer, toast, toastError } from "./ui/overlays";
import { Palette } from "./ui/Palette";
import { palette } from "./ui/palette-state";

function TitleBar() {
  const ws = workspace.value, staged = !aiLayout.value || layout.stage.value;
  return (
    <header class={`titlebar ${isMac ? "mac" : ""}`}>
      <div class="side"><Mark size={16} /><b>Umbra</b></div>
      {ws && <button class="omnibar" onClick={() => run("palette.files")}><Search size={12} /><span>{ws.name}</span><kbd>{keys("Mod+P")}</kbd></button>}
      <div class="side right">{ws && <>
        <IconButton label={`Sidebar (${keys("Mod+B")})`} active={sidebar.open.value} onClick={() => run("view.sidebar")}><PanelLeft size={15} /></IconButton>
        <div class="segmented" role="group" aria-label="Layout">{(["ai", "code"] as const).map((l) => <button key={l} class={aiLayout.value === (l === "ai") ? "active" : ""} aria-pressed={aiLayout.value === (l === "ai")} title={l === "ai" ? "Chat in the middle" : "Editor in the middle"} onClick={() => void updateSettings({ layout: l })}>{l === "ai" ? "AI" : "Code"}</button>)}</div>
        <IconButton label={`Terminal (${keys("Mod+J")})`} active={layout.bottom.value && staged} onClick={() => run("view.terminal")}><SquareTerminal size={15} /></IconButton>
        <IconButton label={`Preview (${keys("Mod+Shift+V")})`} active={layout.preview.value && staged} onClick={() => run("view.preview")}><Globe size={15} /></IconButton>
        {aiLayout.value ? <IconButton label={`Workspace (${keys("Mod+\\")})`} active={layout.stage.value && hasStage.value} disabled={!hasStage.value} onClick={() => run("view.stage")}><Columns2 size={15} /></IconButton>
          : <IconButton label={`AI chat (${keys("Mod+L")})`} active={layout.chat.value} onClick={() => run("view.chat")}><Bot size={16} /></IconButton>}</>}
      </div>
    </header>
  );
}

function Rail() {
  const view = sidebar.open.value ? sidebar.view.value : null, count = gitStatus.value?.files.length ?? 0;
  return (
    <nav class="rail" aria-label="Views">
      <IconButton label="AIs and chats" active={view === "chats"} onClick={() => showView("chats")}><MessagesSquare size={18} /></IconButton>
      <IconButton label={`Explorer (${keys("Mod+Shift+E")})`} active={view === "explorer"} onClick={() => showView("explorer")}><Files size={18} /></IconButton>
      <IconButton label={`Search (${keys("Mod+Shift+F")})`} active={view === "search"} onClick={() => showView("search")}><Search size={18} /></IconButton>
      <IconButton label={`Source control (${keys("Mod+Shift+G")})`} active={view === "git"} onClick={() => showView("git")}><GitBranch size={18} />{count > 0 && <i class="count">{count > 99 ? "99+" : count}</i>}</IconButton>
      <span class="grow" />
      <IconButton label={`Settings (${keys("Mod+,")})`} onClick={() => run("settings.open")}><Settings2 size={18} /></IconButton>
    </nav>
  );
}

function StatusBar() {
  const s = gitStatus.value, tab = activeTab.value, c = cursor.value;
  const problems = useSignal({ errors: 0, warnings: 0 }), language = useSignal("");
  useSignalEffect(() => {
    void activeTab.value;
    const count = () => {
      const model = live.editor?.getModel();
      const markers = model ? monaco.editor.getModelMarkers({ resource: model.uri }) : [];
      problems.value = { errors: markers.filter((m) => m.severity === monaco.MarkerSeverity.Error).length, warnings: markers.filter((m) => m.severity === monaco.MarkerSeverity.Warning).length };
      language.value = model ? monaco.languages.getLanguages().find((l) => l.id === model.getLanguageId())?.aliases?.[0] ?? model.getLanguageId() : "";
    };
    queueMicrotask(count);
    const listener = monaco.editor.onDidChangeMarkers(count);
    return () => listener.dispose();
  });
  const { errors, warnings } = problems.value;
  return (
    <footer class="statusbar">
      {s?.isRepo && <button onClick={() => { palette.value = "branches"; }}><GitBranch size={12} />{s.branch ?? "detached"}{s.ahead > 0 && ` ↑${s.ahead}`}{s.behind > 0 && ` ↓${s.behind}`}</button>}
      {busy.value && <button class="violet" onClick={() => { layout.chat.value = true; layout.claudeCode.value = false; }}><span class="orb" />{activity.value}</button>}
      {!busy.value && pending.value.length > 0 && <button class="violet" onClick={() => { layout.chat.value = true; layout.claudeCode.value = false; }}>{pending.value.length} {pending.value.length === 1 ? "change" : "changes"} to review</button>}
      <span class="grow" />
      {tab?.kind === "file" && c && <>
        {(errors > 0 || warnings > 0) && <button onClick={() => void live.editor?.getAction("editor.action.marker.next")?.run()}>{errors} {errors === 1 ? "error" : "errors"}{warnings > 0 && `, ${warnings} ${warnings === 1 ? "warning" : "warnings"}`}</button>}
        <button onClick={() => { live.editor?.focus(); void live.editor?.getAction("editor.action.gotoLine")?.run(); }}>Ln {c.line}, Col {c.column}{c.selected > 0 && ` (${c.selected} selected)`}</button>
        <span>{language.value}</span></>}
    </footer>
  );
}

/** First screen: pick who to talk to, or a folder to work in. */
function Welcome() {
  const recents = settings.value?.recents ?? [];
  const meet = (provider: string | null) => void attempt(async () => {
    if (provider) await enterAi(provider);
    layout.claudeCode.value = provider === null;
    await openHome();
  });
  return (
    <main class="welcome"><div class="welcome-inner"><Mark size={64} /><h1>Who do you want to work with?</h1>
      <div class="faces">
        <button onClick={() => meet(null)}><Avatar of={CLAUDE_CODE} size={44} /><b>Claude Code</b><small>Your Claude account</small></button>
        {(settings.value?.providers ?? []).map((p) => { const persona = personaOf(p); return <button key={p.id} onClick={() => meet(p.id)}><Avatar of={persona} size={44} /><b>{persona.name}</b><small>{statusOf(p).text}</small></button>; })}
      </div>
      <button class="btn large" onClick={() => void openFolder()}><FolderOpen size={16} />Open Folder<kbd>{keys("Mod+O")}</kbd></button>
      {recents.length > 0 && <div class="recents"><h2>Recent</h2>{recents.slice(0, 5).map((r) => <button key={r} title={r} onClick={() => void openFolder(r)}><Folder size={14} /><span>{r.split("/").pop()}</span><small>{r.split("/").slice(0, -1).join("/")}</small></button>)}</div>}
      <button class="link" onClick={() => run("settings.open")}>Settings</button></div></main>
  );
}

const VIEWS = { chats: Chats, explorer: Explorer, search: SearchPanel, git: GitPanel };

function Shell() {
  const ws = workspace.value, ai = aiLayout.value;
  const showSettings = !ws && tabs.value.length > 0;
  // The same elements serve both layouts and only change places, so switching never loses an editor, page or terminal.
  const stage = !ws || !ai || (layout.stage.value && hasStage.value), chatOpen = !!ws && (ai || layout.chat.value);
  const lonePreview = ai && !!ws && layout.preview.value && !tabs.value.length;
  const View = VIEWS[sidebar.view.value];
  useEffect(() => {
    const look = () => { void refreshKeys(); void findLocalModels(); };
    look(); addEventListener("focus", look);
    return () => removeEventListener("focus", look);
  }, []);
  return (
    <div class="app">
      <TitleBar />
      {!ws && !showSettings ? <Welcome /> : <div class={`body ${ai && ws ? "ai" : "code"}`}>
        {ws && <Rail />}
        {ws && sidebar.open.value && <><aside class="panel sidebar" style={{ width: `${layout.sidebarWidth.value}px` }}><View /></aside><Resizer axis="x" size={layout.sidebarWidth} min={180} max={() => innerWidth * 0.4} /></>}
        <div class="center" hidden={!stage} style={ai && ws ? { width: `${layout.stageWidth.value}px` } : undefined}><div class={`top ${ai && ws ? "stacked" : ""}`} hidden={ai && !!ws && !tabs.value.length && !layout.preview.value}><div class="editor-slot" hidden={lonePreview}><EditorArea /></div>{layout.preview.value && ws && <>{!ai && <Resizer axis="x" size={layout.previewWidth} min={260} max={() => innerWidth * 0.6} invert />}<div class="preview-slot" style={ai ? undefined : { width: `${layout.previewWidth.value}px` }}><Preview /></div></>}</div>
          {ws && layout.bottom.value && <><Resizer axis="y" size={layout.bottomHeight} min={100} max={() => innerHeight * 0.7} invert /><div class="terminal-slot" style={{ height: `${layout.bottomHeight.value}px` }}><TerminalPanel key={ws.root} /></div></>}</div>
        {chatOpen && stage && <div class="split" key={ai ? "stage" : "chat"}><Resizer axis="x" size={ai ? layout.stageWidth : layout.chatWidth} min={300} max={() => innerWidth * (ai ? 0.6 : 0.5)} invert /></div>}
        {chatOpen && <div class="chat-slot" style={ai ? undefined : { width: `${layout.chatWidth.value}px` }}>{layout.claudeCode.value ? <ClaudeCode /> : <Chat />}</div>}
      </div>}
      {ws && <StatusBar />}
      {palette.value && <Palette key={palette.value} />}
      <Overlays />
    </div>
  );
}

// ---- startup and event wiring ----------------------------------------------
const sessionKey = (root: string) => `session:${root}`;
let restoring = false;
async function enterWorkspace(next: typeof workspace.value): Promise<void> {
  clearChat(); disposeTerminals(); resetPreview();
  results.value = null; gitStatus.value = null; changes.value = []; chats.value = [];
  workspace.value = next;
  resetExplorer();
  if (!next) return;
  refreshGit(0);
  await enterProject().catch(toastError);
  if (workspace.value !== next) return;
  const stage = layout.stage.value; // reopening tabs must not bring a hidden workspace back
  restoring = true;
  try {
    const saved = JSON.parse(localStorage.getItem(sessionKey(next.root)) ?? "null") as { files: string[]; active: string | null } | null;
    if (saved) {
      const existing = new Set(await call("fs:files"));
      for (const f of saved.files) if (existing.has(f) && workspace.value === next) await openFile(f);
      if (saved.active && tabs.value.some((t) => t.id === saved.active)) activeId.value = saved.active;
    }
  } catch { /* a damaged session only means no tabs are reopened */ } finally { restoring = false; layout.stage.value = stage; }
  if (workspace.value === next) await call("fs:files").then(configureTypeScript).catch(toastError);
}
function rememberTabs() {
  const list = tabs.value.filter((t) => t.kind === "file").map((t) => t.path), active = activeId.value;
  if (workspace.value && !restoring) localStorage.setItem(sessionKey(workspace.value.root), JSON.stringify({ files: list.slice(0, 20), active }));
}
tabs.subscribe(rememberTabs); activeId.subscribe(rememberTabs);

on("ws:changed", (ws) => void enterWorkspace(ws));
on("menu", run);
on("settings:changed", (s) => { settings.value = s; });
on("app:error", (message) => toast(message, "error"));
on("git:changed", () => { diffRefresh.value++; refreshGit(); });
on("app:saveAllAndClose", async () => { if (await saveAll()) await call("app:closeReady"); });
on("fs:changed", ({ paths, bulk }) => {
  explorerChanged(paths, bulk);
  for (const path of docs.keys()) if (bulk || paths.includes(path)) void syncFromDisk(path);
  if (!bulk) for (const p of paths) void refreshLib(p);
  // The built-in server reloads its own pages; other addresses are reloaded here.
  if (layout.preview.value && autoReload.value && url.value && !isOwn()) reloads.value++;
  void refreshImages(bulk ? null : paths);
  diffRefresh.value++;
  refreshGit();
});
// A file dropped outside the explorer must not replace the app with that file.
addEventListener("dragover", (e) => e.preventDefault());
addEventListener("drop", (e) => e.preventDefault());

registerInlineAi(toastError);
(async () => {
  settings.value = await call("settings:get");
  render(<Shell />, document.getElementById("root")!);
  const current = await call("ws:current");
  if (current) await enterWorkspace(current);
})().catch((error) => { document.getElementById("root")!.textContent = `Umbra could not start: ${error.message}`; });
