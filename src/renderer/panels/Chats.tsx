import { MessageSquarePlus, Trash2 } from "lucide-preact";
import { activeProvider, CLAUDE_CODE, personaOf, statusOf } from "../ais";
import { busy, chat, chats, deleteChat, enterAi, newChat, openChat } from "../chat/store";
import { run } from "../commands";
import { layout, settings } from "../state";
import { Avatar } from "../ui/Avatar";
import { attempt, IconButton } from "../ui/overlays";

function when(time: number): string {
  const days = Math.floor((new Date().setHours(0, 0, 0, 0) - new Date(time).setHours(0, 0, 0, 0)) / 86400000);
  return days <= 0 ? new Date(time).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : days === 1 ? "Yesterday" : new Date(time).toLocaleDateString([], { month: "short", day: "numeric" });
}

/** Every AI with its own chats. */
export function Chats() {
  const active = activeProvider.value, code = layout.claudeCode.value;
  const mine = chats.value.filter((c) => c.provider === active?.id);
  return (
    <>
      <header class="panel-head"><h2>AIs</h2></header>
      <div class="scroll">
        <ul class="roster">
          <li><button class={code ? "active" : ""} aria-pressed={code} onClick={() => run("claude.code")}><Avatar of={CLAUDE_CODE} /><span><b>Claude Code</b><small>Your Claude account</small></span></button></li>
          {(settings.value?.providers ?? []).map((p) => {
            const persona = personaOf(p), status = statusOf(p), on = !code && p.id === active?.id;
            return <li key={p.id}><button class={on ? "active" : ""} aria-pressed={on} onClick={() => void attempt(() => enterAi(p.id))}><Avatar of={persona} live={busy.value && p.id === active?.id} /><span><b>{persona.name}</b><small class={status.ready ? "" : "faint"}>{status.text}</small></span></button></li>;
          })}
        </ul>
        {active && !code && <>
          <header class="panel-head"><h2>{personaOf(active).name}'s chats</h2><span class="grow" /><IconButton small label="Start a new chat" onClick={() => void attempt(newChat)}><MessageSquarePlus size={14} /></IconButton></header>
          {!mine.length && <p class="hint">Chats with {personaOf(active).name} in this folder are kept here.</p>}
          <ul class="chat-list">{mine.map((c) => <li key={c.id} class={c.id === chat.value?.id ? "active" : ""}><button title={c.title} onClick={() => void attempt(() => openChat(c.id))}><span>{c.title}</span><small>{when(c.updated)}</small></button><IconButton small label={`Delete chat ${c.title}`} onClick={() => void attempt(() => deleteChat(c))}><Trash2 size={12} /></IconButton></li>)}</ul>
        </>}
      </div>
    </>
  );
}
