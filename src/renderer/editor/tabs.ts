import { batch, computed, signal } from "@preact/signals";
import type { IRange, IPosition, editor as E } from "monaco-editor";
import { ApiError, call } from "../api";
import { aiLayout, layout, settings, settingsOpen, workspace, refreshGit } from "../state";
import { choose, toast, toastError } from "../ui/overlays";
import { monaco, refreshLib, uriOf } from "./monaco";

export type Tab =
  | { id: string; kind: "file"; path: string }
  | { id: string; kind: "image"; path: string; src: string }
  | { id: string; kind: "unsupported"; path: string; why: "binary" | "too-large" }
  | { id: string; kind: "git-diff"; path: string; staged: boolean; origPath?: string }
  | { id: string; kind: "change"; path: string; changeId: string };

interface Doc { path: string; model: E.ITextModel; mtime: number | null; saved: number; view: E.ICodeEditorViewState | null }

export const tabs = signal<Tab[]>([]);
export const activeId = signal<string | null>(null);
export const activeTab = computed(() => tabs.value.find((t) => t.id === activeId.value) ?? null);
/** AI layout: whether there is anything to show beside the chat. */
/** AI layout: whether the web page is in front of the files. */
export const pageInFront = computed(() => layout.preview.value && aiLayout.value && (layout.front.value === "page" || !tabs.value.length));
export const hasStage = computed(() => tabs.value.length > 0 || layout.preview.value || layout.bottom.value);
export const dirty = signal<ReadonlySet<string>>(new Set());
/** Files deleted on disk while still open. */
export const missing = signal<ReadonlySet<string>>(new Set());
export const docs = new Map<string, Doc>();
/** Position to reveal once the editor shows the file. */
export const reveal = signal<{ path: string; at: IRange | IPosition } | null>(null);
/** Set by the editor component. */
export const live: { editor: E.IStandaloneCodeEditor | null } = { editor: null };

const setDirty = (path: string, value: boolean) => {
  if (dirty.value.has(path) === value) return;
  const next = new Set(dirty.value);
  if (value) next.add(path); else next.delete(path);
  dirty.value = next;
  void call("app:dirty", [...next]);
};
const setMissing = (path: string, value: boolean) => {
  if (missing.value.has(path) === value) return;
  const next = new Set(missing.value);
  if (value) next.add(path); else next.delete(path);
  missing.value = next;
};

export function show(tab: Tab): void {
  batch(() => {
    if (!tabs.value.some((t) => t.id === tab.id)) {
      const at = tabs.value.findIndex((t) => t.id === activeId.value);
      tabs.value = at < 0 ? [...tabs.value, tab] : [...tabs.value.slice(0, at + 1), tab, ...tabs.value.slice(at + 1)];
    }
    activeId.value = tab.id; settingsOpen.value = false;
    layout.stage.value = true; layout.front.value = "tabs";
  });
}

const opening = new Map<string, Promise<void>>();
export async function openFile(path: string, at?: IRange | IPosition): Promise<void> {
  try { await openFileOrFail(path, at); } catch (error) { toastError(error); }
}
export async function openFileOrFail(path: string, at?: IRange | IPosition): Promise<void> {
  const id = `file:${path}`;
  if (!tabs.value.some((t) => t.id === id)) {
    let job = opening.get(path);
    if (!job) { job = load(path).finally(() => opening.delete(path)); opening.set(path, job); }
    await job;
  }
  if (at) reveal.value = { path, at };
  activeId.value = id; settingsOpen.value = false; layout.stage.value = true; layout.front.value = "tabs";
}
/** Shows a picture. Drawings (.svg) get a tab of their own, apart from their source text. */
export async function openImage(path: string): Promise<void> {
  const src = await call("fs:image", path), id = /\.svg$/i.test(path) ? `image:${path}` : `file:${path}`;
  tabs.value = tabs.value.map((t) => t.id === id && t.kind === "image" ? { ...t, src } : t);
  show({ id, kind: "image", path, src });
}
/** Reloads open pictures after their files changed. */
export async function refreshImages(paths: string[] | null): Promise<void> {
  for (const t of tabs.value) {
    if (t.kind !== "image" || (paths && !paths.includes(t.path))) continue;
    try { const src = await call("fs:image", t.path); tabs.value = tabs.value.map((x) => x.id === t.id && x.kind === "image" ? { ...x, src } : x); } catch { /* deleted or half written: keep the last picture */ }
  }
}
async function load(path: string): Promise<void> {
  const root = workspace.value?.root;
  const file = await call("fs:read", path);
  if (workspace.value?.root !== root) return;
  const id = `file:${path}`;
  if (file.image) return show({ id, kind: "image", path, src: file.image });
  if (file.unsupported) return show({ id, kind: "unsupported", path, why: file.unsupported });
  const model = monaco.editor.createModel(file.content, undefined, uriOf(path));
  model.updateOptions({ tabSize: settings.value?.tabSize ?? 2, insertSpaces: true });
  model.detectIndentation(true, settings.value?.tabSize ?? 2);
  const doc: Doc = { path, model, mtime: file.mtime, saved: model.getAlternativeVersionId(), view: null };
  model.onDidChangeContent(() => setDirty(doc.path, model.getAlternativeVersionId() !== doc.saved));
  docs.set(path, doc);
  show({ id, kind: "file", path });
}

export async function save(path: string): Promise<boolean> {
  const doc = docs.get(path);
  if (!doc) return true;
  const version = doc.model.getAlternativeVersionId();
  const content = doc.model.getValue(undefined, true);
  const write = async (mtime: number | null) => {
    doc.mtime = await call("fs:write", path, content, mtime);
    doc.saved = version;
    setDirty(path, doc.model.getAlternativeVersionId() !== version);
    setMissing(path, false);
    void refreshLib(path);
  };
  try { await write(doc.mtime); return true; }
  catch (error) {
    if (!(error instanceof ApiError) || error.code !== "CONFLICT") { toastError(error); return false; }
    const choice = await choose(`${path} changed on disk`, "Another program saved this file after you opened it.", [
      { label: "Overwrite", value: "overwrite", kind: "danger" }, { label: "Discard Mine and Reload", value: "reload" }]);
    try {
      if (choice === "overwrite") { await write(null); return true; }
      if (choice === "reload") { setDirty(path, false); await syncFromDisk(path); return true; }
    } catch (again) { toastError(again); }
    return false;
  }
}
export async function saveAll(): Promise<boolean> {
  const results: boolean[] = [];
  for (const path of [...dirty.value]) results.push(await save(path)); // one at a time: each may need a dialog
  return results.every(Boolean);
}

/** Brings an open, unmodified file up to date after it changed on disk. */
export async function syncFromDisk(path: string): Promise<void> {
  const doc = docs.get(path);
  if (!doc) return;
  let file;
  try { file = await call("fs:read", path); } catch { if (docs.has(path)) setMissing(path, true); return; }
  if (!docs.has(path)) return;
  setMissing(path, false);
  if (file.unsupported || dirty.value.has(path)) return; // saving will detect the conflict
  doc.mtime = file.mtime;
  if (file.content !== doc.model.getValue(undefined, true)) {
    doc.model.pushEditOperations([], [{ range: doc.model.getFullModelRange(), text: file.content.replace(/^\uFEFF/, "") }], () => null);
    doc.model.pushStackElement();
  }
  doc.saved = doc.model.getAlternativeVersionId();
  setDirty(path, false);
}

function drop(tab: Tab): void {
  const at = tabs.value.findIndex((t) => t.id === tab.id);
  batch(() => {
    tabs.value = tabs.value.filter((t) => t.id !== tab.id);
    if (activeId.value === tab.id) activeId.value = (tabs.value[at] ?? tabs.value[at - 1])?.id ?? null;
  });
  if (tab.kind !== "file") return;
  setDirty(tab.path, false); setMissing(tab.path, false);
  docs.get(tab.path)?.model.dispose();
  docs.delete(tab.path);
}

/** Resolves to false when the user keeps the tab open. */
export async function closeTab(id: string): Promise<boolean> {
  const tab = tabs.value.find((t) => t.id === id);
  if (!tab) return true;
  if (tab.kind === "file" && dirty.value.has(tab.path)) {
    const choice = await choose(`Save changes to ${tab.path.split("/").pop()}?`, "Your changes will be lost if you don't save them.", [
      { label: "Save", value: "save", kind: "primary" }, { label: "Don't Save", value: "discard" }]);
    if (!choice || (choice === "save" && !await save(tab.path))) return false;
  }
  drop(tab);
  return true;
}
export async function closeOthers(id: string): Promise<void> { for (const t of tabs.value.filter((x) => x.id !== id)) if (!await closeTab(t.id)) return; }
/** Asks about unsaved files first; false means the user cancelled. */
export async function closeAll(): Promise<boolean> {
  if (dirty.value.size) {
    const choice = await choose(`Save changes to ${dirty.value.size} file${dirty.value.size === 1 ? "" : "s"}?`, [...dirty.value].join("\n"), [
      { label: "Save All", value: "save", kind: "primary" }, { label: "Don't Save", value: "discard" }]);
    if (!choice || (choice === "save" && !await saveAll())) return false;
  }
  for (const t of [...tabs.value]) drop(t);
  return true;
}
export function dropPath(path: string): void { for (const t of tabs.value.filter((x) => x.path === path || x.path.startsWith(path + "/"))) drop(t); }

/** Keeps open editors attached after a rename or move. Unsaved text is carried over. */
export async function pathMoved(from: string, to: string): Promise<void> {
  const affected = tabs.value.filter((t) => t.path === from || t.path.startsWith(from + "/"));
  const active = activeTab.value;
  for (const tab of affected) {
    const next = to + tab.path.slice(from.length);
    const text = tab.kind === "file" && dirty.value.has(tab.path) ? docs.get(tab.path)!.model.getValue() : null;
    drop(tab);
    await openFile(next);
    if (text !== null) { const m = docs.get(next)?.model; m?.pushEditOperations([], [{ range: m.getFullModelRange(), text }], () => null); }
  }
  if (active && !affected.includes(active)) activeId.value = active.id;
}

export function moveTab(id: string, beforeId: string | null): void {
  const tab = tabs.value.find((t) => t.id === id);
  if (!tab || id === beforeId) return;
  const rest = tabs.value.filter((t) => t.id !== id);
  const at = beforeId ? rest.findIndex((t) => t.id === beforeId) : rest.length;
  tabs.value = [...rest.slice(0, at), tab, ...rest.slice(at)];
}

export const openDiff = (path: string, staged: boolean, origPath?: string) => show({ id: `diff:${staged}:${path}`, kind: "git-diff", path, staged, origPath });
export const openChange = (changeId: string, path: string) => show({ id: `change:${changeId}`, kind: "change", path, changeId });

export async function saveActive(): Promise<void> {
  const tab = activeTab.value;
  if (tab?.kind !== "file") return;
  if (await save(tab.path)) refreshGit();
}
/** Current selection in the visible editor. */
export function selection(): { path: string; startLine: number; endLine: number; text: string } | null {
  const tab = activeTab.value, editor = live.editor, range = editor?.getSelection();
  if (tab?.kind !== "file" || !range || range.isEmpty()) return null;
  return { path: tab.path, startLine: range.startLineNumber, endLine: range.endLineNumber, text: editor!.getModel()!.getValueInRange(range) };
}
export function insertAtCursor(text: string): void {
  const editor = live.editor;
  if (activeTab.value?.kind !== "file" || !editor) { toast("Open a file first"); return; }
  editor.executeEdits("umbra", [{ range: editor.getSelection()!, text, forceMoveMarkers: true }]);
  editor.focus();
}
