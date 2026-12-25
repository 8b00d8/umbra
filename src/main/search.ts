import type { SearchFile, SearchOptions, SearchResult, ReplaceResult } from "../shared/types";
import { matchesAny } from "../shared/glob";
import { UserError, messageOf } from "./errors";
import type { Workspace } from "./workspace";

const MAX_MATCHES = 5000;
const MAX_SIZE = 1024 * 1024;

export function toRegExp(o: SearchOptions): RegExp {
  let source = o.regex ? o.query : o.query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (o.wholeWord) source = `\\b(?:${source})\\b`;
  try { return new RegExp(source, `g${o.caseSensitive ? "" : "i"}`); }
  catch (error) { throw new UserError(`Invalid regular expression: ${(error as Error).message}`); }
}

export async function search(ws: Workspace, options: SearchOptions, skip: (path: string) => boolean = () => false): Promise<SearchResult> {
  if (!options.query) return { files: [], total: 0, truncated: false };
  const re = toRegExp(options);
  const globs = options.glob?.split(",").map((g) => g.trim()).filter(Boolean) ?? [];
  const names = (await ws.files()).filter((n) => !skip(n) && (!globs.length || matchesAny(n, globs)));
  const files: SearchFile[] = [];
  let total = 0;
  for (let i = 0; i < names.length && total < MAX_MATCHES; i += 32) {
    const batch = names.slice(i, i + 32);
    const texts = await Promise.all(batch.map((n) => readable(ws, n)));
    for (let j = 0; j < batch.length && total < MAX_MATCHES; j++) {
      const text = texts[j];
      if (text == null) continue;
      const matches: SearchFile["matches"] = [];
      const lines = text.split(/\r?\n/);
      for (let l = 0; l < lines.length && total < MAX_MATCHES; l++) {
        const line = lines[l]!;
        if (line.length > 20000) continue; // minified bundles
        re.lastIndex = 0;
        for (let m; (m = re.exec(line)) && total < MAX_MATCHES;) {
          if (m[0] === "") { re.lastIndex++; continue; }
          matches.push({ line: l + 1, column: m.index + 1, length: m[0].length, text: line.slice(0, 400) });
          total++;
        }
      }
      if (matches.length) files.push({ path: batch[j]!, matches });
    }
  }
  return { files, total, truncated: total >= MAX_MATCHES };
}

async function readable(ws: Workspace, name: string): Promise<string | null> {
  try { const f = await ws.read(name); return f.unsupported || f.size > MAX_SIZE ? null : f.content; } catch { return null; }
}

/** Replaces line by line so results always match what the search panel displayed. */
export async function replaceAll(ws: Workspace, options: SearchOptions, replacement: string, paths: string[]): Promise<ReplaceResult> {
  const re = toRegExp(options);
  const result: ReplaceResult = { files: 0, replacements: 0, failed: [] };
  for (const path of paths) {
    try {
      const file = await ws.read(path);
      if (file.unsupported) continue;
      let count = 0;
      const next = file.content.split(/(\r?\n)/).map((part, i) => {
        if (i % 2 || part.length > 20000) return part;
        count += [...part.matchAll(re)].filter((m) => m[0] !== "").length;
        return options.regex ? part.replace(re, replacement) : part.replace(re, () => replacement);
      }).join("");
      if (!count) continue;
      await ws.write(path, next, file.mtime);
      result.files++; result.replacements += count;
    } catch (error) { result.failed.push({ path, error: messageOf(error) }); }
  }
  return result;
}
