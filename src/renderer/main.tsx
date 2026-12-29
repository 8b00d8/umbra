import "@fontsource-variable/jetbrains-mono/wght.css";
import "@xterm/xterm/css/xterm.css";
import "./styles.css";
import "../shared/term.css";
import { render } from "preact";
import { effect, useSignal, useSignalEffect } from "@preact/signals";
import { useTheme } from "../shared/theme";
import { useEffect } from "preact/hooks";
import { version } from "../../package.json";
import { CLAUDE_CODE, personaOf, refreshKeys, statusOf } from "./ais";
import { Bot, Clock, ChevronLeft, Files, Folder, FolderOpen, GitBranch, Globe, MessagesSquare, PanelLeft, PanelRight, Plus, Search, Cpu, Settings2, SquareTerminal, X } from "lucide-preact";
import { call, isMac, keys, on } from "./api";
import { openFolder, openHome, run } from "./commands";
import "./ui-actions";
import { Chat } from "./chat/Chat";
import { Together } from "./chat/Together";
import { ClaudeCode } from "./chat/ClaudeCode";
import { findLocalModels } from "./chat/models";
import { activity, busy, changes, chat, chats, items, clearChat, enterAi, enterProject, pending } from "./chat/store";
import { cursor, diffRefresh, EditorArea, Mark } from "./editor/EditorArea";
import { configureTypeScript, monaco, refreshLib, registerInlineAi } from "./editor/monaco";
import { activeTab, docs, hasStage, live, openFile, pageInFront, refreshImages, saveAll, syncFromDisk, tabs, activeId } from "./editor/tabs";
import { Chats } from "./panels/Chats";
import { Explorer, explorerChanged, resetExplorer } from "./panels/Explorer";
import { GitPanel } from "./panels/GitPanel";
import { Preview } from "./panels/Preview";
import { autoReload, isOwn, reloads, resetPreview, url } from "./panels/preview-store";
import { SearchPanel } from "./panels/SearchPanel";
import { results } from "./panels/search-store";
import { TerminalPanel } from "./panels/TerminalPanel";
import { disposeTerminals } from "./panels/terminal-store";
import { loadProjects, projects } from "./projects";
import { aiLayout, gitStatus, layout, openView, refreshGit, settings, settingsOpen, showView, sidebar, updateSettings, workspace, type SidebarView } from "./state";
import { Avatar, TogetherMark } from "./ui/Avatar";
import { loadUpdate, UpdateCard } from "./ui/Update";
import { settingsPage, SettingsView } from "./panels/Settings";
import { Box } from "./ui/Box";
import { Logo } from "../shared/term";
import { MoveCard } from "./panels/ModelsPage";
import { attempt, IconButton, openMenu, Overlays, Resizer, Toasts, toast, toastError } from "./ui/overlays";
import { Palette } from "./ui/Palette";
import { palette } from "./ui/palette-state";

function LayoutSwitch() {
  return <div class="segmented" role="group" aria-label="Layout" title={`Switch layout (${keys("Mod+Shift+L")})`}>{([["ai", "Chat"], ["code", "Editor"]] as const).map(([id, label]) => { const on = aiLayout.value === (id === "ai"); return <button key={id} class={on ? "active" : ""} aria-pressed={on} onClick={() => void updateSettings({ layout: id })}>{label}</button>; })}</div>;
}

/** One tab for each open project. The dot says what the AI there is doing. */
function ProjectTabs() {
  const states = { idle: "", working: "The AI is working", waiting: "The AI needs your answer", done: "The AI is done" };
  const open = (root: string) => void attempt(() => call("projects:open", root)), close = (root: string) => void attempt(() => call("projects:close", root));
  const past = (settings.value?.recents ?? []).filter((x) => !projects.value.some((p) => p.root === x));
  return (
    <div class="projects" role="tablist" aria-label="Projects">
      {projects.value.map((p, i) => <div key={p.root} class={`project ${p.active ? "active" : ""} ${p.state}`} onContextMenu={(e) => openMenu(e, [{ label: "Close Project", run: () => close(p.root) }, { label: "Close Others", run: () => { for (const x of projects.value) if (x.root !== p.root) close(x.root); } }])}>
        <button role="tab" aria-selected={p.active} title={`${p.root}${i < 9 ? ` (${keys(`Mod+${i + 1}`)})` : ""}${states[p.state] && `\n${states[p.state]}`}`} onClick={() => open(p.root)} onAuxClick={(e) => { if (e.button === 1) close(p.root); }}>{i < 9 && <em aria-hidden="true">{i + 1}</em>}<span>{p.name}</span><i class="dot" /></button>
        <button class="shut" aria-label={`Close ${p.name}`} onClick={() => close(p.root)}><X size={11} /></button></div>)}
      <IconButton small label="Open another project" onClick={(e) => openMenu(e, [...past.slice(0, 8).map((x) => ({ label: x.split("/").pop()!, hint: x.split("/").slice(-2, -1)[0], run: () => open(x) })), ...(past.length ? ["-" as const] : []),
        { label: "Umbra folder", run: () => void openHome() }, { label: "Open Folder…", hint: keys("Mod+O"), run: () => void openFolder() }])}><Plus size={14} /></IconButton>
    </div>
  );
}

function TitleBar() {
  const ws = workspace.value;
  if (ws && aiLayout.value) return (
    <header class={`titlebar quiet ${isMac ? "mac" : ""}`}>
      <IconButton label={`Sidebar (${keys("Mod+B")})`} onClick={() => run("view.sidebar")}><PanelLeft size={16} /></IconButton>
      <ProjectTabs />
      <span class="grow title">{layout.screen.value === "chat" ? chat.value?.title : ""}</span>
      {layout.screen.value === "chat" && items.value.length > 0 && <button class="words" title={keys("Mod+Shift+N")} onClick={() => run("ai.new")}>new chat</button>}
      <button class="words" aria-haspopup="menu" onClick={(e) => openMenu(e, [
        { label: "Files", hint: keys("Mod+Shift+E"), run: () => openView("explorer") }, { label: "Terminal", hint: keys("Mod+J"), run: () => run("view.terminal") }, { label: "Web page", hint: keys("Mod+Shift+V"), run: () => run("view.preview") }, { label: "Go to file…", hint: keys("Mod+P"), run: () => run("palette.files") }, "-",
        { label: "Code editor", hint: keys("Mod+Shift+L"), run: () => run("view.layout") }, { label: "Settings", hint: keys("Mod+,"), run: () => run("settings.open") }])}>open</button>
      {hasStage.value && <IconButton label={`Workspace (${keys("Mod+\\")})`} onClick={() => run("view.stage")}><PanelRight size={15} /></IconButton>}
    </header>
  );
  return (
    <header class={`titlebar ${isMac ? "mac" : ""}`}>
      {ws ? <ProjectTabs /> : <div class="side"><Mark size={16} /><b>Umbra</b></div>}
      {ws && <button class="omnibar" onClick={() => run("palette.files")}><Search size={12} /><span>{ws.name}</span><kbd>{keys("Mod+P")}</kbd></button>}
      <div class="side right">{ws && <>
        <IconButton label={`Sidebar (${keys("Mod+B")})`} active={sidebar.open.value} onClick={() => run("view.sidebar")}><PanelLeft size={15} /></IconButton>
        <LayoutSwitch />
        <IconButton label={`Terminal (${keys("Mod+J")})`} active={layout.bottom.value} onClick={() => run("view.terminal")}><SquareTerminal size={15} /></IconButton>
        <IconButton label={`Preview (${keys("Mod+Shift+V")})`} active={layout.preview.value} onClick={() => run("view.preview")}><Globe size={15} /></IconButton>
        <IconButton label={`AI chat (${keys("Mod+L")})`} active={layout.chat.value} onClick={() => run("view.chat")}><Bot size={16} /></IconButton></>}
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

/** AI layout: one sidebar for everything, with the chats as its home. */
function SideNav() {
  const view = sidebar.view.value, count = gitStatus.value?.files.length ?? 0;
  const go = (to: SidebarView) => openView(view === to ? "chats" : to);
  return (
    <nav class="side-nav" aria-label="Views">
      <button class={view === "explorer" ? "active" : ""} title={keys("Mod+Shift+E")} onClick={() => go("explorer")}><Files size={15} />Files</button>
      <button class={view === "search" ? "active" : ""} title={keys("Mod+Shift+F")} onClick={() => go("search")}><Search size={15} />Search</button>
      <button class={view === "git" ? "active" : ""} title={keys("Mod+Shift+G")} onClick={() => go("git")}><GitBranch size={15} />Changes{count > 0 && <small>{count}</small>}</button>
      <button onClick={() => run("tasks.open")}><Clock size={15} />Tasks</button>
      <button onClick={() => run("models.open")}><Cpu size={15} />Models</button>
      <button title={keys("Mod+,")} onClick={() => run("settings.open")}><Settings2 size={15} />Settings</button>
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
      {busy.value && <button class="violet" onClick={() => { layout.chat.value = true; layout.screen.value = "chat"; }}><span class="orb" />{activity.value}</button>}
      {!busy.value && pending.value.length > 0 && <button class="violet" onClick={() => { layout.chat.value = true; layout.screen.value = "chat"; }}>{pending.value.length} {pending.value.length === 1 ? "change" : "changes"} to review</button>}
      <span class="grow" />
      {tab?.kind === "file" && c && <>
        {(errors > 0 || warnings > 0) && <button onClick={() => void live.editor?.getAction("editor.action.marker.next")?.run()}>{errors} {errors === 1 ? "error" : "errors"}{warnings > 0 && `, ${warnings} ${warnings === 1 ? "warning" : "warnings"}`}</button>}
        <button onClick={() => { live.editor?.focus(); void live.editor?.getAction("editor.action.gotoLine")?.run(); }}>Ln {c.line}, Col {c.column}{c.selected > 0 && ` (${c.selected} selected)`}</button>
        <span>{language.value}</span></>}
    </footer>
  );
}

/** First screen: start a chat or open a folder. */
function Welcome() {
  const recents = settings.value?.recents ?? [];
  const meet = (provider: string | null) => void attempt(async () => {
    if (provider) await enterAi(provider);
    layout.screen.value = provider === null ? "claude" : "chat";
    await openHome();
  });
  return (
    <main class="welcome"><div class="welcome-inner">
      <header><Logo size={9} /><h1>umbra</h1><p>Tell an AI what to do. It does it on your Mac.</p><small>version {version}</small></header>
      <Box title="Start a chat"><div class="faces">
        <button onClick={() => void attempt(async () => { layout.screen.value = "together"; await openHome(); })}><TogetherMark size={24} /><b>Together</b><small>All your AIs at once</small></button>
        <button onClick={() => meet(null)}><Avatar of={CLAUDE_CODE} size={24} /><b>Claude Code</b><small>Claude account</small></button>
        {(settings.value?.providers ?? []).map((p) => { const status = statusOf(p); return <button key={p.id} onClick={() => meet(p.id)}><Avatar of={personaOf(p)} size={24} /><b>{personaOf(p).name}</b><small class={status.ready ? "ready" : ""}>{status.text}</small></button>; })}
      </div></Box>
      <Box title="Open a project"><div class="faces">
        <button onClick={() => void openFolder()}><FolderOpen size={16} /><b>Open Folder…</b><small>{keys("Mod+O")}</small></button>
        {recents.slice(0, 6).map((x) => <button key={x} title={x} onClick={() => void openFolder(x)}><Folder size={16} /><b>{x.split("/").pop()}</b><small>{x.split("/").slice(0, -1).join("/")}</small></button>)}
        <button onClick={() => run("settings.open")}><Settings2 size={16} /><b>Settings</b><small>{keys("Mod+,")}</small></button>
      </div></Box></div></main>
  );
}

const VIEWS = { chats: Chats, explorer: Explorer, search: SearchPanel, git: GitPanel };

function Shell() {
  const ws = workspace.value, ai = aiLayout.value;
  // The same elements serve both layouts and only change places, so switching never loses an editor, page or terminal.
  const stage = !ws || !ai || (layout.stage.value && hasStage.value), chatOpen = !!ws && (ai || layout.chat.value);
  const page = pageInFront.value;
  const View = VIEWS[sidebar.view.value];
  useEffect(() => {
    if (settings.value?.news === "own") {
      toast("Umbra now runs commands and scripts by itself. It still asks before anything dangerous or private.", "info", { label: "Change", run: () => { settingsPage.value = "Permissions"; void run("settings.open"); } });
      void updateSettings({ news: "" });
    }
    const look = () => { void refreshKeys(); void findLocalModels(); };
    look(); addEventListener("focus", look);
    return () => removeEventListener("focus", look);
  }, []);
  return (
    <div class="app">
      <TitleBar />
      {settingsOpen.value && <SettingsView />}
      {!ws ? !settingsOpen.value && <Welcome /> : <div class={`body ${ai && ws ? "ai" : "code"}`} hidden={settingsOpen.value}>
        {ws && !ai && <Rail />}
        {ws && sidebar.open.value && <><aside class="panel sidebar" style={{ width: `${layout.sidebarWidth.value}px` }}>{ai && sidebar.view.value !== "chats" && <button class="back" onClick={() => openView("chats")}><ChevronLeft size={14} />Chats</button>}<div class="view"><View /></div>{ai && <SideNav />}</aside><Resizer axis="x" size={layout.sidebarWidth} min={200} max={() => innerWidth * 0.4} /></>}
        <div class="center" hidden={!stage} style={ai && ws ? { width: `${layout.stageWidth.value}px` } : undefined}><div class={`top ${ai && ws ? "stacked" : ""}`} hidden={ai && !!ws && !tabs.value.length && !layout.preview.value}><div class={`editor-slot ${page ? "tabs-only" : ""}`}><EditorArea /></div>{layout.preview.value && ws && <>{!ai && <Resizer axis="x" size={layout.previewWidth} min={260} max={() => innerWidth * 0.6} invert />}<div class="preview-slot" hidden={ai && !page} style={ai ? undefined : { width: `${layout.previewWidth.value}px` }}><Preview /></div></>}</div>
          {ws && layout.bottom.value && <><Resizer axis="y" size={layout.bottomHeight} min={100} max={() => innerHeight * 0.7} invert /><div class="terminal-slot" style={{ height: `${layout.bottomHeight.value}px` }}><TerminalPanel key={ws.root} /></div></>}</div>
        {chatOpen && stage && <div class="split" key={ai ? "stage" : "chat"}><Resizer axis="x" size={ai ? layout.stageWidth : layout.chatWidth} min={300} max={() => innerWidth * (ai ? 0.6 : 0.5)} invert /></div>}
        {chatOpen && <div class="chat-slot" style={ai ? undefined : { width: `${layout.chatWidth.value}px` }}>{layout.screen.value === "claude" ? <ClaudeCode /> : layout.screen.value === "together" ? <Together /> : <Chat />}</div>}
      </div>}
      {ws && !ai && !settingsOpen.value && <StatusBar />}
      {palette.value && <Palette key={palette.value} />}
      <Overlays /><div class="corner"><MoveCard /><UpdateCard /><Toasts /></div>
    </div>
  );
}

// ---- startup and event wiring ----------------------------------------------
const sessionKey = (root: string) => `session:${root}`;
let restoring = false;
async function enterWorkspace(next: typeof workspace.value): Promise<void> {
  clearChat(); disposeTerminals(); resetPreview(); settingsOpen.value = false;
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
effect(() => { if (settings.value) { const s = settings.value; useTheme({ theme: s.theme, day: s.dayTheme, night: s.nightTheme, accent: s.accent }); document.documentElement.style.setProperty("--fs", `${s.textSize}px`); }; });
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
  await loadProjects(); loadUpdate();
  render(<Shell />, document.getElementById("root")!);
  const current = await call("ws:current");
  if (current) await enterWorkspace(current);
})().catch((error) => { document.getElementById("root")!.textContent = `Umbra could not start: ${error.message}`; });
