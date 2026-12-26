import type { AgentEvent, ChatItem } from "./types";

/** Adds one agent event to the visible conversation. Shared, so what is saved is exactly what was shown. */
export function applyEvent(list: ChatItem[], e: AgentEvent): void {
  const last = list.at(-1);
  const patch = (id: string, change: (t: Extract<ChatItem, { kind: "tool" }>) => Partial<ChatItem>) => {
    const at = list.findLastIndex((i) => i.kind === "tool" && i.id === id);
    if (at >= 0) list[at] = { ...list[at], ...change(list[at] as Extract<ChatItem, { kind: "tool" }>) } as ChatItem;
  };
  switch (e.type) {
    case "text": case "thinking":
      if (last?.kind === e.type) list[list.length - 1] = { ...last, text: last.text + e.delta } as ChatItem;
      else list.push({ kind: e.type, text: e.delta });
      break;
    case "notice": list.push({ kind: "notice", text: e.text }); break;
    case "image": list.push({ kind: "image", path: e.path, caption: e.caption }); break;
    case "tool-start": list.push({ kind: "tool", id: e.id, name: e.name, title: e.title, status: "running", summary: "", output: "" }); break;
    case "tool-output": patch(e.id, (t) => ({ output: (t.output + e.chunk).slice(-20000) })); break;
    case "tool-end": patch(e.id, () => ({ status: e.status, title: e.title, summary: e.summary })); break;
    case "end":
      for (let i = 0; i < list.length; i++) { const t = list[i]!; if (t.kind === "tool" && t.status === "running") list[i] = { ...t, status: "cancelled", summary: "Cancelled" }; }
      if (e.reason !== "done") list.push({ kind: "end", reason: e.reason, message: e.message });
  }
}
