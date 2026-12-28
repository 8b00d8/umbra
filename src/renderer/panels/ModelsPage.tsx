import { signal } from "@preact/signals";
import { useEffect, useState } from "preact/hooks";
import { ArrowDownToLine, Cpu, LoaderCircle, Search, Trash2, X } from "lucide-preact";
import type { FoundModel, ModelHit, ModelJob, ModelSize, OwnModel } from "../../shared/types";
import { call, on } from "../api";
import { chooseModel, loadModels } from "../chat/models";
import { settings } from "../state";
import { update } from "../ui/Update";
import { attempt, confirm, IconButton, toast } from "../ui/overlays";

export const modelJobs = signal<ModelJob[]>([]);
on("models:changed", (jobs) => { modelJobs.value = jobs; });
const gb = (n: number) => n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`;
const FITS = { yes: "", tight: "Tight for this computer's memory", no: "Too big for this computer's memory" };

/** Models that come in take the place of the ones that were used in the other app. */
async function settle(name: string) {
  const s = settings.value!, now = s.providers.find((p) => p.id === "umbra"), old = s.providers.find((p) => p.id === s.activeProvider && ["ollama", "lmstudio"].includes(p.id));
  if (!now?.model || old) await chooseModel("umbra", name, !!old || s.activeProvider === "umbra" || !s.providers.find((p) => p.id === s.activeProvider)?.model);
}
const askToMove = (list: FoundModel[]) => confirm(list.length === 1 ? `Move ${list[0]!.name} into Umbra?` : `Move ${list.length} models into Umbra?`, `They will no longer be in ${[...new Set(list.map((f) => f.from))].join(" and ")}. On the same disk this needs no extra space.`, "Move into Umbra");
/** One after another. When everything that can move is here, Umbra stops using the other apps. */
async function moveIn(list: FoundModel[]) {
  // The model that was in use comes last, so that it is the one that goes on being used.
  const s = settings.value!, old = s.providers.find((p) => p.id === s.activeProvider)?.model.toLowerCase().split("/").pop() ?? "", close = (f: FoundModel) => !!old && (f.name.toLowerCase() === old || f.id.toLowerCase().includes(old) || f.name.startsWith(old.split(/[@:]/)[0]!));
  const names: string[] = []; let using = "";
  for (const f of list) await attempt(async () => { const name = await call("models:bring", f.id); names.push(name); if (close(f)) using = name; });
  if (!names.length) return;
  await settle(using || names[0]!);
  const left = (await call("models:found")).filter((f) => !f.problem);
  if (!left.length) await attempt(() => call("models:only", true));
  toast(`${names.length === 1 ? "1 model is" : `${names.length} models are`} in Umbra now.${left.length ? "" : " Umbra no longer uses LM Studio or Ollama."}`, "ok");
}

const later = signal<string[]>(JSON.parse(localStorage.getItem("move.later") ?? "[]")), offered = signal<FoundModel[]>([]);
/** On the start: offers to move the models of other apps in. Asked once for the same models. */
export function MoveCard() {
  const [busy, setBusy] = useState(false), list = offered.value.filter((f) => !f.problem);
  useEffect(() => { call("models:found").then((f) => { offered.value = f; }, () => {}); }, []);
  if (!settings.value || update.value?.show || !list.length || (!busy && !list.some((f) => !later.value.includes(f.id)))) return null;
  const from = [...new Set(list.map((f) => f.from))].join(" and "), job = modelJobs.value.find((j) => j.kind === "move" && !j.error);
  const close = () => { later.value = list.map((f) => f.id); localStorage.setItem("move.later", JSON.stringify(later.value)); };
  return <div class="update-card" role="status"><Cpu size={18} /><div><b>{busy ? "Moving your models into Umbra" : list.length === 1 ? "Move your local model into Umbra?" : `Move your ${list.length} local models into Umbra?`}</b>
    <p>{busy ? job ? `${job.name}: ${job.step.toLowerCase()}${job.total ? ` ${Math.floor(job.done / job.total * 100)}%` : ""}` : "Starting…" : `Umbra then runs ${list.length === 1 ? "it" : "them"} by itself, with enough memory for its work, and won't use ${from} any more. ${list.length === 1 ? "It leaves" : "They leave"} ${from}. On the same disk no extra space is needed.`}</p>
    {!busy && <div class="buttons"><button class="btn small" onClick={close}>Not now</button><button class="btn small primary" onClick={() => { setBusy(true); void moveIn(list).then(async () => { close(); offered.value = await call("models:found"); }).catch(() => {}).finally(() => setBusy(false)); }}>Move all into Umbra</button></div>}</div></div>;
}

/** Umbra's own local models: what is here, what can move in, and what can be downloaded. */
export function ModelsPage() {
  const [own, setOwn] = useState<OwnModel[] | null>(null), [found, setFound] = useState<FoundModel[]>([]), [error, setError] = useState(""), [query, setQuery] = useState("");
  const refresh = async () => {
    setError("");
    try { setOwn(await call("models:list")); } catch (e) { setOwn([]); setError((e as Error).message); }
    try { setFound(await call("models:found")); } catch (e) { setError((e as Error).message); }
    void loadModels("umbra");
  };
  useEffect(() => { void refresh(); void call("models:jobs").then((j) => { modelJobs.value = j; }, () => {}); const again = () => void refresh(); addEventListener("focus", again); return () => removeEventListener("focus", again); }, []);
  const used = settings.value?.providers.find((p) => p.id === "umbra")?.model, active = settings.value?.activeProvider === "umbra", jobs = modelJobs.value, can = found.filter((f) => !f.problem);
  const move = async (list: FoundModel[]) => { if (await askToMove(list)) { await moveIn(list); await refresh(); } };
  const download = (name: string) => void attempt(async () => { const at = await call("models:download", name); toast(`${at} is ready`, "ok"); await settle(at); await refresh(); });
  return <div class="models-page">
    <p class="lead">Umbra runs these models by itself, on this computer. You need neither LM Studio nor Ollama for them.</p>
    {error && <p class="warn">{error}</p>}
    {jobs.length > 0 && <div class="model-jobs">{jobs.map((j) => <div key={j.name} class={`model-job ${j.error ? "failed" : ""}`} role="status">
      <div><b>{j.name}</b><small>{j.error ?? `${j.step}${j.total ? `, ${gb(j.done)} of ${gb(j.total)}` : "…"}`}</small></div>
      <IconButton small label={j.error ? `Close ${j.name}` : `Stop ${j.name}`} onClick={() => void call("models:cancel", j.name)}><X size={13} /></IconButton>
      {!j.error && <progress max={j.total || 1} value={j.total ? j.done : undefined} aria-label={`Progress of ${j.name}`} />}</div>)}</div>}

    <h2>In Umbra</h2>
    {!own ? <p class="muted">Looking…</p> : !own.length ? <p class="muted">No models yet. {can.length ? "Move the ones you already have in, just below." : "Find one below."}</p> : <ul class="model-rows">{own.map((m) => <li key={m.name}>
      <div><b>{m.name}</b><small>{[gb(m.size), m.parameters, m.loaded && "In memory", FITS[m.fits]].filter(Boolean).join(" · ")}</small></div>
      {used === m.name && active ? <span class="tag">In use</span> : <button class="btn small" onClick={() => void chooseModel("umbra", m.name, true)}>Use</button>}
      <IconButton small label={`Delete ${m.name}`} onClick={() => void confirm(`Delete ${m.name}?`, `This frees ${gb(m.size)}. To use it again you would have to download it.`, "Delete", true).then((yes) => yes && attempt(async () => { await call("models:remove", m.name); if (used === m.name) await chooseModel("umbra", ""); await refresh(); }))}><Trash2 size={13} /></IconButton></li>)}</ul>}

    {found.length > 0 && <>
      <h2>In your other apps{can.length > 1 && <button class="btn small primary" disabled={jobs.some((j) => j.kind === "move" && !j.error)} onClick={() => void move(can)}>Move all into Umbra</button>}</h2>
      <ul class="model-rows">{found.map((f) => <li key={f.id}><div><b>{f.name}</b><small>{f.problem ?? `${f.from} · ${gb(f.size)}`}</small></div>
        {f.problem ? f.look && <button class="btn small" onClick={() => setQuery(f.look!)}>Find it</button> : <button class="btn small" disabled={jobs.some((j) => j.name === f.name && !j.error)} onClick={() => void move([f])}>Move into Umbra</button>}</li>)}</ul></>}

    {settings.value?.ownOnly && <p class="muted only">Umbra does not use LM Studio or Ollama. <button class="link" onClick={() => void attempt(async () => { await call("models:only", false); })}>Use them again</button></p>}

    <h2>Get more</h2>
    <Browse key={query} start={query} have={new Set(own?.map((m) => m.name))} download={download} />
  </div>;
}

function Browse({ start, have, download }: { start: string; have: Set<string>; download(name: string): void }) {
  const [source, setSource] = useState<ModelHit["source"]>(start ? "huggingface" : "ollama"), [text, setText] = useState(start), [hits, setHits] = useState<ModelHit[] | null>(null), [busy, setBusy] = useState(false), [problem, setProblem] = useState(""), [open, setOpen] = useState("");
  const look = async (from = source) => { setBusy(true); setProblem(""); setOpen(""); try { setHits(await call("models:search", from, text)); } catch (e) { setHits([]); setProblem((e as Error).message); } setBusy(false); };
  useEffect(() => { void look(); }, [source]);
  return <>
    <form class="row model-search" onSubmit={(e) => { e.preventDefault(); void look(); }}>
      <select class="field" aria-label="Where to look" value={source} onChange={(e) => setSource(e.currentTarget.value as ModelHit["source"])}><option value="ollama">Ollama library</option><option value="huggingface">Hugging Face</option></select>
      <input class="field" aria-label="Search for models" placeholder="Search, for example qwen or gemma" value={text} spellcheck={false} onInput={(e) => setText(e.currentTarget.value)} /><button class="btn" disabled={busy}>{busy ? <LoaderCircle size={13} class="spin" /> : <Search size={13} />}Search</button></form>
    {problem ? <p class="warn">{problem}</p> : hits && !busy && !hits.length && <p class="muted">Nothing found.</p>}
    <ul class="model-rows">{hits?.map((h) => <li key={h.id} class="hit"><button class="hit-head" aria-expanded={open === h.id} onClick={() => setOpen(open === h.id ? "" : h.id)}><b>{h.id}</b><small>{[h.tags.join(", "), h.downloads && `${h.downloads} downloads`].filter(Boolean).join(" · ")}</small>{h.about && <p>{h.about}</p>}</button>{open === h.id && <Sizes hit={h} have={have} download={download} />}</li>)}</ul></>;
}

function Sizes({ hit, have, download }: { hit: ModelHit; have: Set<string>; download(name: string): void }) {
  const [list, setList] = useState<ModelSize[] | null>(null), [problem, setProblem] = useState(""), [all, setAll] = useState(false), jobs = modelJobs.value;
  useEffect(() => { call("models:sizes", hit.source, hit.id).then(setList, (e) => setProblem((e as Error).message)); }, []);
  if (problem) return <p class="warn">{problem}</p>;
  if (!list) return <p class="muted">Looking…</p>;
  if (!list.length) return <p class="muted">There is no version of it that Umbra can run.</p>;
  const some = list.filter((s) => s.best || !/fp16|f16|bf16|f32|-q\d/i.test(s.label)), shown = all || some.length < 2 ? list : some;
  return <ul class="model-sizes">{shown.map((s) => <li key={s.name}><div><b>{s.label}</b><small>{[gb(s.size), FITS[s.fits]].filter(Boolean).join(" · ")}</small></div>{s.best && <span class="tag">Best for this computer</span>}
    {have.has(s.name) ? <span class="tag">In Umbra</span> : <button class={`btn small ${s.best ? "primary" : ""}`} disabled={jobs.some((j) => j.name === s.name && !j.error)} onClick={() => download(s.name)}><ArrowDownToLine size={13} />Download</button>}</li>)}
    {shown.length < list.length && <li><button class="link" onClick={() => setAll(true)}>Show all {list.length} versions</button></li>}</ul>;
}
