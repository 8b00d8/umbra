import { signal } from "@preact/signals";
import { useEffect, useState } from "preact/hooks";
import { ArrowDown, ArrowUp, Check, ChevronDown, GitBranch as BranchIcon, LoaderCircle, Minus, Plus, RefreshCw, Sparkles, Undo2 } from "lucide-preact";
import type { GitCommit, GitFile } from "../../shared/types";
import { call } from "../api";
import { diffRefresh } from "../editor/EditorArea";
import { openDiff } from "../editor/tabs";
import { gitStatus, refreshGit } from "../state";
import { attempt, choose, confirm, FileBadge, IconButton, openMenu, toast, toastError } from "../ui/overlays";
import { palette } from "../ui/palette-state";

const message = signal("");
const working = signal<string | null>(null);

async function act(label: string, work: () => Promise<unknown>): Promise<boolean> {
  if (working.value) return false;
  working.value = label;
  const ok = await attempt(work);
  working.value = null; diffRefresh.value++; refreshGit(0);
  return ok;
}
const LETTERS: Record<string, string> = { M: "Modified", A: "Added", D: "Deleted", R: "Renamed", C: "Copied", T: "Type changed", U: "Conflict", "?": "Untracked" };

function FileRow({ file, staged }: { file: GitFile; staged: boolean }) {
  const letter = file.conflicted ? "U" : staged ? file.index : file.work;
  const name = file.path.split("/").pop()!, dir = file.path.slice(0, -name.length - 1);
  const discard = async () => {
    const untracked = file.work === "?";
    if (await confirm(untracked ? `Move "${name}" to the trash?` : `Discard changes to "${name}"?`, untracked ? "Git does not have a copy of this file. You can restore it from the trash." : "Your uncommitted edits to this file will be permanently lost.", untracked ? "Move to Trash" : "Discard", true)) await act("Discarding", () => call("git:discard", file.path, untracked));
  };
  return (
    <div class="git-file"><button class="git-name" title={`${file.path} · ${LETTERS[letter] ?? letter}`} onClick={() => openDiff(file.path, staged, file.origPath)}><FileBadge path={file.path} /><span class={letter === "D" ? "struck" : ""}>{name}</span><small>{dir}</small></button>
      {!staged && !file.conflicted && <IconButton small label={`Discard ${file.path}`} onClick={() => void discard()}><Undo2 size={13} /></IconButton>}
      {staged ? <IconButton small label={`Unstage ${file.path}`} onClick={() => void act("Unstaging", () => call("git:unstage", file.origPath ? [file.path, file.origPath] : [file.path]))}><Minus size={13} /></IconButton>
        : <IconButton small label={`Stage ${file.path}`} onClick={() => void act("Staging", () => call("git:stage", [file.path]))}><Plus size={13} /></IconButton>}
      <i class={`letter l-${letter === "?" ? "U" : letter}`}>{letter === "?" ? "U" : letter}</i></div>
  );
}

async function manageBranches(e: MouseEvent) {
  const x = e.clientX, y = e.clientY;
  try {
    const local = (await call("git:branches")).filter((b) => !b.remote && !b.current);
    openMenu(new MouseEvent("contextmenu", { clientX: x, clientY: y }), [
      { label: "Switch or Create Branch…", run: () => { palette.value = "branches"; } },
      ...(local.length ? ["-" as const] : []),
      ...local.slice(0, 15).map((b) => ({ label: `Delete ${b.name}`, danger: true, run: () => void deleteBranch(b.name) }))]);
  } catch (error) { toastError(error); }
}
async function deleteBranch(name: string) {
  if (!await confirm(`Delete branch "${name}"?`, "This removes the local branch only.", "Delete", true)) return;
  try { await call("git:deleteBranch", name, false); toast(`Deleted ${name}`, "ok"); }
  catch (error) {
    if ((error as { code?: string }).code !== "UNMERGED") return toastError(error);
    if (await choose(`"${name}" is not merged`, "Deleting it will permanently lose its unmerged commits.", [{ label: "Delete Anyway", value: "yes", kind: "danger" }]) === "yes") await attempt(async () => { await call("git:deleteBranch", name, true); toast(`Deleted ${name}`, "ok"); });
  }
}

function History() {
  const [log, setLog] = useState<GitCommit[]>([]);
  const status = gitStatus.value;
  useEffect(() => { call("git:log").then(setLog, toastError); }, [status]);
  return <details class="history"><summary><ChevronDown size={12} />History<small>{log.length === 50 ? "last 50" : log.length}</small></summary>{log.map((c) => <div class="commit" key={c.hash} title={`${c.short} · ${c.author}`}><span>{c.subject}</span><small>{c.short} · {c.date}</small></div>)}</details>;
}

export function GitPanel() {
  const s = gitStatus.value;
  const [asking, setAsking] = useState(false);
  if (!s) return <header class="panel-head"><h2>Source Control</h2></header>;
  if (!s.available || !s.isRepo) return (
    <><header class="panel-head"><h2>Source Control</h2></header><div class="empty side"><BranchIcon size={26} />{s.available ? <><p>This folder is not a Git repository.</p><button class="btn primary" onClick={() => void act("Starting", () => call("git:init"))}>Initialize Repository</button></> : <p>Git is not installed. On a Mac, run <code>xcode-select --install</code> in the terminal.</p>}</div></>
  );
  const staged = s.files.filter((f) => f.index !== "." && !f.conflicted), changed = s.files.filter((f) => f.work !== "." || f.conflicted);
  const conflicts = s.files.some((f) => f.conflicted);
  const commit = async () => {
    const all = !staged.length;
    if (await act("Committing", async () => { const hash = await call("git:commit", message.value, all); toast(`Committed ${hash}`, "ok"); })) message.value = "";
  };
  const suggest = async () => { setAsking(true); await attempt(async () => { message.value = await call("git:suggestMessage"); }); setAsking(false); };
  const sync = (action: "push" | "pull" | "fetch") => void act(action === "push" ? "Pushing" : action === "pull" ? "Pulling" : "Fetching", async () => { await call("git:sync", action); toast({ push: "Pushed", pull: "Pulled", fetch: "Fetched" }[action], "ok"); });
  return (
    <>
      <header class="panel-head"><h2>Source Control</h2><span class="grow" />{working.value && <small class="busy"><LoaderCircle size={12} class="spin" />{working.value}</small>}
        <IconButton small label="Fetch" onClick={() => sync("fetch")}><RefreshCw size={13} /></IconButton>
        <IconButton small label="Pull" onClick={() => sync("pull")}><ArrowDown size={14} /></IconButton>
        <IconButton small label="Push" onClick={() => sync("push")}><ArrowUp size={14} /></IconButton></header>
      <button class="branch" onClick={(e) => void manageBranches(e)}><BranchIcon size={13} /><span>{s.branch ?? "Detached HEAD"}</span>{(s.ahead > 0 || s.behind > 0) && <small>{s.ahead > 0 && `↑${s.ahead}`} {s.behind > 0 && `↓${s.behind}`}</small>}<ChevronDown size={12} /></button>
      <div class="commit-form">
        <div class="commit-box"><textarea rows={3} value={message.value} placeholder="Commit message" aria-label="Commit message" onInput={(e) => { message.value = e.currentTarget.value; }} onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void commit(); }} />
          <IconButton small label="Write message with AI" disabled={asking || !s.files.length} onClick={() => void suggest()}>{asking ? <LoaderCircle size={13} class="spin" /> : <Sparkles size={13} />}</IconButton></div>
        <button class="btn primary wide" disabled={!s.files.length || !message.value.trim() || !!working.value || conflicts} onClick={() => void commit()}><Check size={14} />{staged.length ? `Commit ${staged.length} staged` : "Commit all"}</button>
        {conflicts && <p class="hint warn">Resolve the conflicts and stage those files before committing.</p>}
      </div>
      <div class="scroll">
        {staged.length > 0 && <><div class="group"><span>Staged</span><small>{staged.length}</small><span class="grow" /><IconButton small label="Unstage all" onClick={() => void act("Unstaging", () => call("git:unstage", [""]))}><Minus size={13} /></IconButton></div>{staged.map((f) => <FileRow key={f.path} file={f} staged />)}</>}
        {changed.length > 0 && <><div class="group"><span>Changes</span><small>{changed.length}</small><span class="grow" /><IconButton small label="Stage all" onClick={() => void act("Staging", () => call("git:stage", [""]))}><Plus size={13} /></IconButton></div>{changed.map((f) => <FileRow key={f.path} file={f} staged={false} />)}</>}
        {!s.files.length && <p class="hint">No changes since the last commit.</p>}
        <History />
      </div>
    </>
  );
}
