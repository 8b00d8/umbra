import { useState } from "preact/hooks";
import { ChevronDown, ChevronRight, Ellipsis, Plus } from "lucide-preact";
import type { ChatMeta } from "../../shared/types";
import { activeProvider, CLAUDE_CODE, personaOf, statusOf } from "../ais";
import { busy, chat, chatMenu, chats, enterAi, newChat, openChat } from "../chat/store";
import { run } from "../commands";
import { layout, settings } from "../state";
import { Avatar } from "../ui/Avatar";
import { attempt, IconButton, openMenu } from "../ui/overlays";

function age(time: number): string {
  const days = Math.floor((new Date().setHours(0, 0, 0, 0) - new Date(time).setHours(0, 0, 0, 0)) / 86400000);
  return days <= 0 ? "Today" : days === 1 ? "Yesterday" : days < 8 ? "Previous 7 days" : "Older";
}

/** The AIs, and the chats of the one in use. AIs that still need setting up stay out of the way. */
export function Chats() {
  const [more, setMore] = useState(false), [filter, setFilter] = useState("");
  const active = activeProvider.value, code = layout.claudeCode.value;
  const all = settings.value?.providers ?? [], shown = all.filter((p) => p.id === active?.id || statusOf(p).ready), rest = all.filter((p) => !shown.includes(p));
  const row = (p: (typeof all)[number]) => {
    const persona = personaOf(p), status = statusOf(p), on = !code && p.id === active?.id;
    return <li key={p.id}><button class={`ai-row ${on ? "active" : ""}`} aria-pressed={on} title={status.text} onClick={() => void attempt(() => enterAi(p.id))}><Avatar of={persona} live={busy.value && p.id === active?.id} /><b>{persona.name}</b>{!status.ready && <small>{status.text}</small>}</button></li>;
  };
  const mine = code ? [] : chats.value.filter((c) => c.provider === active?.id), found = mine.filter((c) => c.title.toLowerCase().includes(filter.trim().toLowerCase()));
  const groups = new Map<string, ChatMeta[]>();
  for (const c of found) groups.set(age(c.updated), [...groups.get(age(c.updated)) ?? [], c]);
  return (
    <div class="scroll">
      <h2 class="group">AIs</h2>
      <ul class="roster">
        <li><button class={`ai-row ${code ? "active" : ""}`} aria-pressed={code} onClick={() => run("claude.code")}><Avatar of={CLAUDE_CODE} /><b>Claude Code</b></button></li>
        {shown.map(row)}
        {more && rest.map(row)}
        {rest.length > 0 && <li><button class="ai-row more" aria-expanded={more} onClick={() => setMore(!more)}>{more ? <ChevronDown size={14} /> : <ChevronRight size={14} />}{more ? "Show less" : `${rest.length} not set up`}</button></li>}
      </ul>
      {active && !code && <>
        <h2 class="group">Chats<IconButton small label="New chat" disabled={!chat.value} onClick={() => void attempt(newChat)}><Plus size={14} /></IconButton></h2>
        {mine.length > 7 && <input class="field chat-filter" value={filter} aria-label="Filter chats" placeholder="Filter chats" onInput={(e) => setFilter(e.currentTarget.value)} />}
        {!found.length && <p class="hint">{mine.length ? "No chat matches." : `No chats with ${personaOf(active).name} in this folder yet.`}</p>}
        <ul class="chat-list">{[...groups].map(([label, list]) => <li key={label}><h3>{label}</h3><ul>{list.map((c) => (
          <li key={c.id} class={`saved ${c.id === chat.value?.id ? "active" : ""}`} onContextMenu={(e) => openMenu(e, chatMenu(c))}><button title={c.title} onClick={() => void attempt(() => openChat(c.id))}><span>{c.title}</span></button><IconButton small label={`Options for ${c.title}`} onClick={(e) => openMenu(e, chatMenu(c))}><Ellipsis size={14} /></IconButton></li>))}</ul></li>)}</ul>
      </>}
    </div>
  );
}
