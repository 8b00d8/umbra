import { watch, type FSWatcher } from "node:fs";
import path from "node:path";

const IGNORED = /(^|\/)(node_modules|__pycache__|\.venv|\.build|DerivedData)(\/|$)|^\.umbra(\/|$)|\.[0-9a-f]{8}\.tmp$|(^|\/)\.DS_Store$/;

export interface WatchHandlers { onFiles(paths: string[], bulk: boolean): void; onGit(): void; onError(message: string): void }

/** Recursive watcher (FSEvents on macOS) that batches bursts of changes. */
export function watchFolder(root: string, handlers: WatchHandlers): () => void {
  let paths = new Set<string>();
  let gitDirty = false;
  let timer: NodeJS.Timeout | null = null;
  let watcher: FSWatcher | null = null;
  const flush = () => {
    timer = null;
    const list = [...paths]; paths = new Set();
    if (list.length) handlers.onFiles(list.slice(0, 200), list.length > 200);
    if (gitDirty) { gitDirty = false; handlers.onGit(); }
  };
  try {
    watcher = watch(root, { recursive: true }, (_event, name) => {
      if (!name) return;
      const rel = name.toString().split(path.sep).join("/");
      if (rel === ".git" || rel.startsWith(".git/")) {
        if (!/^\.git\/(HEAD|index|refs\/.*|packed-refs|MERGE_HEAD)$/.test(rel)) return;
        gitDirty = true;
      } else if (IGNORED.test(rel)) return;
      else paths.add(rel);
      timer ??= setTimeout(flush, 120);
    });
    watcher.on("error", (error) => handlers.onError(`File watching stopped: ${error.message}. Changes made outside Umbra will not appear automatically.`));
  } catch (error) {
    handlers.onError(`Could not watch the folder: ${(error as Error).message}`);
  }
  return () => { if (timer) clearTimeout(timer); watcher?.close(); };
}
