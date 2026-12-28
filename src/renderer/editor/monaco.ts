import { effect } from "@preact/signals";
import { colorNow, colorsNow, look } from "../../shared/theme";
import * as monaco from "monaco-editor";
import { typescript, json } from "monaco-editor";
import { call } from "../api";
import { settings } from "../state";
import { KEYWORDS, SNIPPETS } from "./keywords";

const worker = (name: string) => new Worker(new URL(`workers/${name}.js`, document.baseURI));
self.MonacoEnvironment = {
  getWorker: (_id, label) => worker(
    label === "json" ? "json" : ["css", "scss", "less"].includes(label) ? "css" : ["html", "handlebars", "razor"].includes(label) ? "html" : ["typescript", "javascript"].includes(label) ? "ts" : "editor"),
};

const DARK: monaco.editor.IStandaloneThemeData = {
  base: "vs-dark", inherit: true,
  rules: [
    { token: "", foreground: "d8d8e2" }, { token: "comment", foreground: "62627a", fontStyle: "italic" },
    { token: "keyword", foreground: "b794f6" }, { token: "keyword.json", foreground: "f0a47e" }, { token: "string", foreground: "9fd8a4" }, { token: "string.escape", foreground: "7cc4d8" },
    { token: "number", foreground: "f0a47e" }, { token: "regexp", foreground: "e58fb1" }, { token: "type", foreground: "7fc8e8" }, { token: "type.identifier", foreground: "7fc8e8" },
    { token: "delimiter", foreground: "8c8ca0" }, { token: "operator", foreground: "9d9db5" }, { token: "tag", foreground: "b794f6" }, { token: "metatag", foreground: "8c8ca0" },
    { token: "attribute.name", foreground: "7fc8e8" }, { token: "attribute.value", foreground: "9fd8a4" }, { token: "string.key.json", foreground: "a9b8f5" }, { token: "string.value.json", foreground: "9fd8a4" },
    { token: "variable", foreground: "d8d8e2" }, { token: "constant", foreground: "f0a47e" }, { token: "annotation", foreground: "e5c07b" }, { token: "decorator", foreground: "e5c07b" }, { token: "strong", fontStyle: "bold" }, { token: "emphasis", fontStyle: "italic" },
  ],
  colors: {
    "editor.background": "#0b0b0e", "editor.foreground": "#d8d8e2", "editorLineNumber.foreground": "#3c3c4a", "editorLineNumber.activeForeground": "#a78bfa",
    "editor.lineHighlightBackground": "#101016", "editor.lineHighlightBorder": "#00000000", "editorCursor.foreground": "#a78bfa",
    "editor.selectionBackground": "#6d4bd05c", "editor.inactiveSelectionBackground": "#6d4bd033", "editor.selectionHighlightBackground": "#6d4bd02a", "editor.wordHighlightBackground": "#ffffff12", "editor.wordHighlightStrongBackground": "#6d4bd03a",
    "editor.findMatchBackground": "#a78bfa66", "editor.findMatchHighlightBackground": "#a78bfa2e", "editorIndentGuide.background1": "#1b1b23", "editorIndentGuide.activeBackground1": "#3a3350",
    "editorBracketMatch.background": "#a78bfa26", "editorBracketMatch.border": "#a78bfa66", "editorWidget.background": "#111116", "editorWidget.border": "#26262f", "editorSuggestWidget.selectedBackground": "#2a2140", "editorSuggestWidget.highlightForeground": "#b9a3fb", "editorHoverWidget.background": "#111116", "editorHoverWidget.border": "#26262f",
    "editorBracketHighlight.foreground1": "#b9a3fb", "editorBracketHighlight.foreground2": "#7fc8e8", "editorBracketHighlight.foreground3": "#e58fb1", "editorBracketHighlight.unexpectedBracket.foreground": "#f0717a",
    "editorGutter.background": "#0b0b0e", "editorOverviewRuler.border": "#00000000", "scrollbarSlider.background": "#ffffff12", "scrollbarSlider.hoverBackground": "#ffffff22", "scrollbarSlider.activeBackground": "#a78bfa44",
    "diffEditor.insertedTextBackground": "#3fb97226", "diffEditor.removedTextBackground": "#f0606a2b", "diffEditor.insertedLineBackground": "#3fb97214", "diffEditor.removedLineBackground": "#f0606a16", "diffEditor.border": "#1c1c24", "diffEditor.unchangedRegionBackground": "#0e0e13", "diffEditor.unchangedRegionForeground": "#8c8ca0",
    "input.background": "#0c0c10", "input.border": "#2a2a35", "focusBorder": "#7c5cdb", "list.hoverBackground": "#1a1a22", "list.activeSelectionBackground": "#2a2140", "peekViewEditor.background": "#0b0b0f", "peekViewResult.background": "#0e0e13", "peekViewTitle.background": "#111116", "peekView.border": "#7c5cdb", "minimap.background": "#0b0b0e", "editorStickyScroll.background": "#0a0a0d", "editorStickyScrollHover.background": "#15151c", "editorGhostText.foreground": "#6f6a88",
  },
};
effect(() => {
  const bare = (c: string) => colorNow(`#${c}`).slice(1);
  monaco.editor.defineTheme("umbra", { ...DARK, base: look.value.light ? "vs" : "vs-dark", rules: DARK.rules.map((r) => ({ ...r, ...(r.foreground && { foreground: bare(r.foreground) }) })), colors: colorsNow(DARK.colors as Record<string, string>) });
  monaco.editor.setTheme("umbra");
});

export const uriOf = (path: string) => monaco.Uri.from({ scheme: "file", path: "/" + path });
export const pathOf = (uri: monaco.Uri) => uri.path.slice(1);

export function editorOptions(): monaco.editor.IEditorOptions & monaco.editor.IGlobalEditorOptions {
  const s = settings.value;
  return {
    theme: "umbra", automaticLayout: true, fontFamily: '"JetBrains Mono Variable", ui-monospace, Menlo, monospace', fontLigatures: true,
    fontSize: s?.fontSize ?? 13, lineHeight: Math.round((s?.fontSize ?? 13) * 1.65), wordWrap: s?.wordWrap ? "on" : "off", minimap: { enabled: s?.minimap ?? false },
    smoothScrolling: true, cursorSmoothCaretAnimation: "on", cursorBlinking: "smooth", cursorWidth: 2, padding: { top: 12, bottom: 12 }, scrollBeyondLastLine: false, renderLineHighlight: "all",
    bracketPairColorization: { enabled: true }, guides: { indentation: true, bracketPairs: "active" }, stickyScroll: { enabled: true }, autoIndent: "full", formatOnPaste: true, tabCompletion: "on",
    wordBasedSuggestions: "allDocuments", quickSuggestions: { other: true, comments: false, strings: false }, scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10 }, overviewRulerBorder: false, fixedOverflowWidgets: true, inlineSuggest: { enabled: true }, linkedEditing: true,
    contextmenu: true,
  };
}

// ---- language intelligence -------------------------------------------------
/** Errors that only mean "node_modules types are not loaded", which the editor does not do. */
const UNRESOLVED = [2307, 2792, 7016, 2688, 2580, 2591, 2584, 2875, 7026, 2582, 2593, 2732];
const defaults = [typescript.typescriptDefaults, typescript.javascriptDefaults];
const SCRIPT = /\.(d\.ts|[cm]?[jt]sx?)$/;
const libs = new Map<string, monaco.IDisposable[]>();

export async function configureTypeScript(files: string[]): Promise<void> {
  for (const list of libs.values()) list.forEach((d) => d.dispose());
  libs.clear();
  const config = files.includes("tsconfig.json") ? await call("fs:read", "tsconfig.json").then((f) => f.content, () => "") : "";
  for (const d of defaults) {
    d.setCompilerOptions({
      target: typescript.ScriptTarget.ESNext, module: typescript.ModuleKind.ESNext, moduleResolution: 100 as typescript.ModuleResolutionKind, // "bundler"
      allowJs: true, allowNonTsExtensions: true, allowImportingTsExtensions: true, noEmit: true, esModuleInterop: true, resolveJsonModule: true,
      jsx: 4 as typescript.JsxEmit, strict: /"strict"\s*:\s*true/.test(config), experimentalDecorators: true, lib: ["esnext", "dom", "dom.iterable"],
    });
    d.setDiagnosticsOptions({ diagnosticCodesToIgnore: UNRESOLVED });
    d.setEagerModelSync(true);
  }
  // Project sources, so that imports, hover and "go to definition" work across files.
  const sources = files.filter((f) => SCRIPT.test(f) && !/\.min\./.test(f)).slice(0, 500);
  for (let i = 0; i < sources.length; i += 25) await Promise.all(sources.slice(i, i + 25).map(refreshLib));
}
export async function refreshLib(path: string): Promise<void> {
  if (!SCRIPT.test(path)) return;
  const file = await call("fs:read", path).catch(() => null);
  libs.get(path)?.forEach((d) => d.dispose());
  libs.delete(path);
  if (!file || file.unsupported || file.size > 300_000) return;
  const uri = uriOf(path).toString();
  libs.set(path, defaults.map((d) => d.addExtraLib(file.content, uri)));
}
json.jsonDefaults.setDiagnosticsOptions({ validate: true, allowComments: true, trailingCommas: "ignore" });

for (const [language, words] of Object.entries(KEYWORDS)) {
  monaco.languages.registerCompletionItemProvider(language, {
    provideCompletionItems(model, position) {
      const word = model.getWordUntilPosition(position);
      const range = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn);
      if (model.getValueInRange(new monaco.Range(position.lineNumber, word.startColumn - 1, position.lineNumber, word.startColumn)) === ".") return { suggestions: [] };
      return { suggestions: [
        ...words.map((w) => ({ label: w, kind: monaco.languages.CompletionItemKind.Keyword, insertText: w, range })),
        ...(SNIPPETS[language] ?? []).map(([label, insertText]) => ({ label, kind: monaco.languages.CompletionItemKind.Snippet, detail: "snippet", insertText, insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet, range })),
      ] };
    },
  });
}

/** Grey AI suggestions while typing. Off by default because every request costs tokens. */
export function registerInlineAi(onError: (error: unknown) => void): void {
  let failed = false;
  monaco.languages.registerInlineCompletionsProvider({ pattern: "**" }, {
    debounceDelayMs: 450,
    async provideInlineCompletions(model, position, _context, token) {
      if (!settings.value?.inlineCompletions || model.uri.scheme !== "file") return { items: [] };
      // Files that usually hold credentials are never sent automatically.
      const path = pathOf(model.uri);
      if (/(^|\/)(\.env|.*\.(pem|key)$|credentials|secrets)/i.test(path)) return { items: [] };
      const offset = model.getOffsetAt(position), text = model.getValue();
      const before = text.slice(Math.max(0, offset - 6000), offset), after = text.slice(offset, offset + 2000);
      if (!before.trim()) return { items: [] };
      try {
        const insertText = await call("ai:complete", path, before, after);
        failed = false;
        return token.isCancellationRequested || !insertText.trim() ? { items: [] } : { items: [{ insertText, range: monaco.Range.fromPositions(position) }] };
      } catch (error) {
        if (!failed) onError(error); // report once, not on every keystroke
        failed = true;
        return { items: [] };
      }
    },
    disposeInlineCompletions() {},
  });
}

export { monaco };
