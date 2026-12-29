import { Tasks } from "./tasks";
import { PALETTES } from "../shared/palettes";
import { whatsapp } from "./ai/mac";
import { randomUUID } from "node:crypto";
import { app, nativeTheme, systemPreferences, BaseWindow, dialog, globalShortcut, net, Notification, powerMonitor, protocol, safeStorage, shell, session, WebContentsView, type WebContents } from "electron";
import { existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { applyEvent } from "../shared/chat";
import { cleanSuggestion, nextUp } from "../shared/next";
import { statusLine } from "./statusline";
import type { Events, EventName } from "../shared/ipc";
import type { AgentEvent, Approval, ApprovalDecision, ChatItem, ChatRequest, PlanStep, ChatView, GroupView, ProjectTab, Settings, Task } from "../shared/types";
import { Agent } from "./ai/agent";
import { Team } from "./ai/team";
import { APP_TOOLS, runAppTool } from "./ai/app-tools";
import { ChangeStore } from "./ai/changes";
import { ChatStore, noteOf, takenBack, type Chat } from "./ai/chats";
import { createProvider } from "./ai/provider";
import { Models } from "./models";
import { isRisky, isSafe } from "./ai/safety";
import { ASK_AI, validate } from "./ai/tools";
import { ClaudeCodeLink, findClaude } from "./claude-code";
import { messageOf, UserError } from "./errors";
import { handOver, takeOver } from "./handover";
import { loadShellPath } from "./exec";
import { Git } from "./git";
import { Remote } from "./remote";
import { handlersFor, registerIpc, type Handlers } from "./ipc";
import { buildMenu } from "./menu";
import { PreviewServer } from "./preview";
import { Share } from "./share";
import { Guide } from "./ai/guide";
import { OTHER_APPS, DEFAULTS, KeyStore, SettingsStore, isLocal, type Cipher } from "./settings";
import { Terminals } from "./terminal";
import { UiBridge } from "./ui-bridge";
import { watchFolder } from "./watcher";
import { Updater, run as runTool } from "./update";
import { Workspace } from "./workspace";

const ORIGIN = "app://umbra";
protocol.registerSchemesAsPrivileged([{ scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
if (process.env.UMBRA_USER_DATA) app.setPath("userData", process.env.UMBRA_USER_DATA);

/** Everything that belongs to one open folder; replaced as a unit when another folder is opened. */
export interface Project { ws: Workspace; git: Git; changes: ChangeStore; agent: Agent; preview: PreviewServer; chats: ChatStore; chat: Chat | null; team: Team; dispose(): void }

/** Settings as one project sees them: everything is shared, except which AI is in use. */
class ProjectSettings {
  constructor(private store: SettingsStore, private ai: () => string, private choose: (id: string) => void) {}
  get(): Settings { return { ...this.store.get(), activeProvider: this.ai() }; }
  set(patch: Partial<Settings>): Settings { if (patch.activeProvider) this.choose(patch.activeProvider); this.store.set(patch); return this.get(); }
  provider(id = this.ai()) { return this.store.provider(id); }
}

/** For the tests, which run where there is no Mac: a folder with stand-ins for its tools and its Applications folder. */
const TRY = process.platform !== "darwin" && process.env.UMBRA_TRY_UPDATES || "";

/** Everything that all projects share: the window, the settings, the keys, and the list of open projects. */
export class Main {
  window: BaseWindow | null = null;
  closing = false;
  /** Open projects in the order of their tabs. One that has not been shown since the start has no space yet. */
  tabs: { root: string | null; space: App | null }[] = [];
  active: App | null = null;
  private saving = new Set<App>();
  readonly settings = new SettingsStore(path.join(app.getPath("userData"), "settings.json"));
  private readonly cipher: Cipher = {
    // On Linux without a keyring Electron falls back to a fixed password, which is not real protection.
    available: () => safeStorage.isEncryptionAvailable() && !(process.platform === "linux" && safeStorage.getSelectedStorageBackend() === "basic_text"),
    encrypt: (text) => safeStorage.encryptString(text),
    decrypt: (data) => safeStorage.decryptString(data),
  };
  readonly keys = new KeyStore(path.join(app.getPath("userData"), "keys.json"), this.cipher);
  readonly remote = new Remote(app.getPath("userData"), path.join(__dirname, "phone"), this, this.cipher);

  private reader: Guide | null | undefined;
  /** Umbra's own small model. Read from disk when it is first needed. */
  get guide(): Guide | null {
    if (this.reader === undefined) try { this.reader = new Guide(path.join(__dirname, "guide.bin"), path.join(app.getPath("userData"), "learned.json")); } catch (error) { this.reader = null; this.active?.emit("app:error", `Umbra's own model could not be loaded, so messages are read by the older rules: ${messageOf(error)}`); }
    return this.reader;
  }
  readonly sharing = new Share((state) => { for (const { space } of this.tabs) space?.tell("share:changed", state); });
  readonly updates = new Updater({
    version: TRY && process.env.UMBRA_TRY_VERSION || app.getVersion(), downloads: TRY ? path.join(TRY, "Downloads") : app.getPath("downloads"), data: app.getPath("userData"),
    run: TRY ? (tool, args) => runTool(path.join(TRY, path.basename(tool)), args) : runTool,
    bundle: TRY ? path.join(TRY, "Umbra.app") : process.platform === "darwin" && app.isPackaged ? path.resolve(process.execPath, "../../..") : null,
    changed: (state) => { for (const { space } of this.tabs) space?.tell("update:changed", state); this.remote.everyone(); },
    quit: () => setTimeout(() => app.quit(), this.afar ? 500 : 0), // after the reply to the button, or to the phone
  });
  private afar = false;
  /** An update that a phone asked for. Nobody may be at the Mac, so nothing may wait for an answer there. */
  updateFromAfar(version: string): void {
    const now = this.updates.state(), n = this.tabs.reduce((sum, t) => sum + (t.space?.project?.changes.pending().length ?? 0), 0);
    if (now.step !== "idle") return;
    if (now.version !== version) throw new UserError("This version is not on your Mac any more");
    if (n) throw new UserError(`${n} ${n === 1 ? "edit of the AI waits" : "edits of the AI wait"} for you and would be lost. Accept or reject ${n === 1 ? "it" : "them"} first, in every open project.`);
    this.afar = true; this.updates.install().catch(() => { this.afar = false; }); // the reason is in the state, which phones get
  }
  private get handover(): string { return path.join(app.getPath("userData"), "handover"); }
  handOver(): string[] { try { return handOver(this.handover, { keys: this.keys.held(), site: this.remote.site.held() }); } catch { return []; } }
  /** After an update: the keys that the last Umbra was using. */
  takeOver(): void { const v = takeOver(this.handover, process.argv); if (v?.keys) this.keys.take(v.keys); if (v?.site) this.remote.site.take(v.site); }
  /** Umbra's own local models. */
  readonly models = new Models({
    engine: app.isPackaged ? path.join(process.resourcesPath, "engine") : path.join(app.getAppPath(), "build", process.platform === "darwin" ? "engine-mac" : "engine-linux"), data: app.getPath("userData"), home: app.getPath("home"), memory: os.totalmem(),
    changed: (jobs) => { for (const { space } of this.tabs) space?.tell("models:changed", jobs); },
  });
  /** Things Umbra does at a set time. */
  readonly tasks = new Tasks({
    file: path.join(app.getPath("userData"), "tasks.json"), run: (task) => this.runTask(task),
    changed: (list) => { for (const { space } of this.tabs) space?.tell("tasks:changed", list); },
    tell: (task) => { if (Notification.isSupported()) new Notification({ title: task.last!.ok ? "Task done" : "Task not done", body: `${task.text.slice(0, 80)}\n${task.last!.text}` }).show(); },
  });
  /** Whether macOS lets Umbra press keys in other apps. */
  maySend(ask: boolean): boolean { return process.platform !== "darwin" || systemPreferences.isTrustedAccessibilityClient(ask); }
  private async runTask(t: Task): Promise<string | null> {
    if (t.kind === "whatsapp") return whatsapp(t.to!, t.text, () => this.maySend(false));
    const space = this.spaceOf(t.root!), p = space?.project;
    if (!space || !p) throw new UserError(`The folder is not there any more: ${t.root}`);
    if (p.agent.busy || p.team.busy) return null;
    space.tell("chat:opened", { view: space.openChat(null), ai: space.settings.get().activeProvider });
    await space.send({ text: t.text, mode: "agent", attachments: [] });
    const end = p.chat?.items.findLast((i) => i.kind === "end");
    if (end?.kind === "end" && p.chat?.items.at(-1) === end) throw new UserError(end.message ?? "The AI did not finish");
    return `Done by ${space.settings.provider().name.replace(" (local)", "")} in ${path.basename(p.ws.root)}. The chat says what came of it`;
  }
  /** Only Umbra's own local models, or LM Studio and Ollama as well. Their chats and preferences go on with Umbra's own. */
  onlyOwn(on: boolean): void {
    const now = this.settings.get(), gone = (id: string) => OTHER_APPS.includes(id);
    if (on && this.tabs.some((t) => t.space && gone(t.space.ai) && (t.space.project?.agent.busy || t.space.project?.team.busy))) throw new UserError("An AI is still working. Try again when it is done.");
    const profiles = { ...now.profiles }, old = OTHER_APPS.map((id) => profiles[id]).find((p) => p?.instructions || p?.memory);
    if (on && old && !profiles.umbra?.instructions && !profiles.umbra?.memory) profiles.umbra = old;
    this.settings.set({ ownOnly: on, profiles, providers: on ? now.providers.filter((p) => !gone(p.id)) : [...now.providers.filter((p) => !gone(p.id)), ...DEFAULTS.providers.filter((p) => gone(p.id))],
      ...(on && { openProjects: now.openProjects.map((o) => gone(o.ai) ? { ...o, ai: "umbra" } : o), ...(gone(now.activeProvider) && { activeProvider: "umbra" }) }) });
    for (const { space } of this.tabs) if (space) {
      if (on && gone(space.ai)) space.ai = "umbra";
      if (on && space.project) { space.project.chats.adopt(OTHER_APPS, "umbra"); if (space.project.chat && gone(space.project.chat.meta.provider)) space.project.chat.meta.provider = "umbra"; space.emit("chats:changed", space.project.chats.list()); }
      space.emit("settings:changed", space.settings.get());
    }
  }
  /** The user wants to stay after all. */
  private stay(why?: string): void { quitting = false; this.afar = false; this.saving.clear(); this.updates.cancel(why); }

  // ---- projects ----
  list(): ProjectTab[] {
    return this.tabs.filter((t) => t.root).map((t) => ({ root: t.root!, name: path.basename(t.root!), active: !!t.space && t.space === this.active, state: t.space?.state ?? "idle" }));
  }
  private told = "";
  /** Tells every project's view about the tabs, when something about them changed. */
  refresh(): void {
    for (const { space } of this.tabs) space?.updateState();
    const list = this.list(), now = JSON.stringify(list);
    if (now === this.told) return;
    this.told = now;
    for (const { space } of this.tabs) space?.tell("projects:changed", list);
    this.remote.announce("projects:changed", list);
  }
  remember(): void {
    const old = this.settings.get().openProjects;
    this.settings.set({ openProjects: this.tabs.filter((t) => t.root).map((t) => ({ root: t.root!, ai: t.space?.ai ?? old.find((o) => o.root === t.root)?.ai ?? this.settings.get().activeProvider })) });
  }
  /** Settings changed in one project; the others show them too. */
  share(from: App): void {
    for (const { space } of this.tabs) if (space) this.remote.sync(space);
    for (const { space } of this.tabs) if (space && space !== from) space.emit("settings:changed", space.settings.get()); }
  news(space: App, state: "waiting" | "done"): void {
    const root = space.project?.ws.root;
    if (!root) return;
    const name = path.basename(root);
    if (space !== this.active) this.active?.tell("projects:news", { root, name, state });
    this.remote.announce("projects:news", { root, name, state });
    if (this.window && !this.window.isFocused() && Notification.isSupported()) {
      const n = new Notification({ title: name, body: state === "waiting" ? "The AI needs your answer" : "The AI is done", silent: state === "done" });
      n.on("click", () => { this.show(space); this.window?.show(); });
      n.show();
    }
  }

  byContents(contents: WebContents): App | null { return this.tabs.find((t) => t.space?.contents === contents)?.space ?? null; }

  /** Opens a folder, or goes to it when it is open already. */
  openFolder(folder: string, from: App | null = this.active, show = true): Workspace {
    const ws = new Workspace(folder), tab = this.tabs.find((t) => t.root === ws.root);
    if (tab) { if (!tab.space) this.wake(tab); if (show) this.show(tab.space!); return tab.space!.project!.ws; }
    if (from && !from.project) { // the first screen turns into the project
      const mine = this.tabs.find((t) => t.space === from)!;
      from.open(folder); mine.root = ws.root;
      this.opened(ws.root); this.show(from);
      return from.project!.ws;
    }
    const next = { root: ws.root, space: null as App | null };
    this.tabs.push(next);
    try { this.wake(next); } catch (error) { this.tabs = this.tabs.filter((t) => t !== next); throw error; }
    this.opened(ws.root);
    if (show) this.show(next.space!); else this.refresh();
    return next.space!.project!.ws;
  }
  private opened(root: string): void {
    this.settings.set({ recents: [root, ...this.settings.get().recents.filter((x) => x !== root)].slice(0, 20) });
    this.remember();
    for (const { space } of this.tabs) space?.emit("settings:changed", space.settings.get());
  }
  private wake(tab: { root: string | null; space: App | null }): void {
    const known = this.settings.get(), ai = known.openProjects.find((o) => o.root === tab.root)?.ai;
    const space = new App(this, ai && known.providers.some((p) => p.id === ai) ? ai : known.activeProvider);
    if (tab.root) space.open(tab.root);
    tab.space = space;
    space.contents.on("did-finish-load", () => { if (this.window && !this.window.isDestroyed()) space.emit("window:full", this.window.isFullScreen()); });
    space.load();
  }
  show(space: App): void {
    if (!this.window || this.window.isDestroyed()) return;
    const old = this.active;
    this.active = space; space.seen();
    this.place(space);
    this.window.contentView.addChildView(space.pane);
    if (old && old !== space && this.tabs.some((t) => t.space === old)) this.window.contentView.removeChildView(old.pane);
    space.contents.focus();
    this.window.setTitle(space.project ? `${space.project.ws.info.name} — Umbra` : "Umbra");
    this.updateEdited(); this.refresh();
  }
  private place(space: App): void {
    const { width, height } = this.window!.getContentBounds();
    space.pane.setBounds({ x: 0, y: 0, width, height });
  }
  /** The project's own view asks about unsaved work, so it has to be in front. */
  askToClose(root: string): void {
    const tab = this.tabs.find((t) => t.root === root);
    if (!tab) return;
    if (!tab.space) { this.tabs = this.tabs.filter((t) => t !== tab); this.remember(); this.refresh(); return; }
    if (!tab.space.dirty.length && !tab.space.project?.changes.pending().length && tab.space.state === "idle") return this.close(tab.space);
    this.show(tab.space); tab.space.emit("menu", "folder.close");
  }
  close(space: App): void {
    const at = this.tabs.findIndex((t) => t.space === space), rest = this.tabs.filter((_, i) => i !== at);
    if (at < 0) return;
    if (!rest.length) { // the last one turns into the first screen
      space.closeProject(); this.tabs[at]!.root = null;
      this.remember(); space.emit("ws:changed", null); this.show(space);
      return;
    }
    const wasActive = this.active === space, next = rest[Math.min(at, rest.length - 1)]!;
    this.tabs = rest;
    if (wasActive) { if (!next.space) this.wake(next); this.show(next.space!); this.window?.contentView.removeChildView(space.pane); }
    this.remember(); this.refresh();
    setImmediate(() => space.destroy()); // after the reply to the call that asked for it
  }
  goTo(index: number): void {
    const tab = this.tabs[index];
    if (!tab) return;
    if (!tab.space) { try { this.wake(tab); } catch (error) { this.active?.emit("app:error", messageOf(error)); return; } }
    this.show(tab.space!);
  }
  step(by: number): void { const n = this.tabs.length; if (n > 1) this.goTo((this.tabs.findIndex((t) => t.space === this.active) + by + n) % n); }
  updateEdited(): void { this.window?.setDocumentEdited(this.tabs.some((t) => t.space?.dirty.length)); }

  // ---- window ----
  /** Brings Umbra forward from any app, or puts it away again when it is already in front. */
  readonly quick = { key: process.platform === "darwin" ? "Cmd+Shift+Space" : "Ctrl+Shift+Space", active: false };
  updateQuickKey(): void {
    globalShortcut.unregisterAll();
    this.quick.active = this.settings.get().quickKey && globalShortcut.register("CommandOrControl+Shift+Space", () => this.toggle());
  }
  toggle(): void {
    if (!this.window || this.window.isDestroyed()) { this.createWindow(); return; }
    if (this.window.isFocused()) { if (process.platform === "darwin") app.hide(); else this.window.minimize(); return; }
    if (this.window.isMinimized()) this.window.restore();
    this.window.show(); this.window.focus();
    this.active?.contents.focus();
    this.active?.emit("menu", "ai.focus");
  }

  /** Umbra's own folder, for chatting without a project. */
  home(show = true, from: App | null = this.active): Workspace {
    const home = path.join(process.env.UMBRA_HOME ?? os.homedir(), "Umbra");
    mkdirSync(home, { recursive: true });
    return this.openFolder(home, from, show);
  }
  /** The project a phone wants to see. It opens behind the one on the Mac's screen, which stays where it is. */
  spaceOf(root: string | null): App | null {
    if (!root) return this.active?.project ? this.active : null;
    let real: string;
    try { real = new Workspace(root).root; } catch { return null; }
    if (!this.tabs.some((t) => t.root === real && t.space)) this.openFolder(real, this.active, false);
    return this.tabs.find((t) => t.root === real)?.space ?? null;
  }

  /** What the window shows before the page does. */
  private background(): string { const s = this.settings.get(); return PALETTES[s.theme !== "auto" ? s.theme : nativeTheme.shouldUseDarkColors ? s.nightTheme : s.dayTheme].bg; }
  createWindow(folder: string | null = null): void {
    this.closing = false; this.saving.clear();
    const window = this.window = new BaseWindow({
      width: 1440, height: 900, minWidth: 900, minHeight: 560, show: false,
      backgroundColor: this.background(), title: "Umbra",
      titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "default",
      trafficLightPosition: { x: 16, y: 15 },
    });
    window.on("focus", () => void this.updates.look());
    window.on("resize", () => { if (this.active) this.place(this.active); });
    for (const [event, full] of [["enter-full-screen", true], ["leave-full-screen", false]] as const) window.on(event as "resize", () => { for (const { space } of this.tabs) space?.emit("window:full", full); });
    // The projects of last time come back as tabs. Only the one in front is loaded, the others when they are used.
    const saved = this.settings.get().openProjects.filter((p) => { try { return statSync(p.root).isDirectory(); } catch { return false; } });
    this.tabs = saved.map((p) => ({ root: p.root, space: null }));
    let failed = "";
    try {
      if (folder) this.openFolder(folder, null);
      else if (saved.length) this.openFolder(this.settings.get().recents.find((x) => saved.some((p) => p.root === x)) ?? saved[0]!.root, null);
    } catch (error) { failed = messageOf(error); }
    if (!this.active) { const tab = { root: null, space: null as App | null }; this.wake(tab); this.tabs.push(tab); this.show(tab.space!); }
    const first = this.active!;
    first.contents.once("did-finish-load", () => { if (!window.isDestroyed()) window.show(); if (failed) setTimeout(() => first.emit("app:error", failed), 500); });
    window.on("close", (event) => {
      if (this.closing) return;
      // The red button only puts the window away while phones may be using the app.
      if (process.platform === "darwin" && this.remote.status().on && !quitting) { event.preventDefault(); window.hide(); return; }
      const spaces = this.tabs.flatMap((t) => t.space ?? []), unreviewed = spaces.reduce((n, s) => n + (s.project?.changes.pending().length ?? 0), 0);
      if (unreviewed && this.afar) { event.preventDefault(); this.stay("The AI made an edit that waits for you. Accept or reject it, then update."); return; }
      if (unreviewed && dialog.showMessageBoxSync(window, {
        type: "warning", buttons: ["Close", "Cancel"], defaultId: 1, cancelId: 1,
        message: `Close with ${unreviewed} unreviewed ${unreviewed === 1 ? "change" : "changes"}?`, detail: "The assistant's edits that you have not accepted will be lost.",
      }) === 1) { event.preventDefault(); this.stay(); return; }
      const edited = spaces.filter((s) => s.dirty.length), files = edited.flatMap((s) => s.dirty.map((f) => edited.length > 1 ? `${s.project!.ws.info.name}: ${f}` : f));
      if (!files.length) return;
      event.preventDefault();
      if (this.afar) {
        this.saving = new Set(edited); for (const s of edited) s.emit("app:saveAllAndClose", null);
        setTimeout(() => { if (this.afar && this.saving.size) this.stay(`${files[0]} could not be saved on your Mac, so Umbra did not restart.`); }, 10000);
        return;
      }
      const choice = dialog.showMessageBoxSync(window, {
        type: "warning", buttons: ["Save All", "Cancel", "Don't Save"], defaultId: 0, cancelId: 1,
        message: files.length === 1 ? `Save changes to ${files[0]}?` : `Save changes to ${files.length} files?`, detail: "Your changes will be lost if you don't save them.",
      });
      if (choice === 0) { this.saving = new Set(edited); for (const s of edited) s.emit("app:saveAllAndClose", null); }
      if (choice === 1) this.stay();
      if (choice === 2) this.finishClose();
    });
    window.on("closed", () => { this.dispose(); this.window = null; });
  }
  /** A project has saved everything; the window closes after the last one. */
  saved(space: App): void { if (!this.saving.delete(space)) return; if (!this.saving.size) this.finishClose(); }
  dispose(): void { for (const { space } of this.tabs) space?.destroy(); this.tabs = []; this.active = null; }
  finishClose(): void { this.closing = true; if (quitting) app.quit(); else this.window?.close(); }
}

/** One project's own space: its view of the window with its chat, files, terminal and AIs, which go on when it is hidden. */
export class App {
  project: Project | null = null;
  dirty: string[] = [];
  state: ProjectTab["state"] = "idle";
  /** Questions that wait for the user, with those of Claude Code, which are not in the chat. */
  readonly asking = new Map<string, Approval>();
  private asked = new Map<string, (yes: boolean) => void>();
  plan: PlanStep[] = [];
  readonly handlers: Handlers = handlersFor(this);
  /** Settled when the window has opened its chat, so that a phone does not get in its way. */
  markReady!: () => void;
  readonly ready = new Promise<void>((resolve) => { this.markReady = resolve; setTimeout(resolve, 8000); });
  readonly settings: ProjectSettings;
  readonly pane: WebContentsView;
  readonly contents: WebContents;
  constructor(readonly main: Main, public ai: string) {
    this.settings = new ProjectSettings(main.settings, () => this.ai, (id) => { this.ai = id; main.remember(); });
    this.pane = new WebContentsView({ webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false, backgroundThrottling: false } });
    this.pane.setBackgroundColor("#000000");
    const wc = this.contents = this.pane.webContents;
    // The app itself never navigates; pages in the preview may, but only over http(s).
    wc.on("will-navigate", (event) => { if (!event.url.startsWith(ORIGIN + "/")) event.preventDefault(); });
    wc.on("will-frame-navigate", (event) => { if (!event.isMainFrame && !/^https?:|^about:/.test(event.url)) event.preventDefault(); });
    wc.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) void shell.openExternal(url); return { action: "deny" }; });
    wc.on("render-process-gone", (_e, details) => {
      if (details.reason === "clean-exit" || main.closing) return;
      dialog.showErrorBox("Umbra's window stopped working", `Reason: ${details.reason}. The window will reload. Unsaved edits may be lost.`);
      wc.reload();
    });
  }
  load(): void { void this.contents.loadURL(`${ORIGIN}/index.html`).catch(() => {}); }
  destroy(): void { this.closeProject(); this.claude.stop(); if (!this.contents.isDestroyed()) this.contents.close(); }
  get window(): BaseWindow { return this.main.window!; }
  get keys(): KeyStore { return this.main.keys; }

  /** What the tab shows: working, waiting for the user, or finished while the user was elsewhere. */
  updateState(): void {
    const busy = !!this.project && (this.project.agent.busy || this.project.team.busy), was = this.state;
    this.state = this.asking.size ? "waiting" : busy ? "working" : was === "working" || was === "waiting" || was === "done" ? this.main.active === this && this.window?.isFocused() ? "idle" : "done" : "idle";
    if (this.state !== was && (this.state === "waiting" || this.state === "done")) this.main.news(this, this.state);
    // Somebody who left the Mac with this chat in front still wants to hear about it.
    const root = this.project?.ws.root, now = this.state === "waiting" ? "waiting" : (was === "working" || was === "waiting") && this.state !== "working" ? "done" : null;
    if (root && now && now !== was && (!this.window?.isFocused() || powerMonitor.getSystemIdleTime() > 45)) this.main.remote.notify(root, path.basename(root), now);
  }
  seen(): void { if (this.state === "done") this.state = "idle"; }

  readonly terminals = new Terminals((id, data) => this.emit("term:data", { id, data }), (id, code) => this.emit("term:exit", { id, code }));

  /** Tells the window, and phones that look at this project. */
  emit<E extends EventName>(event: E, payload: Events[E]): void {
    this.main.remote.publish(this, event, payload);
    this.tell(event, payload);
  }
  /** Tells only the window. */
  tell<E extends EventName>(event: E, payload: Events[E]): void {
    if (!this.contents.isDestroyed()) this.contents.send(event, payload);
  }

  /** Asks on every screen; the first answer counts. */
  private confirm(command: string, kind: Approval["kind"] = "command"): Promise<boolean> {
    const id = randomUUID(), approval: Approval = { id, kind, detail: command, reason: "Claude Code wants to do this" };
    return new Promise((resolve) => {
      const done = (yes: boolean) => {
        if (!this.asked.delete(id)) return;
        this.asking.delete(id); this.main.remote.publish(this, "ai:event", { type: "approval-closed", id }); this.main.refresh(); resolve(yes);
      };
      this.asked.set(id, done); this.asking.set(id, approval);
      this.main.remote.publish(this, "ai:event", { type: "approval", approval }); this.main.refresh();
      this.ui.request({ type: "confirm", command }, 15 * 60000, id).then(() => done(true), () => done(false));
    });
  }
  decide(id: string, decision: ApprovalDecision, comment = ""): void {
    const own = this.asked.get(id);
    // Agreeing to a plan also says how it is carried out.
    if (this.asking.get(id)?.kind === "plan" && decision !== "deny") {
      const alone = decision === "allow";
      this.settings.set({ editMode: alone ? "auto" : "review", smartCommands: alone, trust: alone });
      this.tell("settings:changed", this.settings.get()); this.main.share(this);
    }
    if (own) { own(decision !== "deny"); this.tell("ui:answered", { id }); } else this.project?.agent.decide(id, decision, comment);
  }

  readonly ui = new UiBridge((request) => this.tell("ui:action", request));
  readonly claude = new ClaudeCodeLink(path.join(app.getPath("userData"), "claude-code"), [...APP_TOOLS, ASK_AI], async (name, input) => {
    const project = this.project, tool = [...APP_TOOLS, ASK_AI].find((t) => t.name === name);
    if (!project) throw new UserError("No folder is open");
    if (!tool) throw new UserError(`There is no tool named "${name}"`);
    const problem = validate(input, tool.schema);
    if (problem) throw new UserError(problem);
    if (name === ASK_AI.name) { // Claude Code asks without a prompt, so only AIs that keep the question on this computer
      const m = await project.team.find(String(input.ai), "claude-code", true);
      return `${m.name} answered:\n${await project.team.ask(m, String(input.question), AbortSignal.timeout(300000), () => {})}`;
    }
    return runAppTool(name, input, { tasks: this.main.tasks, approveTask: (what) => this.confirm(what, "task"), ws: project.ws, changes: project.changes, ui: (action) => this.ui.request(action), share: this.main.sharing,
      approveCommand: async (command, _why, terminal) => { // Claude Code has no approval card in the chat, so the window asks
        const { smartCommands, trust, editMode, protectedPatterns } = this.settings.get();
        if (trust && editMode === "auto" && !isRisky(command, this.settings.get().folders)) return true;
        return (smartCommands && await isSafe(command, project.ws, protectedPatterns, terminal)) || this.confirm(command);
      } });
  });

  groupView(): GroupView { const t = this.project?.team; return { meta: t?.chat?.meta ?? null, rounds: t?.chat?.rounds ?? [], busy: t?.busy ?? false }; }
  /** The conversation that is open, as the window shows it. */
  view(): ChatView { const chat = this.project?.chat; return { meta: chat ? { ...chat.meta } : null, items: chat?.items ?? [] }; }
  /** Makes a saved chat, or a new empty one, the current conversation of its AI. */
  openChat(id: string | null): ChatView {
    const p = this.project;
    if (!p) throw new UserError("Open a folder first");
    if (p.agent.busy) throw new UserError("The AI is still working. Stop it first.");
    const chat = id ? p.chats.load(id) : null;
    if (chat && this.settings.get().providers.some((x) => x.id === chat.meta.provider)) this.settings.set({ activeProvider: chat.meta.provider });
    p.chat = chat; this.plan = [];
    p.agent.load(chat?.history);
    return this.view();
  }
  async send(request: ChatRequest): Promise<void> {
    const p = this.project!;
    p.chat ??= p.chats.create(this.settings.get().activeProvider, request.text);
    // The window only shows which lines were attached; their text belongs to the model's side.
    const item: ChatItem = { kind: "user", text: request.text, attachments: request.attachments.map(({ text: _text, ...a }) => a), turn: request.turn, ...(request.shown && request.shown !== request.text && { shown: request.shown }), at: Date.now(), model: this.settings.provider().model };
    p.chat.items.push(item);
    this.plan = [];
    this.emit("chat:started", { item });
    p.changes.turn = request.turn;
    const run = p.agent.send(request);
    this.main.refresh();
    await run;
  }
  /** Questions on the side that are being answered. */
  readonly asides = new Map<string, AbortController>();
  async aside(id: string, question: string): Promise<void> {
    const stop = new AbortController(), agent = this.project!.agent; this.asides.set(id, stop);
    try { await agent.aside(question, AbortSignal.any([stop.signal, AbortSignal.timeout(300000)]), (text) => this.emit("aside", { id, text })); this.emit("aside", { id, done: true }); }
    catch (error) { this.emit("aside", { id, done: true, error: stop.signal.aborted ? "Stopped" : messageOf(error) }); }
    finally { this.asides.delete(id); }
  }
  /** The last suggestion, so that a phone and the window do not ask the model twice. */
  private suggested: { key: string; text: Promise<string | null> } | null = null;
  async suggest(): Promise<string | null> {
    const p = this.project, items = p?.chat?.items;
    if (!p || !items?.length || p.agent.busy || !this.settings.get().suggestions) return null;
    const key = `${p.chat!.meta.id}:${items.length}:${p.changes.pending().length}`;
    if (this.suggested?.key !== key) this.suggested = { key, text: (async () => {
      const rule = nextUp(items, p.changes.list(), await p.ws.files());
      // A local model would have to read the conversation twice for this, so the rules are enough there.
      if (isLocal(this.settings.provider()) || items.at(-1)?.kind !== "took") return rule;
      return cleanSuggestion(await p.agent.suggestion(AbortSignal.timeout(15000)).catch(() => "")) ?? rule;
    })() };
    return this.suggested.text;
  }
  jobs(): Events["jobs:changed"] { const j = this.project?.agent.jobs; return { waiting: j?.waiting ?? false, jobs: j?.list() ?? [] }; }
  async statusLine(now: { mode: string; used?: number; room?: number; input: number; output: number }): Promise<string | null> {
    const { statusLine: command, activeProvider } = this.settings.get(), p = this.project;
    if (!command || !p) return null;
    const ai = this.settings.provider(activeProvider);
    return statusLine(command, {
      cwd: p.ws.root, workspace: { current_dir: p.ws.root, project_dir: p.ws.root }, version: app.getVersion(), session_id: p.chat?.meta.id ?? null, session_name: p.chat?.meta.title ?? null, permission_mode: now.mode,
      model: { id: ai.model, display_name: ai.model.split("/").pop() || ai.name }, provider: ai.name,
      context_window: { total_input_tokens: now.input, total_output_tokens: now.output, context_window_size: now.room ?? null, used_percentage: now.room && now.used !== undefined ? Math.round(now.used / now.room * 100) : null },
    }, p.ws.root);
  }
  /** Takes back a message and everything after it, on both sides. */
  goBack(turn: string): ChatView {
    const p = this.project, chat = p?.chat, at = chat?.items.findIndex((i) => i.kind === "user" && i.turn === turn) ?? -1;
    if (!p || !chat || at < 0) throw new UserError("This message is not in the open chat");
    const taken = chat.items.slice(at);
    p.agent.back(turn);
    if (taken.length > 1) p.chats.note(takenBack(taken)); // or the next chat believes that it was done
    chat.items = chat.items.slice(0, at); chat.history = p.agent.messages; this.plan = [];
    p.chats.save(chat); this.emit("chats:changed", p.chats.list());
    return this.view();
  }
  /** A command the user typed in the chat. */
  async shell(command: string): Promise<void> {
    const p = this.project!, item: ChatItem = { kind: "user", text: `! ${command}`, attachments: [] };
    p.chat ??= p.chats.create(this.settings.get().activeProvider, command);
    p.chat.items.push(item); this.plan = []; this.emit("chat:started", { item });
    const run = p.agent.shell(command); this.main.refresh(); await run;
  }
  /** Keeps the saved copy in step with what the window shows. */
  private record(p: Project, event: AgentEvent): void {
    if (!p.chat) return;
    applyEvent(p.chat.items, event);
    if (event.type !== "end" && event.type !== "tool-end" && !(event.type === "notice" && !p.agent.busy)) return;
    p.chat.history = p.agent.messages;
    if (event.type === "end") p.chats.note(noteOf(this.settings.provider().name.replace(" (local)", ""), p.chat.items));
    try { p.chats.save(p.chat); this.emit("chats:changed", p.chats.list()); }
    catch (error) { this.emit("app:error", `This chat could not be saved: ${messageOf(error)}`); }
  }

  provider(id?: string) {
    const config = this.settings.provider(id);
    return createProvider(config, this.keys.get(config), () => this.main.models.ready());
  }

  open(folder: string): Workspace {
    const ws = new Workspace(folder);
    this.closeProject();
    const git = new Git(ws);
    const preview = new PreviewServer(ws);
    const changes = new ChangeStore(ws, {
      protectedPatterns: () => this.settings.get().protectedPatterns,
      isDirty: (p) => this.dirty.includes(p),
      trash: (abs) => shell.trashItem(abs),
      onUpdate: (list) => { if (this.project?.changes === changes) this.emit("changes:updated", list); },
    });
    const identity = (id?: string) => {
      const p = this.settings.provider(id), profile = this.settings.get().profiles[p.id];
      const name = p.id === "anthropic" ? "Claude" : p.id === "gemini" ? "Gemini" : p.id === "umbra" && p.model ? `Umbra (the local model ${p.model.split("/").pop()!.split(":")[0]})` : p.model ? `${p.model} (through ${p.name.replace(" (local)", "")})` : p.name;
      return { name, instructions: profile?.instructions ?? "", memory: profile?.memory ?? "" };
    };
    const chats = new ChatStore(path.join(app.getPath("userData"), "chats"), ws.root);
    if (this.settings.get().ownOnly) chats.adopt(OTHER_APPS, "umbra");
    const team = new Team({
      providers: () => this.settings.get().providers, isLocal, hasKey: (p) => this.keys.get(p) !== null, provider: (id) => this.provider(id), claude: findClaude, root: () => ws.root, chats: () => chats,
      agent: (id, emit) => new Agent({
        ws, git, changes, emit, readOnly: true, settings: () => this.settings.get(), provider: () => this.provider(id), local: () => isLocal(this.settings.provider(id)), dirtyFiles: () => [],
        identity: () => identity(id), remember: () => {}, ui: async () => { throw new UserError("Not available here"); },
      }),
      update: () => { if (this.project?.team === team) { this.emit("group:updated", this.groupView()); this.main.refresh(); } },
      saved: () => { if (this.project?.team === team) this.emit("chats:changed", chats.list()); },
    });
    const agent = new Agent({
      ws, git, changes, settings: () => this.settings.get(), provider: () => this.provider(), local: () => isLocal(this.settings.provider()), dirtyFiles: () => this.dirty,
      emit: (event) => {
        if (this.project?.agent !== agent) return;
        this.record(this.project, event);
        this.emit("ai:event", event);
        if (event.type === "approval") this.asking.set(event.approval.id, event.approval);
        if (event.type === "plan") this.plan = event.steps;
        if (event.type === "approval-closed") this.asking.delete(event.id);
        if (event.type === "end") for (const id of this.asking.keys()) if (!this.asked.has(id)) this.asking.delete(id);
        if (["approval", "approval-closed", "end"].includes(event.type)) this.main.refresh();
      },
      onJobs: () => { if (this.project?.agent === agent) this.emit("jobs:changed", this.jobs()); },
      identity,
      team: { names: () => [...this.settings.get().providers.map((p) => p.name.replace(" (local)", "")), "Claude"], find: (name) => team.find(name, this.settings.get().activeProvider), ask: (...a) => team.ask(...a) },
      remember: (note) => {
        const { activeProvider: id, profiles } = this.settings.get(), old = profiles[id] ?? { instructions: "", memory: "" };
        this.settings.set({ profiles: { ...profiles, [id]: { ...old, memory: `${old.memory.trim()}\n- ${note}`.trim() } } });
        this.emit("settings:changed", this.settings.get()); this.main.share(this);
      },
      ui: (action) => this.ui.request(action),
      share: this.main.sharing, tasks: this.main.tasks,
      allowFolder: (dir) => { this.settings.set({ folders: [...this.settings.get().folders.filter((f) => f !== dir), dir] }); this.emit("settings:changed", this.settings.get()); this.main.share(this); },
      guide: () => this.settings.get().guide ? this.main.guide : null,
      notes: () => chats.notes(1500),
    });
    const unwatch = watchFolder(ws.root, {
      onFiles: (paths, bulk) => { this.emit("fs:changed", { paths, bulk }); preview.changed(paths, bulk); },
      onGit: () => this.emit("git:changed", null),
      onError: (message) => this.emit("app:error", message),
    });
    this.project = { ws, git, changes, agent, preview, chats, chat: null, team, dispose: () => { unwatch(); team.cancel(); agent.load(); agent.jobs.end(); preview.stop(); } };
    this.emit("ws:changed", ws.info);
    return ws;
  }

  closeProject(): void {
    this.project?.dispose();
    this.project = null;
    this.dirty = []; this.asking.clear(); this.state = "idle";
    this.terminals.killAll();
  }

}

let quitting = false;
let main: Main;

/** `umbra <folder>`, or a folder opened from Finder. */
let initialFolder = process.argv.slice(1).find((a) => !a.startsWith("-") && path.resolve(a) !== app.getAppPath() && existsSync(a) && statSync(a).isDirectory()) ?? null;
app.on("open-file", (event, target) => {
  event.preventDefault();
  if (!statSync(target).isDirectory()) return;
  if (main?.window) { try { main.openFolder(target); } catch (error) { main.active?.emit("app:error", messageOf(error)); } } else initialFolder = target;
});

if (!app.requestSingleInstanceLock() && !process.env.UMBRA_USER_DATA) app.quit();
else {
  app.on("second-instance", () => { if (main?.window) { main.window.restore(); main.window.focus(); } });
  app.on("before-quit", () => { quitting = true; });
  app.on("window-all-closed", () => { if (process.platform !== "darwin" || quitting) app.quit(); });
  app.on("will-quit", () => { main?.remote.stop(); main?.sharing.stop(); main?.models.stop(); main?.tasks.stop(); globalShortcut.unregisterAll(); main?.dispose(); main?.updates.stop();
    const next = main?.updates.swap(); if (next) app.relaunch({ execPath: next, args: main.handOver() }); });
  void app.whenReady().then(start);
}

async function start(): Promise<void> {
  const ui = path.join(__dirname, "ui");
  protocol.handle("app", (request) => {
    const file = path.normalize(path.join(ui, decodeURIComponent(new URL(request.url).pathname)));
    if (!file.startsWith(ui + path.sep)) return new Response("Forbidden", { status: 403 });
    return net.fetch(pathToFileURL(file).toString());
  });
  session.defaultSession.setSpellCheckerEnabled(false); // it would download dictionaries
  // Previewed pages get no access to camera, location, notifications and so on.
  session.defaultSession.setPermissionRequestHandler((wc, permission, done, details) =>
    done(details.requestingUrl.startsWith(ORIGIN) && !!wc && !!main.byContents(wc) && permission === "clipboard-sanitized-write"));
  rmSync(path.join(app.getPath("userData"), "claude-code"), { recursive: true, force: true }); // access files left by a crash
  main = new Main(); main.takeOver();
  registerIpc(main, ORIGIN);
  buildMenu(main);
  const pathReady = loadShellPath();
  if (initialFolder || main.settings.get().openProjects.length) await pathReady;
  main.createWindow(initialFolder && path.resolve(initialFolder));
  main.updateQuickKey();
  void main.remote.start();
  void main.updates.start();
  main.tasks.start(); powerMonitor.on("resume", () => void main.tasks.check());
  app.on("activate", () => { if (!main.window) main.createWindow(); else if (!main.window.isVisible()) main.window.show(); });
}
