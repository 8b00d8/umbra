import { useEffect, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import { KeyRound, LoaderCircle, LockKeyhole, Plus, Trash2 } from "lucide-preact";
import type { Effort, KeyState, ProviderConfig, Settings } from "../../shared/types";
import { call } from "../api";
import { keyStates, personaOf, refreshKeys } from "../ais";
import { enterAi } from "../chat/store";
import { chooseModel, isLocal, loadModels, modelLists } from "../chat/models";
import { settings, updateSettings } from "../state";
import { Avatar } from "../ui/Avatar";
import { attempt, confirm, IconButton, toast, toastError } from "../ui/overlays";

const KEY_TEXT: Record<KeyState, string> = { none: "No key saved", stored: "Key saved, encrypted", session: "Key kept until you quit", environment: "Using the key from your environment" };
const KEY_PAGES: Record<string, string> = { anthropic: "https://platform.claude.com/settings/keys", openai: "https://platform.openai.com/api-keys", gemini: "https://aistudio.google.com/apikey", openrouter: "https://openrouter.ai/keys" };

function Setting({ title, detail, children }: { title: string; detail?: string; children: ComponentChildren }) {
  return <div class="setting"><div><b>{title}</b>{detail && <p>{detail}</p>}</div><div class="control">{children}</div></div>;
}
function Toggle({ on, label, onChange }: { on: boolean; label: string; onChange(v: boolean): void }) {
  return <button class={`toggle ${on ? "on" : ""}`} role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)}><i /></button>;
}

function ProviderCard({ p, active, keyState, refresh }: { p: ProviderConfig; active: boolean; keyState: KeyState; refresh(): void }) {
  const [key, setKey] = useState(""), [busy, setBusy] = useState<string | null>(null);
  const s = settings.value!;
  const change = (patch: Partial<ProviderConfig>) => updateSettings({ providers: s.providers.map((x) => x.id === p.id ? { ...x, ...patch } : x) });
  const work = async (label: string, run: () => Promise<void>) => { setBusy(label); await attempt(run); setBusy(null); };
  const local = isLocal(p);
  const { models, error } = modelLists.value[p.id] ?? { models: [] };
  // Local apps answer at once and change while Umbra is open, so their list follows them without being asked for.
  useEffect(() => {
    if (!active || !local) return;
    const look = () => void loadModels(p.id);
    look(); addEventListener("focus", look);
    return () => removeEventListener("focus", look);
  }, [active, local, p.baseUrl]);
  const custom = p.id.startsWith("custom-");
  const profile = s.profiles[p.id] ?? { instructions: "", memory: "" };
  const setProfile = (patch: Partial<typeof profile>) => void updateSettings({ profiles: { ...settings.value!.profiles, [p.id]: { ...profile, ...patch } } });
  return (
    <div class={`provider ${active ? "active" : ""}`}>
      <header><label class="radio"><input type="radio" name="provider" checked={active} onChange={() => void attempt(() => enterAi(p.id))} /><Avatar of={personaOf(p)} size={22} /><b>{p.name}</b></label><small>{p.model || "No model chosen"}</small><span class="grow" /><small class={keyState === "none" ? "" : "ok-text"}>{local && keyState === "none" ? "No key needed" : KEY_TEXT[keyState]}</small>
        {custom && <IconButton small label={`Remove ${p.name}`} onClick={() => void confirm(`Remove ${p.name}?`, "Its saved API key is deleted too.", "Remove", true).then((yes) => yes && attempt(async () => { await call("keys:clear", p.id); await updateSettings({ providers: s.providers.filter((x) => x.id !== p.id) }); refresh(); await enterAi(settings.value!.activeProvider); }))}><Trash2 size={13} /></IconButton>}</header>
      {active && <div class="provider-body">
        {custom && <label>Name<input class="field" value={p.name} onChange={(e) => void change({ name: e.currentTarget.value || p.name })} /></label>}
        {(p.kind === "openai" || custom) && <label>Address<input class="field mono" value={p.baseUrl} spellcheck={false} onChange={(e) => void change({ baseUrl: e.currentTarget.value.trim() }).then(refresh)} /></label>}
        <label>API key
          <form class="row" onSubmit={(e) => { e.preventDefault(); void work("key", async () => { const r = await call("keys:set", p.id, key); setKey(""); refresh(); toast(r === "stored" ? "Key saved" : "Key kept until you quit", "ok"); }); }}>
            <input class="field mono" type="password" value={key} autocomplete="off" placeholder={keyState === "none" ? "Paste your key" : "••••••••••••  Paste a new key to replace it"} onInput={(e) => setKey(e.currentTarget.value)} />
            <button class="btn" disabled={!key.trim()}>Save key</button>
            {(keyState === "stored" || keyState === "session") && <button type="button" class="btn" onClick={() => void work("key", async () => { await call("keys:clear", p.id); refresh(); toast("Key removed", "ok"); })}>Remove</button>}
          </form></label>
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
        <div class="row"><button class="btn" disabled={!!busy} onClick={() => void work("test", async () => { const r = await call("ai:test", p.id); toast(`Connected. ${p.model} replied: ${r || "(empty)"}`, "ok"); })}>{busy === "test" && <LoaderCircle size={13} class="spin" />}Test connection</button>
          {KEY_PAGES[p.id] && <button class="link" onClick={() => void attempt(() => call("preview:external", KEY_PAGES[p.id]!))}>Get an API key</button>}</div>
      </div>}
    </div>
  );
}

export function SettingsView() {
  const s = settings.value;
  const [secure, setSecure] = useState(true);
  const refresh = () => void refreshKeys();
  useEffect(() => { refresh(); call("keys:secure").then(setSecure, toastError); }, []);
  if (!s) return null;
  const set = (patch: Partial<Settings>) => void updateSettings(patch);
  const add = () => { const id = `custom-${Date.now().toString(36)}`; void updateSettings({ providers: [...s.providers, { id, name: "Custom server", kind: "openai", baseUrl: "http://localhost:8000/v1", model: "", effort: "medium" }] }).then(() => { refresh(); return attempt(() => enterAi(id)); }); };
  return (
    <div class="settings"><div class="settings-inner">
      <h1>Settings</h1>
      <h2><KeyRound size={15} />Your AIs</h2>
      <p class="lead"><LockKeyhole size={13} />{secure ? "Keys are encrypted by your operating system and are only sent to the provider you choose." : "Secure storage is not available on this computer, so keys are kept in memory and forgotten when you quit."} Your messages and the files an AI reads go to its provider. Claude Code is separate: it uses its own sign-in, which Umbra never sees.</p>
      {s.providers.map((p) => <ProviderCard key={p.id} p={p} active={p.id === s.activeProvider} keyState={keyStates.value[p.id] ?? "none"} refresh={refresh} />)}
      <button class="btn" onClick={add}><Plus size={13} />Add OpenAI-compatible server</button>
      <h2>Layout</h2>
      <Setting title="Main view" detail="Switch at any time at the top of the window."><select class="field" value={s.layout} onChange={(e) => set({ layout: e.currentTarget.value as Settings["layout"] })}><option value="ai">AI: chat in the middle</option><option value="code">Code: editor in the middle</option></select></Setting>
      <h2>What the AIs may do</h2>
      <Setting title="Edits" detail="Commands always need your approval, whichever you choose."><select class="field" value={s.editMode} onChange={(e) => set({ editMode: e.currentTarget.value as Settings["editMode"] })}><option value="review">Review every edit</option><option value="auto">Write immediately, except protected files</option></select></Setting>
      <Setting title="Protected files" detail="Edits to these always wait for review. One pattern per line."><textarea class="field mono" rows={6} defaultValue={s.protectedPatterns.join("\n")} spellcheck={false} onChange={(e) => set({ protectedPatterns: e.currentTarget.value.split("\n").map((x) => x.trim()).filter(Boolean) })} /></Setting>
      <Setting title="Suggestions while typing" detail="Shows grey AI completions; Tab accepts. Sends code near the cursor after each pause, which uses tokens."><Toggle label="Suggestions while typing" on={s.inlineCompletions} onChange={(v) => set({ inlineCompletions: v })} /></Setting>
      <h2>Editor</h2>
      <Setting title="Font size"><input class="field num" type="number" min={8} max={32} value={s.fontSize} onChange={(e) => set({ fontSize: Number(e.currentTarget.value) || 13 })} /></Setting>
      <Setting title="Tab size" detail="Used when a file's own indentation cannot be detected."><input class="field num" type="number" min={1} max={8} value={s.tabSize} onChange={(e) => set({ tabSize: Number(e.currentTarget.value) || 2 })} /></Setting>
      <Setting title="Word wrap"><Toggle label="Word wrap" on={s.wordWrap} onChange={(v) => set({ wordWrap: v })} /></Setting>
      <Setting title="Minimap"><Toggle label="Minimap" on={s.minimap} onChange={(v) => set({ minimap: v })} /></Setting>
    </div></div>
  );
}
