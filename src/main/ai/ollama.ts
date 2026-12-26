import { UserError } from "../errors";
import { OpenAIProvider, callsInText, maybeCall } from "./openai";
import { LOCAL_CONTEXT as WANTED_CONTEXT } from "./pace";
import type { Message, ToolCall, Turn, TurnHandlers, TurnRequest } from "./provider";


/** How long the model stays in memory after an answer; loading it again takes long. */
const KEEP = "30m";

/**
 * Ollama through its own chat API. Its OpenAI-compatible API cannot set the context length, and the default is often
 * 4096 tokens: Ollama would then silently drop the start of the conversation, instructions included.
 */
export class OllamaProvider extends OpenAIProvider {
  private context: { model: string; size: number; thinks: boolean } | null = null;

  private async facts(model: string, signal: AbortSignal): Promise<{ size: number; thinks: boolean }> {
    if (this.context?.model === model) return this.context;
    const [show, ps] = await Promise.all([
      this.request("/api/show", { model }, signal).then((r) => r.json() as any),
      this.request("/api/ps", null, signal).then((r) => r.json() as any),
    ]);
    const max = Object.entries(show.model_info ?? {}).find(([k]) => k.endsWith(".context_length"))?.[1];
    const running = (ps.models ?? []).find((m: any) => (m.model ?? m.name) === model)?.context_length;
    // Never below what the user has already set up, never above what the model supports.
    const size = Math.min(Math.max(WANTED_CONTEXT, Number(running) || 0), Number(max) || WANTED_CONTEXT);
    this.context = { model, size, thinks: Array.isArray(show.capabilities) && show.capabilities.includes("thinking") };
    return this.context;
  }

  /** An empty request loads the model. The size must match later requests, or it would be loaded again. */
  override async warm(): Promise<void> {
    const model = this.model(), signal = AbortSignal.timeout(180000), { size } = await this.facts(model, signal);
    await (await this.request("/api/generate", { model, keep_alive: KEEP, options: { num_ctx: size } }, signal)).text();
  }

  async turn(request: TurnRequest, on: TurnHandlers): Promise<Turn> {
    const model = this.model();
    const { size: num_ctx, thinks } = await this.facts(model, request.signal);
    const res = await this.request("/api/chat", {
      model, stream: true, options: { num_ctx }, keep_alive: KEEP,
      // Only models that can think accept the switch.
      ...(thinks && { think: !!this.config.think && !request.fast }),
      messages: [{ role: "system", content: request.system }, ...request.messages.flatMap(toOllama)],
      ...(request.tools.length && { tools: request.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.schema } })) }),
    }, request.signal);

    const known = new Set(request.tools.map((t) => t.name)), calls: ToolCall[] = [];
    let text = "", shown = 0, held = known.size > 0, last: any = null;
    for await (const chunk of lines(res)) {
      if (chunk.error) throw new UserError(`${this.config.name}: ${chunk.error}`);
      const m = chunk.message ?? {};
      if (m.thinking) on.onThinking(m.thinking);
      if (m.content) {
        text += m.content;
        if (held && !maybeCall(text)) held = false;
        if (!held) { on.onText(text.slice(shown)); shown = text.length; }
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
      const written = callsInText(text, known);
      if (written) { calls.push(...written); text = ""; }
    }
    if (shown < text.length) on.onText(text.slice(shown));
    const usage = { input: last.prompt_eval_count ?? 0, output: last.eval_count ?? 0 };
    if (usage.input + usage.output >= num_ctx) on.onNotice(`This chat has filled the model's memory (${num_ctx.toLocaleString("en-US")} tokens), so it may forget earlier messages. Start a new chat for best results.`);
    return { message: { role: "assistant", text, calls }, stop: last.done_reason === "length" ? "length" : calls.length ? "tools" : "end", usage };
  }
}

function toOllama(m: Message): unknown[] {
  if (m.role === "user") return [{ role: "user", content: m.text }];
  if (m.role === "tool") return m.results.map((r) => ({ role: "tool", tool_name: r.name, content: (r.isError ? "ERROR: " : "") + (r.content || "(no output)") }));
  if (!m.text && !m.calls.length) return [];
  return [{ role: "assistant", content: m.text, ...(m.calls.length && { tool_calls: m.calls.map((c) => ({ function: { name: c.name, arguments: c.input } })) }) }];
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
