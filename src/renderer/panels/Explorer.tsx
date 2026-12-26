import { signal } from "@preact/signals";
import { useLayoutEffect, useRef } from "preact/hooks";
import { ChevronRight, ChevronsDownUp, FilePlus, FolderPlus, RotateCw } from "lucide-preact";
import type { Entry } from "../../shared/types";
import { call, isMac } from "../api";
import { activeTab, dirty, dropPath, openFile, pathMoved } from "../editor/tabs";
import { attachments, focusRequest } from "../chat/store";
import { gitMarks, layout, workspace } from "../state";
import { attempt, confirm, FileBadge, IconButton, openMenu, toastError } from "../ui/overlays";
import { previewFile } from "./preview-store";

const children = signal<ReadonlyMap<string, Entry[]>>(new Map());
const expanded = signal<ReadonlySet<string>>(new Set());
const selected = signal<string | null>(null);
/** The row being typed: a new entry inside `dir`, or a rename of `path`. */
const editing = signal<{ dir: string; kind: "file" | "dir"; path?: string } | null>(null);
const dropTarget = signal<string | null>(null);

const parent = (p: string) => p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "";
const join = (dir: string, name: string) => dir ? `${dir}/${name}` : name;

async function loadDir(dir: string): Promise<void> {
  const root = workspace.value?.root;
  let list: Entry[] | null;
  try { list = await call("fs:list", dir); } catch (error) { if (!dir) toastError(error); list = null; }
  if (workspace.value?.root !== root) return;
  const next = new Map(children.value);
  if (list) next.set(dir, list);
  else { for (const k of next.keys()) if (k === dir || k.startsWith(dir + "/")) next.delete(k); }
  children.value = next;
}
export function resetExplorer(): void {
  children.value = new Map(); expanded.value = new Set(); selected.value = null; editing.value = null;
  if (workspace.value) void loadDir("");
}
/** Reloads only the visible folders that contain a changed path. */
export function explorerChanged(paths: string[], bulk: boolean): void {
  const dirs = bulk ? new Set(children.value.keys()) : new Set(paths.flatMap((p) => [parent(p), p]).filter((d) => children.value.has(d)));
  for (const d of dirs) void loadDir(d);
}
function setOpen(dir: string, open: boolean) {
  const next = new Set(expanded.value);
  if (open) { next.add(dir); if (!children.value.has(dir)) void loadDir(dir); else void loadDir(dir); } else next.delete(dir);
  expanded.value = next;
}
export function startNew(kind: "file" | "dir", dir?: string): void {
  const s = selected.value;
  const target = dir ?? (s === null ? "" : children.value.has(s) && expanded.value.has(s) ? s : parent(s));
  if (target) setOpen(target, true);
  editing.value = { dir: target, kind };
}
async function remove(entry: Entry): Promise<void> {
  const unsaved = [...dirty.value].some((p) => p === entry.path || p.startsWith(entry.path + "/"));
  const where = isMac ? "the Trash" : "the trash";
  if (!await confirm(`Move "${entry.name}" to ${where}?`, `${entry.kind === "dir" ? "The folder and everything in it will be moved. " : ""}${unsaved ? "Unsaved edits will be lost. " : ""}You can restore it from ${where}.`, "Move to Trash", true)) return;
  await attempt(async () => { await call("fs:trash", entry.path); dropPath(entry.path); await loadDir(parent(entry.path)); });
}
async function move(from: string, dir: string): Promise<void> {
  const to = join(dir, from.split("/").pop()!);
  if (to === from || dir === from || dir.startsWith(from + "/")) return;
  await attempt(async () => { await call("fs:move", from, to); await pathMoved(from, to); await Promise.all([loadDir(parent(from)), loadDir(dir)]); });
}

function dropHandlers(dir: string) {
  return {
    onDragOver: (e: DragEvent) => {
      const t = e.dataTransfer; if (!t || !(t.types.includes("umbra/path") || t.types.includes("Files"))) return;
      e.preventDefault(); e.stopPropagation(); dropTarget.value = dir;
    },
    onDragLeave: () => { dropTarget.value = null; },
    onDrop: (e: DragEvent) => {
      e.preventDefault(); e.stopPropagation(); dropTarget.value = null;
      const path = e.dataTransfer?.getData("umbra/path");
      if (path) return void move(path, dir);
      const sources = [...e.dataTransfer?.files ?? []].map((f) => window.umbra.pathForFile(f)).filter(Boolean);
      if (sources.length) void attempt(async () => { await call("fs:import", sources, dir); await loadDir(dir); if (dir) setOpen(dir, true); });
    },
  };
}

function NameInput({ depth, value, path }: { depth: number; value: string; path: string }) {
  const ref = useRef<HTMLInputElement>(null);
  const finished = useRef(false);
  useLayoutEffect(() => { const el = ref.current!; el.focus(); el.setSelectionRange(0, value.lastIndexOf(".") > 0 ? value.lastIndexOf(".") : value.length); }, []);
  const finish = async (commit: boolean) => {
    if (finished.current) return;
    finished.current = true;
    const state = editing.value!, name = ref.current!.value.trim();
    editing.value = null;
    if (!commit || !name || name === value) return;
    const target = join(state.dir, name);
    await attempt(async () => {
      if (state.path) { await call("fs:move", state.path, target); await pathMoved(state.path, target); }
      else { await call("fs:create", target, state.kind); if (state.kind === "file") await openFile(target); }
      selected.value = target; await loadDir(state.dir);
    });
  };
  return <div class="tree-row" style={{ paddingLeft: `${10 + depth * 14}px` }}><span class="twist" /><FileBadge path={path} /><input ref={ref} class="rename" defaultValue={value} aria-label="Name" spellcheck={false} onBlur={() => void finish(true)}
    onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Enter") void finish(true); if (e.key === "Escape") void finish(false); }} /></div>;
}

function Node({ entry, depth }: { entry: Entry; depth: number }) {
  const open = entry.kind === "dir" && expanded.value.has(entry.path);
  if (editing.value?.path === entry.path) return <NameInput depth={depth} value={entry.name} path={entry.path} />;
  const mark = gitMarks.value.get(entry.path);
  const activate = () => { selected.value = entry.path; if (entry.kind === "dir") setOpen(entry.path, !open); else void openFile(entry.path); };
  const rename = () => { editing.value = { dir: parent(entry.path), kind: entry.kind, path: entry.path }; };
  const dir = entry.kind === "dir" ? entry.path : parent(entry.path);
  return (
    <>
      <div role="treeitem" tabIndex={0} aria-expanded={entry.kind === "dir" ? open : undefined} aria-selected={activeTab.value?.path === entry.path} draggable
        class={`tree-row ${selected.value === entry.path ? "selected" : ""} ${activeTab.value?.path === entry.path ? "active" : ""} ${dropTarget.value === dir && entry.kind === "dir" ? "drop" : ""} ${mark ? `git-${{ U: "new", A: "new", "?": "new", "!": "conflict", D: "gone" }[mark] ?? "mod"}` : ""}`}
        style={{ paddingLeft: `${10 + depth * 14}px` }}
        onClick={activate} onFocus={() => { selected.value = entry.path; }}
        onKeyDown={(e) => {
          if (e.key === "Enter") isMac ? rename() : activate();
          else if (e.key === " ") { e.preventDefault(); activate(); }
          else if (e.key === "F2") rename();
          else if (e.key === "Delete" || (e.key === "Backspace" && (e.metaKey || !isMac))) void remove(entry);
          else if (e.key === "ArrowRight" && entry.kind === "dir" && !open) setOpen(entry.path, true);
          else if (e.key === "ArrowLeft" && open) setOpen(entry.path, false);
          else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            const rows = [...e.currentTarget.closest(".tree")!.querySelectorAll<HTMLElement>("[role=treeitem]")];
            rows[rows.indexOf(e.currentTarget) + (e.key === "ArrowDown" ? 1 : -1)]?.focus();
          }
        }}
        onDragStart={(e) => { e.stopPropagation(); e.dataTransfer!.setData("umbra/path", entry.path); e.dataTransfer!.effectAllowed = "move"; }}
        {...dropHandlers(dir)}
        onContextMenu={(e) => { selected.value = entry.path; openMenu(e, [
          { label: "New File…", run: () => startNew("file", dir) }, { label: "New Folder…", run: () => startNew("dir", dir) }, "-",
          ...(entry.kind === "file" ? [{ label: "Add to Chat", run: () => { attachments.value = [...attachments.value, { path: entry.path }]; layout.chat.value = true; focusRequest.value++; } }] : []),
          ...(/\.html?$/i.test(entry.name) ? [{ label: "Open Preview", run: () => void attempt(() => previewFile(entry.path)) }] : []),
          { label: "Copy Path", run: () => void navigator.clipboard.writeText(entry.path) }, { label: isMac ? "Reveal in Finder" : "Show in File Manager", run: () => void attempt(() => call("fs:reveal", entry.path)) }, "-",
          { label: "Rename…", run: rename }, { label: "Move to Trash", danger: true, run: () => void remove(entry) }]); }}>
        <span class={`twist ${open ? "open" : ""}`}>{entry.kind === "dir" && <ChevronRight size={13} />}</span>
        {entry.kind === "file" && <FileBadge path={entry.path} />}
        <span class="name">{entry.name}</span>
        {mark && <span class="mark">{mark}</span>}
      </div>
      {open && <Children dir={entry.path} depth={depth + 1} />}
    </>
  );
}
function Children({ dir, depth }: { dir: string; depth: number }) {
  const e = editing.value;
  return <>{e && !e.path && e.dir === dir && <NameInput depth={depth} value="" path={e.kind === "file" ? "new" : ""} />}{children.value.get(dir)?.map((entry) => <Node key={entry.path} entry={entry} depth={depth} />)}</>;
}

export function Explorer() {
  return (
    <>
      <header class="panel-head"><h2 title={workspace.value?.root}>{workspace.value?.name}</h2><span class="grow" />
        <IconButton small label="New file" onClick={() => startNew("file")}><FilePlus size={14} /></IconButton>
        <IconButton small label="New folder" onClick={() => startNew("dir")}><FolderPlus size={14} /></IconButton>
        <IconButton small label="Refresh" onClick={() => explorerChanged([], true)}><RotateCw size={13} /></IconButton>
        <IconButton small label="Collapse all" onClick={() => { expanded.value = new Set(); }}><ChevronsDownUp size={14} /></IconButton></header>
      <div class={`tree ${dropTarget.value === "" ? "drop" : ""}`} role="tree" {...dropHandlers("")}
        onContextMenu={(e) => openMenu(e, [{ label: "New File…", run: () => startNew("file", "") }, { label: "New Folder…", run: () => startNew("dir", "") }])}>
        <Children dir="" depth={0} />
      </div>
    </>
  );
}
