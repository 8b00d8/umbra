import { setTimeout as sleep } from "node:timers/promises";
import type { ProviderConfig } from "../../shared/types";
import { UserError } from "../errors";
import type { Message, Provider, ToolCall, Turn, TurnHandlers, TurnRequest } from "./provider";

/** Chat Completions protocol: OpenAI, Gemini, OpenRouter, Ollama, LM Studio, vLLM and similar servers. */
export class OpenAIProvider implements Provider {
  constructor(private config: ProviderConfig, private key: string | null) {}

  private async request(path: string, body: unknown, signal: AbortSignal): Promise<Response> {
    const url = this.config.baseUrl.replace(/\/+$/, "") + path;
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await fetch(url, {
          method: body ? "POST" : "GET", signal,
          redirect: "error", // never forward the key to another host
          headers: { ...(body ? { "content-type": "application/json" } : {}), ...(this.key && { authorization: `Bearer ${this.key}` }) },
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
      } catch (error) {
        if (signal.aborted) throw error;
        const local = /\/\/(localhost|127\.0\.0\.1)/.test(url);
        throw new UserError(local ? `${this.config.name} is not running at ${this.config.baseUrl}` : `Could not reach ${this.config.name}. Check your internet connection.`);
      }
      if (res.ok) return res;
      const text = await res.text();
      if ((res.status === 429 || res.status >= 500) && attempt < 2) {
        const after = Number(res.headers.get("retry-after"));
        await sleep(Math.min(after > 0 ? after * 1000 : 800 * 2 ** attempt, 20000), undefined, { signal });
        continue;
      }
      let detail = text.slice(0, 400);
      try { const j = JSON.parse(text); const e = (Array.isArray(j) ? j[0] : j).error; detail = e?.message ?? (typeof e === "string" ? e : detail); } catch { /* not JSON */ }
      if (res.status === 401) throw new UserError(this.key ? `${this.config.name} rejected the API key. Check it in Settings.` : `${this.config.name} needs an API key. Add one in Settings.`);
      if (res.status === 429) throw new UserError(`${this.config.name} rate limit reached: ${detail}`);
      throw new UserError(`${this.config.name} error ${res.status}: ${detail}`);
    }
  }

  private model(): string {
    if (!this.config.model) throw new UserError(`Choose a ${this.config.name} model in Settings first.`);
    return this.config.model;
  }

  async turn(request: TurnRequest, on: TurnHandlers): Promise<Turn> {
    const res = await this.request("/chat/completions", {
      model: this.model(),
      stream: true,
      stream_options: { include_usage: true },
      messages: [{ role: "system", content: request.system }, ...request.messages.flatMap(toOpenAI)],
      tools: request.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.schema } })),
    }, request.signal);

    let text = "", finish: string | null = null, sawDone = false;
    const usage = { input: 0, output: 0 };
    const partial: { id: string; name: string; args: string; extra?: unknown }[] = [];
    for await (const data of sse(res)) {
      if (data === "[DONE]") { sawDone = true; break; }
      let chunk: any;
      try { chunk = JSON.parse(data); } catch { throw new UserError(`${this.config.name} sent a response that could not be read`); }
      if (chunk.error) throw new UserError(`${this.config.name}: ${chunk.error.message ?? JSON.stringify(chunk.error)}`);
      if (chunk.usage) { usage.input = chunk.usage.prompt_tokens ?? 0; usage.output = chunk.usage.completion_tokens ?? 0; }
      const choice = chunk.choices?.[0];
      if (!choice) continue;
      if (choice.finish_reason) finish = choice.finish_reason;
      const delta = choice.delta ?? {};
      const thought = delta.reasoning_content ?? delta.reasoning;
      if (typeof thought === "string" && thought) on.onThinking(thought);
      if (delta.content) { text += delta.content; on.onText(delta.content); }
      for (const call of delta.tool_calls ?? []) {
        // Some servers omit the index and send each call whole; a new id then means a new call.
        const at = call.index ?? (call.id && partial.some((p) => p.id === call.id) ? partial.findIndex((p) => p.id === call.id) : call.id || !partial.length ? partial.length : partial.length - 1);
        const slot = partial[at] ??= { id: "", name: "", args: "" };
        if (call.id) slot.id = call.id;
        if (call.function?.name && !slot.name) { slot.name = call.function.name; on.onToolDraft(slot.name); }
        const args = call.function?.arguments;
        if (args) slot.args += typeof args === "string" ? args : JSON.stringify(args);
        if (call.extra_content) slot.extra = call.extra_content;
      }
    }
    if (!finish && !sawDone) throw new UserError(`${this.config.name} closed the connection before the answer was complete`);

    const calls: ToolCall[] = partial.filter(Boolean).map((p, i) => {
      const call: ToolCall = { id: p.id || `call_${Date.now().toString(36)}_${i}`, name: p.name, input: {}, ...(p.extra !== undefined && { extra: p.extra }) };
      try {
        const value = JSON.parse(p.args || "{}");
        if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error();
        call.input = value;
      } catch { call.invalid = p.args; }
      return call;
    });
    const stop = finish === "length" ? "length" : finish === "content_filter" ? "refusal" : calls.length ? "tools" : "end";
    return { message: { role: "assistant", text, calls }, stop, usage };
  }

  async complete(system: string, prompt: string, signal: AbortSignal): Promise<string> {
    const res = await this.request("/chat/completions", { model: this.model(), messages: [{ role: "system", content: system }, { role: "user", content: prompt }] }, signal);
    const choice = (await res.json() as any).choices?.[0];
    if (!choice || typeof choice.message?.content !== "string") throw new UserError(`${this.config.name} returned no text`);
    return choice.message.content;
  }

  async models(): Promise<string[]> {
    const body = await (await this.request("/models", null, AbortSignal.timeout(20000))).json() as any;
    return (body.data ?? []).map((m: any) => String(m.id).replace(/^models\//, "")).sort();
  }
}

function toOpenAI(m: Message): unknown[] {
  if (m.role === "user") return [{ role: "user", content: m.text }];
  if (m.role === "tool") return m.results.map((r) => ({ role: "tool", tool_call_id: r.id, content: (r.isError ? "ERROR: " : "") + (r.content || "(no output)") }));
  if (!m.text && !m.calls.length) return [];
  return [{
    role: "assistant", content: m.text || null,
    ...(m.calls.length && { tool_calls: m.calls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.input) }, ...(c.extra !== undefined && { extra_content: c.extra }) })) }),
  }];
}

/** Yields the data payload of each server-sent event. */
export async function* sse(res: Response): AsyncGenerator<string> {
  if (!res.body) throw new UserError("The server sent an empty response");
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const bytes of res.body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(bytes, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop()!;
    for (const line of lines) if (line.startsWith("data:")) yield line.slice(5).trim();
  }
  if (buffer.startsWith("data:")) yield buffer.slice(5).trim();
}
