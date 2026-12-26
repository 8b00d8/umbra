import { computed, signal } from "@preact/signals";
import type { KeyState, ProviderConfig } from "../shared/types";
import { call } from "./api";
import { isLocal, modelLists } from "./chat/models";
import { settings } from "./state";
import { toastError } from "./ui/overlays";

/** How an AI presents itself: its colour, what it is good for and what to ask it first. */
export interface Persona { name: string; color: string; /** Angle of its corona, so that no two look alike. */ turn: number; about: string; starters: string[] }

const SHOW = "What is open in the app right now?", PAGE = "Make a small web page about something fun and show it to me", DRAW = "Draw a simple picture and show it to me";
const PERSONAS: Record<string, Persona> = {
  anthropic: { name: "Claude", color: "#e0926e", turn: 300, about: "Ask me anything. I can make files, pictures and web pages, and show them right here.", starters: [PAGE, DRAW, "Explain what is in this folder", "Remember how I like my answers"] },
  openai: { name: "OpenAI", color: "#74c7a5", turn: 60, about: "Ask me anything. I can write files and open things for you.", starters: [PAGE, "Explain what is in this folder", SHOW] },
  gemini: { name: "Gemini", color: "#7aa2f7", turn: 120, about: "Ask me anything. I can make files and pictures and open them for you.", starters: [DRAW, "Explain what is in this folder", SHOW] },
  openrouter: { name: "OpenRouter", color: "#c58af0", turn: 200, about: "One key, many models. Pick one below.", starters: ["Explain what is in this folder", PAGE, SHOW] },
  ollama: { name: "Ollama", color: "#d5d5e2", turn: 0, about: "I run on your own computer. Nothing you write here leaves it.", starters: ["Where are you?", "What files are here?", SHOW] },
  lmstudio: { name: "LM Studio", color: "#66c2dd", turn: 250, about: "I use the model you loaded. Nothing you write here leaves your computer.", starters: ["Where are you?", "What files are here?", SHOW] },
};
export const CLAUDE_CODE: Persona = { name: "Claude Code", color: "#e0926e", turn: 150, about: "Runs with your own Claude account, no API key needed. It can show you files, pictures and web pages right here.", starters: [] };

export function personaOf(p: ProviderConfig): Persona {
  return PERSONAS[p.id] ?? { name: p.name, color: "#a78bfa", turn: 30, about: "Ask me anything. I can open things for you too.", starters: ["What files are here?", SHOW] };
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
