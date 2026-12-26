import { app, BrowserWindow, dialog, net, protocol, safeStorage, shell, session } from "electron";
import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { applyEvent } from "../shared/chat";
import type { Events, EventName } from "../shared/ipc";
import type { AgentEvent, ChatRequest, ChatView } from "../shared/types";
import { Agent } from "./ai/agent";
import { APP_TOOLS, runAppTool } from "./ai/app-tools";
import { ChangeStore } from "./ai/changes";
import { ChatStore, type Chat } from "./ai/chats";
import { createProvider } from "./ai/provider";
import { validate } from "./ai/tools";
import { ClaudeCodeLink } from "./claude-code";
import { messageOf, UserError } from "./errors";
import { loadShellPath } from "./exec";
import { Git } from "./git";
import { registerIpc } from "./ipc";
import { buildMenu } from "./menu";
import { PreviewServer } from "./preview";
import { KeyStore, SettingsStore, isLocal } from "./settings";
import { Terminals } from "./terminal";
import { UiBridge } from "./ui-bridge";
import { watchFolder } from "./watcher";
import { Workspace } from "./workspace";

const ORIGIN = "app://umbra";
protocol.registerSchemesAsPrivileged([{ scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
if (process.env.UMBRA_USER_DATA) app.setPath("userData", process.env.UMBRA_USER_DATA);

/** Everything that belongs to one open folder; replaced as a unit when another folder is opened. */
export interface Project { ws: Workspace; git: Git; changes: ChangeStore; agent: Agent; preview: PreviewServer; chats: ChatStore; chat: Chat | null; dispose(): void }

export class App {
  window!: BrowserWindow;
  project: Project | null = null;
  dirty: string[] = [];
  closing = false;
  readonly settings = new SettingsStore(path.join(app.getPath("userData"), "settings.json"));
  readonly keys = new KeyStore(path.join(app.getPath("userData"), "keys.json"), {
    // On Linux without a keyring Electron falls back to a fixed password, which is not real protection.
    available: () => safeStorage.isEncryptionAvailable() && !(process.platform === "linux" && safeStorage.getSelectedStorageBackend() === "basic_text"),
    encrypt: (text) => safeStorage.encryptString(text),
    decrypt: (data) => safeStorage.decryptString(data),
  });
  readonly terminals = new Terminals((id, data) => this.emit("term:data", { id, data }), (id, code) => this.emit("term:exit", { id, code }));

  emit<E extends EventName>(event: E, payload: Events[E]): void {
    if (this.window && !this.window.isDestroyed()) this.window.webContents.send(event, payload);
  }

  readonly ui = new UiBridge((request) => this.emit("ui:action", request));
  readonly claude = new ClaudeCodeLink(app.getPath("userData"), APP_TOOLS, async (name, input) => {
    const project = this.project, tool = APP_TOOLS.find((t) => t.name === name);
    if (!project) throw new UserError("No folder is open");
    if (!tool) throw new UserError(`There is no tool named "${name}"`);
    const problem = validate(input, tool.schema);
    if (problem) throw new UserError(problem);
    return runAppTool(name, input, { ws: project.ws, changes: project.changes, ui: (action) => this.ui.request(action) });
  });

  /** The conversation that is open, as the window shows it. */
  view(): ChatView { const chat = this.project?.chat; return { meta: chat ? { ...chat.meta } : null, items: chat?.items ?? [] }; }
  /** Makes a saved chat, or a new empty one, the current conversation of its AI. */
  openChat(id: string | null): ChatView {
    const p = this.project;
    if (!p) throw new UserError("Open a folder first");
    if (p.agent.busy) throw new UserError("The AI is still working. Stop it first.");
    const chat = id ? p.chats.load(id) : null;
    if (chat && this.settings.get().providers.some((x) => x.id === chat.meta.provider)) this.settings.set({ activeProvider: chat.meta.provider });
    p.chat = chat;
    p.agent.load(chat?.history);
    return this.view();
  }
  async send(request: ChatRequest): Promise<void> {
    const p = this.project!;
    p.chat ??= p.chats.create(this.settings.get().activeProvider, request.text);
    // The window only shows which lines were attached; their text belongs to the model's side.
    p.chat.items.push({ kind: "user", text: request.text, attachments: request.attachments.map(({ text: _text, ...a }) => a) });
    await p.agent.send(request);
  }
  /** Keeps the saved copy in step with what the window shows. */
  private record(p: Project, event: AgentEvent): void {
    if (!p.chat) return;
    applyEvent(p.chat.items, event);
    if (event.type !== "end" && event.type !== "tool-end") return;
    p.chat.history = p.agent.messages;
    try { p.chats.save(p.chat); this.emit("chats:changed", p.chats.list()); }
    catch (error) { this.emit("app:error", `This chat could not be saved: ${messageOf(error)}`); }
  }

  provider(id?: string) {
    const config = this.settings.provider(id);
    return createProvider(config, this.keys.get(config));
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
    const agent = new Agent({
      ws, git, changes, settings: () => this.settings.get(), provider: () => this.provider(), local: () => isLocal(this.settings.provider()), dirtyFiles: () => this.dirty,
      emit: (event) => {
        if (this.project?.agent !== agent) return;
        this.record(this.project, event);
        this.emit("ai:event", event);
      },
      identity: () => {
        const p = this.settings.provider(), profile = this.settings.get().profiles[p.id];
        const name = p.id === "anthropic" ? "Claude" : p.id === "gemini" ? "Gemini" : p.model ? `${p.model} (through ${p.name.replace(" (local)", "")})` : p.name;
        return { name, instructions: profile?.instructions ?? "", memory: profile?.memory ?? "" };
      },
      remember: (note) => {
        const { activeProvider: id, profiles } = this.settings.get(), old = profiles[id] ?? { instructions: "", memory: "" };
        this.settings.set({ profiles: { ...profiles, [id]: { ...old, memory: `${old.memory.trim()}\n- ${note}`.trim() } } });
        this.emit("settings:changed", this.settings.get());
      },
      ui: (action) => this.ui.request(action),
    });
    const unwatch = watchFolder(ws.root, {
      onFiles: (paths, bulk) => { this.emit("fs:changed", { paths, bulk }); preview.changed(paths, bulk); },
      onGit: () => this.emit("git:changed", null),
      onError: (message) => this.emit("app:error", message),
    });
    this.project = { ws, git, changes, agent, preview, chats: new ChatStore(path.join(app.getPath("userData"), "chats"), ws.root), chat: null, dispose: () => { unwatch(); agent.load(); preview.stop(); } };
    const recents = [ws.root, ...this.settings.get().recents.filter((r) => r !== ws.root)].slice(0, 12);
    this.settings.set({ recents });
    this.window?.setTitle(`${ws.info.name} — Umbra`);
    this.emit("ws:changed", ws.info);
    return ws;
  }

  closeProject(): void {
    this.project?.dispose();
    this.project = null;
    this.dirty = [];
    this.terminals.killAll();
  }

  createWindow(): void {
    this.closing = false;
    this.window = new BrowserWindow({
      width: 1440, height: 900, minWidth: 900, minHeight: 560, show: false,
      backgroundColor: "#000000", title: "Umbra",
      titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "default",
      trafficLightPosition: { x: 16, y: 15 },
      webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
    });
    const wc = this.window.webContents;
    this.window.once("ready-to-show", () => this.window.show());
    // The app itself never navigates; pages in the preview may, but only over http(s).
    wc.on("will-navigate", (event) => { if (!event.url.startsWith(ORIGIN + "/")) event.preventDefault(); });
    wc.on("will-frame-navigate", (event) => { if (!event.isMainFrame && !/^https?:|^about:/.test(event.url)) event.preventDefault(); });
    wc.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) void shell.openExternal(url); return { action: "deny" }; });
    wc.on("render-process-gone", (_e, details) => {
      if (details.reason === "clean-exit") return;
      dialog.showErrorBox("Umbra's window stopped working", `Reason: ${details.reason}. The window will reload. Unsaved edits may be lost.`);
      wc.reload();
    });
    this.window.on("close", (event) => {
      if (this.closing) return;
      const unreviewed = this.project?.changes.pending().length ?? 0;
      if (unreviewed && dialog.showMessageBoxSync(this.window, {
        type: "warning", buttons: ["Close", "Cancel"], defaultId: 1, cancelId: 1,
        message: `Close with ${unreviewed} unreviewed ${unreviewed === 1 ? "change" : "changes"}?`, detail: "The assistant's edits that you have not accepted will be lost.",
      }) === 1) { event.preventDefault(); quitting = false; return; }
      if (!this.dirty.length) return;
      event.preventDefault();
      const n = this.dirty.length;
      const choice = dialog.showMessageBoxSync(this.window, {
        type: "warning", buttons: ["Save All", "Cancel", "Don't Save"], defaultId: 0, cancelId: 1,
        message: n === 1 ? `Save changes to ${this.dirty[0]}?` : `Save changes to ${n} files?`, detail: "Your changes will be lost if you don't save them.",
      });
      if (choice === 0) this.emit("app:saveAllAndClose", null);
      if (choice === 1) quitting = false;
      if (choice === 2) this.finishClose();
    });
    this.window.on("closed", () => this.closeProject());
    void this.window.loadURL(`${ORIGIN}/index.html`);
  }

  finishClose(): void { this.closing = true; if (quitting) app.quit(); else this.window.close(); }
}

let quitting = false;
let main: App;

/** `umbra <folder>`, or a folder opened from Finder. */
let initialFolder = process.argv.slice(1).find((a) => !a.startsWith("-") && path.resolve(a) !== app.getAppPath() && existsSync(a) && statSync(a).isDirectory()) ?? null;
app.on("open-file", (event, target) => {
  event.preventDefault();
  if (!statSync(target).isDirectory()) return;
  if (main?.window && !main.dirty.length) { try { main.open(target); } catch (error) { main.emit("app:error", messageOf(error)); } } else initialFolder = target;
});

if (!app.requestSingleInstanceLock() && !process.env.UMBRA_USER_DATA) app.quit();
else {
  app.on("second-instance", () => { if (main?.window) { main.window.restore(); main.window.focus(); } });
  app.on("before-quit", () => { quitting = true; });
  app.on("window-all-closed", () => { if (process.platform !== "darwin" || quitting) app.quit(); });
  app.on("will-quit", () => { main?.closeProject(); main?.claude.stop(); });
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
    done(details.requestingUrl.startsWith(ORIGIN) && wc === main.window.webContents && permission === "clipboard-sanitized-write"));
  main = new App();
  registerIpc(main, ORIGIN);
  buildMenu(main);
  const pathReady = loadShellPath();
  if (initialFolder) {
    await pathReady;
    try { main.open(path.resolve(initialFolder)); } catch (error) { dialog.showErrorBox("Could not open the folder", messageOf(error)); }
  }
  main.createWindow();
  app.on("activate", () => { if (!BrowserWindow.getAllWindows().length) main.createWindow(); });
}
