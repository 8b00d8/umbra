import { signal } from "@preact/signals";
import { ArrowUpCircle } from "lucide-preact";
import type { UpdateState } from "../../shared/types";
import { call, on } from "../api";
import { projects } from "../projects";
import { attempt, confirm, toast } from "./overlays";

export const update = signal<UpdateState | null>(null);
let told = false;
const take = (s: UpdateState) => {
  update.value = s;
  if (s.updated && !told) { told = true; if (!document.hidden) toast(`Umbra was updated to ${s.updated}`, "ok"); }
};
on("update:changed", take);
export const loadUpdate = () => void call("update:state").then(take, () => {});
export const install = () => void attempt(async () => {
  const busy = projects.value.filter((p) => p.state === "working").map((p) => p.name);
  if (busy.length && !await confirm("Update now?", `The AI is still working in ${busy.join(", ")}. Restarting stops it.`, "Update and restart")) return;
  await call("update:install");
});

/** Offers a newer version as soon as its file is in Downloads. */
export function UpdateCard() {
  const u = update.value;
  if (!u?.show && !u?.error) return null;
  return <div class="update-card" role="status"><ArrowUpCircle size={18} /><div><b>{u.version ? `Umbra ${u.version} is ready` : "The update did not work"}</b><p>{u.error ?? (u.step === "idle" ? "Found in your Downloads. Umbra closes and opens again; your chats and projects stay." : "Checking the new version. Umbra opens again by itself.")}</p>
    <div class="buttons"><button class="btn small" disabled={u.step !== "idle"} onClick={() => void call("update:later")}>{u.version ? "Later" : "Close"}</button>{u.version && <button class="btn small primary" disabled={u.step !== "idle"} onClick={install}>{u.step === "idle" ? u.error ? "Try again" : "Update and restart" : "Updating…"}</button>}</div></div></div>;
}
