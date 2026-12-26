import type { AgentEvent, ChatItem, GroupRound } from "./types";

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

/** A group chat in the form of an ordinary one, for exporting. */
export const groupItems = (rounds: GroupRound[]): ChatItem[] => rounds.flatMap((r): ChatItem[] => [
  { kind: "user", text: r.question, attachments: [] },
  ...[...r.answers, ...(r.best ? [{ ...r.best, name: `Combined by ${r.best.name}` }] : [])].map((a): ChatItem => ({ kind: "text", text: `### ${a.name}\n\n${a.state === "done" ? a.text : a.error ?? "Stopped"}` }))]);

/** A chat as a readable document. */
export function toMarkdown(title: string, ai: string, items: ChatItem[]): string {
  const out = [`# ${title}`];
  let speaker = "";
  for (const i of items) {
    const who = i.kind === "user" ? "You" : ai;
    if (i.kind === "thinking") continue;
    if (who !== speaker) { out.push(`## ${who}`); speaker = who; }
    if (i.kind === "user") { if (i.attachments.length) out.push(`Attached: ${i.attachments.map((a) => `\`${a.path}\``).join(", ")}`); out.push(i.text); }
    else if (i.kind === "text") out.push(i.text.trim());
    else if (i.kind === "notice") out.push(`> ${i.text}`);
    else if (i.kind === "image") out.push(`Image: \`${i.path}\`${i.caption ? ` (${i.caption})` : ""}`);
    else if (i.kind === "tool") out.push(`- ${i.title}${i.status === "ok" ? "" : ` (${i.summary || i.status})`}`);
    else out.push(`> ${i.message ?? (i.reason === "cancelled" ? "Stopped" : i.reason)}`);
  }
  return out.filter(Boolean).join("\n\n").replace(/(^- .*)\n\n(?=- )/gm, "$1\n") + "\n";
}
