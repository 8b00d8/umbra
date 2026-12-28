import { signal } from "@preact/signals";
import { useEffect, useState } from "preact/hooks";
import { Pencil, Play, Plus, Trash2 } from "lucide-preact";
import type { Task, TaskInput } from "../../shared/types";
import { whenOf } from "../../shared/when";
import { call, on } from "../api";
import { workspace } from "../state";
import { attempt, confirm, IconButton, toast } from "../ui/overlays";

const tasks = signal<Task[]>([]);
on("tasks:changed", (list) => { tasks.value = list; });
const DAYS = [["Mon", 1], ["Tue", 2], ["Wed", 3], ["Thu", 4], ["Fri", 5], ["Sat", 6], ["Sun", 0]] as const;
const mac = /Mac/.test(navigator.platform);

export function TasksPage() {
  const [edit, setEdit] = useState<TaskInput | null>(null), [allowed, setAllowed] = useState(true);
  const look = () => void call("tasks:allowed", false).then(setAllowed, () => {});
  useEffect(() => { void attempt(async () => { tasks.value = await call("tasks:list"); }); look(); addEventListener("focus", look); return () => removeEventListener("focus", look); }, []);
  const list = tasks.value;
  return <div class="tasks-page models-page">
    <p class="lead">Umbra does these by itself at the set time. You can also just tell an AI, for example “every day at 12, tell me what changed in this project”. Umbra has to be open and the Mac awake. A task that is more than 30 minutes late is skipped.</p>
    {mac && !allowed && list.some((t) => t.kind === "whatsapp") && <p class="warn">To send WhatsApp messages, Umbra has to press Enter for you. macOS has not allowed that yet. <button class="link" onClick={() => void attempt(async () => setAllowed(await call("tasks:allowed", true)))}>Allow it</button> After an update of Umbra this can be needed again.</p>}
    <ul class="model-rows">{list.map((t) => <li key={t.id} class={`model-row ${t.on ? "" : "off"}`}><div><b>{t.kind === "whatsapp" ? `WhatsApp to +${t.to}: ` : ""}{t.text}</b>
      <small>{whenOf(t)}{t.root ? ` · in ${t.root.split("/").pop()}` : ""}{t.on ? "" : t.date && t.last ? " · over" : " · paused"}</small>{t.last && <small class={t.last.ok ? "" : "bad"}>{new Date(t.last.at).toLocaleString([], { dateStyle: "short", timeStyle: "short" })}: {t.last.text}</small>}</div>
      <button class={`toggle ${t.on ? "on" : ""}`} role="switch" aria-checked={t.on} aria-label={`${t.text} is on`} onClick={() => void attempt(() => call("tasks:turn", t.id, !t.on))}><i /></button>
      <IconButton small label="Do it now" onClick={() => void attempt(async () => { if (t.kind === "whatsapp" && !await confirm("Send this message now?", `To +${t.to}: ${t.text}`, "Send")) return; await call("tasks:run", t.id); })}><Play size={13} /></IconButton>
      <IconButton small label="Change" onClick={() => setEdit({ ...t })}><Pencil size={13} /></IconButton>
      <IconButton small label="Delete" onClick={() => void attempt(() => call("tasks:remove", t.id))}><Trash2 size={13} /></IconButton></li>)}</ul>
    {!list.length && !edit && <p class="muted">There are no tasks yet.</p>}
    {edit ? <Form key={edit.id ?? "new"} start={edit} close={() => { setEdit(null); look(); }} /> : <button class="btn" onClick={() => setEdit({ kind: "ask", text: "", time: "12:00", days: [] })}><Plus size={13} />New task</button>}
  </div>;
}

function Form({ start, close }: { start: TaskInput; close(): void }) {
  const [t, set] = useState(start), change = (p: Partial<TaskInput>) => set({ ...t, ...p }), whats = t.kind === "whatsapp";
  const save = () => void attempt(async () => { const done = await call("tasks:put", { ...(t.id && { id: t.id }), kind: t.kind, text: t.text, time: t.time, days: t.days, date: t.date || undefined, to: whats ? t.to : undefined, root: whats ? undefined : t.root ?? workspace.value?.root }); toast(`Set up: ${whenOf(done)}`, "ok"); close(); });
  return <form class="task-form" onSubmit={(e) => { e.preventDefault(); save(); }}>
    <div class="segmented">{([["ask", "Ask the AI"], ["whatsapp", "Send on WhatsApp"]] as const).map(([k, label]) => <button type="button" key={k} class={t.kind === k ? "active" : ""} aria-pressed={t.kind === k} onClick={() => change({ kind: k })}>{label}</button>)}</div>
    {whats && <label>To<input class="field" inputMode="tel" placeholder="Phone number with country code, such as +49 151 23456789" value={t.to ?? ""} onInput={(e) => change({ to: e.currentTarget.value })} /></label>}
    <label>{whats ? "Message" : "What should be done"}<textarea class="field" rows={3} value={t.text} onInput={(e) => change({ text: e.currentTarget.value })} /></label>
    <div class="when"><label>Time<input class="field" type="time" required value={t.time} onInput={(e) => change({ time: e.currentTarget.value })} /></label><label>Only on<input class="field" type="date" value={t.date ?? ""} onInput={(e) => change({ date: e.currentTarget.value })} /></label></div>
    {!t.date && <div class="days" role="group" aria-label="Days">{DAYS.map(([name, n]) => { const on = !t.days.length || t.days.includes(n); return <button type="button" key={name} class={on ? "on" : ""} aria-pressed={on} onClick={() => { const all = t.days.length ? t.days : [0, 1, 2, 3, 4, 5, 6], next = on ? all.filter((d) => d !== n) : [...all, n]; if (next.length) change({ days: next.length === 7 ? [] : next }); }}>{name}</button>; })}</div>}
    <div class="row"><button type="button" class="btn" onClick={close}>Cancel</button><button class="btn primary">Save</button></div>
  </form>;
}
