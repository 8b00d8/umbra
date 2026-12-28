import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { signal } from "@preact/signals";
import { findIn, markIn } from "../../shared/find";
import { approvals, items } from "./store";
import type { Item } from "./store";

/** The whole conversation with every line, to read and to search. */
export const record = signal(false);
const KEYS: [string, string][] = [["/", "search"], ["n  N", "next, previous match"], ["{  }", "previous, next message of yours"], ["j k ↓ ↑", "scroll"], ["g  G", "top, bottom"], ["ctrl+d ctrl+u", "half a page"], ["space  b", "a page"], ["q  esc", "back to the chat"]];
const stamp = (t: number) => new Date(t).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export function Record({ keyName, row }: { keyName: string; row(item: Item, last: boolean): preact.ComponentChildren }) {
  const el = useRef<HTMLDivElement>(null), input = useRef<HTMLInputElement>(null), [typing, setTyping] = useState(false), [query, setQuery] = useState(""), [help, setHelp] = useState(false), [hit, setHit] = useState({ at: -1, of: 0 }), list = items.value;
  const go = (q: string, step: number, from = hit.at) => {
    const found = findIn(el.current!, q), top = el.current!.getBoundingClientRect().top;
    const at = !found.length ? -1 : step ? (from + step + found.length) % found.length : Math.max(0, found.findIndex((r) => r.getBoundingClientRect().bottom > top)); // the first one from here on
    markIn(el.current!, found, at); setHit({ at, of: found.length });
  };
  const close = () => { record.value = false; };
  useLayoutEffect(() => { const box = el.current!; box.scrollTop = 1e9; box.focus(); return () => markIn(box, [], -1); }, []);
  useLayoutEffect(() => { if (typing) input.current?.focus(); else el.current?.focus(); }, [typing]);
  useLayoutEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!el.current || e.metaKey || e.altKey || e.isComposing) return;
      const box = el.current!, line = 60, page = box.clientHeight * 0.9, t = e.target as HTMLElement;
      if (t !== input.current && t !== document.body && !box.parentElement!.contains(t)) return; // a file or a terminal is in use
      if (t === input.current) {
        if (e.key === "Enter") setTyping(false); else if (e.key === "Escape") { setTyping(false); setQuery(""); go("", 0); } else return;
        e.preventDefault(); return;
      }
      const jump = (down: boolean) => { const top = box.getBoundingClientRect().top + 8, said = [...box.querySelectorAll<HTMLElement>(".said")], to = down ? said.find((s) => s.getBoundingClientRect().top > top + 2) : said.findLast((s) => s.getBoundingClientRect().top < top - 2); if (to) box.scrollTop += to.getBoundingClientRect().top - top; };
      if (e.ctrlKey) { if (e.key === "d") box.scrollTop += page / 2; else if (e.key === "u") box.scrollTop -= page / 2; else if (e.key === "c") close(); else return; }
      else if (e.key === "/") { setQuery(""); setTyping(true); }
      else if (e.key === "n" || e.key === "N") { if (query) go(query, e.key === "n" ? 1 : -1); }
      else if (e.key === "j" || e.key === "ArrowDown") box.scrollTop += line; else if (e.key === "k" || e.key === "ArrowUp") box.scrollTop -= line;
      else if (e.key === "g" || e.key === "Home") box.scrollTop = 0; else if (e.key === "G" || e.key === "End") box.scrollTop = 1e9;
      else if (e.key === "}" || e.key === "{") jump(e.key === "}");
      else if ((e.key === " " && !e.shiftKey) || e.key === "PageDown") box.scrollTop += page; else if (e.key === "b" || e.key === " " || e.key === "PageUp") box.scrollTop -= page;
      else if (e.key === "?") setHelp(!help); else if (e.key === "q" || e.key === "Escape") close();
      else return;
      e.preventDefault();
    };
    addEventListener("keydown", onKey); return () => removeEventListener("keydown", onKey);
  });
  return <div class="record" role="region" aria-label="Full record">
    <div class="messages" ref={el} tabIndex={-1}>{list.map((item, i) => <div key={i}>{item.kind === "user" && item.at && <small class="stamp">{stamp(item.at)}{item.model && ` · ${item.model}`}</small>}{row(item, i === list.length - 1)}</div>)}{!list.length && <p class="note">Nothing was said yet.</p>}</div>
    <div class="record-bar">
      {help && <div class="help">{KEYS.map(([k, t]) => <span key={k}><b>{k}</b>{t}</span>)}</div>}
      {typing ? <label><i>/</i><input ref={input} value={query} aria-label="Search the record" spellcheck={false} onInput={(e) => { setQuery(e.currentTarget.value); go(e.currentTarget.value, 0); }} /></label> : <b>Full record</b>}
      {query && <span role="status">{hit.of ? `${hit.at + 1} of ${hit.of}` : "not found"}</span>}
      <span class="grow" />
      {approvals.value.length > 0 && <button class="warn" onClick={close}>The AI needs your answer</button>}
      {!typing && <><button onClick={() => { setQuery(""); setTyping(true); }}>/ search</button>{query && <><button aria-label="Previous match" onClick={() => go(query, -1)}>N</button><button aria-label="Next match" onClick={() => go(query, 1)}>n</button></>}<button onClick={() => setHelp(!help)}>? keys</button><button onClick={close}>{keyName} to go back</button></>}
    </div></div>;
}
