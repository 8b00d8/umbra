import { useRef } from "preact/hooks";
import { effect, signal } from "@preact/signals";
import { ArrowUpCircle, ChevronRight, LoaderCircle } from "lucide-preact";
import { attempt, call, draft, link, note, say, state } from "./store";

/** The version Umbra is restarting with, from the tap until this phone is connected again. */
export const updating = signal<string | null>(null);
const sending = signal<{ name: string; part: number; waiting: boolean } | null>(null);
const PIECE = 4_000_000, wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

let first = "", asked = false, gone = false, stopped = false;
effect(() => {
  const u = state.value?.update, on = link.value === "online";
  if (updating.value && link.value === "offline") gone = true;
  if (!u || !on) return;
  first ||= u.now;
  if (u.now !== first) { // this page belongs to the old version
    try { sessionStorage.setItem("updated", u.now); if (draft.peek()) sessionStorage.setItem("draft", draft.peek()); } catch { /* only the message is lost */ }
    location.reload(); return;
  }
  if (updating.value && u.step === "idle" && (asked && u.error || gone)) { updating.value = null; say(u.error ?? "Umbra came back without the update. Try again.", true); }
});
try { const v = sessionStorage.getItem("updated"); if (v) { sessionStorage.removeItem("updated"); say(`Umbra was updated to ${v}`); } } catch { /* private browsing */ }

export function updateText(): string {
  const u = state.value?.update;
  return !u ? "" : sending.value ? "Sending the new version" : u.version ? `${u.version} is on your Mac. You have ${u.now}.` : `You have ${u.now}`;
}
async function install(version: string): Promise<void> {
  const busy = state.value!.projects.filter((p) => p.state === "working").map((p) => p.name);
  if (busy.length && !confirm(`The AI is still working in ${busy.join(", ")}. Restarting stops it. Update now?`)) return;
  asked = gone = false; updating.value = version;
  try { await call("phone:update", version); asked = true; if (state.value?.update.error && state.value.update.step === "idle") state.value = { ...state.value }; }
  catch (error) { updating.value = null; throw error; }
}
/** Sends the file in pieces. After a break, or when the phone was asleep, it goes on where the Mac has it. */
async function send(file: File): Promise<void> {
  stopped = false; note.value = null; sending.value = { name: file.name, part: 0, waiting: false };
  try {
    let at: number = await call("phone:receive", file.name, file.size), failed = 0;
    while (at < file.size) {
      if (stopped) return;
      sending.value = { name: file.name, part: at / file.size, waiting: failed > 0 };
      const reply = await fetch(`/api/update?at=${at}`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: file.slice(at, at + PIECE), ...(AbortSignal.timeout && { signal: AbortSignal.timeout(120000) }) }).then((r) => r.json(), () => null).catch(() => null);
      if (reply?.ok) { at = reply.value; failed = 0; continue; }
      if (reply && "ok" in reply) throw new Error(reply.error);
      if (++failed > 60) throw new Error("Your Mac cannot be reached. Choose the file again later; it goes on where it stopped.");
      await wait(2000);
    }
  } finally { sending.value = null; }
  await install(/(\d+\.\d+\.\d+)/.exec(file.name)![1]!);
}

export function Updates() {
  const u = state.value?.update, s = sending.value, input = useRef<HTMLInputElement>(null);
  if (!u) return null;
  const busy = updating.value ?? (u.step !== "idle" ? u.version : null);
  if (busy) return <div class="updates"><LoaderCircle class="spin" size={22} /><p><b>{u.step === "preparing" ? `Checking Umbra ${busy}` : `Restarting with Umbra ${busy}`}</b></p><p>Your Mac closes Umbra and opens the new one. This iPhone connects again by itself.</p></div>;
  if (s) return <div class="updates"><p><b>Sending to your Mac</b></p><progress value={s.part} max={1} aria-label="Sent" /><p>{s.waiting ? "Waiting for your Mac…" : `${Math.floor(s.part * 100)}%. Keep Umbra open on this iPhone.`}</p><button class="btn wide" onClick={() => { stopped = true; }}>Stop</button></div>;
  return <div class="updates">
    <p>Your Mac has Umbra <b>{u.now}</b>.</p>
    {u.error && <p class="bad">{u.error}</p>}
    {!u.able ? <p>This Umbra cannot replace itself. Update it at the computer.</p> : <>
      {u.version && <button class="btn primary wide" onClick={() => void attempt(() => install(u.version!))}>Update to {u.version} and restart</button>}
      <button class={`btn wide ${u.version ? "" : "primary"}`} onClick={() => input.current!.click()}>{u.version ? "Choose another file" : "Choose the new version"}</button>
      <input ref={input} type="file" accept=".zip,application/zip" hidden aria-label="New version" onChange={(e) => { const f = e.currentTarget.files?.[0]; e.currentTarget.value = ""; if (f) void attempt(() => send(f)); }} />
      <p>Save the new Umbra zip to Files on this iPhone, then choose it here. It goes to your Mac, which checks it and restarts. On Wi-Fi it is faster and uses no mobile data.</p></>}
  </div>;
}
/** One line above everything while there is something to know. */
export function UpdateBar({ open }: { open(): void }) {
  const u = state.value?.update, s = sending.value;
  if (!u || link.value !== "online") return null;
  const text = updating.value || u.step !== "idle" ? `Updating to ${updating.value ?? u.version}…` : s ? `Sending the new version: ${Math.floor(s.part * 100)}%` : u.able && u.version && u.show ? `Umbra ${u.version} is ready` : "";
  return text ? <button class="update-bar" onClick={open}><ArrowUpCircle size={15} />{text}<ChevronRight size={15} /></button> : null;
}
