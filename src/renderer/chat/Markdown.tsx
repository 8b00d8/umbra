import { useEffect, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import { Copy, CornerDownLeft } from "lucide-preact";
import { markdown } from "../../shared/markdown";
import { call } from "../api";
import { monaco } from "../editor/monaco";
import { insertAtCursor, openFile } from "../editor/tabs";
import { attempt, IconButton, toast } from "../ui/overlays";

const FILE = /^([\w@.\-/ ]+\.\w{1,10})(?::(\d+)(?:-\d+)?)?$/;

function Code({ text }: { text: string }) {
  const m = FILE.exec(text);
  return m && (m[1]!.includes("/") || m[2]) ? <code class="file-link" role="link" tabIndex={0} onClick={() => void openFile(m[1]!, m[2] ? { lineNumber: Number(m[2]), column: 1 } : undefined)}>{text}</code> : <code>{text}</code>;
}
function Link({ url, children }: { url: string; children: ComponentChildren }) {
  const web = /^https?:\/\//.test(url);
  return <a href="#" title={url} onClick={(e) => { e.preventDefault(); if (web) void attempt(() => call("preview:external", url)); else { const [p, l] = url.replace(/^\.\//, "").split(/[:#]L?/); void openFile(p!, l ? { lineNumber: Number(l) || 1, column: 1 } : undefined); } }}>{children}</a>;
}

export function CodeBlock({ code, language }: { code: string; language: string }) {
  const [html, setHtml] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    const id = monaco.languages.getLanguages().find((l) => l.id === language || l.aliases?.some((a) => a.toLowerCase() === language) || l.extensions?.includes("." + language))?.id;
    const timer = setTimeout(() => { if (id) monaco.editor.colorize(code, id, {}).then((h) => { if (current) setHtml(h); }, () => {}); }, 60); // skip work while streaming
    return () => { current = false; clearTimeout(timer); };
  }, [code, language]);
  return (
    <div class="codeblock">
      <header><span>{language || "text"}</span><span class="grow" />
        <IconButton small label="Insert at cursor" onClick={() => insertAtCursor(code)}><CornerDownLeft size={12} /></IconButton>
        <IconButton small label="Copy" onClick={() => void navigator.clipboard.writeText(code).then(() => toast("Copied", "ok"))}><Copy size={12} /></IconButton>
      </header>
      {/* colorize() escapes its input; it only adds <span> and <br>. */}
      {html ? <pre dangerouslySetInnerHTML={{ __html: html }} /> : <pre>{code}</pre>}
    </div>
  );
}

export const Markdown = markdown({ Code, Link, CodeBlock });
