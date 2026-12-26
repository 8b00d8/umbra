import Anthropic from "@anthropic-ai/sdk";
import type { ModelInfo, ProviderConfig } from "../../shared/types";
import { UserError } from "../errors";
import type { Message, Provider, ToolCall, Turn, TurnHandlers, TurnRequest } from "./provider";

type Beta = Anthropic.Beta.Messages.BetaMessageParam;

/** Models that predate adaptive thinking and the effort setting. */
const LEGACY = /claude-(3|haiku-4|sonnet-4-5|sonnet-4-0|sonnet-4-2|opus-4-[0125])/;

export class AnthropicProvider implements Provider {
  private client: Anthropic;
  private official: boolean;
  constructor(private config: ProviderConfig, key: string | null) {
    this.official = !config.baseUrl;
    // Without a key the SDK looks for ANTHROPIC_AUTH_TOKEN or an `ant auth login` profile.
    // Those belong to the official endpoint only, so a custom address must have its own key.
    if (!key && !this.official) throw new UserError(`Add an API key for ${config.name} in Settings.`);
    this.client = new Anthropic({ ...(key && { apiKey: key }), baseURL: config.baseUrl || "https://api.anthropic.com" });
  }

  private tuning(effort = this.config.effort) {
    if (LEGACY.test(this.config.model)) return { max_tokens: 64000 };
    return {
      max_tokens: 128000,
      thinking: { type: "adaptive" as const, display: "summarized" as const },
      output_config: { effort },
    };
  }
  /** If the model's safety system declines, the API may retry on another Claude model within the same call. */
  private fallback() {
    return this.official ? { betas: ["server-side-fallback-2026-07-01" as const], fallbacks: "default" as const } : {};
  }

  async turn(request: TurnRequest, on: TurnHandlers): Promise<Turn> {
    const params = {
      model: this.config.model,
      ...this.tuning(),
      ...this.fallback(),
      cache_control: { type: "ephemeral" as const },
      system: request.system,
      tools: request.tools.map((t) => ({
        name: t.name, description: t.description, input_schema: t.schema as Anthropic.Beta.Messages.BetaTool.InputSchema,
        // Gateways may reject this field, so it is only sent to the real API.
        ...(this.official && { eager_input_streaming: true }),
      })),
      messages: toAnthropic(request.messages),
    };
    for (let attempt = 0; ; attempt++) {
      let started = false;
      try {
        const stream = this.client.beta.messages.stream(params, { signal: request.signal });
        for await (const event of stream) {
          if (event.type === "content_block_start") {
            if (event.content_block.type === "tool_use") on.onToolDraft(event.content_block.name);
          } else if (event.type === "content_block_delta") {
            if (event.delta.type === "text_delta") { started = true; on.onText(event.delta.text); }
            else if (event.delta.type === "thinking_delta" && event.delta.thinking) on.onThinking(event.delta.thinking);
          }
        }
        return toTurn(await stream.finalMessage(), on);
      } catch (error) {
        if (request.signal.aborted) throw error;
        // Anything that is not an API error is unparseable tool input or a dropped connection: ask again.
        const retry = !(error instanceof Anthropic.APIError) && !(error instanceof Anthropic.AnthropicError && /api.?key|auth|credential/i.test(error.message));
        if (!retry || attempt >= 2) throw explain(error, this.config);
        on.onNotice(started ? "The connection dropped. Asking again; the text above may repeat." : "The connection dropped. Asking again.");
      }
    }
  }

  async complete(system: string, prompt: string, signal: AbortSignal): Promise<string> {
    try {
      const message = await this.client.beta.messages.create({
        model: this.config.model, ...this.tuning("low"), max_tokens: 8000, ...this.fallback(), system, messages: [{ role: "user", content: prompt }],
      }, { signal });
      if (message.stop_reason === "refusal") throw new UserError("The model declined this request");
      if (message.stop_reason === "max_tokens") throw new UserError("The model's answer was cut off");
      return message.content.map((b) => b.type === "text" ? b.text : "").join("");
    } catch (error) { if (signal.aborted) throw error; throw explain(error, this.config); }
  }

  async models(): Promise<ModelInfo[]> {
    try {
      const ids: ModelInfo[] = [];
      for await (const model of this.client.models.list({ limit: 100 })) ids.push({ id: model.id });
      return ids;
    } catch (error) { throw explain(error, this.config); }
  }
}

function toAnthropic(messages: Message[]): Beta[] {
  return messages.map((m): Beta => {
    if (m.role === "user") return { role: "user", content: m.text };
    if (m.role === "tool") {
      return { role: "user", content: m.results.map((r) => ({ type: "tool_result" as const, tool_use_id: r.id, content: r.content || "(no output)", is_error: r.isError })) };
    }
    // Replay our own turns exactly as received; thinking blocks are only valid unchanged.
    if (m.native?.kind === "anthropic") return { role: "assistant", content: m.native.content as Anthropic.Beta.Messages.BetaContentBlockParam[] };
    return {
      role: "assistant",
      content: [
        ...(m.text.trim() ? [{ type: "text" as const, text: m.text }] : []),
        ...m.calls.map((c) => ({ type: "tool_use" as const, id: c.id.replace(/[^a-zA-Z0-9_-]/g, "_"), name: c.name, input: c.input })),
      ],
    };
  }).filter((m) => m.content && m.content.length > 0);
}

function toTurn(message: Anthropic.Beta.Messages.BetaMessage, on: TurnHandlers): Turn {
  const calls: ToolCall[] = [];
  let text = "";
  for (const block of message.content) {
    if (block.type === "text") text += block.text;
    else if (block.type === "tool_use") {
      const ok = block.input !== null && typeof block.input === "object" && !Array.isArray(block.input);
      calls.push({ id: block.id, name: block.name, input: ok ? block.input as Record<string, unknown> : {}, ...(!ok && { invalid: JSON.stringify(block.input) }) });
    } else if (block.type === "fallback") on.onNotice(`${block.from.model} declined part of this request; ${block.to.model} continued.`);
  }
  const u = message.usage;
  const turn: Turn = {
    message: { role: "assistant", text, calls, native: { kind: "anthropic", content: message.content } },
    stop: "end",
    usage: { input: u.input_tokens + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0), output: u.output_tokens },
  };
  switch (message.stop_reason) {
    case "tool_use": turn.stop = "tools"; break;
    case "pause_turn": turn.stop = "pause"; break;
    case "max_tokens": turn.stop = "length"; break;
    case "refusal": turn.stop = "refusal"; turn.detail = message.stop_details?.type === "refusal" ? message.stop_details.explanation ?? undefined : undefined; break;
    case "end_turn": case "stop_sequence": break;
    case "model_context_window_exceeded": throw new UserError("This conversation no longer fits in the model's context. Start a new chat to continue.");
    default: throw new UserError(`The model stopped unexpectedly (${message.stop_reason ?? "no reason given"})`);
  }
  return turn;
}

function explain(error: unknown, config: ProviderConfig): Error {
  if (error instanceof UserError) return error;
  if (error instanceof Anthropic.AuthenticationError) return new UserError(`${config.name} rejected the API key. Check it in Settings.`);
  if (error instanceof Anthropic.PermissionDeniedError) return new UserError(`Your ${config.name} key does not have access: ${error.message}`);
  if (error instanceof Anthropic.NotFoundError) return new UserError(`Model "${config.model}" was not found. Choose another in Settings.`);
  if (error instanceof Anthropic.RateLimitError) return new UserError(`${config.name} rate limit reached. Wait a moment, then try again.`);
  if (error instanceof Anthropic.APIConnectionError) return new UserError(`Could not reach ${config.name}. Check your internet connection.`);
  if (error instanceof Anthropic.APIError) return new UserError(`${config.name} error${error.status ? ` ${error.status}` : ""}: ${error.message}`);
  if (error instanceof Anthropic.AnthropicError && /api.?key|auth|credential/i.test(error.message)) return new UserError(`No ${config.name} credentials found. Add an API key in Settings.`);
  return new UserError(`${config.name}: ${error instanceof Error ? error.message : String(error)}`);
}
