import { Menu, type MenuItemConstructorOptions as Item } from "electron";
import type { Main } from "./main";

/** Shortcuts live here so that they work wherever the focus is, including inside the preview. */
export function buildMenu(main: Main): void {
  const mac = process.platform === "darwin";
  const cmd = (label: string, id: string, accelerator?: string): Item => ({ label, id, accelerator, click: () => main.active?.emit("menu", id) });
  const sep: Item = { type: "separator" };
  const template: Item[] = [
    ...(mac ? [{ label: "Umbra", submenu: [{ role: "about" }, sep, cmd("Settings…", "settings.open", "Cmd+,"), cmd("Use on iPhone…", "phone.open"), sep, { role: "services" }, sep, { role: "hide" }, { role: "hideOthers" }, { role: "unhide" }, sep, { role: "quit" }] } as Item] : []),
    { label: "File", submenu: [
      cmd("New File…", "file.new", "CmdOrCtrl+N"), cmd("Open Folder…", "folder.open", "CmdOrCtrl+O"), cmd("Close Folder", "folder.close"), sep,
      cmd("Save", "file.save", "CmdOrCtrl+S"), cmd("Save All", "file.saveAll", "CmdOrCtrl+Alt+S"), sep,
      cmd("Close Tab", "tab.close", "CmdOrCtrl+W"),
      ...(mac ? [] : [cmd("Settings…", "settings.open", "Ctrl+,"), cmd("Use on iPhone…", "phone.open"), sep, { role: "quit" } as Item]),
    ] },
    { label: "Edit", submenu: [
      { role: "undo" }, { role: "redo" }, sep, { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" }, sep,
      cmd("Find", "editor.find", "CmdOrCtrl+F"), cmd("Replace", "editor.replace", mac ? "Cmd+Alt+F" : "Ctrl+H"),
      cmd("Find in Project", "view.search", "CmdOrCtrl+Shift+F"), cmd("Format Document", "editor.format", "Shift+Alt+F"),
    ] },
    { label: "View", submenu: [
      cmd("Command Palette…", "palette.commands", "CmdOrCtrl+Shift+P"), cmd("Go to File…", "palette.files", "CmdOrCtrl+P"), sep,
      cmd("Explorer", "view.explorer", "CmdOrCtrl+Shift+E"), cmd("Source Control", "view.git", "CmdOrCtrl+Shift+G"),
      cmd("Toggle Sidebar", "view.sidebar", "CmdOrCtrl+B"), cmd("Toggle Terminal", "view.terminal", "CmdOrCtrl+J"),
      cmd("Toggle Preview", "view.preview", "CmdOrCtrl+Shift+V"), cmd("Go to the AI", "view.chat", "CmdOrCtrl+L"), cmd("Switch AI / Code Layout", "view.layout", "CmdOrCtrl+Shift+L"), cmd("AIs and Chats", "view.chats"), cmd("Show or Hide the Workspace", "view.stage", "CmdOrCtrl+\\"), cmd("Claude Code", "claude.code"), sep,
      cmd("Zoom In Editor", "editor.zoomIn", "CmdOrCtrl+="), cmd("Zoom Out Editor", "editor.zoomOut", "CmdOrCtrl+-"),
      { role: "togglefullscreen" }, { label: "Toggle Developer Tools", accelerator: mac ? "Alt+Cmd+I" : "Ctrl+Shift+I", click: () => main.active?.contents.toggleDevTools() },
    ] },
    { label: "AI", submenu: [
      cmd("Ask About Selection", "ai.selection", "CmdOrCtrl+K"), cmd("New Chat", "ai.new", "CmdOrCtrl+Shift+N"), cmd("Search Chats…", "palette.chats", "CmdOrCtrl+Shift+O"), cmd("Ask All AIs Together", "together", "CmdOrCtrl+Shift+A"), sep,
      cmd("Explain", "ai.explain"), cmd("Fix Problems", "ai.fix"), cmd("Refactor", "ai.refactor"), cmd("Suggest Improvements", "ai.improve"), sep,
      cmd("Accept All Changes", "ai.acceptAll"), cmd("Reject All Changes", "ai.rejectAll"),
    ] },
    { label: "Project", submenu: [
      cmd("Open Folder…", "project.open"), cmd("Switch Project…", "palette.projects", "CmdOrCtrl+Shift+J"), cmd("Close Project", "project.close"), sep,
      { label: "Next Project", id: "project.next", accelerator: "Ctrl+Tab", click: () => main.step(1) }, { label: "Previous Project", id: "project.previous", accelerator: "Ctrl+Shift+Tab", click: () => main.step(-1) }, sep,
      ...Array.from({ length: 9 }, (_, i): Item => ({ label: `Project ${i + 1}`, id: `project.${i + 1}`, accelerator: `CmdOrCtrl+${i + 1}`, click: () => main.goTo(i) })),
    ] },
    { label: "Run", submenu: [cmd("Run Current File", "run.file", "CmdOrCtrl+R"), cmd("New Terminal", "terminal.new", "Ctrl+Shift+`")] },
    { label: "Window", submenu: [{ role: "minimize" }, { role: "zoom" }, ...(mac ? [sep, { role: "front" } as Item] : [])] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
