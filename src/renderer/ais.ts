import { computed, signal } from "@preact/signals";
import type { KeyState, ProviderConfig } from "../shared/types";
import { call } from "./api";
import { isLocal, modelLists } from "./chat/models";
import { settings } from "./state";
import { toastError } from "./ui/overlays";

export { CLAUDE_CODE, personaOf, type Persona } from "../shared/personas";

export const activeProvider = computed(() => settings.value?.providers.find((p) => p.id === settings.value!.activeProvider));
export const keyStates = signal<Record<string, KeyState>>({});
export const refreshKeys = () => call("keys:state").then((s) => { keyStates.value = s; }, toastError);

export interface AiStatus { ready: boolean; text: string }
export function statusOf(p: ProviderConfig): AiStatus {
  if (isLocal(p)) {
    const list = modelLists.value[p.id];
    if (!list) return { ready: false, text: "Looking…" };
    if (list.error) return { ready: false, text: "Not running" };
    if (!p.model) return { ready: false, text: list.models.length ? "Choose a model" : "No models" };
    return { ready: true, text: p.model };
  }
  if ((keyStates.value[p.id] ?? "none") === "none") return { ready: false, text: "Needs an API key" };
  return p.model ? { ready: true, text: p.model } : { ready: false, text: "Choose a model" };
}
