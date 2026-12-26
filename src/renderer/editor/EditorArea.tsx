import { useEffect, useRef, useState } from "preact/hooks";
import { signal, useSignalEffect } from "@preact/signals";
import { Check, Circle, FileQuestion, GitCompare, Globe, Play, Settings2, Sparkles, X } from "lucide-preact";
import type { editor as E } from "monaco-editor";
import { call, keys } from "../api";
import { aiLayout, layout, settings } from "../state";
import { attempt, FileBadge, IconButton, openMenu } from "../ui/overlays";
import { changes, resolveChanges } from "../chat/store";
import { SettingsView } from "../panels/Settings";
import { run } from "../commands";
import { editorOptions, monaco, uriOf } from "./monaco";
import { activeId, activeTab, closeOthers, closeTab, dirty, docs, live, missing, moveTab, openFile, pageInFront, reveal, tabs, type Tab } from "./tabs";

export const cursor = signal<{ line: number; column: number; selected: number } | null>(null);

function TabBar() {
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => { bar.current?.querySelector(".tab.active")?.scrollIntoView({ block: "nearest", inline: "nearest" }); }, [activeId.value]);
  const page = pageInFront.value, front = (id: string) => { activeId.value = id; layout.front.value = "tabs"; };
  return (
    <div class="tabbar">
      <div class="tabs" ref={bar} role="tablist" onDragOver={(e) => e.dataTransfer?.types.includes("umbra/tab") && e.preventDefault()} onDrop={(e) => { const id = e.dataTransfer?.getData("umbra/tab"); if (id) moveTab(id, null); }}>
        {tabs.value.map((t) => {
          const isDirty = t.kind === "file" && dirty.value.has(t.path);
          const name = t.path.split("/").pop()!;
          return (
            <div key={t.id} role="tab" tabIndex={0} aria-selected={!page && t.id === activeId.value} title={t.path} draggable
              class={`tab ${!page && t.id === activeId.value ? "active" : ""} ${isDirty ? "dirty" : ""} ${missing.value.has(t.path) ? "missing" : ""}`}
              onDragStart={(e) => e.dataTransfer?.setData("umbra/tab", t.id)}
              onDragOver={(e) => { if (e.dataTransfer?.types.includes("umbra/tab")) { e.preventDefault(); e.stopPropagation(); } }}
              onDrop={(e) => { const id = e.dataTransfer?.getData("umbra/tab"); if (id) { e.stopPropagation(); moveTab(id, t.id); } }}
              onClick={() => front(t.id)} onKeyDown={(e) => { if (e.key === "Enter") front(t.id); }}
              onAuxClick={(e) => e.button === 1 && void closeTab(t.id)}
              onContextMenu={(e) => openMenu(e, [{ label: "Close", hint: keys("Mod+W"), run: () => void closeTab(t.id) }, { label: "Close Others", run: () => void closeOthers(t.id) }, "-", { label: "Copy Path", run: () => void navigator.clipboard.writeText(t.path) }])}>
              {t.kind === "settings" ? <Settings2 size={13} /> : t.kind === "change" ? <Sparkles size={13} class="violet" /> : t.kind === "git-diff" ? <GitCompare size={13} class="violet" /> : <FileBadge path={t.path} />}
              <span>{name}</span>
              <button class="tab-close" aria-label={`Close ${name}`} onClick={(e) => { e.stopPropagation(); void closeTab(t.id); }}>{isDirty && <Circle size={8} class="dot" fill="currentColor" />}<X size={13} class="x" /></button>
            </div>
          );
        })}
        {aiLayout.value && layout.preview.value && <div role="tab" tabIndex={0} aria-selected={page} class={`tab ${page ? "active" : ""}`} onClick={() => { layout.front.value = "page"; }} onKeyDown={(e) => { if (e.key === "Enter") layout.front.value = "page"; }}>
          <Globe size={13} /><span>Web page</span><button class="tab-close" aria-label="Close web page" onClick={(e) => { e.stopPropagation(); layout.preview.value = false; }}><X size={13} class="x" /></button></div>}
      </div>
      {!page && activeTab.value?.kind === "file" && <IconButton label={`Run file (${keys("Mod+R")})`} onClick={() => run("run.file")}><Play size={14} /></IconButton>}
    </div>
  );
}

function CodeEditor() {
  const host = useRef<HTMLDivElement>(null);
  const ref = useRef<E.IStandaloneCodeEditor | null>(null);
  const shown = useRef<string | null>(null);
  useEffect(() => {
    const editor = monaco.editor.create(host.current!, { ...editorOptions(), model: null });
    ref.current = live.editor = editor;
    const report = () => {
      const p = editor.getPosition(), s = editor.getSelection(), m = editor.getModel();
      cursor.value = p && m ? { line: p.lineNumber, column: p.column, selected: s && !s.isEmpty() ? m.getValueLengthInRange(s) : 0 } : null;
    };
    editor.onDidChangeCursorSelection(report);
    editor.onDidChangeModel(report);
    for (const [id, label, order] of [["ai.selection", "Ask the AI About This", 1], ["ai.explain", "Explain", 2], ["ai.fix", "Fix Problems", 3], ["ai.refactor", "Refactor", 4], ["ai.improve", "Suggest Improvements", 5]] as const)
      editor.addAction({ id, label, contextMenuGroupId: "0_ai", contextMenuOrder: order, run: () => run(id) });
    return () => { live.editor = null; cursor.value = null; editor.dispose(); };
  }, []);
  useSignalEffect(() => { void settings.value; ref.current?.updateOptions(editorOptions()); });
  useSignalEffect(() => {
    const tab = activeTab.value, editor = ref.current;
    if (!editor) return;
    const next = tab?.kind === "file" ? tab.path : null;
    const doc = next ? docs.get(next) : undefined;
    if (editor.getModel() !== (doc?.model ?? null)) {
      const previous = shown.current && docs.get(shown.current);
      if (previous && editor.getModel() === previous.model) previous.view = editor.saveViewState();
      editor.setModel(doc?.model ?? null);
      shown.current = next;
      if (doc?.view) editor.restoreViewState(doc.view);
      if (doc) editor.focus();
    }
    const target = reveal.value;
    if (doc && target?.path === next) {
      reveal.value = null;
      if ("lineNumber" in target.at) { editor.setPosition(target.at); editor.revealPositionInCenter(target.at); }
      else { editor.setSelection(target.at); editor.revealRangeInCenter(target.at); }
      editor.focus();
    }
  });
  return <div class="fill" ref={host} style={{ display: activeTab.value?.kind === "file" ? "block" : "none" }} />;
}

let diffModelId = 0;
function DiffView({ tab }: { tab: Extract<Tab, { kind: "git-diff" | "change" }> }) {
  const host = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [inline, setInline] = useState(false);
  const editor = useRef<E.IStandaloneDiffEditor | null>(null);
  const change = tab.kind === "change" ? changes.value.find((c) => c.id === tab.changeId) : undefined;
  // The contents change when the AI edits the same file again.
  const version = change ? `${change.additions}:${change.deletions}:${change.state}` : "";
  useEffect(() => {
    const e = monaco.editor.createDiffEditor(host.current!, { ...editorOptions(), readOnly: true, originalEditable: false, renderSideBySide: true, useInlineViewWhenSpaceIsLimited: true, hideUnchangedRegions: { enabled: true }, renderOverviewRuler: false });
    editor.current = e;
    return () => { const m = e.getModel(); e.dispose(); m?.original.dispose(); m?.modified.dispose(); };
  }, []);
  useEffect(() => { editor.current?.updateOptions({ renderSideBySide: !inline }); }, [inline]);
  useEffect(() => {
    let current = true;
    (async () => {
      try {
        let before: string, after: string;
        if (tab.kind === "change") { const c = await call("changes:content", tab.changeId); before = c.before; after = c.after; }
        else {
          const d = await call("git:diff", tab.path, tab.staged, tab.origPath);
          if (d.binary) throw new Error("This is a binary file, so its changes cannot be shown.");
          before = d.original; after = d.modified;
        }
        if (!current || !editor.current) return;
        setError(null);
        const language = monaco.languages.getLanguages().find((l) => l.extensions?.some((x) => tab.path.endsWith(x)) || l.filenames?.includes(tab.path.split("/").pop()!))?.id;
        const make = (text: string, side: string) => monaco.editor.createModel(text, language, monaco.Uri.from({ scheme: "umbra-diff", path: `/${++diffModelId}/${side}/${tab.path}` }));
        const old = editor.current.getModel();
        editor.current.setModel({ original: make(before, "before"), modified: make(after, "after") });
        old?.original.dispose(); old?.modified.dispose();
      } catch (e) { if (current) setError((e as Error).message); }
    })();
    return () => { current = false; };
  }, [version, diffRefresh.value]);
  return (
    <div class="fill col">
      <div class="diffbar">
        <span class="mono dim">{tab.path}</span>
        {tab.kind === "git-diff" && <span class="tag">{tab.staged ? "Staged" : "Working tree"}</span>}
        {change && <span class="stats"><i class="add">+{change.additions}</i> <i class="del">−{change.deletions}</i></span>}
        {change?.protected && change.state === "pending" && <span class="tag warn">Protected file</span>}
        <span class="grow" />
        <button class="link" onClick={() => setInline(!inline)}>{inline ? "Side by side" : "Inline"}</button>
        {change?.state === "pending" && <>
          <button class="btn small" onClick={() => void resolveChanges("reject", [change.id])}><X size={13} /> Reject</button>
          <button class="btn small primary" onClick={() => void resolveChanges("apply", [change.id])}><Check size={13} /> Accept</button>
        </>}
        {change && change.state !== "pending" && <span class={`tag ${change.state === "applied" ? "ok" : ""}`}>{{ applied: "Accepted", rejected: "Rejected", undone: "Undone" }[change.state]}</span>}
        {(tab.kind === "git-diff" || change?.state === "applied") && <button class="link" onClick={() => void openFile(tab.path)}>Open file</button>}
        {change?.state === "applied" && <button class="link" onClick={() => void attempt(() => resolveChanges("undo", [change.id]))}>Undo</button>}
      </div>
      {change?.error && <div class="banner error">{change.error}</div>}
      {error && <div class="empty"><p>{error}</p></div>}
      <div class="grow" ref={host} style={{ display: error ? "none" : "block", minHeight: 0 }} />
    </div>
  );
}
/** Bumped when files or the index change, so open git diffs reload. */
export const diffRefresh = signal(0);

function Placeholder() {
  const rows: [string, string, string][] = [["Go to file", "Mod+P", "palette.files"], ["All commands", "Mod+Shift+P", "palette.commands"], ["Search project", "Mod+Shift+F", "view.search"], ["Ask the AI", "Mod+K", "ai.selection"], ["Terminal", "Mod+J", "view.terminal"]];
  return <div class="placeholder"><Mark /><div class="hints">{rows.map(([label, key, id]) => <button onClick={() => run(id)}><span>{label}</span><kbd>{keys(key)}</kbd></button>)}</div></div>;
}
export function Mark({ size = 56 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true"><defs><linearGradient id="mk" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#c4b0ff" /><stop offset="1" stop-color="#6d3df0" /></linearGradient><mask id="mm"><rect width="64" height="64" fill="#fff" /><circle cx="38" cy="26" r="20" fill="#000" /></mask></defs><circle cx="30" cy="34" r="24" fill="url(#mk)" mask="url(#mm)" /></svg>;
}

export function EditorArea() {
  const tab = activeTab.value;
  return (
    <section class="panel editor" aria-label="Editor">
      {(tabs.value.length > 0 || (aiLayout.value && layout.preview.value)) && <TabBar />}
      <div class="editor-body" hidden={pageInFront.value}>
        <CodeEditor />
        {(tab?.kind === "git-diff" || tab?.kind === "change") && <DiffView key={tab.id} tab={tab} />}
        {tab?.kind === "image" && <div class="empty checker"><img src={tab.src} alt={tab.path} /></div>}
        {tab?.kind === "unsupported" && <div class="empty"><FileQuestion size={28} /><p>{tab.why === "too-large" ? "This file is larger than 5 MB, so it is not opened in the editor." : "This file is binary or not UTF-8 text, so it cannot be edited here."}</p></div>}
        {tab?.kind === "settings" && <SettingsView />}
        {!tab && <Placeholder />}
      </div>
    </section>
  );
}

monaco.editor.registerEditorOpener({
  openCodeEditor(_source, resource, at) {
    if (resource.scheme !== "file") return false;
    void openFile(resource.path.slice(1), at);
    return resource.toString() === uriOf(resource.path.slice(1)).toString();
  },
});
