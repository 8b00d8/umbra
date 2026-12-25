import { useEffect, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import { Copy, CornerDownLeft } from "lucide-preact";
import { call } from "../api";
import { monaco } from "../editor/monaco";
import { insertAtCursor, openFile } from "../editor/tabs";
import { attempt, IconButton, toast } from "../ui/overlays";

// Renders model output to elements, never to raw HTML, so it cannot inject markup.
const INLINE = /(`+)([\s\S]+?)\1|\*\*([\s\S]+?)\*\*|(?<![\w*])\*([^\s*][^*\n]*?)\*(?!\w)|(?<!\w)_([^\s_][^_\n]*?)_(?!\w)|~~([^~\n]+?)~~|\[([^\]\n]+)\]\(([^)\s]+)\)|(https?:\/\/[^\s<>)\]]+)/g;
const FILE = /^([\w@.\-/ ]+\.\w{1,10})(?::(\d+)(?:-\d+)?)?$/;

function inline(text: string): ComponentChildren[] {
  const out: ComponentChildren[] = [];
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    last = m.index + m[0].length;
    if (m[2] !== undefined) out.push(<Code text={m[2].trim()} />);
    else if (m[3] !== undefined) out.push(<strong>{inline(m[3])}</strong>);
    else if (m[4] !== undefined || m[5] !== undefined) out.push(<em>{inline(m[4] ?? m[5]!)}</em>);
    else if (m[6] !== undefined) out.push(<del>{m[6]}</del>);
    else { const url = m[8] ?? m[9]!; out.push(<Link url={url}>{m[7] ?? url}</Link>); }
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}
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

export function Markdown({ text }: { text: string }) { return <div class="md">{blocks(text.split("\n"))}</div>; }

const ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const cells = (row: string) => row.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));

function blocks(lines: string[]): ComponentChildren[] {
  const out: ComponentChildren[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const fence = /^\s*(`{3,}|~{3,})\s*([\w+#.-]*)/.exec(line);
    if (fence) {
      const body: string[] = [];
      for (i++; i < lines.length && !new RegExp(`^\\s*${fence[1]![0]}{${fence[1]!.length},}\\s*$`).test(lines[i]!); i++) body.push(lines[i]!);
      i++;
      out.push(<CodeBlock code={body.join("\n")} language={fence[2]!.toLowerCase()} />);
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) { const H = `h${Math.min(6, heading[1]!.length + 2)}` as "h3"; out.push(<H>{inline(heading[2]!)}</H>); i++; continue; }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push(<hr />); i++; continue; }
    if (/^\s*>/.test(line)) {
      const body: string[] = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]!); i++) body.push(lines[i]!.replace(/^\s*>\s?/, ""));
      out.push(<blockquote>{blocks(body)}</blockquote>);
      continue;
    }
    if (line.includes("|") && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1] ?? "")) {
      const head = cells(line), rows: string[][] = [];
      for (i += 2; i < lines.length && lines[i]!.includes("|"); i++) rows.push(cells(lines[i]!));
      out.push(<div class="table"><table><thead><tr>{head.map((c) => <th>{inline(c)}</th>)}</tr></thead><tbody>{rows.map((r) => <tr>{r.map((c) => <td>{inline(c)}</td>)}</tr>)}</tbody></table></div>);
      continue;
    }
    const first = ITEM.exec(line);
    if (first) {
      const indent = first[1]!.length, ordered = /\d/.test(first[2]!), list: ComponentChildren[] = [];
      while (i < lines.length) {
        const m = ITEM.exec(lines[i]!);
        if (!m || m[1]!.length !== indent || /\d/.test(m[2]!) !== ordered) break;
        const body = [m[3]!], pad = m[1]!.length + m[2]!.length + 1;
        for (i++; i < lines.length; i++) {
          const next = lines[i]!, lead = /^\s*/.exec(next)![0].length;
          if (!next.trim()) { if (/^\s+\S/.test(lines[i + 1] ?? "") && /^\s*/.exec(lines[i + 1]!)![0].length > indent) { body.push(""); continue; } break; }
          if (lead <= indent) break;
          body.push(next.slice(Math.min(lead, pad)));
        }
        while (!lines[i]?.trim() && i < lines.length && ITEM.exec(lines[i + 1] ?? "")?.[1]!.length === indent) i++;
        list.push(<li>{body.length === 1 ? inline(body[0]!) : blocks(body)}</li>);
      }
      out.push(ordered ? <ol start={parseInt(first[2]!)}>{list}</ol> : <ul>{list}</ul>);
      continue;
    }
    if (!line.trim()) { i++; continue; }
    const para: string[] = [];
    for (; i < lines.length && lines[i]!.trim() && !(para.length && (/^\s*(`{3,}|~{3,}|>|#{1,6}\s)/.test(lines[i]!) || ITEM.test(lines[i]!))); i++) para.push(lines[i]!);
    out.push(<p>{inline(para.join("\n"))}</p>);
  }
  return out;
}
