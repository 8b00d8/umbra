import { useEffect, useRef, useState } from "preact/hooks";
import { CircleAlert, ExternalLink, Zap, Laptop, RotateCw, Smartphone, Sparkles, Tablet, Trash2, X } from "lucide-preact";
import type { PreviewMessage } from "../../shared/types";
import { call } from "../api";
import { askAbout } from "../chat/store";
import { layout } from "../state";
import { attempt, IconButton, toast } from "../ui/overlays";
import { autoReload, isOwn, messages, ownOrigin, previewUrl, reloads, url } from "./preview-store";

const SIZES = { full: null, tablet: 820, phone: 390 } as const;

export function Preview() {
  const frame = useRef<HTMLIFrameElement>(null);
  const [text, setText] = useState(url.value);
  const [size, setSize] = useState<keyof typeof SIZES>("full");
  const [showLog, setShowLog] = useState(false);
  useEffect(() => setText(url.value), [url.value]);
  useEffect(() => {
    const listen = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow || e.origin !== ownOrigin.value || !e.data?.umbraPreview) return;
      const { level, text } = e.data as PreviewMessage;
      if ((level as string) === "reset") messages.value = []; // the page loaded again
      if (["error", "warn", "log"].includes(level)) messages.value = [...messages.value.slice(-199), { level, text: String(text) }];
    };
    addEventListener("message", listen);
    return () => removeEventListener("message", listen);
  }, []);
  const go = () => {
    const t = text.trim();
    if (!t) return;
    const next = /^\w+:\/\//.test(t) ? t : /^\d+$/.test(t) ? `http://localhost:${t}` : `${/^(localhost|127\.)/.test(t) ? "http" : "https"}://${t}`;
    if (!/^https?:\/\//.test(next) || !URL.canParse(next)) { toast("Enter a web address, for example localhost:5173", "error"); return; }
    previewUrl(next);
  };
  const errors = messages.value.filter((m) => m.level === "error");
  const width = SIZES[size];
  return (
    <section class="panel preview" aria-label="Preview">
      <header class="panel-head">
        <IconButton small label="Reload" onClick={() => { messages.value = []; reloads.value++; }}><RotateCw size={13} /></IconButton>
        <form class="address" onSubmit={(e) => { e.preventDefault(); go(); }}><input value={text} aria-label="Address" placeholder="localhost:5173" spellcheck={false} onInput={(e) => setText(e.currentTarget.value)} onFocus={(e) => e.currentTarget.select()} /></form>
        {url.value && !isOwn() && <IconButton small label="Reload when files change (turn off if the server has hot reload)" active={autoReload.value} onClick={() => { autoReload.value = !autoReload.value; }}><Zap size={13} /></IconButton>}
        <IconButton small label="Full width" active={size === "full"} onClick={() => setSize("full")}><Laptop size={14} /></IconButton>
        <IconButton small label="Tablet width" active={size === "tablet"} onClick={() => setSize("tablet")}><Tablet size={13} /></IconButton>
        <IconButton small label="Phone width" active={size === "phone"} onClick={() => setSize("phone")}><Smartphone size={13} /></IconButton>
        <IconButton small label="Open in browser" onClick={() => void attempt(() => call("preview:external", url.value))}><ExternalLink size={13} /></IconButton>
        <IconButton small label="Close preview" onClick={() => { layout.preview.value = false; }}><X size={14} /></IconButton>
      </header>
      <div class="frame-host">{url.value && <iframe key={`${url.value}#${reloads.value}`} ref={frame} src={url.value} title="Page preview" sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-popups" style={width ? { width: `${width}px`, maxWidth: "100%" } : undefined} />}</div>
      {messages.value.length > 0 && <footer class="console">
        <div class="console-head"><button onClick={() => setShowLog(!showLog)} aria-expanded={showLog}>{errors.length ? <span class="error-text"><CircleAlert size={13} />{errors.length} {errors.length === 1 ? "error" : "errors"}</span> : <span>Console</span>}<small>{messages.value.length} {messages.value.length === 1 ? "message" : "messages"}</small></button><span class="grow" />
          {errors.length > 0 && <button class="btn small" onClick={() => void askAbout(`The page preview reports these errors. Find the cause and fix it:\n\n${errors.slice(-10).map((e) => `- ${e.text}`).join("\n")}`, "agent")}><Sparkles size={12} />Fix with AI</button>}
          <IconButton small label="Clear console" onClick={() => { messages.value = []; }}><Trash2 size={12} /></IconButton></div>
        {showLog && <div class="console-log">{messages.value.map((m) => <pre class={m.level}>{m.text}</pre>)}</div>}
      </footer>}
    </section>
  );
}
