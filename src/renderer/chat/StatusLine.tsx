import { useEffect } from "preact/hooks";
import { signal } from "@preact/signals";
import { call } from "../api";
import { activeProvider } from "../ais";
import { settings, workspace } from "../state";
import { powerNow } from "./commands";
import { items, memory, usage } from "./store";

const COLORS = ["var(--faint)", "var(--red)", "var(--green)", "var(--amber)", "#7aa2f7", "var(--violet)", "#6cc7dc", "var(--text)"];
/** Text with the usual colour codes of a terminal. */
function Ansi({ text }: { text: string }) {
  let style: { color?: string; fontWeight?: string; opacity?: string } = {};
  return <>{text.split(/(\x1b\[[\d;]*m)/).map((part, i) => {
    const codes = /^\x1b\[([\d;]*)m$/.exec(part)?.[1];
    if (codes === undefined) return part && <span key={i} style={{ ...style }}>{part.replace(/\x1b\[[\d;?]*[A-Za-z]|\x1b\][^\x07]*\x07/g, "")}</span>;
    for (const c of (codes || "0").split(";").map(Number)) style = c === 0 ? {} : c === 1 ? { ...style, fontWeight: "700" } : c === 2 ? { ...style, opacity: ".7" } : c === 39 ? { ...style, color: undefined } : (c >= 30 && c <= 37) || (c >= 90 && c <= 97) ? { ...style, color: COLORS[c % 10] } : style;
    return null;
  })}</>;
}
const shown = signal(""); // kept while a list or a question stands in place of the box
/** What the user's own command prints, under the message box. */
export function StatusLine() {
  const command = settings.value?.statusLine, text = shown.value, power = powerNow(), m = memory.value, u = usage.value, p = activeProvider.value;
  useEffect(() => {
    if (!command) { shown.value = ""; return; }
    let on = true;
    const t = setTimeout(() => call("status:line", { mode: power, ...(m && { used: m.used, room: m.room }), ...u }).then((line) => { if (on && line !== null) shown.value = line; }, () => { /* the old line stays */ }), 300);
    return () => { on = false; clearTimeout(t); };
  }, [command, power, m, items.value.length, p?.id, p?.model, workspace.value?.root]);
  return command && text ? <pre class="statusline" aria-label="Status line"><Ansi text={text} /></pre> : null;
}
