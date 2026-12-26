import { signal } from "@preact/signals";
import type { ModelInfo, ProviderConfig } from "../../shared/types";
import { call } from "../api";
import { attempt } from "../ui/overlays";
import { settings, updateSettings } from "../state";
import { enterAi } from "./store";

const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])([:/]|$)/;
export const isLocal = (p: ProviderConfig) => LOCAL.test(p.baseUrl);

export interface ModelList { models: ModelInfo[]; error?: string }
/** What each provider last reported, by provider id. */
export const modelLists = signal<Record<string, ModelList>>({});

/** Asks a provider for its models. A local provider without a model gets the one its app has loaded. */
export async function loadModels(id: string): Promise<ModelList> {
  let result: ModelList;
  try {
    const models = await call("ai:models", id);
    result = { models: [...models].sort((a, b) => Number(!!b.loaded) - Number(!!a.loaded)) };
  } catch (error) { result = { models: [], error: (error as Error).message }; }
  modelLists.value = { ...modelLists.value, [id]: result };
  const p = settings.value?.providers.find((x) => x.id === id);
  if (p && isLocal(p) && !p.model) {
    const pick = result.models.find((m) => m.loaded) ?? (result.models.length === 1 ? result.models[0] : undefined);
    if (pick) await chooseModel(id, pick.id);
  }
  return result;
}

/** Looks for running local apps, such as LM Studio and Ollama. Ones that do not answer are simply left out of the menu. */
export const findLocalModels = () => Promise.all((settings.value?.providers ?? []).filter(isLocal).map((p) => loadModels(p.id)));

// One at a time: each change rewrites the provider list, so overlapping ones would undo each other.
let last: Promise<unknown> = Promise.resolve();
export function chooseModel(id: string, model: string, activate = false) {
  return last = last.catch(() => {}).then(async () => {
    await updateSettings({ providers: settings.value!.providers.map((p) => p.id === id ? { ...p, model } : p) });
    if (activate) await attempt(() => enterAi(id));
  });
}
