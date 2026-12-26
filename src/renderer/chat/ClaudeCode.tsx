import { useEffect, useRef, useState } from "preact/hooks";
import { ChevronDown, Square } from "lucide-preact";
import { call } from "../api";
import { CLAUDE_CODE, personaOf, statusOf } from "../ais";
import { claudeSession, held, runInTerminal, startClaude, stopClaude } from "../panels/terminal-store";
import { rosterOpen, settings } from "../state";
import { Avatar } from "../ui/Avatar";
import { attempt, IconButton, openMenu, toastError } from "../ui/overlays";
import { enterAi } from "./store";

const INSTALL = "curl -fsSL https://claude.ai/install.sh | bash";

/** The user's own Claude Code, full size, able to operate the window around it. */
export function ClaudeCode() {
  const host = useRef<HTMLDivElement>(null);
  const [installed, setInstalled] = useState<boolean | null>(null), [starting, setStarting] = useState(false);
  const session = claudeSession.value, running = !!session && !session.exited, away = !!session && held.value.has(session.id);
  useEffect(() => {
    const look = () => { call("claude:status").then((s) => setInstalled(!!s.path), toastError); };
    look(); addEventListener("focus", look);
    return () => removeEventListener("focus", look);
  }, []);
  useEffect(() => {
    const el = host.current;
    if (!session || !el) return;
    el.replaceChildren(session.element);
    if (!session.term.element) session.term.open(session.element);
    const fit = () => { if (!away && el.clientWidth > 40 && el.clientHeight > 20) session.fit.fit(); };
    fit(); session.term.focus();
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    return () => observer.disconnect();
  }, [session?.id, away]);
  const start = async (resume: boolean) => { setStarting(true); await attempt(() => startClaude(resume)); setStarting(false); };
  const switchAi = (e: MouseEvent) => openMenu(e, [{ label: "✓ Claude Code", hint: "Your Claude account", run: () => {} }, ...(settings.value?.providers ?? []).map((x) => ({ label: personaOf(x).name, hint: statusOf(x).text, run: () => void attempt(() => enterAi(x.id)) }))]);
  return (
    <section class={`panel chat claude-code ${session ? "" : "fresh"} ${rosterOpen.value ? "named" : ""}`} aria-label="Claude Code" style={{ "--ai": CLAUDE_CODE.color }}>
      <header class="panel-head"><button class="who" onClick={switchAi} title="Switch to another AI"><Avatar of={CLAUDE_CODE} live={running} /><h2>Claude Code</h2><ChevronDown size={12} /></button>{rosterOpen.value && session && <span class="chat-title">Claude Code</span>}<span class="grow" />
        {session && <IconButton label="End Claude Code" onClick={stopClaude}><Square size={13} /></IconButton>}</header>
      {away && <p class="held">Claude Code is open on your phone, so it has the phone's size.</p>}
      {session ? <div class="term-host" ref={host} /> : (
        <div class="messages"><div class="chat-empty">
          <div class="intro"><Avatar of={CLAUDE_CODE} size={34} /><div><h1>Claude Code</h1><p>{CLAUDE_CODE.about}</p></div></div>
          {installed === false && <div class="setup"><b>Claude Code is not installed yet</b><p>This puts Anthropic's install command in the terminal. Press Enter there to run it, then come back here.</p><pre>{INSTALL}</pre><div class="row"><button class="btn small primary" onClick={() => void attempt(() => runInTerminal(INSTALL, false))}>Put it in the terminal</button></div></div>}
          {installed && <div class="row"><button class="btn primary" disabled={starting} onClick={() => void start(false)}>Start Claude Code</button><button class="btn" disabled={starting} onClick={() => void start(true)}>Continue last session</button></div>}
        </div></div>
      )}
    </section>
  );
}
