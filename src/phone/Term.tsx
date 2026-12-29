import { useEffect, useRef, useState } from "preact/hooks";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, CornerDownLeft } from "lucide-preact";
import type { ComponentChildren } from "preact";
import { colorsNow, look } from "../shared/theme";
import { listen, type Stream } from "./stream";
import { PhotoButton } from "./PhotoButton";
import { attempt, call, currentProject } from "./store";

const THEME = {
  background: "#000000", foreground: "#d0d0dc", cursor: "#a78bfa", cursorAccent: "#000000", selectionBackground: "#6d4bd066",
  black: "#1a1a22", red: "#f0717a", green: "#7fd08c", yellow: "#e5c07b", blue: "#7aa2f7", magenta: "#b794f6", cyan: "#6cc7dc", white: "#d0d0dc",
  brightBlack: "#62627a", brightRed: "#ff8f97", brightGreen: "#9fe3aa", brightYellow: "#f3d79b", brightBlue: "#9dbcff", brightMagenta: "#cdb2ff", brightCyan: "#94def0", brightWhite: "#ffffff",
};
const KEYS: [string, string, ComponentChildren?][] = [["Escape", "\x1b", "esc"], ["Tab", "\t", "tab"], ["Shift Tab", "\x1b[Z", "⇧tab"], ["Up", "\x1b[A", <ArrowUp size={16} />], ["Down", "\x1b[B", <ArrowDown size={16} />], ["Left", "\x1b[D", <ArrowLeft size={16} />], ["Right", "\x1b[C", <ArrowRight size={16} />], ["Control C", "\x03", "^C"]];

/** The size a terminal gets on this screen, so that its first line already fits. */
export const room = (): [number, number] => [Math.max(20, Math.floor((innerWidth - 20) / 7.2)), 30];

/** A terminal of the Mac. Reading happens above, typing in a normal text field, which suits a phone's keyboard. */
export function Term({ id, hint, claude }: { id: string; hint: string; claude?: boolean }) {
  const host = useRef<HTMLDivElement>(null), [text, setText] = useState(""), [closed, setClosed] = useState(false);
  useEffect(() => {
    const el = host.current!; let source: Stream | null = null, size = "", wait = 0, again = 0;
    const term = new Terminal({ theme: colorsNow(THEME), minimumContrastRatio: look.value.light ? 4.5 : 1, fontFamily: '"JetBrains Mono Variable", ui-monospace, Menlo, monospace', fontSize: 12, lineHeight: 1.2, scrollback: 5000, disableStdin: true, cursorBlink: false }), fit = new FitAddon();
    term.loadAddon(fit); term.open(el);
    const join = () => {
      fit.fit();
      const now = `${term.cols}x${term.rows}`;
      if (source && now === size) return;
      size = now; source?.close(); clearTimeout(again);
      if (document.hidden) return;
      let first = true;
      const mine: Stream = source = listen(`/api/term?project=${encodeURIComponent(currentProject())}&id=${encodeURIComponent(id)}&cols=${term.cols}&rows=${term.rows}`, ([event, payload]) => {
        if (event === "term:exit") { setClosed(true); mine.close(); return; }
        if (first) { first = false; term.reset(); }
        term.write(payload.data);
      }, () => { if (mine === source) { source = null; again = window.setTimeout(join, 1500); } });
    };
    const observer = new ResizeObserver(() => { clearTimeout(wait); wait = window.setTimeout(join, 150); });
    observer.observe(el);
    // Letters are measured again once the right font is here. Until then lines would end in the wrong place.
    void document.fonts.load('12px "JetBrains Mono Variable"').then(() => { if (!el.isConnected) return; term.options.fontFamily = "monospace"; term.options.fontFamily = '"JetBrains Mono Variable", ui-monospace, Menlo, monospace'; join(); }, () => {});
    // Swiping scrolls through what was printed.
    let y = 0, rest = 0;
    const start = (e: TouchEvent) => { y = e.touches[0]!.clientY; rest = 0; };
    const move = (e: TouchEvent) => { const next = e.touches[0]!.clientY, line = el.clientHeight / term.rows; rest += y - next; y = next; const n = Math.trunc(rest / line); if (n) { term.scrollLines(n); rest -= n * line; } e.preventDefault(); };
    el.addEventListener("touchstart", start, { passive: true }); el.addEventListener("touchmove", move, { passive: false });
    const back = () => { size = ""; if (document.hidden) { source?.close(); source = null; clearTimeout(again); } else join(); };
    document.addEventListener("visibilitychange", back);
    return () => { observer.disconnect(); clearTimeout(wait); clearTimeout(again); document.removeEventListener("visibilitychange", back); source?.close(); source = null; term.dispose(); };
  }, [id]);
  // One after the other, so that keys never overtake each other.
  const line = useRef<Promise<unknown>>(Promise.resolve());
  const type = (data: string) => { line.current = line.current.then(() => attempt(() => call("term:write", id, data))); };
  const enter = () => {
    if (text) { type(text.includes("\n") ? `\x1b[200~${text}\x1b[201~` : text); line.current = line.current.then(() => new Promise((r) => setTimeout(r, 80))); }
    type("\r"); setText("");
  };
  return <div class="term">
    <div class="screen" ref={host} />
    {closed ? <p class="closed">This has ended.</p> : <>
      <div class="keys">{KEYS.map(([name, data, label]) => <button key={name} aria-label={name} onClick={() => type(data)}>{label}</button>)}</div>
      <form class="line" onSubmit={(e) => { e.preventDefault(); enter(); }}>{claude ? <PhotoButton onPhoto={(path) => setText((t) => `${t}${t && !t.endsWith(" ") ? " " : ""}@${path} `)} /> : <span>&gt;</span>}<textarea rows={Math.min(5, text.split("\n").length)} aria-label={hint} placeholder={hint} value={text} autocapitalize="off" autocorrect="off" autocomplete="off" spellcheck={false} enterkeyhint="send" onInput={(e) => setText(e.currentTarget.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); enter(); } }} />
        <button aria-label="Enter"><CornerDownLeft size={18} /></button></form>
    </>}
  </div>;
}
