import { useState } from "preact/hooks";
import { ChevronDown, ChevronRight, Plus, Trash2 } from "lucide-preact";
import { activeProvider, CLAUDE_CODE, personaOf, statusOf } from "../ais";
import { busy, chat, chats, deleteChat, enterAi, newChat, openChat } from "../chat/store";
import { run } from "../commands";
import { layout, settings } from "../state";
import { Avatar } from "../ui/Avatar";
import { attempt, IconButton } from "../ui/overlays";

/** The AIs, each with its own chats beneath it. Ones that still need setting up stay out of the way. */
export function Chats() {
  const [more, setMore] = useState(false);
  const active = activeProvider.value, code = layout.claudeCode.value;
  const all = settings.value?.providers ?? [], shown = all.filter((p) => p.id === active?.id || statusOf(p).ready), rest = all.filter((p) => !shown.includes(p));
  const row = (p: (typeof all)[number]) => {
    const persona = personaOf(p), status = statusOf(p), on = !code && p.id === active?.id, mine = on ? chats.value.filter((c) => c.provider === p.id) : [];
    return (
      <li key={p.id}>
        <button class={`ai-row ${on ? "active" : ""}`} aria-pressed={on} title={status.text} onClick={() => void attempt(() => enterAi(p.id))}><Avatar of={persona} live={busy.value && p.id === active?.id} /><b>{persona.name}</b>{!status.ready && <small>{status.text}</small>}</button>
        {on && <ul class="chat-list">
          <li><button onClick={() => void attempt(newChat)} disabled={!chat.value}><Plus size={13} /><span>New chat</span></button></li>
          {mine.map((c) => <li key={c.id} class={`saved ${c.id === chat.value?.id ? "active" : ""}`}><button title={c.title} onClick={() => void attempt(() => openChat(c.id))}><span>{c.title}</span></button><IconButton small label={`Delete chat ${c.title}`} onClick={() => void attempt(() => deleteChat(c))}><Trash2 size={12} /></IconButton></li>)}
        </ul>}
      </li>
    );
  };
  return (
    <div class="scroll">
      <ul class="roster">
        <li><button class={`ai-row ${code ? "active" : ""}`} aria-pressed={code} onClick={() => run("claude.code")}><Avatar of={CLAUDE_CODE} /><b>Claude Code</b></button></li>
        {shown.map(row)}
        {rest.length > 0 && <li><button class="ai-row more" aria-expanded={more} onClick={() => setMore(!more)}>{more ? <ChevronDown size={14} /> : <ChevronRight size={14} />}<b>More AIs</b></button></li>}
        {more && rest.map(row)}
      </ul>
    </div>
  );
}
