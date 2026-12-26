import { computed, signal } from "@preact/signals";
import type { KeyState, ProviderConfig } from "../shared/types";
import { call } from "./api";
import { isLocal, modelLists } from "./chat/models";
import { settings } from "./state";
import { toastError } from "./ui/overlays";

/** How an AI presents itself: its colour, its symbol, what it is good for and what to ask it first. */
export interface Persona { name: string; color: string; icon: "claude" | "code" | "aperture" | "gem" | "route" | "mountain" | "box" | "server"; about: string; starters: string[] }

const SHOW = "What is open in the app right now?", PAGE = "Make a small web page about something fun and show it to me", DRAW = "Draw a simple picture and show it to me";
const PERSONAS: Record<string, Persona> = {
  anthropic: { name: "Claude", color: "#e0926e", icon: "claude", about: "I can work on this folder with you, run the app for you, and show you files, pictures and web pages as we go.", starters: [PAGE, DRAW, "Explain what is in this folder", "Remember how I like my answers"] },
  openai: { name: "OpenAI", color: "#74c7a5", icon: "aperture", about: "I can answer questions, write and change files, and open things in the app for you.", starters: [PAGE, "Explain what is in this folder", SHOW] },
  gemini: { name: "Gemini", color: "#7aa2f7", icon: "gem", about: "I can read this folder, make files and pictures, and open them for you in the app.", starters: [DRAW, "Explain what is in this folder", SHOW] },
  openrouter: { name: "OpenRouter", color: "#c58af0", icon: "route", about: "One key, many models. Pick one below, and I can use the app for you with any that supports tools.", starters: ["Explain what is in this folder", PAGE, SHOW] },
  ollama: { name: "Ollama", color: "#d5d5e2", icon: "mountain", about: "I run on your own computer, so nothing you write here leaves it. I can look around the folder and open things for you.", starters: ["Where are you?", "What files are here?", SHOW] },
  lmstudio: { name: "LM Studio", color: "#66c2dd", icon: "box", about: "I use the model you loaded in LM Studio. Nothing you write here leaves your computer.", starters: ["Where are you?", "What files are here?", SHOW] },
};
export const CLAUDE_CODE: Persona = { name: "Claude Code", color: "#e0926e", icon: "code", about: "Claude Code runs here with your own Claude account, so it needs no API key. It can open tabs, show pictures and use the preview in this window.", starters: [] };

export function personaOf(p: ProviderConfig): Persona {
  return PERSONAS[p.id] ?? { name: p.name, color: "#a78bfa", icon: "server", about: "I can help with this folder and open things in the app for you.", starters: ["What files are here?", SHOW] };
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
