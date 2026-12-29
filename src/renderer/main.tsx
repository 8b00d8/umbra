import "@fontsource-variable/jetbrains-mono/wght.css";
import "@xterm/xterm/css/xterm.css";
import "./styles.css";
import "../shared/term.css";
import "./frame.css";
import { render } from "preact";
import { effect, signal, useSignal, useSignalEffect } from "@preact/signals";
import { useTheme } from "../shared/theme";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { version } from "../../package.json";
import { personaOf, refreshKeys, statusOf } from "./ais";
import { ChevronLeft, Plus, X } from "lucide-preact";
import { call, isMac, keys, on } from "./api";
import { openFolder, openHome, run } from "./commands";
import "./ui-actions";
import { Chat } from "./chat/Chat";
import { Together } from "./chat/Together";
import { ClaudeCode } from "./chat/ClaudeCode";
import { findLocalModels } from "./chat/models";
import { activity, busy, changes, chat, chats, clearChat, enterAi, enterProject, pending } from "./chat/store";
import { cursor, diffRefresh, EditorArea } from "./editor/EditorArea";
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
import { aiLayout, gitStatus, layout, openView, refreshGit, settings, settingsOpen, sidebar, updateSettings, workspace, type SidebarView } from "./state";
import { loadUpdate, UpdateCard } from "./ui/Update";
import { settingsPage, SettingsView } from "./panels/Settings";
import { Logo } from "../shared/term";
import { MoveCard } from "./panels/ModelsPage";
import { attempt, IconButton, openMenu, Overlays, Resizer, Toasts, toast, toastError } from "./ui/overlays";
import { Palette } from "./ui/Palette";
import { palette } from "./ui/palette-state";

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

/** Full screen has no window buttons, so nothing keeps room for them. */
const full = signal(false); on("window:full", (now) => { full.value = now; });

/** The first line of the window: the projects, and what changes the whole view. Everything else is in the menu at the side. */
function TitleBar() {
  const ws = workspace.value, ai = aiLayout.value, name = `titlebar ${isMac && !full.value ? "mac" : ""} ${full.value ? "full" : ""}`;
  const word = (text: string, title: string, go: () => void) => <button key={text} class="words" title={title} onClick={go}>{text}</button>;
  if (!ws) return <header class={name}><b class="brand">umbra</b><span class="grow" />{!settingsOpen.value && word("Settings", keys("Mod+,"), () => run("settings.open"))}</header>;
  return (
    <header class={name}>
      {word(sidebar.open.value ? "Hide menu" : "Show menu", keys("Mod+B"), () => run("view.sidebar"))}
      <ProjectTabs />
      <span class="grow title">{ai && layout.screen.value === "chat" ? chat.value?.title : ""}</span>
      {settingsOpen.value ? word("Close settings", "Esc", () => { settingsOpen.value = false; }) : <>
        {ai && hasStage.value && word(layout.stage.value ? "Only the chat" : "Show side by side", `The files, page or terminal beside the chat (${keys("Mod+\\")})`, () => run("view.stage"))}
        {!ai && word(layout.chat.value ? "Hide chat" : "Show chat", keys("Mod+L"), () => run("view.chat"))}
        {word(ai ? "Code editor" : "Back to chat", ai ? `A large editor with the chat at the side (${keys("Mod+Shift+L")})` : keys("Mod+Shift+L"), () => run("view.layout"))}</>}
    </header>
  );
}

/** Everything that can be opened, each with a few words on what it is for. */
function SideNav() {
  const view = sidebar.view.value, count = gitStatus.value?.files.length ?? 0, seen = !aiLayout.value || layout.stage.value;
  const go = (to: SidebarView) => openView(view === to ? "chats" : to);
  const row = (name: string, about: string, on: boolean, run: () => void, key = "") => <button key={name} class={on ? "active" : ""} title={key ? keys(key) : undefined} onClick={run}><span>{name}</span><small aria-hidden="true">{about}</small></button>;
  return (
    <nav class="side-nav" aria-label="Views">
      <h2>Open</h2>
      {row("Files", "in this project", view === "explorer", () => go("explorer"), "Mod+Shift+E")}
      {row("Search", "find any text", view === "search", () => go("search"), "Mod+Shift+F")}
      {row("Changes", count ? `${count} edited` : "what was edited", view === "git", () => go("git"), "Mod+Shift+G")}
      {row("Web page", "see your website", layout.preview.value && seen, () => run("view.preview"), "Mod+Shift+V")}
      {row("Terminal", "type commands", layout.bottom.value && seen, () => run("view.terminal"), "Mod+J")}
      <h2>Umbra</h2>
      {row("Models", "download AIs", false, () => run("models.open"))}
      {row("Tasks", "on a schedule", false, () => run("tasks.open"))}
      {row("Settings", "looks, iPhone", false, () => run("settings.open"), "Mod+,")}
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
      {s?.isRepo && <button onClick={() => { palette.value = "branches"; }}>{s.branch ?? "detached"}{s.ahead > 0 && ` ↑${s.ahead}`}{s.behind > 0 && ` ↓${s.behind}`}</button>}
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

/** First screen: a list to choose from with arrows, numbers or a click. */
function Welcome() {
  const recents = settings.value?.recents ?? [], list = useRef<HTMLDivElement>(null), [at, setAt] = useState(0);
  const meet = (provider: string | null) => void attempt(async () => {
    if (provider) await enterAi(provider);
    layout.screen.value = provider === null ? "claude" : "chat";
    await openHome();
  });
  const ready = (settings.value?.providers ?? []).filter((p) => statusOf(p).ready);
  const talk: Choice[] = [...ready.map((p): Choice => ({ name: personaOf(p).name, hint: `ready · ${p.model}`, ready: true, go: () => meet(p.id) })), { name: "Claude Code", hint: "with your Claude account", go: () => meet(null) },
    ...(ready.length > 1 ? [{ name: "Together", hint: "ask all your AIs at once", go: () => void attempt(async () => { layout.screen.value = "together"; await openHome(); }) }] : []), { name: ready.length ? "Set up another AI…" : "Set up an AI…", hint: "download a model, or add a key", go: () => void run(ready.length ? "providers.open" : "models.open") }];
  const work: Choice[] = [...recents.slice(0, 6).map((x) => ({ name: x.split("/").pop()!, hint: x.split("/").slice(0, -1).join("/").replace(/^\/(Users|home)\/[^/]+/, "~"), title: x, go: () => void openFolder(x) })), { name: "Open Folder…", hint: recents.length ? "another folder on your Mac" : "choose any folder on your Mac", go: () => void openFolder() }];
  const all = [...work, ...talk], now = Math.min(at, all.length - 1);
  useLayoutEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || document.querySelector(".scrim, .menu-scrim") || /^(INPUT|TEXTAREA)$/.test((e.target as Element).tagName)) return;
      const n = Number(e.key);
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { setAt((now + (e.key === "ArrowDown" ? 1 : -1) + all.length) % all.length); (document.activeElement as HTMLElement | null)?.blur(); }
      else if (e.key === "Enter" && !(e.target as Element).closest("button")) all[now]!.go();
      else if (n >= 1 && n <= 9 && n <= all.length) all[n - 1]!.go();
      else return;
      e.preventDefault();
    };
    addEventListener("keydown", onKey); return () => removeEventListener("keydown", onKey);
  });
  useEffect(() => { list.current?.querySelector(".at")?.scrollIntoView({ block: "nearest" }); }, [now]);
  const rows = (choices: Choice[], from: number) => choices.map((c, i) => <button key={c.name + i} class={from + i === now ? "at" : ""} title={c.title} onMouseMove={() => { if (from + i !== now) setAt(from + i); }} onClick={c.go}><i aria-hidden="true">{from + i === now ? ">" : " "} {from + i < 9 ? `${from + i + 1}.` : "  "}</i><b>{c.name}</b><small class={c.ready ? "ready" : ""}>{c.hint}</small></button>);
  return (
    <main class="welcome tty"><div class="welcome-inner" ref={list}>
      <section class="hello"><Logo size={5} /><div><h1><b>✻{"\uFE0E"}</b> Welcome to umbra <small>v{version}</small></h1><p>Tell an AI what to do. It does it on your Mac.</p></div></section>
      <h2>Work on a project</h2><p class="about">A project is a folder on your Mac. The AI can read and change what is in it.</p><div class="faces">{rows(work, 0)}</div>
      <h2>Or just talk, without a project</h2><div class="faces">{rows(talk, work.length)}</div>
      <p class="keys">Click a line, or use ↑ ↓ and enter</p></div></main>
  );
}
interface Choice { name: string; hint: string; title?: string; ready?: boolean; go(): void }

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
        {ws && sidebar.open.value && <><aside class="panel sidebar" style={{ width: `${layout.sidebarWidth.value}px` }}>{sidebar.view.value !== "chats" && <button class="back" onClick={() => openView("chats")}><ChevronLeft size={14} /> chats</button>}<div class="view"><View /></div><SideNav /></aside><Resizer axis="x" size={layout.sidebarWidth} min={200} max={() => innerWidth * 0.4} /></>}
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
