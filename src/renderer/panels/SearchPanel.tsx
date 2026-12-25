import { useEffect, useRef, useState } from "preact/hooks";
import { useSignalEffect } from "@preact/signals";
import { CaseSensitive, ChevronDown, ChevronRight, Regex, ReplaceAll, WholeWord } from "lucide-preact";
import type { SearchMatch, SearchOptions } from "../../shared/types";
import { call } from "../api";
import { dirty, openFile, saveAll } from "../editor/tabs";
import { attempt, confirm, FileBadge, IconButton, toast } from "../ui/overlays";
import { query, results, searchFocus } from "./search-store";

function Line({ m }: { m: SearchMatch }) {
  const from = Math.max(0, m.column - 1 - 24), at = m.column - 1;
  return <span class="mono">{from > 0 && "…"}{m.text.slice(from, at).trimStart()}<mark>{m.text.slice(at, at + m.length)}</mark>{m.text.slice(at + m.length, at + m.length + 120)}</span>;
}
export function SearchPanel() {
  const input = useRef<HTMLInputElement>(null);
  const [replacement, setReplacement] = useState("");
  const [flags, setFlags] = useState({ regex: false, caseSensitive: false, wholeWord: false });
  const [glob, setGlob] = useState("");
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const [state, setState] = useState<"idle" | "busy" | { error: string }>("idle");
  const [again, setAgain] = useState(0);
  const options: SearchOptions = { query: query.value, glob, ...flags };
  useSignalEffect(() => { if (searchFocus.value >= 0) requestAnimationFrame(() => input.current?.select()); });
  useEffect(() => {
    if (!query.value) { results.value = null; setState("idle"); return; }
    let current = true;
    const timer = setTimeout(async () => {
      setState("busy");
      try { const r = await call("fs:search", options); if (current) { results.value = r; setState("idle"); } }
      catch (e) { if (current) { results.value = null; setState({ error: (e as Error).message }); } }
    }, 220);
    return () => { current = false; clearTimeout(timer); };
  }, [query.value, glob, flags, again]);
  const r = results.value;
  const replace = async (paths: string[], count: number) => {
    if (!await confirm(`Replace ${count} ${count === 1 ? "match" : "matches"} in ${paths.length} ${paths.length === 1 ? "file" : "files"}?`, `"${query.value}" becomes "${replacement}". The files are saved immediately.${dirty.value.size ? " Your unsaved files are saved first." : ""}`, "Replace")) return;
    if (dirty.value.size && !await saveAll()) return;
    await attempt(async () => {
      const done = await call("fs:replace", options, replacement, paths);
      toast(`Replaced ${done.replacements} in ${done.files} ${done.files === 1 ? "file" : "files"}`, "ok");
      if (done.failed.length) toast(`${done.failed.length} not changed: ${done.failed[0]!.path}: ${done.failed[0]!.error}`, "error");
      setAgain(again + 1);
    });
  };
  const flag = (k: keyof typeof flags) => () => setFlags({ ...flags, [k]: !flags[k] });
  return (
    <>
      <header class="panel-head"><h2>Search</h2></header>
      <div class="search-form">
        <div class="field combo"><input ref={input} value={query.value} placeholder="Search" aria-label="Search" spellcheck={false} onInput={(e) => { query.value = e.currentTarget.value; }} />
          <IconButton small label="Match case" active={flags.caseSensitive} onClick={flag("caseSensitive")}><CaseSensitive size={14} /></IconButton>
          <IconButton small label="Whole word" active={flags.wholeWord} onClick={flag("wholeWord")}><WholeWord size={14} /></IconButton>
          <IconButton small label="Regular expression" active={flags.regex} onClick={flag("regex")}><Regex size={13} /></IconButton></div>
        <div class="field combo"><input value={replacement} placeholder="Replace" aria-label="Replace" spellcheck={false} onInput={(e) => setReplacement(e.currentTarget.value)} />
          <IconButton small label="Replace all" disabled={!r?.total || r.truncated} onClick={() => void replace(r!.files.map((f) => f.path), r!.total)}><ReplaceAll size={14} /></IconButton></div>
        <input class="field" value={glob} placeholder="Files to include, e.g. *.ts, src/**" aria-label="Files to include" spellcheck={false} onInput={(e) => setGlob(e.currentTarget.value)} />
      </div>
      <div class="scroll">
        {typeof state === "object" && <p class="hint error-text">{state.error}</p>}
        {r && <p class="hint">{r.total ? `${r.total}${r.truncated ? "+" : ""} ${r.total === 1 ? "result" : "results"} in ${r.files.length} ${r.files.length === 1 ? "file" : "files"}` : "No results"}{r.truncated && ". Narrow the search to see everything."}</p>}
        {r?.files.slice(0, 400).map((f) => {
          const isClosed = closed.has(f.path);
          return <div key={f.path}>
            <div class="result-file"><button onClick={() => { const n = new Set(closed); isClosed ? n.delete(f.path) : n.add(f.path); setClosed(n); }} aria-expanded={!isClosed}>{isClosed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}<FileBadge path={f.path} /><span>{f.path}</span><small>{f.matches.length}</small></button>
              <IconButton small label={`Replace in ${f.path}`} onClick={() => void replace([f.path], f.matches.length)}><ReplaceAll size={12} /></IconButton></div>
            {!isClosed && f.matches.slice(0, 100).map((m) => <button class="result" title={`${f.path}:${m.line}`} onClick={() => void openFile(f.path, { startLineNumber: m.line, startColumn: m.column, endLineNumber: m.line, endColumn: m.column + m.length })}><Line m={m} /></button>)}
          </div>;
        })}
      </div>
    </>
  );
}
