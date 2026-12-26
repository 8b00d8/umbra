import { computed, signal } from "@preact/signals";
import type { KeyState, ProviderConfig } from "../shared/types";
import { call } from "./api";
import { isLocal, modelLists } from "./chat/models";
import { settings } from "./state";
import { toastError } from "./ui/overlays";

/** How an AI presents itself: its colour, what it is good for and what to ask it first. */
export interface Persona { name: string; color: string; /** Two characters that stand for it. Not the company's logo. */ mark: string; about: string; starters: string[] }

const SHOW = "What is open in the app right now?", PAGE = "Create a one-page website and open it", DRAW = "Draw a diagram of this folder and show it";
const PERSONAS: Record<string, Persona> = {
  anthropic: { name: "Claude", color: "#e0926e", mark: "Cl", about: "Writes and edits files, creates pages and images, and shows the result here.", starters: [PAGE, DRAW, "Summarize what is in this folder", "Remember a preference…"] },
  openai: { name: "OpenAI", color: "#74c7a5", mark: "OA", about: "Writes and edits files and opens them here.", starters: [PAGE, "Summarize what is in this folder", SHOW] },
  gemini: { name: "Gemini", color: "#7aa2f7", mark: "Ge", about: "Writes and edits files, creates images, and opens them here.", starters: [DRAW, "Summarize what is in this folder", SHOW] },
  openrouter: { name: "OpenRouter", color: "#c58af0", mark: "OR", about: "One key for many models. Choose the model below.", starters: ["Summarize what is in this folder", PAGE, SHOW] },
  ollama: { name: "Ollama", color: "#d5d5e2", mark: "Ol", about: "Runs on this computer. Messages and files do not leave it.", starters: ["What files are here?", "Summarize what is in this folder", SHOW] },
  lmstudio: { name: "LM Studio", color: "#66c2dd", mark: "LM", about: "Uses the model loaded in LM Studio. Messages and files do not leave this computer.", starters: ["What files are here?", SHOW] },
};
export const CLAUDE_CODE: Persona = { name: "Claude Code", color: "#e0926e", mark: ">_", about: "Uses your Claude account. No API key needed. Files, images and pages it opens appear here.", starters: [] };

export function personaOf(p: ProviderConfig): Persona {
  return PERSONAS[p.id] ?? { name: p.name, color: "#a78bfa", mark: p.name.slice(0, 2), about: "Works with the files in this folder.", starters: ["What files are here?", SHOW] };
}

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
