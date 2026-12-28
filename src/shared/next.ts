import type { Change, ChatItem } from "./types";

/** What the user will probably ask for next, read from what was just done. It costs nothing, so local models do not have to be asked. */
export function nextUp(items: ChatItem[], changes: Change[], files: string[]): string | null {
  const from = items.findLastIndex((i) => i.kind === "user"), user = items[from], since = items.slice(from + 1), end = since.findLast((i) => i.kind === "end");
  if (user?.kind !== "user" || /^! /.test(user.text)) return null;
  if (end?.kind === "end") return end.reason === "error" ? "Try again" : end.reason === "step-limit" ? "Go on" : null;
  const last = since.findLast((i) => i.kind === "text"), text = last?.kind === "text" ? last.text.trim() : "";
  if (/\b(would you like|do you want|shall i|should i|want me to|may i)\b[^?]*\?\W*$/i.test(text)) return /\bor\b[^?]*\?\W*$/i.test(text) ? null : "Yes, do it";
  if (!text || /\?\W*$/.test(text)) return null; // it asked something only the user can answer
  if (changes.some((c) => c.state === "pending")) return "Explain what these edits do";
  const did = (name: string) => since.some((i) => i.kind === "tool" && i.name === name && i.status === "ok"), shown = since.some((i) => i.kind === "tool" && /^(Preview|Share)/.test(i.title));
  const edited = since.flatMap((i) => i.kind === "tool" && ["edit_file", "write_file"].includes(i.name) && i.status === "ok" ? [i.title.replace(/^\w+ /, "")] : []);
  if (edited.some((f) => /\.(html?|css)$/i.test(f)) && !shown) return "Open the page so I can see it";
  if (edited.some((f) => /\.([cm]?[jt]sx?|py|go|rs|rb|java|swift|kt|php|cs)$/i.test(f)) && !did("run_command") && files.some((f) => /(^|\/)(tests?|spec)\/|[._-](test|spec)\.|(^|\/)test_/i.test(f))) return "Run the tests";
  if (edited.length) return "Check your work once more";
  if (did("run_command") && since.some((i) => i.kind === "tool" && i.name === "run_command" && i.status === "error")) return "Fix what went wrong";
  if (since.some((i) => i.kind === "tool" && ["read_file", "list_files", "search"].includes(i.name))) return "What would you improve first?";
  return null;
}
/** One line from a model, without quotation marks or a list sign. Null when it is not usable. */
export function cleanSuggestion(text: string): string | null {
  const line = text.trim().split("\n")[0]!.replace(/^[-*>\s]+/, "").replace(/^["'“”`]+|["'“”`]+$/g, "").trim();
  return !line || line.length > 120 || /^(none|nothing|n\/a|null|empty)\.?$/i.test(line) ? null : line;
}
