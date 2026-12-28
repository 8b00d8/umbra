import type { Think, AgentEvent, Change, ChatItem, GroupRound } from "./types";

/** Adds one agent event to the visible conversation. Shared, so what is saved is exactly what was shown. */
export function applyEvent(list: ChatItem[], e: AgentEvent): void {
  const last = list.at(-1);
  const patch = (id: string, change: (t: Extract<ChatItem, { kind: "tool" }>) => Partial<ChatItem>) => {
    const at = list.findLastIndex((i) => i.kind === "tool" && i.id === id);
    if (at >= 0) list[at] = { ...list[at], ...change(list[at] as Extract<ChatItem, { kind: "tool" }>) } as ChatItem;
  };
  if (last?.kind === "thinking" && last.at && !last.ms && e.type !== "thinking" && e.type !== "usage") list[list.length - 1] = { ...last, ms: Math.max(1, Date.now() - last.at) };
  switch (e.type) {
    case "text": case "thinking":
      if (last?.kind === e.type) list[list.length - 1] = { ...last, text: last.text + e.delta } as ChatItem;
      else list.push(e.type === "thinking" ? { kind: "thinking", text: e.delta, at: Date.now() } : { kind: "text", text: e.delta });
      break;
    case "understood": { const at = list.findLastIndex((i) => i.kind === "user"); if (at >= 0) list[at] = { ...list[at], understood: { intent: e.intent, sure: e.sure, ...(e.chosen && { chosen: true }) } } as ChatItem; break; }
    case "notice": list.push({ kind: "notice", text: e.text }); break;
    case "image": list.push({ kind: "image", path: e.path, caption: e.caption }); break;
    case "tool-start": list.push({ kind: "tool", id: e.id, name: e.name, title: e.title, status: "running", summary: "", output: "", at: Date.now() }); break;
    case "tool-output": patch(e.id, (t) => ({ output: (t.output + e.chunk).slice(-20000) })); break;
    case "tool-end": patch(e.id, (t) => ({ status: e.status, title: e.title, summary: e.summary, ...(t.at && { ms: Math.max(1, Date.now() - t.at) }) })); break;
    case "end":
      for (let i = 0; i < list.length; i++) { const t = list[i]!; if (t.kind === "tool" && t.status === "running") list[i] = { ...t, status: "cancelled", summary: "Cancelled" }; }
      if (e.reason === "done" && e.ms) list.push({ kind: "took", ms: e.ms, tokens: e.tokens ?? 0 });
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
    if (i.kind === "thinking" || i.kind === "took") continue;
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

type ToolItem = Extract<ChatItem, { kind: "tool" }>;
export const isEdit = (item: ToolItem): boolean => ["edit_file", "write_file", "delete_file"].includes(item.name);
/** A step as a call: what was done, and with what. "Edit src/app.ts" is ["Edit", "src/app.ts"]. */
export function callOf({ name, title }: { name: string; title: string }): [string, string] {
  if (name === "run_command") return ["Run", title];
  if (name === "web_search") return ["Search web", title.replace(/^Search the web: /, "")];
  if (name === "search") return ["Search", title.replace(/^Search "?|"$/g, "")];
  const named = /^(\w+): ([\s\S]+)$/.exec(title) ?? (/^(read_file|read_page|open_file|show_image|edit_file|write_file|delete_file|ask_ai)$/.test(name) ? /^(\w+) ([\s\S]+)$/.exec(title) : name === "list_files" ? /^(List files) ([\s\S]+)$/.exec(title) : name === "control_app" ? /^(Open|Quit|Show|Hide|Preview|Set) ([\s\S]+)$/.exec(title) : null);
  return named ? [named[1]!, named[2]!] : [title, ""];
}
/** The edit that a step made. Several steps can edit the same file, so they are matched in their order. */
export function changeOf(item: ToolItem, items: ChatItem[], changes: Change[]): Change | undefined {
  if (!isEdit(item) || item.status !== "ok") return undefined;
  const path = item.title.replace(/^\w+ /, ""), at = items.indexOf(item), start = items.findLastIndex((i, n) => n < at && i.kind === "user"), next = items.findIndex((i, n) => n > at && i.kind === "user");
  const user = items[start], turn = user?.kind === "user" ? user.turn : undefined;
  const steps = items.slice(start + 1, next < 0 ? undefined : next).filter((i): i is ToolItem => i.kind === "tool" && isEdit(i) && i.status === "ok" && i.title.replace(/^\w+ /, "") === path);
  const made = changes.filter((c) => c.path === path && c.turn === turn), n = steps.indexOf(item);
  return made.length === steps.length ? made[n] : n === steps.length - 1 ? made.at(-1) : undefined;
}
/** "Added 3 lines, removed 1" */
export function sizeOf(c: Change): string {
  const lines = (n: number) => `${n} ${n === 1 ? "line" : "lines"}`, parts = [c.additions && `added ${lines(c.additions)}`, c.deletions && `removed ${c.additions ? c.deletions : lines(c.deletions)}`].filter(Boolean).join(", ");
  return (c.kind === "delete" ? "deleted the file" : parts || "no lines changed").replace(/^./, (x) => x.toUpperCase()) + (c.state === "pending" ? ". Waits for you" : c.state === "applied" ? "" : `. ${c.state === "rejected" ? "You rejected it" : "Undone"}`);
}

/** How a local model thinks: what the button says, and what it means. */
export const THINKS: Record<Think, [string, string]> = {
  auto: ["Thinks if needed", "Thinks when a message is hard and answers the rest right away"],
  always: ["Thinks first", "Always thinks before it answers: better on hard work, slower"],
  never: ["Fast", "Never thinks first: fastest, with more mistakes on hard work"],
};
export const NEXT_THINK: Record<Think, Think> = { auto: "always", always: "never", never: "auto" };
