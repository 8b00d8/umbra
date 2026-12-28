import type { ModelInfo, ProviderConfig } from "../../shared/types";
import { AnthropicProvider } from "./anthropic";
import { OllamaProvider } from "./ollama";
import { OpenAIProvider } from "./openai";

export interface JsonSchema {
  type: "object";
  properties: Record<string, { type: string; description?: string; enum?: string[]; items?: unknown }>;
  required: string[];
}
export interface ToolDef { name: string; description: string; schema: JsonSchema }

export interface ToolCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
  /** Raw text when the model produced arguments that are not valid JSON. */
  invalid?: string;
  /** Vendor data that must be echoed back (Gemini thought signatures). */
  extra?: unknown;
}
/** `saved` replaces the content in the chat file on disk, for contents that must not be stored. */
export interface ToolResult { id: string; name: string; content: string; isError: boolean; saved?: string }

/** Provider-neutral history. It is only ever appended to, never edited. */
export type Message =
  | { role: "user"; text: string; saved?: string; /** Written by Umbra, not by the user. */ own?: true; /** The message in the chat that this belongs to. */ turn?: string }
  | { role: "assistant"; text: string; calls: ToolCall[]; native?: { kind: string; content: unknown } }
  | { role: "tool"; results: ToolResult[] };

export interface TurnRequest { /** What a local model can hold, in tokens. */ room?: number; system: string; tools: ToolDef[]; messages: Message[]; signal: AbortSignal; /** Small talk is answered at once; something hard is thought through, unless the user chose otherwise. */ effort?: "none" | "hard" }
export interface TurnHandlers {
  onText(delta: string): void;
  onThinking(delta: string): void;
  onNotice(text: string): void;
  /** The model has begun writing a tool call; its input is still streaming. */
  onToolDraft(name: string): void;
}
export interface Turn {
  message: Extract<Message, { role: "assistant" }>;
  /** Only "tools" means the calls are complete and may run. */
  stop: "end" | "tools" | "length" | "refusal" | "pause";
  detail?: string;
  usage: { input: number; output: number };
}

export interface Provider {
  /** The user wants a local model to think as long as it needs. */
  readonly thorough?: boolean;
  turn(request: TurnRequest, handlers: TurnHandlers): Promise<Turn>;
  /** One short, tool-free answer. */
  complete(system: string, prompt: string, signal: AbortSignal): Promise<string>;
  models(): Promise<ModelInfo[]>;
  /** Loads a local model into memory, so that the first answer does not wait for it. */
  warm?(): Promise<void>;
  /** How many tokens a local model can hold, when its server says so. */
  room?(signal: AbortSignal): Promise<number | null>;
}

/** `own`: starts Umbra's own engine and gives its address. */
export function createProvider(config: ProviderConfig, key: string | null, own?: () => Promise<string>): Provider {
  return config.kind === "anthropic" ? new AnthropicProvider(config, key) : config.id === "ollama" || config.id === "umbra" ? new OllamaProvider(config, key, config.id === "umbra" ? own : undefined) : new OpenAIProvider(config, key);
}
