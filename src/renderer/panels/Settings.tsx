import { useEffect, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import { ChevronDown, ChevronRight, LoaderCircle, Plus, Trash2 } from "lucide-preact";
import { THEMES, type Effort, type KeyState, type ProviderConfig, type Settings } from "../../shared/types";
import { THEME_NAMES } from "../../shared/theme";
import { call } from "../api";
import { savePrompt } from "../chat/commands";
import { signal } from "@preact/signals";
import { version } from "../../../package.json";
import { keyStates, personaOf, refreshKeys, statusOf } from "../ais";
import { enterAi } from "../chat/store";
import { chooseModel, isLocal, loadModels, modelLists } from "../chat/models";
import { settings, updateSettings } from "../state";
import { ModelsPage } from "./ModelsPage";
import { TasksPage } from "./TasksPage";
import { PhonePage } from "./PhonePage";
import { Avatar } from "../ui/Avatar";
import { install, update } from "../ui/Update";
import { attempt, confirm, IconButton, toast, toastError } from "../ui/overlays";

const KEY_TEXT: Record<KeyState, string> = { none: "No key saved", stored: "Key saved, encrypted", session: "Key kept until you quit", environment: "Using the key from your environment" };
const KEY_PAGES: Record<string, string> = { anthropic: "https://platform.claude.com/settings/keys", openai: "https://platform.openai.com/api-keys", gemini: "https://aistudio.google.com/apikey", openrouter: "https://openrouter.ai/keys" };

function Setting({ title, detail, children }: { title: string; detail?: string; children: ComponentChildren }) {
  return <div class="setting"><div><b>{title}</b>{detail && <p>{detail}</p>}</div><div class="control">{children}</div></div>;
}
function Toggle({ on, label, onChange }: { on: boolean; label: string; onChange(v: boolean): void }) {
  return <button class={`toggle ${on ? "on" : ""}`} role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)}><i /></button>;
}

function ProviderCard({ p, active, open, toggle, keyState, refresh }: { p: ProviderConfig; active: boolean; open: boolean; toggle(): void; keyState: KeyState; refresh(): void }) {
  const [key, setKey] = useState(""), [busy, setBusy] = useState<string | null>(null);
  const s = settings.value!;
  const change = (patch: Partial<ProviderConfig>) => updateSettings({ providers: s.providers.map((x) => x.id === p.id ? { ...x, ...patch } : x) });
  const work = async (label: string, run: () => Promise<void>) => { setBusy(label); await attempt(run); setBusy(null); };
  const local = isLocal(p), status = statusOf(p);
  const { models, error } = modelLists.value[p.id] ?? { models: [] };
  // Local apps answer at once and change while Umbra is open, so their list follows them without being asked for.
  useEffect(() => {
    if (!open || !local) return;
    const look = () => void loadModels(p.id);
    look(); addEventListener("focus", look);
    return () => removeEventListener("focus", look);
  }, [open, local, p.baseUrl]);
  const custom = p.id.startsWith("custom-");
  const profile = s.profiles[p.id] ?? { instructions: "", memory: "" };
  const setProfile = (patch: Partial<typeof profile>) => void updateSettings({ profiles: { ...settings.value!.profiles, [p.id]: { ...profile, ...patch } } });
  return (
    <div class={`provider ${open ? "open" : ""}`}>
      <header><button class="provider-head" aria-expanded={open} onClick={toggle}>{open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}<Avatar of={personaOf(p)} /><b>{personaOf(p).name}</b>{active && <span class="tag">In use</span>}<span class="grow" /><small class={status.ready ? "ready" : ""}>{status.ready ? "Ready" : status.text}</small></button>
        {custom && <IconButton small label={`Remove ${p.name}`} onClick={() => void confirm(`Remove ${p.name}?`, "Its saved API key is deleted too.", "Remove", true).then((yes) => yes && attempt(async () => { await call("keys:clear", p.id); await updateSettings({ providers: s.providers.filter((x) => x.id !== p.id) }); refresh(); await enterAi(settings.value!.activeProvider); }))}><Trash2 size={13} /></IconButton>}</header>
      {open && <div class="provider-body">
        {custom && <label>Name<input class="field" value={p.name} onChange={(e) => void change({ name: e.currentTarget.value || p.name })} /></label>}
        {p.id === "umbra" && <p class="lead">Models inside Umbra. <button class="link" onClick={() => { settingsPage.value = "Models"; }}>Move models in or download one</button></p>}
        {(p.kind === "openai" || custom) && p.id !== "umbra" && <label>Address<input class="field mono" value={p.baseUrl} spellcheck={false} onChange={(e) => void change({ baseUrl: e.currentTarget.value.trim() }).then(refresh)} /></label>}
        {p.id !== "umbra" && <label><span class="label-row">API key<small>{local && keyState === "none" ? "Not needed" : KEY_TEXT[keyState]}</small></span>
          <form class="row" onSubmit={(e) => { e.preventDefault(); void work("key", async () => { const r = await call("keys:set", p.id, key); setKey(""); refresh(); toast(r === "stored" ? "Key saved" : "Key kept until you quit", "ok"); }); }}>
            <input class="field mono" type="password" value={key} autocomplete="off" placeholder={keyState === "none" ? "Paste your key" : "••••••••••••  Paste a new key to replace it"} onInput={(e) => setKey(e.currentTarget.value)} />
            <button class="btn" disabled={!key.trim()}>Save key</button>
            {(keyState === "stored" || keyState === "session") && <button type="button" class="btn" onClick={() => void work("key", async () => { await call("keys:clear", p.id); refresh(); toast("Key removed", "ok"); })}>Remove</button>}
          </form></label>}
        <label>Model
          <div class="row"><input class="field mono" list={`models-${p.id}`} value={p.model} spellcheck={false} placeholder="Model name" onChange={(e) => void change({ model: e.currentTarget.value.trim() })} /><datalist id={`models-${p.id}`}>{models.map((m) => <option value={m.id} />)}</datalist>
            <button class="btn" disabled={!!busy} onClick={() => void work("models", async () => { const list = await loadModels(p.id); if (list.error) throw new Error(list.error); toast(list.models.length ? `${list.models.length} ${list.models.length === 1 ? "model" : "models"} found` : `${p.name} listed no models`, "ok"); })}>{busy === "models" && <LoaderCircle size={13} class="spin" />}{local ? "Refresh" : "Load models"}</button></div>
          {models.length > 0 && <div class="model-list">{models.slice(0, 200).map((m) => <button class={m.id === p.model ? "active" : ""} onClick={() => void chooseModel(p.id, m.id)}><span>{m.id}</span>{m.loaded && <small class="ok-text">Loaded</small>}</button>)}</div>}
          {local && error && <small class="warn">{error}</small>}
          {local && models.length > 0 && p.model && !models.some((m) => m.id === p.model) && <small class="warn">{p.name} does not have "{p.model}". Choose one from the list.</small>}</label>
        {p.kind === "anthropic" && <label>Effort<select class="field" value={p.effort} onChange={(e) => void change({ effort: e.currentTarget.value as Effort })}>{["low", "medium", "high", "xhigh", "max"].map((x) => <option value={x}>{x}</option>)}</select></label>}
        <label>Instructions for {personaOf(p).name}
          <textarea class="field" rows={3} maxLength={8000} placeholder="How it should behave, what to call you, which language to use" defaultValue={profile.instructions} onChange={(e) => setProfile({ instructions: e.currentTarget.value })} /></label>
        <label>What {personaOf(p).name} remembers
          <textarea key={profile.memory} class="field" rows={3} maxLength={8000} placeholder="Nothing yet. Say “remember that…” in a chat, or write it here" defaultValue={profile.memory} onChange={(e) => setProfile({ memory: e.currentTarget.value })} />
          <small>Both apply from the next new chat.</small></label>
        <div class="row"><button class="btn" disabled={!!busy} onClick={() => void work("test", async () => { const r = await call("ai:test", p.id); toast(`Connected. ${p.model} replied: ${r || "(empty)"}`, "ok"); })}>{busy === "test" && <LoaderCircle size={13} class="spin" />}Test connection</button>{!active && <button class="btn" onClick={() => void attempt(() => enterAi(p.id))}>Use {personaOf(p).name}</button>}
          {KEY_PAGES[p.id] && <button class="link" onClick={() => void attempt(() => call("preview:external", KEY_PAGES[p.id]!))}>Get an API key</button>}</div>
      </div>}
    </div>
  );
}

function Updates() {
  const u = update.value;
  if (!u?.able) return <Setting title="Updates" detail="Only the packaged app on a Mac can update itself."><span /></Setting>;
  return <Setting title="Updates" detail={u.version ? `Umbra ${u.version} was found: ${u.file}` : u.blocked ? "macOS does not let Umbra look into Downloads. Choose the file, or allow it in System Settings, Privacy & Security, Files and Folders." : "Save a new version in Downloads and Umbra finds it by itself."}>
    {u.version ? <button class="btn primary" disabled={u.step !== "idle"} onClick={install}>{u.step === "idle" ? "Update and restart" : "Updating…"}</button> : <><button class="btn" onClick={() => void attempt(async () => { if (!(await call("update:look")).version) toast("No newer Umbra in Downloads"); })}>Look now</button> <button class="btn" onClick={() => void attempt(() => call("update:choose"))}>Choose file…</button></>}</Setting>;
}

const PAGES = ["Models", "Tasks", "AI providers", "Prompts", "Permissions", "Editor", "iPhone", "About"] as const;
export const settingsPage = signal<(typeof PAGES)[number]>("AI providers");

export function SettingsView() {
  const s = settings.value;
  const [secure, setSecure] = useState(true), [opened, setOpened] = useState(s?.activeProvider ?? "");
  const refresh = () => void refreshKeys();
  useEffect(() => { refresh(); call("keys:secure").then(setSecure, toastError); }, []);
  if (!s) return null;
  const set = (patch: Partial<Settings>) => void updateSettings(patch);
  const add = () => { const id = `custom-${Date.now().toString(36)}`; void updateSettings({ providers: [...s.providers, { id, name: "Custom server", kind: "openai", baseUrl: "http://localhost:8000/v1", model: "", effort: "medium" }] }).then(() => { refresh(); setOpened(id); }); };
  const page = settingsPage.value;
  const [quick, setQuick] = useState<{ key: string; active: boolean } | null>(null);
  useEffect(() => { call("app:quickKey").then(setQuick, () => {}); }, [s?.quickKey]);
  return (
    <div class="settings"><div class="settings-inner">
      <h1>Settings</h1>
      <nav class="pages" role="tablist" aria-label="Settings sections">{PAGES.map((x) => <button key={x} role="tab" aria-selected={x === page} class={x === page ? "active" : ""} onClick={() => { settingsPage.value = x; }}>{x}</button>)}</nav>
      {page === "Models" && <ModelsPage />}
      {page === "Tasks" && <TasksPage />}
      {page === "AI providers" && <>
        <p class="lead">{secure ? "API keys are encrypted by your operating system and sent only to their provider." : "Secure storage is not available on this computer, so API keys are kept in memory and forgotten when you quit."} Messages, and files an AI reads, go to its provider. Claude Code is separate: it uses its own sign-in, which Umbra never sees.</p>
        <div class="providers">{s.providers.map((p) => <ProviderCard key={p.id} p={p} active={p.id === s.activeProvider} open={p.id === opened} toggle={() => setOpened(opened === p.id ? "" : p.id)} keyState={keyStates.value[p.id] ?? "none"} refresh={refresh} />)}</div>
        <button class="btn" onClick={add}><Plus size={13} />Add OpenAI-compatible server</button></>}
      {page === "Prompts" && <>
        <p class="lead">Texts you use often. Type / in the message box and choose one.</p>
        <div class="prompts">{s.prompts.map((p, i) => <div key={`${i}${p.name}`} class="prompt"><span class="slash">/</span><input class="field" aria-label="Prompt name" defaultValue={p.name} spellcheck={false} onChange={(e) => { const name = e.currentTarget.value.trim(); if (name) set({ prompts: s.prompts.map((x, n) => n === i ? { ...x, name } : x) }); else e.currentTarget.value = p.name; }} />
          <textarea class="field" rows={2} aria-label={`Text of ${p.name}`} defaultValue={p.text} onChange={(e) => { const text = e.currentTarget.value; if (text.trim()) set({ prompts: s.prompts.map((x, n) => n === i ? { ...x, text } : x) }); else e.currentTarget.value = p.text; }} />
          <IconButton small label={`Delete ${p.name}`} onClick={() => set({ prompts: s.prompts.filter((_, n) => n !== i) })}><Trash2 size={13} /></IconButton></div>)}</div>
        <button class="btn" onClick={() => void attempt(() => savePrompt())}><Plus size={13} />Add prompt</button></>}
      {page === "Permissions" && <>
        <Setting title="Smart commands" detail="Harmless commands, such as listing files or making a folder in the project, run without asking. Everything else still asks."><Toggle label="Smart commands" on={s.smartCommands} onChange={(v) => set({ smartCommands: v })} /></Setting>
        <Setting title="Work on its own" detail="Commands and scripts run without asking, and files outside the project can be read. Umbra still asks before it deletes folders, publishes, uses passwords or private data, or changes the Mac's settings. Needs smart commands and edits that are written immediately."><Toggle label="Work on its own" on={s.trust} onChange={(v) => set(v ? { trust: true, smartCommands: true, editMode: "auto" } : { trust: false })} /></Setting>
        <Setting title="Umbra's own model" detail="A very small model inside Umbra reads messages to local AIs first. It decides whether they need files, the internet or nothing, and does simple things in the app at once. It learns when you correct it. It uses almost no memory, and nothing leaves this computer."><Toggle label="Umbra's own model" on={s.guide} onChange={(v) => set({ guide: v })} /></Setting>
        {s.guide && <Learned />}
        <Setting title="Updates while working" detail="Local AIs tell you when a part is ready and what they start on next."><Toggle label="Updates while working" on={s.narrate} onChange={(v) => set({ narrate: v })} /></Setting>
        <Setting title="Internet" detail="AIs can search the web and read pages. What they search for is sent to DuckDuckGo or Wikipedia."><Toggle label="Internet" on={s.web} onChange={(v) => set({ web: v })} /></Setting>
        <Setting title="File edits" detail="Edits written at once can be undone from the chat."><select class="field" value={s.editMode} onChange={(e) => set({ editMode: e.currentTarget.value as Settings["editMode"] })}><option value="review">Review every edit</option><option value="auto">Write immediately, except protected files</option></select></Setting>
        <Setting title="Folders outside the project" detail="AIs may read and change files in these without asking. A folder is added when you allow it for good."><div class="folders">{s.folders.map((f) => <div key={f}><code>{f}</code><IconButton small label={`Do not allow ${f} any more`} onClick={() => set({ folders: s.folders.filter((x) => x !== f) })}><Trash2 size={13} /></IconButton></div>)}{!s.folders.length && <small>None yet</small>}</div></Setting>
        <Setting title="Protected files" detail="Edits to these always wait for review. One pattern per line."><textarea class="field mono" rows={8} defaultValue={s.protectedPatterns.join("\n")} spellcheck={false} onChange={(e) => set({ protectedPatterns: e.currentTarget.value.split("\n").map((x) => x.trim()).filter(Boolean) })} /></Setting></>}
      {page === "Editor" && <>
        <Setting title="Theme" detail="Colours of the whole app, also on the iPhone."><select class="field" aria-label="Theme" value={s.theme} onChange={(e) => set({ theme: e.currentTarget.value as Settings["theme"] })}>{THEMES.map((t) => <option key={t} value={t}>{THEME_NAMES[t][0]}</option>)}</select></Setting>
        <Setting title="Suggest the next message" detail="In grey in the message box, Tab takes it. A cloud AI reads the end of the chat once more for it. With a local model it costs nothing."><Toggle label="Suggest the next message" on={s.suggestions} onChange={(v) => set({ suggestions: v })} /></Setting>
        <Setting title="Status line" detail="A shell command of your own. What it prints is shown under the message box. Type /statusline there for ready-made ones."><input class="field mono" aria-label="Status line command" placeholder="off" value={s.statusLine} spellcheck={false} onChange={(e) => set({ statusLine: e.currentTarget.value })} /></Setting>
        <Setting title="Layout" detail="You can also switch at the top of the window."><select class="field" value={s.layout} onChange={(e) => set({ layout: e.currentTarget.value as Settings["layout"] })}><option value="ai">Chat in the middle</option><option value="code">Editor in the middle</option></select></Setting>
        <Setting title="Font size"><input class="field num" type="number" min={8} max={32} value={s.fontSize} onChange={(e) => set({ fontSize: Number(e.currentTarget.value) || 13 })} /></Setting>
        <Setting title="Tab size" detail="Used when a file's own indentation cannot be detected."><input class="field num" type="number" min={1} max={8} value={s.tabSize} onChange={(e) => set({ tabSize: Number(e.currentTarget.value) || 2 })} /></Setting>
        <Setting title="Word wrap"><Toggle label="Word wrap" on={s.wordWrap} onChange={(v) => set({ wordWrap: v })} /></Setting>
        <Setting title="Minimap"><Toggle label="Minimap" on={s.minimap} onChange={(v) => set({ minimap: v })} /></Setting>
        <Setting title="AI suggestions while typing" detail="Tab accepts. Sends code near the cursor to the AI after each pause, which uses tokens."><Toggle label="Suggestions while typing" on={s.inlineCompletions} onChange={(v) => set({ inlineCompletions: v })} /></Setting></>}
      {page === "iPhone" && <PhonePage />}
      {page === "About" && <>
        <Setting title="Quick key" detail={`${quick?.key ?? "A key"} brings Umbra forward from any app, and puts it away again.${s.quickKey && quick && !quick.active ? " It does not work right now, probably because another app uses the same key." : ""}`}><Toggle label="Quick key" on={s.quickKey} onChange={(v) => set({ quickKey: v })} /></Setting>
        <Updates />
        <Setting title="Umbra" detail={`Version ${version}`}><button class="btn" onClick={() => void attempt(() => call("preview:external", "https://github.com/8b00d8/umbra"))}>View source</button></Setting>
        <Setting title="Your data" detail="Chats are in each project, in a hidden folder named .umbra. Settings are in the app's own folder. Both are unencrypted files; API keys are stored separately."><span /></Setting></>}
    </div></div>
  );
}

/** What Umbra's own model learned from the user, and a way to take it back. */
function Learned() {
  const [n, setN] = useState<number | null>(null);
  useEffect(() => { void call("guide:learned").then(setN, () => {}); }, []);
  if (!n) return null;
  return <Setting title="What it learned" detail={`From ${n} of your messages. They are kept only on this computer.`}><button class="btn" onClick={() => void attempt(async () => { await call("guide:forget"); setN(0); })}>Forget</button></Setting>;
}
