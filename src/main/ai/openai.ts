import { setTimeout as sleep } from "node:timers/promises";
import type { ModelInfo, ProviderConfig } from "../../shared/types";
import { UserError } from "../errors";
import { isLocal } from "../settings";
import type { Message, Provider, ToolCall, Turn, TurnHandlers, TurnRequest } from "./provider";

/** Chat Completions protocol: OpenAI, Gemini, OpenRouter, Ollama, LM Studio, vLLM and similar servers. */
export class OpenAIProvider implements Provider {
  constructor(protected config: ProviderConfig, protected key: string | null) {}

  protected async request(path: string, body: unknown, signal: AbortSignal): Promise<Response> {
    const url = path.startsWith("/api/") ? new URL(path, this.config.baseUrl).href : this.config.baseUrl.replace(/\/+$/, "") + path;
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
        throw new UserError(isLocal(this.config) ? `${this.config.name} is not answering at ${this.config.baseUrl}. Open it and start its local server` : `Could not reach ${this.config.name}. Check your internet connection.`);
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
      if (res.status < 500 && this.config.model && /model.{0,80}not found|not found.{0,80}model|invalid model|model_not_found|no models? loaded/i.test(text)) {
        throw new UserError(`${this.config.name} does not have the model "${this.config.model}" ready. Choose one from the model menu below the message box. (${detail})`);
      }
      throw new UserError(`${this.config.name} error ${res.status}: ${detail}`);
    }
  }

  protected model(): string {
    if (!this.config.model) throw new UserError(`Choose a ${this.config.name} model in Settings first.`);
    return this.config.model;
  }

  async warm(): Promise<void> {}

  /** What tells LM Studio to answer without thinking, for a model that can do both. */
  private quiet: { model: string; body: object } | null = null;
  private async withoutThinking(model: string): Promise<object> {
    if (this.quiet?.model === model) return this.quiet.body;
    const list = (await this.local("/api/v1/models"))?.models;
    const entry = Array.isArray(list) ? list.find((m: any) => m.key === model || (m.loaded_instances ?? []).some((i: any) => i.id === model)) : null;
    const options: unknown = entry?.capabilities?.reasoning?.allowed_options;
    const body = !Array.isArray(options) ? {} : options.includes("off") ? { reasoning_effort: "none" } : options.includes("low") ? { reasoning_effort: "low" } : {};
    this.quiet = { model, body };
    return body;
  }

  async turn(request: TurnRequest, on: TurnHandlers): Promise<Turn> {
    const calm = this.config.id === "lmstudio" && (request.fast || !this.config.think), quiet = calm ? await this.withoutThinking(this.model()) : {};
    const send = (extra: object) => this.request("/chat/completions", {
      ...extra,
      model: this.model(),
      stream: true,
      stream_options: { include_usage: true },
      messages: [{ role: "system", content: request.system }, ...request.messages.flatMap(toOpenAI)],
      ...(request.tools.length && { tools: request.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.schema } })) }),
    }, request.signal);
    let res: Response;
    try { res = await send(quiet); }
    catch (error) {
      if (!Object.keys(quiet).length || request.signal.aborted) throw error;
      res = await send({}); // a version that does not know the switch
      this.quiet = { model: this.model(), body: {} };
    }

    // Some local models write a tool call as text. Text that starts like one is held back until it is clear what it is.
    const known = isLocal(this.config) ? new Set(request.tools.map((t) => t.name)) : null;
    let held = !!known && known.size > 0, shown = 0;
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
      if (delta.content) {
        text += delta.content;
        if (held && !maybeCall(text)) held = false;
        if (!held) { on.onText(text.slice(shown)); shown = text.length; }
      }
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
    if (known && !calls.length && finish !== "length") {
      const written = callsInText(text, known);
      if (written) { calls.push(...written); text = ""; }
    }
    if (shown < text.length) on.onText(text.slice(shown));
    const stop = finish === "length" ? "length" : finish === "content_filter" ? "refusal" : calls.length ? "tools" : "end";
    return { message: { role: "assistant", text, calls }, stop, usage };
  }

  async complete(system: string, prompt: string, signal: AbortSignal): Promise<string> {
    const res = await this.request("/chat/completions", { model: this.model(), messages: [{ role: "system", content: system }, { role: "user", content: prompt }] }, signal);
    const choice = (await res.json() as any).choices?.[0];
    if (!choice || typeof choice.message?.content !== "string") throw new UserError(`${this.config.name} returned no text`);
    return choice.message.content;
  }

  async models(): Promise<ModelInfo[]> {
    const body = await (await this.request("/models", null, AbortSignal.timeout(20000))).json() as any;
    const ids: string[] = (body.data ?? []).map((m: any) => String(m.id).replace(/^models\//, "")).sort();
    const state = isLocal(this.config) ? await this.localState() : null;
    if (!state) return ids.map((id) => ({ id }));
    return ids.filter((id) => !state.embeddings.has(id)).map((id) => ({ id, loaded: state.loaded.has(id) }));
  }

  /** Reads from the app's own API. Null when it does not answer. */
  private async local(path: string): Promise<any> {
    try {
      const res = await fetch(new URL(path, this.config.baseUrl), { redirect: "error", signal: AbortSignal.timeout(3000), headers: this.key ? { authorization: `Bearer ${this.key}` } : {} });
      return res.ok ? await res.json() : null;
    } catch { return null; }
  }

  /** Which models are in memory, from the app's own API. Null when it cannot say; the plain list still works then. */
  private async localState(): Promise<{ loaded: Set<string>; embeddings: Set<string> } | null> {
    const get = (path: string) => this.local(path);
    if (this.config.id !== "ollama") { // LM Studio
      const list = (await get("/api/v0/models"))?.data;
      if (Array.isArray(list)) return { loaded: new Set(list.filter((m) => m.state === "loaded").map((m) => String(m.id))), embeddings: new Set(list.filter((m) => m.type === "embeddings").map((m) => String(m.id))) };
    }
    if (this.config.id !== "lmstudio") { // Ollama
      const list = (await get("/api/ps"))?.models;
      if (Array.isArray(list)) return { loaded: new Set(list.map((m) => String(m.model ?? m.name))), embeddings: new Set() };
    }
    return null;
  }
}

const OPENERS = ["{", "[{", "[TOOL_CALLS]", "<tool_call>", "<|python_tag|>", "```json", "```\n{"];
/** Whether text so far could still turn out to be a tool call written as text. */
export function maybeCall(text: string): boolean {
  const t = text.trimStart();
  return OPENERS.some((o) => t.startsWith(o) || o.startsWith(t));
}
/** Reads tool calls that make up a whole answer. Null for anything else, so ordinary JSON in an answer is left alone. */
export function callsInText(text: string, known: Set<string>): ToolCall[] | null {
  const body = text.replace(/<\/?tool_call>|<\|python_tag\|>|\[TOOL_CALLS\]|<\|eom_id\|>|<\|eot_id\|>/g, "\n").trim().replace(/^```(?:json)?\s*\n?([\s\S]*?)\n?```$/, "$1").trim();
  if (!/^[[{]/.test(body)) return null;
  let values: unknown[];
  try { const v = JSON.parse(body); values = Array.isArray(v) ? v : [v]; }
  catch { try { values = body.split(/\n+|;\s*(?=\{)/).filter((l) => l.trim()).map((l) => JSON.parse(l)); } catch { return null; } }
  const calls: ToolCall[] = [];
  for (const v of values as any[]) {
    const f = v?.function && typeof v.function === "object" ? v.function : v;
    let input = f?.arguments ?? f?.parameters ?? {};
    if (typeof input === "string") { try { input = JSON.parse(input); } catch { return null; } }
    if (!known.has(f?.name) || !input || typeof input !== "object" || Array.isArray(input)) return null;
    calls.push({ id: `text_${Date.now().toString(36)}_${calls.length}`, name: f.name, input });
  }
  return calls.length ? calls : null;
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
