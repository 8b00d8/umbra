import { randomBytes, timingSafeEqual } from "node:crypto";
import { accessSync, constants, mkdirSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type { ToolDef } from "./ai/provider";
import { messageOf, UserError } from "./errors";

/** Where the user's own Claude Code is installed, or null. */
export function findClaude(): string | null {
  const home = os.homedir();
  const dirs = [...(process.env.PATH ?? "").split(path.delimiter), `${home}/.local/bin`, `${home}/.claude/local`, "/opt/homebrew/bin", "/usr/local/bin"];
  for (const dir of dirs) {
    if (!path.isAbsolute(dir)) continue;
    const file = path.join(dir, "claude");
    try { accessSync(file, constants.X_OK); return file; } catch { /* keep looking */ }
  }
  return null;
}

const PROMPT = `You are running inside Umbra, a desktop app where the user works mainly with AI. This terminal is your own view in it. Beside it is a workspace with tabs for files and images, a live web preview, and a sidebar. Use the "umbra" tools to operate the app for the user: open_file opens a file in a tab, show_image shows a picture, and control_app looks at what is open, opens the web preview, shows or hides panels, and closes tabs. When you create or change something worth seeing, show it there. The user may not be a programmer, so do things in the app instead of telling them where to click. Say that something is open only if the tool reported success. ask_ai asks an AI model that runs on this computer, such as Ollama or LM Studio: use it when the user wants another AI involved or a second opinion.`;

/**
 * Lets the user's own Claude Code, signed in with their own account, operate the window. It is a small MCP server on
 * this computer only, and every request needs a token that exists just for this run of the app.
 */
export class ClaudeCodeLink {
  private server: http.Server | null = null;
  private token = randomBytes(32).toString("hex");
  private config: string;
  constructor(dir: string, private tools: ToolDef[], private run: (name: string, input: Record<string, unknown>) => Promise<string>) {
    this.config = path.join(dir, `mcp-${randomBytes(6).toString("hex")}.json`);
  }

  /** Program and arguments that start Claude Code with the app's tools. */
  async command(resume: boolean | string): Promise<{ file: string; args: string[] }> {
    const file = findClaude();
    if (!file) throw new UserError("Claude Code is not installed on this computer");
    const url = await this.start();
    mkdirSync(path.dirname(this.config), { recursive: true });
    rmSync(this.config, { force: true }); // so that the mode below applies
    writeFileSync(this.config, JSON.stringify({ mcpServers: { umbra: { type: "http", url, headers: { Authorization: `Bearer ${this.token}` } } } }), { mode: 0o600 });
    // Only the app's own controls are pre-approved. Everything else follows the user's Claude Code permissions.
    return { file, args: ["--mcp-config", this.config, "--allowedTools", "mcp__umbra", "--append-system-prompt", PROMPT, ...(typeof resume === "string" ? ["--resume", resume] : resume ? ["--continue"] : [])] };
  }

  private async start(): Promise<string> {
    if (!this.server) {
      const server = http.createServer((req, res) => void this.handle(req, res).catch(() => { if (!res.headersSent) res.writeHead(500); res.end(); }));
      await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
      this.server = server;
    }
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}/mcp`;
  }
  stop(): void { this.server?.close(); this.server?.closeAllConnections(); this.server = null; rmSync(this.config, { force: true }); }

  private allowed(req: http.IncomingMessage): boolean {
    const given = Buffer.from(req.headers.authorization ?? ""), want = Buffer.from(`Bearer ${this.token}`);
    return !req.headers.origin && given.length === want.length && timingSafeEqual(given, want); // a web page always sends an origin
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!this.allowed(req)) { res.writeHead(403).end(); return; }
    if (req.method !== "POST" || req.url !== "/mcp") { res.writeHead(405, { allow: "POST" }).end(); return; }
    let body = "";
    for await (const chunk of req) { body += chunk; if (body.length > 1_000_000) { res.writeHead(413).end(); return; } }
    const reply = (value: unknown) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value));
    let message: any;
    try { message = JSON.parse(body); } catch { res.writeHead(400).end(); return; }
    if (message?.id === undefined || message.id === null) { res.writeHead(202).end(); return; } // a notification
    const result = await this.answer(message.method, message.params ?? {});
    reply(result === null ? { jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } } : { jsonrpc: "2.0", id: message.id, result });
  }

  private async answer(method: string, params: any): Promise<unknown> {
    switch (method) {
      case "initialize": return { protocolVersion: typeof params.protocolVersion === "string" ? params.protocolVersion : "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "umbra", version: "1" } };
      case "ping": return {};
      case "tools/list": return { tools: this.tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.schema })) };
      case "tools/call":
        try { return { content: [{ type: "text", text: await this.run(String(params.name), params.arguments ?? {}) }] }; }
        catch (error) { return { content: [{ type: "text", text: messageOf(error) }], isError: true }; }
      default: return null;
    }
  }
}
