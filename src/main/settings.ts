import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isAccent, isTheme } from "../shared/palettes";
import type { KeyState, ProviderConfig, Settings } from "../shared/types";
import { UserError } from "./errors";

export const DEFAULTS: Settings = {
  providers: [
    { id: "umbra", name: "Umbra (local)", kind: "openai", baseUrl: "http://127.0.0.1:11435/v1", model: "", effort: "medium" },
    { id: "anthropic", name: "Anthropic", kind: "anthropic", baseUrl: "", model: "claude-opus-5-6", effort: "medium" },
    { id: "openai", name: "OpenAI", kind: "openai", baseUrl: "https://api.openai.com/v1", model: "", effort: "medium" },
    { id: "gemini", name: "Google Gemini", kind: "openai", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: "", effort: "medium" },
    { id: "openrouter", name: "OpenRouter", kind: "openai", baseUrl: "https://openrouter.ai/api/v1", model: "", effort: "medium" },
    { id: "ollama", name: "Ollama (local)", kind: "openai", baseUrl: "http://localhost:11434/v1", model: "", effort: "medium" },
    { id: "lmstudio", name: "LM Studio (local)", kind: "openai", baseUrl: "http://localhost:1234/v1", model: "", effort: "medium" },
  ],
  activeProvider: "anthropic",
  editMode: "auto",
  smartCommands: true,
  trust: true,
  folders: [],
  news: "",
  guide: true,
  web: true,
  narrate: true,
  ownOnly: false,
  openProjects: [],
  protectedPatterns: [".env*", "*.pem", "*.key", "package.json", "*lock*", "Package.swift", "*.xcodeproj/**", "Dockerfile", ".github/**", "tsconfig*.json", "pyproject.toml", "Cargo.toml"],
  inlineCompletions: false,
  fontSize: 13,
  tabSize: 2,
  wordWrap: false,
  minimap: false,
  layout: "ai",
  profiles: {},
  prompts: [
    { name: "explain", text: "Explain this in simple words, as if I had never seen it before: " },
    { name: "improve", text: "Improve this text. Keep my meaning and tone: " },
    { name: "check", text: "Check your last answer for mistakes. Correct anything that is wrong and say what you changed." },
    { name: "page", text: "Create a one-page website and show it to me. It is about: " },
  ],
  look: 1,
  simple: true,
  theme: "terminal",
  dayTheme: "light",
  nightTheme: "terminal",
  accent: "",
  textSize: 13,
  statusLine: "",
  suggestions: true,
  quickKey: true,
  recents: [],
};

/** Apps that Umbra can use for local models besides its own. */
export const OTHER_APPS = ["ollama", "lmstudio"];

function writeJson(file: string, value: unknown, mode = 0o600) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file + ".tmp", JSON.stringify(value, null, 2), { mode });
  renameSync(file + ".tmp", file);
}
function readJson(file: string): any { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return {}; } }

export class SettingsStore {
  private data: Settings;
  constructor(private file: string) {
    const saved = readJson(file);
    this.data = { ...structuredClone(DEFAULTS), ...pick(saved) };
    // Settings from before the app could judge commands: the old default asked about everything.
    if (saved.smartCommands === undefined) this.data.editMode = "auto";
    // "Smart" was the start for everybody and still asked before most commands. Who chose to review everything keeps that.
    if (Object.keys(saved).length && saved.news === undefined && this.data.editMode === "auto" && this.data.smartCommands) { if (saved.trust !== true) this.data.news = "own"; this.data.trust = true; }
    // The first look was violet on black. Who never chose another one gets the terminal.
    if (Object.keys(saved).length && saved.look === undefined) { if (this.data.theme === "dark") this.data.theme = "terminal"; if (this.data.nightTheme === "dark") this.data.nightTheme = "terminal"; }
    // Presets added in later versions appear for existing users.
    for (const p of DEFAULTS.providers) if (!this.data.providers.some((q) => q.id === p.id) && !(this.data.ownOnly && OTHER_APPS.includes(p.id))) { if (p.id === "umbra") this.data.providers.unshift({ ...p }); else this.data.providers.push({ ...p }); }
  }
  get(): Settings { return structuredClone(this.data); }
  set(patch: Partial<Settings>): Settings {
    const next = { ...this.data, ...pick(patch) };
    for (const p of next.providers) checkBaseUrl(p);
    if (!next.providers.some((p) => p.id === next.activeProvider)) next.activeProvider = next.providers[0]?.id ?? "anthropic";
    next.fontSize = Math.min(32, Math.max(8, next.fontSize));
    next.tabSize = Math.min(8, Math.max(1, next.tabSize));
    writeJson(this.file, next);
    this.data = next;
    return this.get();
  }
  provider(id = this.data.activeProvider): ProviderConfig {
    const found = this.data.providers.find((p) => p.id === id);
    if (!found) throw new UserError(`Unknown AI provider: ${id}`);
    return { ...found };
  }
}

/** Keeps known keys whose type matches the default, so a damaged file or bad patch cannot break the app. */
function pick(input: Record<string, any>): Partial<Settings> {
  const out: Record<string, unknown> = {};
  for (const [key, fallback] of Object.entries(DEFAULTS)) {
    const value = input?.[key];
    if (value === undefined || typeof value !== typeof fallback || Array.isArray(value) !== Array.isArray(fallback)) continue;
    if (typeof value === "number" && !Number.isFinite(value)) continue;
    if (key === "providers") {
      out[key] = value.filter((p: any) => p && ["id", "name", "baseUrl", "model", "effort"].every((k) => typeof p[k] === "string") && ["anthropic", "openai"].includes(p.kind))
        // Earlier versions had only on and off, and off was where everybody started.
        .map(({ think, ...p }: any) => think === true || think === "always" ? { ...p, think: "always" } : think === "never" ? { ...p, think } : p);
    } else if (key === "profiles") {
      out[key] = Object.fromEntries(Object.entries(value).filter(([, p]: [string, any]) => typeof p?.instructions === "string" && typeof p?.memory === "string").map(([id, p]: [string, any]) => [id, { instructions: p.instructions.slice(0, 8000), memory: p.memory.slice(-8000) }]));
    } else if (key === "openProjects") {
      out[key] = value.filter((p: any) => typeof p?.root === "string" && typeof p?.ai === "string").slice(0, 30).map((p: any) => ({ root: p.root, ai: p.ai }));
    } else if (key === "prompts") {
      out[key] = value.filter((p: any) => typeof p?.name === "string" && typeof p?.text === "string" && p.name.trim() && p.text.trim()).slice(0, 100).map((p: any) => ({ name: p.name.trim().slice(0, 40), text: p.text.slice(0, 8000) }));
    } else if (key === "folders") {
      out[key] = value.filter((p: any) => typeof p === "string" && path.isAbsolute(p)).slice(0, 200);
    } else if (key === "news") {
      out[key] = value === "own" ? value : "";
    } else if (key === "theme") {
      out[key] = isTheme(value) ? value : "terminal";
    } else if (key === "dayTheme" || key === "nightTheme") {
      out[key] = isTheme(value) && value !== "auto" ? value : DEFAULTS[key];
    } else if (key === "accent") {
      out[key] = isAccent(value) ? value : "";
    } else if (key === "textSize") {
      out[key] = Math.min(20, Math.max(11, Math.round(value) || 13));
    } else if (key === "statusLine") {
      out[key] = value.trim().slice(0, 2000);
    } else if (key === "layout") {
      out[key] = value === "code" ? "code" : "ai";
    } else out[key] = value;
  }
  return out as Partial<Settings>;
}

export function isLoopback(url: URL): boolean { return ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname); }

/** True for a server on this computer, such as LM Studio or Ollama. */
export function isLocal(config: ProviderConfig): boolean {
  try { return isLoopback(new URL(config.baseUrl)); } catch { return false; }
}

function checkBaseUrl(p: ProviderConfig) {
  if (!p.baseUrl && p.kind === "anthropic") return;
  let url: URL;
  try { url = new URL(p.baseUrl); } catch { throw new UserError(`${p.name}: "${p.baseUrl}" is not a valid address`); }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopback(url))) {
    throw new UserError(`${p.name}: use https. Plain http would send your code and API key unencrypted, so it is only allowed for this computer.`);
  }
}

export interface Cipher { available(): boolean; encrypt(text: string): Buffer; decrypt(data: Buffer): string }

/** API keys, encrypted with a key held in the macOS Keychain. Plaintext keys never reach the disk or the UI. */
export class KeyStore {
  private stored: Record<string, string>;
  private session = new Map<string, string>();
  /** Saved keys that were read since the start. */
  private known = new Map<string, string>();
  constructor(private file: string, private cipher: Cipher) { this.stored = readJson(file); }

  secure(): boolean { return this.cipher.available(); }
  set(provider: string, key: string): KeyState {
    const clean = key.trim();
    if (!clean) throw new UserError("Enter an API key");
    if (/[^\x21-\x7e]/.test(clean)) throw new UserError("That does not look like an API key: it contains spaces or special characters");
    if (!this.cipher.available()) { this.session.set(provider, clean); return "session"; }
    this.stored = { ...this.stored, [provider]: this.cipher.encrypt(clean).toString("base64") };
    writeJson(this.file, this.stored);
    this.session.delete(provider); this.known.set(provider, clean);
    return "stored";
  }
  /** The keys in use, for the Umbra that takes this one's place. Only what was read already, because reading may make macOS ask. */
  held(): Record<string, string> { return Object.fromEntries([...this.known, ...this.session]); }
  take(keys: Record<string, string>): void { for (const [id, key] of Object.entries(keys)) (this.stored[id] ? this.known : this.session).set(id, key); }
  clear(provider: string): void {
    this.session.delete(provider); this.known.delete(provider);
    const { [provider]: _removed, ...rest } = this.stored;
    this.stored = rest;
    writeJson(this.file, rest);
  }
  get(provider: ProviderConfig): string | null {
    const live = this.session.get(provider.id) ?? this.known.get(provider.id);
    if (live) return live;
    const saved = this.stored[provider.id];
    if (saved) {
      try { const key = this.cipher.decrypt(Buffer.from(saved, "base64")); this.known.set(provider.id, key); return key; }
      catch { throw new UserError(`The saved ${provider.name} key could not be decrypted. Enter it again in Settings.`); }
    }
    return fromEnv(provider);
  }
  state(provider: ProviderConfig): KeyState {
    if (this.session.has(provider.id)) return "session";
    if (this.stored[provider.id]) return "stored";
    return fromEnv(provider) ? "environment" : "none";
  }
}

/** Environment keys are used only with the vendor's own endpoint, never a custom one. */
function fromEnv(p: ProviderConfig): string | null {
  const preset = DEFAULTS.providers.find((d) => d.id === p.id);
  if (!preset || preset.baseUrl !== p.baseUrl) return null;
  const name = { anthropic: "ANTHROPIC_API_KEY", openai: "OPENAI_API_KEY", gemini: "GEMINI_API_KEY", openrouter: "OPENROUTER_API_KEY" }[p.id];
  return (name && process.env[name]) || null;
}
