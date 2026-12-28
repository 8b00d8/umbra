import type { ProviderConfig } from "../../shared/types";
import { UserError } from "../errors";
import { OpenAIProvider, findCalls, maybeCall, showable, withoutCalls } from "./openai";
import { LOCAL_CONTEXT as WANTED_CONTEXT, thinksNow } from "./pace";
import type { Message, ToolCall, Turn, TurnHandlers, TurnRequest } from "./provider";


/** How long the model stays in memory after an answer; loading it again takes long. */
const KEEP = "30m";

/**
 * Ollama through its own chat API. Its OpenAI-compatible API cannot set the context length, and the default is often
 * 4096 tokens: Ollama would then silently drop the start of the conversation, instructions included.
 */
export class OllamaProvider extends OpenAIProvider {
  constructor(config: ProviderConfig, key: string | null, private own?: () => Promise<string>) { super(config, key); }
  /** Umbra's own engine runs only when it is needed. */
  protected override async request(path: string, body: unknown, signal: AbortSignal): Promise<Response> {
    if (this.own) this.config = { ...this.config, baseUrl: `${await this.own()}/v1` };
    return super.request(path, body, signal);
  }
  private context: { model: string; size: number; thinks: unknown[] | null } | null = null;

  private async facts(model: string, signal: AbortSignal): Promise<{ size: number; thinks: unknown[] | null }> {
    if (this.context?.model === model) return this.context;
    const [show, ps] = await Promise.all([
      this.request("/api/show", { model }, signal).then((r) => r.json() as any),
      this.request("/api/ps", null, signal).then((r) => r.json() as any),
    ]);
    const max = Object.entries(show.model_info ?? {}).find(([k]) => k.endsWith(".context_length"))?.[1];
    const running = (ps.models ?? []).find((m: any) => (m.model ?? m.name) === model)?.context_length;
    // Never below what the user has already set up, never above what the model supports.
    const size = Math.min(Math.max(WANTED_CONTEXT, Number(running) || 0), Number(max) || WANTED_CONTEXT);
    this.context = { model, size, thinks: Array.isArray(show.thinking?.values) ? show.thinking.values : Array.isArray(show.capabilities) && show.capabilities.includes("thinking") ? [false, true] : null };
    return this.context;
  }

  override async room(signal: AbortSignal): Promise<number> { return (await this.facts(this.model(), signal)).size; }

  /** An empty request loads the model. The size must match later requests, or it would be loaded again. */
  override async warm(): Promise<void> {
    const model = this.model(), signal = AbortSignal.timeout(180000), { size } = await this.facts(model, signal);
    await (await this.request("/api/generate", { model, keep_alive: KEEP, options: { num_ctx: size } }, signal)).text();
  }

  /** The same request once more, with an answer that can only be a valid tool call. Null when that does not work either. */
  private async strict(body: object, request: TurnRequest, known: Set<string>, quiet: boolean): Promise<{ calls: ToolCall[]; output: number } | null> {
    const format = { anyOf: request.tools.map((t) => ({ type: "object", properties: { name: { type: "string", enum: [t.name] }, arguments: t.schema }, required: ["name", "arguments"] })) };
    let text = "", output = 0; const calls: ToolCall[] = [];
    try {
      for await (const chunk of lines(await this.request("/api/chat", { ...body, format, ...(quiet && { think: false }) }, request.signal))) {
        if (chunk.error) return null;
        text += chunk.message?.content ?? "";
        for (const c of chunk.message?.tool_calls ?? []) if (known.has(c.function?.name) && c.function.arguments && typeof c.function.arguments === "object") calls.push({ id: `again_${Date.now().toString(36)}_${calls.length}`, name: c.function.name, input: c.function.arguments });
        if (chunk.done) output = chunk.eval_count ?? 0;
      }
    } catch (error) { if (request.signal.aborted) throw error; return null; }
    const found = calls.length ? calls : findCalls(text, known)?.calls;
    return found ? { calls: found, output } : null;
  }

  async turn(request: TurnRequest, on: TurnHandlers): Promise<Turn> {
    const model = this.model();
    const { size: num_ctx, thinks } = await this.facts(model, request.signal);
    // Some models always think and some think by degrees. Asking for what a model cannot do puts its thoughts into the answer.
    const think = thinksNow(this.config, request), options = thinks ?? [], choice = options.includes(think) ? think : options.includes(think ? "medium" : "low") ? (think ? "medium" : "low") : undefined;
    const body = {
      model, stream: true, options: { num_ctx }, keep_alive: KEEP,
      ...(choice !== undefined && { think: choice }),
      messages: [{ role: "system", content: request.system }, ...request.messages.flatMap((m, i, all) => toOllama(m, i > all.findLastIndex((x) => x.role === "user")))],
      ...(request.tools.length && { tools: request.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.schema } })) }),
    }, res = await this.request("/api/chat", body, request.signal);

    const known = new Set(request.tools.map((t) => t.name)), calls: ToolCall[] = [];
    let text = "", thoughts = "", shown = 0, held = true, last: any = null;
    for await (const chunk of lines(res)) {
      if (chunk.error) throw new UserError(`${this.config.name}: ${chunk.error}`);
      const m = chunk.message ?? {};
      if (m.thinking) { thoughts += m.thinking; on.onThinking(m.thinking); }
      if (m.content) {
        text += m.content;
        if (held && !maybeCall(text)) held = false;
        const until = showable(text);
        if (!held && until > shown) { on.onText(text.slice(shown, until)); shown = until; }
      }
      for (const c of m.tool_calls ?? []) {
        const input = c.function?.arguments;
        const call: ToolCall = { id: `call_${Date.now().toString(36)}_${calls.length}`, name: c.function?.name ?? "", input: {} };
        if (input && typeof input === "object" && !Array.isArray(input)) call.input = input; else if (input) call.invalid = String(input);
        on.onToolDraft(call.name); calls.push(call);
      }
      if (chunk.done) last = chunk;
    }
    if (!last) throw new UserError(`${this.config.name} closed the connection before the answer was complete`);
    if (!calls.length && last.done_reason !== "length") {
      const written = findCalls(text, known);
      if (written) { calls.push(...written.calls); if (shown < text.length) { on.onText(written.text.slice(shown)); shown = Infinity; } text = written.text; }
    }
    if (!calls.length && known.size && last.done_reason !== "length" && lost(last.eval_count ?? 0, text, thoughts)) {
      const again = await this.strict(body, request, known, options.includes(false));
      if (again) { calls.push(...again.calls); last = { ...last, eval_count: (last.eval_count ?? 0) + again.output }; }
    }
    if (shown < text.length) on.onText(text.slice(shown));
    const usage = { input: last.prompt_eval_count ?? 0, output: last.eval_count ?? 0 };
    if (usage.input + usage.output >= num_ctx) on.onNotice(`This chat has filled the model's memory (${num_ctx.toLocaleString("en-US")} tokens), so it may forget earlier messages. Start a new chat for best results.`);
    return { message: { role: "assistant", text, calls, ...(thoughts && calls.length && { native: { kind: "ollama", content: thoughts } }) }, stop: last.done_reason === "length" ? "length" : calls.length ? "tools" : "end", usage };
  }
}

/**
 * Whether the model wrote much more than what arrived. Ollama drops a tool call without a word when its JSON has a small
 * mistake, such as \' in a piece of code, so the work of the model would be lost and its answer would look empty.
 */
export function lost(tokens: number, text: string, thoughts = ""): boolean {
  const all = text + thoughts, plain = all.replace(/[^\x20-\x7e\s]/g, "").length;
  // A finished answer stays an answer. Only an empty one, or one that ends by saying what is done next, can lack its action.
  if (text.trim() && !/(^|[.!?:\n]\s*)((ok(ay)?|great|and),? )?(now|next|then|let me|let's|i'll|i will|i'm going to)\b[^.!?\n]*[.!:]?\s*$/i.test(text)) return false;
  const single = (all.match(/[^A-Za-z\s]/g) ?? []).length; // digits and signs can be a token each
  return plain >= all.length * 0.9 && tokens - (all.length - single) / 3 - single > (text.trim() ? 25 : 12); // other scripts need more tokens for a letter
}

/** `current`: part of the work in progress. A model that thought before a call needs those thoughts to go on from its result. */
function toOllama(m: Message, current: boolean): unknown[] {
  if (m.role === "user") return [{ role: "user", content: m.text }];
  if (m.role === "tool") return m.results.map((r) => ({ role: "tool", tool_name: r.name, content: (r.isError ? "ERROR: " : "") + (r.content || "(no output)") }));
  const text = m.calls.length ? m.text : withoutCalls(m.text);
  if (!text && !m.calls.length) return [];
  return [{ role: "assistant", content: text, ...(current && m.native?.kind === "ollama" && { thinking: m.native.content }), ...(m.calls.length && { tool_calls: m.calls.map((c) => ({ function: { name: c.name, arguments: c.input } })) }) }];
}

/** Yields each object of a newline-delimited JSON stream. */
async function* lines(res: Response): AsyncGenerator<any> {
  if (!res.body) throw new UserError("Ollama sent an empty response");
  const decoder = new TextDecoder();
  const parse = (l: string) => { try { return JSON.parse(l); } catch { throw new UserError("Ollama sent a response that could not be read"); } };
  let buffer = "";
  for await (const bytes of res.body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(bytes, { stream: true });
    const parts = buffer.split("\n"); buffer = parts.pop()!;
    for (const l of parts) if (l.trim()) yield parse(l);
  }
  if (buffer.trim()) yield parse(buffer);
}
