import vm from "node:vm";
import path from "node:path";

/** Looks for what makes a page or script fail at once: code that cannot be read, files that are missing, buttons that do not exist. */
const blank = (text: string) => text.replace(/[^\n]/g, "");
/** A module as a plain script, line for line, so that it can be parsed without running it. */
function asScript(text: string): string {
  return text.replace(/^[ \t]*import\s+(?:[\w$*{][^;'"]*?\s+from\s*)?["'][^"']+["'](?:\s*with\s*\{[^}]*\})?[ \t]*;?/gm, blank)
    .replace(/^[ \t]*export\s*(?:\*(?:\s*as\s+[\w$]+)?|\{[^}]*\})(?:\s*from\s*["'][^"']+["'])?[ \t]*;?/gm, blank)
    .replace(/^([ \t]*)export\s+default\s+/gm, "$1void ").replace(/^([ \t]*)export\s+/gm, "$1").replace(/\bimport\.meta\b/g, "({})");
}
export function brokenScript(text: string): string | null {
  if (/\bfrom\s*["'](react|preact|solid-js)|\breturn\s*\(?\s*<[a-zA-Z>]|<\/\w+>\s*\)\s*;?\s*$/m.test(text)) return null; // JSX has to be compiled first
  try { new vm.Script(`(async () => {${asScript(text)}\n})`, { filename: "check.js" }); return null; }
  catch (error) { return error instanceof SyntaxError ? `line ${/check\.js:(\d+)/.exec(error.stack ?? "")?.[1] ?? "?"}: ${error.message}` : null; }
}
const scriptsIn = (html: string) => [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)].filter((m) => !/\ssrc=/i.test(m[1]!) && !/type=["']?(application|text\/(?!javascript)|importmap)/i.test(m[1]!)).map((m) => ({ text: m[2]!, line: html.slice(0, m.index).split("\n").length }));

/** Problems in the changed files, in plain words for the model. `texts`: every source file; `files`: every path. */
export function problems(texts: Map<string, string>, files: string[], changed: string[]): string[] {
  const out: string[] = [], has = new Set(files), pages = [...texts].filter(([f]) => /\.html?$/i.test(f));
  const all = [...texts.values()].join("\n");
  for (const file of changed) {
    const text = texts.get(file); if (text === undefined) continue;
    if (/\.json$/i.test(file) && !/(^|\/)(tsconfig|jsconfig)[^/]*$|\.vscode\//.test(file)) { try { JSON.parse(text); } catch (e) { out.push(`${file} is not valid JSON: ${(e as Error).message}`); } }
    if (/\.(m?js|cjs)$/i.test(file)) { const bad = brokenScript(text); if (bad) out.push(`${file} cannot run, ${bad}`); }
    if (/\.css$/i.test(file)) { const t = text.replace(/\/\*[\s\S]*?\*\/|"[^"\n]*"|'[^'\n]*'/g, ""), n = (t.match(/\{/g) ?? []).length - (t.match(/\}/g) ?? []).length; if (n) out.push(`${file} has ${Math.abs(n)} ${n > 0 ? "missing" : "extra"} "}"`); }
    if (/\.html?$/i.test(file)) {
      for (const s of scriptsIn(text)) { const bad = brokenScript(s.text); if (bad) out.push(`The script in ${file} that starts at line ${s.line} cannot run, ${bad} of it`); }
      for (const m of text.replace(/<!--[\s\S]*?-->/g, "").matchAll(/<(script|link|img|a|source|iframe)\b[^>]*?\s(?:src|href)=["']([^"'#?]+)[^"']*["']/gi)) {
        const to = m[2]!; if (/^([a-z][\w+.-]*:|\/\/)|[{}$<]/i.test(to) || (m[1]!.toLowerCase() === "a" && !/\.html?$/i.test(to))) continue;
        const at = (to.startsWith("/") ? to.slice(1) : path.posix.join(path.posix.dirname(file), to)).replace(/^\.\//, "");
        if (at && !at.startsWith("..") && !has.has(at) && !has.has(`public/${at}`)) out.push(`${file} uses ${to}, but there is no such file`);
      }
    }
    if (/\.(m?js|html?)$/i.test(file) && pages.length) for (const m of text.matchAll(/getElementById\(\s*["']([\w-]+)["']\s*\)|querySelector\(\s*["']#([\w-]+)["']\s*\)/g)) {
      const id = (m[1] ?? m[2])!, line = `${file} looks for an element with the id "${id}", but no page has one`;
      if (!new RegExp(`\\bid\\s*[=:]\\s*\\\\?["'\`]?${id}(?![\\w-])|setAttribute\\(\\s*["']id["']\\s*,\\s*["']${id}["']`).test(all) && !out.includes(line)) out.push(line);
    }
    if (/\.(m?js)$/i.test(file)) for (const m of text.matchAll(/^\s*(?:import|export)\s+([^;'"]*?)\s*from\s*["'](\.[^"']+)["']/gm)) {
      const at = path.posix.join(path.posix.dirname(file), m[2]!); if (!has.has(at)) { if (![".js", ".ts", ".mjs", "/index.js"].some((e) => has.has(at + e)) || pages.length) out.push(`${file} imports ${m[2]}, but there is no such file`); continue; }
      const other = texts.get(at); if (!other || /export\s*\*/.test(other)) continue;
      for (const n of (/\{([^}]*)\}/.exec(m[1]!)?.[1] ?? "").split(",").map((x) => x.trim().split(/\s+as\s+/)[0]!).filter((x) => x && x !== "default" && !x.startsWith("type ")))
        if (!new RegExp(`export\\s+(?:async\\s+)?(?:function\\*?|const|let|var|class)\\s+${n}(?![\\w$])|export\\s*\\{[^}]*\\b${n}\\b`).test(other) && !/export\s+(const|let|var)\s*[{[]/.test(other)) out.push(`${file} imports ${n} from ${m[2]}, but that file does not export it`);
    }
  }
  return [...new Set(out)].slice(0, 8);
}

/** What was only begun: a page without content or design, or words that stand in for work. For parts of big work, where "finished" has to be true. */
export function unfinished(texts: Map<string, string>, changed: string[]): string[] {
  const out: string[] = [];
  for (const file of changed) {
    const text = texts.get(file); if (text === undefined || /\.(md|txt|json)$/i.test(file)) continue;
    if (/\.html?$/i.test(file) && text.length < 700 && !/<style|<link\b|<script|\sstyle=|\sclass=/i.test(text)) out.push(`${file} is only a rough start: ${text.length} characters, without a design. Write the whole page with all its content, a layout, colours and styles that fit the subject`);
    const line = text.split("\n").findIndex((l) => /\b(lorem ipsum|coming soon|your (code|content|text) here|(add|put|insert) (your|the|more) [\w ]{0,24}here|rest of (the|your) (code|page))\b|(\/\/|\/\*|<!--|#)\s*(TODO|FIXME|\.\.\.)/i.test(l));
    if (line >= 0) out.push(`${file} has a placeholder in line ${line + 1} instead of the real thing`);
  }
  return out;
}
