import { signal } from "@preact/signals";
import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { CircleAlert, CircleCheck, Info, X } from "lucide-preact";

// ---- toasts ----------------------------------------------------------------
interface Toast { id: number; kind: "info" | "ok" | "error"; text: string; action?: { label: string; run(): void } }
const toasts = signal<Toast[]>([]);
let nextId = 1;
export function toast(text: string, kind: Toast["kind"] = "info", action?: Toast["action"]): void {
  if (toasts.value.some((t) => t.text === text)) return;
  const id = nextId++;
  toasts.value = [...toasts.value.filter((t) => t.kind === "error" || t.action).slice(-2), { id, kind, text, action }];
  setTimeout(() => dismiss(id), kind === "error" || action ? 9000 : 3500);
}
/** Takes back messages that are no longer true. */
export const untoast = (test: (text: string) => boolean): void => { toasts.value = toasts.value.filter((t) => !test(t.text)); };
const dismiss = (id: number) => { toasts.value = toasts.value.filter((t) => t.id !== id); };
export const toastError = (error: unknown) => toast(error instanceof Error ? error.message : String(error), "error");
/** Runs an action and reports a failure instead of swallowing it. Resolves to whether it worked. */
export async function attempt(run: () => unknown): Promise<boolean> { try { await run(); return true; } catch (error) { toastError(error); return false; } }

// ---- dialogs ---------------------------------------------------------------
interface DialogState {
  id?: string; title: string; detail?: string; input?: { value: string; placeholder?: string };
  buttons: { label: string; value: string; kind?: "primary" | "danger" }[];
  resolve(result: { button: string; text: string } | null): void;
}
const dialog = signal<DialogState | null>(null);
function open(state: Omit<DialogState, "resolve">) {
  dialog.value?.resolve(null);
  return new Promise<{ button: string; text: string } | null>((resolve) => { dialog.value = { ...state, resolve: (r) => { dialog.value = null; resolve(r); } }; });
}
/** Closes a question that was answered elsewhere. */
export const closeDialog = (id: string): void => { if (id && dialog.value?.id === id) dialog.value.resolve(null); };
export const choose = async (title: string, detail: string, buttons: DialogState["buttons"], id?: string) => (await open({ id, title, detail, buttons }))?.button ?? null;
export const confirm = async (title: string, detail: string, label: string, danger = false, id?: string) => await choose(title, detail, [{ label, value: "yes", kind: danger ? "danger" : "primary" }], id) === "yes";
export const prompt = async (title: string, options: { value?: string; placeholder?: string; label?: string; detail?: string } = {}) =>
  (await open({ title, detail: options.detail, input: { value: options.value ?? "", placeholder: options.placeholder }, buttons: [{ label: options.label ?? "OK", value: "ok", kind: "primary" }] }))?.text.trim() || null;

function DialogView({ state }: { state: DialogState }) {
  const [text, setText] = useState(state.input?.value ?? "");
  const box = useRef<HTMLFormElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const input = box.current!.querySelector("input");
    if (input) { input.focus(); input.setSelectionRange(0, /\.[^./]+$/.test(input.value) ? input.value.lastIndexOf(".") : input.value.length); }
    else box.current!.querySelector<HTMLButtonElement>("button[type=submit]")?.focus();
    return () => previous?.focus?.();
  }, []);
  const primary = state.buttons[0]!;
  return (
    <div class="scrim" onMouseDown={(e) => e.target === e.currentTarget && state.resolve(null)}>
      <div role="dialog" aria-modal="true" aria-label={state.title}><form ref={box} class="dialog"
        onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); state.resolve(null); } }}
        onSubmit={(e) => { e.preventDefault(); state.resolve({ button: primary.value, text }); }}>
        <h2>{state.title}</h2>
        {state.detail && <p>{state.detail}</p>}
        {state.input && <input class="field" value={text} placeholder={state.input.placeholder} spellcheck={false} onInput={(e) => setText(e.currentTarget.value)} />}
        <div class="dialog-buttons">
          <button type="button" class="btn" onClick={() => state.resolve(null)}>Cancel</button>
          {state.buttons.slice(1).map((b) => <button type="button" class={`btn ${b.kind ?? ""}`} onClick={() => state.resolve({ button: b.value, text })}>{b.label}</button>)}
          <button type="submit" class={`btn ${primary.kind ?? ""}`} disabled={state.input && !text.trim()}>{primary.label}</button>
        </div>
      </form></div>
    </div>
  );
}

// ---- context menu ----------------------------------------------------------
export type MenuItem = { label: string; run(): void; danger?: boolean; hint?: string } | "-";
const menu = signal<{ x: number; y: number; items: MenuItem[] } | null>(null);
export function openMenu(event: MouseEvent, items: MenuItem[]): void {
  event.preventDefault(); event.stopPropagation();
  menu.value = { x: event.clientX, y: event.clientY, items };
}
function MenuView() {
  const state = menu.value!;
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    el.style.left = `${Math.min(state.x, innerWidth - el.offsetWidth - 8)}px`;
    el.style.top = `${Math.min(state.y, innerHeight - el.offsetHeight - 8)}px`;
    el.querySelector<HTMLButtonElement>("button")?.focus();
  }, [state]);
  const close = () => { menu.value = null; };
  return (
    <div class="menu-scrim" onMouseDown={(e) => e.target === e.currentTarget && close()} onContextMenu={(e) => { e.preventDefault(); close(); }}>
      <div ref={ref} class="menu" role="menu" onKeyDown={(e) => {
        if (e.key === "Escape") close();
        if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
        e.preventDefault();
        const all = [...ref.current!.querySelectorAll("button")];
        all[(all.indexOf(document.activeElement as HTMLButtonElement) + (e.key === "ArrowDown" ? 1 : -1) + all.length) % all.length]?.focus();
      }}>
        {state.items.map((item) => item === "-" ? <hr /> : (
          <button role="menuitem" class={item.danger ? "danger" : ""} onClick={() => { close(); item.run(); }}><span>{item.label}</span>{item.hint && <kbd>{item.hint}</kbd>}</button>
        ))}
      </div>
    </div>
  );
}

export function Overlays() {
  return (
    <>
      {menu.value && <MenuView />}
      {dialog.value && <DialogView key={dialog.value.title} state={dialog.value} />}
    </>
  );
}

export function Toasts() {
  return (
      <div class="toasts" role="status">
        {toasts.value.map((t) => (
          <div key={t.id} class={`toast ${t.kind}`}>
            {t.kind === "error" ? <CircleAlert size={15} /> : t.kind === "ok" ? <CircleCheck size={15} /> : <Info size={15} />}
            <span>{t.text}</span>
            {t.action && <button class="link" onClick={() => { dismiss(t.id); t.action!.run(); }}>{t.action.label}</button>}
            <button class="icon-btn small" aria-label="Dismiss" onClick={() => dismiss(t.id)}><X size={13} /></button>
          </div>
        ))}
      </div>
  );
}

// ---- small shared pieces ---------------------------------------------------
export function IconButton(props: { label: string; onClick?: (e: MouseEvent) => void; children: ComponentChildren; active?: boolean; disabled?: boolean; small?: boolean; class?: string }) {
  return <button type="button" class={`icon-btn ${props.active ? "active" : ""} ${props.small ? "small" : ""} ${props.class ?? ""}`} title={props.label} aria-label={props.label} aria-pressed={props.active} disabled={props.disabled} onClick={props.onClick}>{props.children}</button>;
}

/** Drag handle that resizes the panel next to it. */
export function Resizer(props: { axis: "x" | "y"; size: { value: number }; min: number; max: () => number; invert?: boolean }) {
  return <div class={`resizer ${props.axis}`} onPointerDown={(e) => {
    const el = e.currentTarget, start = props.axis === "x" ? e.clientX : e.clientY, from = props.size.value;
    el.setPointerCapture(e.pointerId);
    document.body.classList.add("resizing");
    const move = (m: PointerEvent) => {
      const delta = ((props.axis === "x" ? m.clientX : m.clientY) - start) * (props.invert ? -1 : 1);
      props.size.value = Math.round(Math.max(props.min, Math.min(props.max(), from + delta)));
    };
    const up = () => { el.removeEventListener("pointermove", move); document.body.classList.remove("resizing"); };
    el.addEventListener("pointermove", move);
    el.addEventListener("lostpointercapture", up, { once: true });
  }} />;
}

const BADGES: Record<string, [string, string]> = {
  ts: ["TS", "#6ea8fe"], tsx: ["TS", "#6ea8fe"], js: ["JS", "#e5c558"], jsx: ["JS", "#e5c558"], mjs: ["JS", "#e5c558"], cjs: ["JS", "#e5c558"], py: ["PY", "#7cc4a4"],
  swift: ["SW", "#f2936b"], html: ["<>", "#ec8a6a"], css: ["#", "#a78bfa"], scss: ["#", "#e28bc0"], json: ["{}", "#c9b458"], md: ["M", "#9aa4b8"], rs: ["RS", "#d99a78"], go: ["GO", "#6cc7dc"],
  rb: ["RB", "#e0787c"], java: ["JV", "#e09a62"], kt: ["KT", "#b58cf0"], c: ["C", "#86aee0"], h: ["H", "#86aee0"], cpp: ["C+", "#86aee0"], cs: ["C#", "#9ccf86"], php: ["PH", "#9a9ae0"], sh: ["$", "#8fc98a"], zsh: ["$", "#8fc98a"],
  yml: ["Y", "#d48a9a"], yaml: ["Y", "#d48a9a"], toml: ["T", "#b0a090"], sql: ["DB", "#8cb8d8"], svg: ["◇", "#e0b060"], png: ["▣", "#8a9ab8"], jpg: ["▣", "#8a9ab8"], jpeg: ["▣", "#8a9ab8"], gif: ["▣", "#8a9ab8"], webp: ["▣", "#8a9ab8"], vue: ["V", "#6fcf97"], lua: ["LU", "#8a9af0"],
};
export function FileBadge({ path }: { path: string }) {
  const name = path.split("/").pop()!.toLowerCase();
  const [text, color] = name.startsWith(".git") ? ["⎇", "#e08a6a"] : name.startsWith(".env") ? ["•", "#e5c558"] : BADGES[name.split(".").pop()!] ?? ["·", "#7a7a88"];
  return <span class="badge" style={{ color }} aria-hidden="true">{text}</span>;
}
