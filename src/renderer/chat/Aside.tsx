import { useLayoutEffect, useRef } from "preact/hooks";
import { signal } from "@preact/signals";
import { call, on } from "../api";
import { copy } from "./actions";
import { Markdown } from "./Markdown";
import { busy, focusRequest } from "./store";
import { activeProvider } from "../ais";
import { isLocal } from "./models";

/** A question on the side, asked with /btw. It is not part of the chat. */
export const aside = signal<{ id: string; question: string; text: string; done: boolean; error?: string } | null>(null);
export function askAside(question: string): void {
  closeAside();
  const id = crypto.randomUUID(); aside.value = { id, question, text: "", done: false };
  call("ai:aside", id, question).catch((e) => { if (aside.value?.id === id) aside.value = { ...aside.value, done: true, error: (e as Error).message }; });
}
export function closeAside(): void { const a = aside.value; aside.value = null; if (a && !a.done) void call("ai:asideStop", a.id).catch(() => {}); }
on("aside", (e) => { const a = aside.value; if (a && a.id === e.id) aside.value = { ...a, text: a.text + (e.text ?? ""), done: !!e.done, error: e.error }; });

export function Aside() {
  const a = aside.value!, el = useRef<HTMLDivElement>(null), body = useRef<HTMLDivElement>(null), p = activeProvider.value;
  useLayoutEffect(() => { el.current?.focus(); }, [a.id]);
  const close = () => { closeAside(); focusRequest.value++; };
  const onKey = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") body.current!.scrollTop += e.key === "ArrowDown" ? 40 : -40;
    else if (e.key === "c" && a.text) copy(a.text);
    else if (e.key === "Escape" || ((e.key === " " || e.key === "Enter") && a.done)) close();
    else return;
    e.preventDefault(); e.stopPropagation();
  };
  return <div class="picker aside" role="dialog" aria-label="On the side" tabIndex={-1} ref={el} onKeyDown={onKey}>
    <b>/btw {a.question}</b>
    <div class="aside-text" ref={body}>{a.text ? <Markdown text={a.text} /> : !a.error && <p>{busy.value && p && isLocal(p) ? "It answers after the step it is on…" : "Thinking…"}</p>}{a.error && <p class="error-text">{a.error}</p>}</div>
    <small class="foot"><button onClick={close}>Esc to close</button>{a.text && <> · <button onClick={() => copy(a.text)}>c to copy</button></>} · not part of the chat</small></div>;
}
