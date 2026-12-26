import { useEffect, useRef } from "preact/hooks";
import { Plus, SquareTerminal, X } from "lucide-preact";
import { layout } from "../state";
import { attempt, IconButton } from "../ui/overlays";
import { activeSession, closeTerminal, held, newTerminal, sessions } from "./terminal-store";

export function TerminalPanel() {
  const host = useRef<HTMLDivElement>(null);
  const id = activeSession.value, away = !!id && held.value.has(id);
  useEffect(() => { if (!sessions.value.length) void attempt(newTerminal); }, []);
  useEffect(() => {
    const s = sessions.value.find((x) => x.id === id), el = host.current!;
    if (!s) return;
    el.replaceChildren(s.element);
    if (!s.term.element) s.term.open(s.element);
    const fit = () => { if (!away && el.clientWidth > 40 && el.clientHeight > 20) s.fit.fit(); };
    fit(); s.term.focus();
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    return () => observer.disconnect();
  }, [id, away]);
  return (
    <section class="panel terminal" aria-label="Terminal">
      <header class="panel-head"><div class="term-tabs">
        {sessions.value.map((s, i) => <div class={`term-tab ${s.id === id ? "active" : ""}`} key={s.id}><button onClick={() => { activeSession.value = s.id; }}><SquareTerminal size={13} />{s.title}{sessions.value.length > 1 && ` ${i + 1}`}{s.exited && " (exited)"}</button><button aria-label={`Close terminal ${i + 1}`} onClick={() => closeTerminal(s.id)}><X size={12} /></button></div>)}
      </div><IconButton small label="New terminal" onClick={() => void attempt(newTerminal)}><Plus size={14} /></IconButton><span class="grow" /><IconButton small label="Hide terminal" onClick={() => { layout.bottom.value = false; }}><X size={14} /></IconButton></header>
      {away && <p class="held">This terminal is open on your phone, so it has the phone's size.</p>}
      <div class="term-host" ref={host} />
    </section>
  );
}
