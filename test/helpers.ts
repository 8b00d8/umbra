import { mkdtempSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";

export function tempDir(files: Record<string, string> = {}): string {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), "umbra-test-")));
  for (const [name, content] of Object.entries(files)) { mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }); writeFileSync(path.join(dir, name), content); }
  return dir;
}
/** Server that answers each request with the next handler and records the bodies. */
export async function fakeServer(handlers: ((res: http.ServerResponse, body: any) => void)[]) {
  const requests: { url: string; headers: http.IncomingHttpHeaders; body: any }[] = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => { raw += d; }).on("end", () => {
      const body = raw ? JSON.parse(raw) : null;
      const handler = handlers[requests.length];
      requests.push({ url: req.url!, headers: req.headers, body });
      if (handler) handler(res, body); else res.writeHead(500).end("unexpected request");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests, close: () => { server.closeAllConnections(); server.close(); } };
}
export const sse = (events: unknown[], named = false) => (res: http.ServerResponse) => {
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (const e of events) res.write(`${named ? `event: ${(e as any).type}\n` : ""}data: ${typeof e === "string" ? e : JSON.stringify(e)}\n\n`);
  res.end();
};
export const openaiCall = (id: string, name: string, args: unknown, said = "") => sse([
  ...(said ? [{ choices: [{ delta: { content: said } }] }] : []),
  { choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name, arguments: "" } }] } }] },
  ...(typeof args === "string" ? args : JSON.stringify(args)).match(/[\s\S]{1,20}/g)!.map((part) => ({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: part } }] } }] })),
  { choices: [{ delta: {}, finish_reason: "tool_calls" }] }, "[DONE]"]);
export const openaiText = (text: string, finish = "stop") => sse([{ choices: [{ delta: { content: text } }] }, { choices: [{ delta: {}, finish_reason: finish }] }, { choices: [], usage: { prompt_tokens: 10, completion_tokens: 2 } }, "[DONE]"]);
export const anthropicTurn = (blocks: any[], stop: string) => sse([
  { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: "claude-test", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 0 } } },
  ...blocks.flatMap((b, index) => [
    { type: "content_block_start", index, content_block: b.type === "tool_use" ? { ...b, input: {} } : b.type === "thinking" ? { type: "thinking", thinking: "", signature: "" } : { type: "text", text: "" } },
    ...(b.type === "tool_use" ? [{ type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: JSON.stringify(b.input) } }]
      : b.type === "thinking" ? [{ type: "content_block_delta", index, delta: { type: "thinking_delta", thinking: b.thinking } }, { type: "content_block_delta", index, delta: { type: "signature_delta", signature: b.signature } }]
        : [{ type: "content_block_delta", index, delta: { type: "text_delta", text: b.text } }]),
    { type: "content_block_stop", index }]),
  { type: "message_delta", delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 7 } }, { type: "message_stop" }], true);
