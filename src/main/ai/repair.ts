/*
 * Reads tool calls that a small model wrote slightly wrong or as plain text.
 * Adapted from little-coder's output-parser (https://github.com/itayinbarr/little-coder), Copyright 2026 Itay Inbar,
 * Apache License 2.0, see licenses/. Changed for Umbra: types, only the parts Umbra needs, and shorter comments.
 */

function escapeNewlinesInJsonStrings(text: string): string {
  const out: string[] = [];
  let inString = false;
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === "\\" && inString && i + 1 < text.length) {
      out.push(ch, text[i + 1]!);
      i += 2;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      out.push(ch);
    } else if (inString && ch === "\n") {
      out.push("\\n");
    } else if (inString && ch === "\t") {
      out.push("\\t");
    } else if (inString && ch === "\r") {
      out.push("\\r");
    } else {
      out.push(ch);
    }
    i++;
  }
  return out.join("");
}

function balancedObjects(s: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < s.length) {
    const start = s.indexOf("{", i);
    if (start < 0) break;
    let depth = 0;
    let quote: string | null = null;
    let esc = false;
    let closed = -1;
    for (let j = start; j < s.length; j++) {
      const c = s[j]!;
      if (quote) {
        if (esc) esc = false;
        else if (c === "\\") esc = true;
        else if (c === quote) quote = null;
        continue;
      }
      if (c === "'" || c === '"') quote = c;
      else if (c === "{") depth++;
      else if (c === "}" && --depth === 0) { closed = j; break; }
    }
    if (closed < 0) break; // unterminated: nothing further can balance either
    out.push(s.slice(start, closed + 1));
    i = closed + 1;
  }
  return out;
}

function firstBalancedObject(s: string): string | null {
  return balancedObjects(s)[0] ?? null;
}

function toolCallInput(data: Record<string, unknown>): Record<string, unknown> {
  const raw = data.input ?? data.parameters ?? data.arguments ?? data.args;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }
  return raw && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
}

export function repairJson(raw: string): Record<string, unknown> {
  const trimmed = raw.trim();
  if (!trimmed) return {};
  try {
    return JSON.parse(trimmed);
  } catch {}
  // Added for Umbra: \' and \` are common in code that small models write, and not allowed in JSON.
  let fixed = escapeNewlinesInJsonStrings(trimmed).replace(/\\(?:(["\\/bfnrtu])|(.))/g, (whole, valid, other) => valid ? whole : other);
  try {
    return JSON.parse(fixed);
  } catch {}
  fixed = fixed.replace(/,\s*}/g, "}").replace(/,\s*]/g, "]");
  if (!fixed.includes('"') && fixed.includes("'")) fixed = fixed.replace(/'/g, '"');
  if (!fixed.includes('": ') && !fixed.includes('":"')) {
    fixed = fixed.replace(/(?<=[{,\s])(\w+)\s*:/g, '"$1":');
  }
  const openB = (fixed.match(/\{/g) || []).length - (fixed.match(/\}/g) || []).length;
  if (openB > 0) fixed += "}".repeat(openB);
  const openS = (fixed.match(/\[/g) || []).length - (fixed.match(/\]/g) || []).length;
  if (openS > 0) fixed += "]".repeat(openS);
  try {
    return JSON.parse(fixed);
  } catch {}
  const obj = firstBalancedObject(fixed);
  if (obj) {
    try {
      return JSON.parse(obj);
    } catch {}
  }
  return { _raw: raw };
}

export interface ExtractedCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
  format?: "fenced" | "tag" | "bare" | "liquid" | "xml";
}

/**
 * Added for Umbra: the way newer Qwen models write a call, which servers sometimes hand on as text:
 * <function=read_file><parameter=path>\na.txt\n</parameter></function>
 */
function parseXmlToolCalls(text: string): ExtractedCall[] {
  return [...text.matchAll(/<function=([\w.-]+)>([\s\S]*?)(?=<\/function>|<function=[\w.-]+>|<\/tool_call>|$)/g)].map((f, i) => ({
    id: `call_text_${i}`, name: f[1]!, format: "xml" as const,
    input: Object.fromEntries([...f[2]!.matchAll(/<parameter=([\w.-]+)>([\s\S]*?)(?:<\/parameter>|(?=<parameter=[\w.-]+>)|$)/g)].map((p) => {
      const value = p[2]!.replace(/^\r?\n/, "").replace(/\r?\n$/, "");
      if (/^\s*[[{]/.test(value) && /^(steps|items|list)$/.test(p[1]!)) try { return [p[1]!, JSON.parse(value)]; } catch {}
      return [p[1]!, value];
    })),
  }));
}

export function parseTextToolCalls(text: string): ExtractedCall[] {
  const xml = parseXmlToolCalls(text);
  if (xml.length) return xml;
  const calls: ExtractedCall[] = [];
  calls.push(...parseLiquidToolCalls(text));
  const fenceRe = /```(?:tool|json)\s*\n([\s\S]*?)\n```/g;
  let m: RegExpExecArray | null;
  while ((m = fenceRe.exec(text))) {
    const data = repairJson(m[1]!);
    if (typeof data.name === "string" && data.name) {
      calls.push({
        id: `call_text_${calls.length}`,
        name: data.name,
        input: toolCallInput(data),
        format: "fenced",
      });
    }
  }
  const tagRe = /<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/g;
  while ((m = tagRe.exec(text))) {
    const data = repairJson(m[1]!);
    if (typeof data.name === "string" && data.name) {
      calls.push({
        id: `call_text_${calls.length}`,
        name: data.name,
        input: toolCallInput(data),
        format: "tag",
      });
    }
  }
  if (calls.length === 0) {
    for (const chunk of balancedObjects(text)) {
      if (!/"name"\s*:\s*"/.test(chunk)) continue;
      const data = repairJson(chunk);
      const nested = /[{[]/.test(chunk.slice(1, -1));
      const hasArgs =
        data.input !== undefined ||
        data.parameters !== undefined ||
        data.arguments !== undefined ||
        data.args !== undefined;
      if (nested && !hasArgs) continue;
      if (typeof data.name === "string" && data.name) {
        calls.push({
          id: `call_text_${calls.length}`,
          name: data.name,
          input: toolCallInput(data),
          format: "bare",
        });
      }
    }
  }

  return calls;
}

const LIQUID_START = "<|tool_call_start|>";
const LIQUID_END = "<|tool_call_end|>";

function splitTopLevel(s: string, sep: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let esc = false;
  let cur = "";
  for (const c of s) {
    cur += c;
    if (quote) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"') quote = c;
    else if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") depth--;
    else if (c === sep && depth === 0) {
      parts.push(cur.slice(0, -1));
      cur = "";
    }
  }
  parts.push(cur);
  return parts;
}

function topLevelIndexOf(s: string, ch: string): number {
  let depth = 0;
  let quote: string | null = null;
  let esc = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (quote) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"') quote = c;
    else if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") depth--;
    else if (c === ch && depth === 0) return i;
  }
  return -1;
}

function unescapePy(s: string): string {
  return s.replace(/\\(['"\\nrt])/g, (_, c) => (c === "n" ? "\n" : c === "t" ? "\t" : c === "r" ? "\r" : c));
}

function parsePyValue(raw: string): unknown {
  const s = raw.trim();
  if (!s) return undefined;
  const c0 = s[0];
  if (c0 === "'" || c0 === '"') {
    const inner = s[s.length - 1] === c0 && s.length >= 2 ? s.slice(1, -1) : s.slice(1);
    return unescapePy(inner);
  }
  if (c0 === "{") {
    const obj = repairJson(s);
    return "_raw" in obj && Object.keys(obj).length === 1 ? s : obj;
  }
  if (c0 === "[") return parsePyList(s);
  if (s === "True" || s.toLowerCase() === "true") return true;
  if (s === "False" || s.toLowerCase() === "false") return false;
  if (s === "None" || s.toLowerCase() === "null" || s.toLowerCase() === "none") return null;
  if (/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(s)) return Number(s);
  return s; // bareword / unquoted — keep verbatim
}

function parsePyList(s: string): unknown[] {
  const inner = s.trim().replace(/^\[/, "").replace(/\]$/, "");
  if (!inner.trim()) return [];
  return splitTopLevel(inner, ",")
    .map(parsePyValue)
    .filter((v) => v !== undefined);
}

function parsePyCall(raw: string): { name: string; input: Record<string, unknown> } | null {
  const s = raw.trim();
  const open = s.indexOf("(");
  if (open < 0) return null;
  const name = s.slice(0, open).trim();
  if (!/^[A-Za-z_]\w*$/.test(name)) return null;
  let depth = 0;
  let quote: string | null = null;
  let esc = false;
  let end = -1;
  for (let i = open; i < s.length; i++) {
    const c = s[i]!;
    if (quote) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"') quote = c;
    else if (c === "(") depth++;
    else if (c === ")") {
      depth--;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  const argsBlob = end >= 0 ? s.slice(open + 1, end) : s.slice(open + 1);
  const input: Record<string, unknown> = {};
  for (const part of splitTopLevel(argsBlob, ",")) {
    const seg = part.trim();
    if (!seg) continue;
    const eq = topLevelIndexOf(seg, "=");
    if (eq < 0) continue; // positional/garbage — LFM2 always emits kwargs; skip safely
    const key = seg.slice(0, eq).trim();
    if (!/^[A-Za-z_]\w*$/.test(key)) continue;
    const val = parsePyValue(seg.slice(eq + 1));
    if (val !== undefined) input[key] = val;
  }
  return { name, input };
}

function parseLiquidToolCalls(text: string): ExtractedCall[] {
  const hasStart = text.includes(LIQUID_START);
  const hasEnd = text.includes(LIQUID_END);
  let region: string;
  if (hasStart || hasEnd) {
    let s = text;
    if (hasStart) s = s.slice(s.indexOf(LIQUID_START) + LIQUID_START.length);
    if (s.includes(LIQUID_END)) s = s.slice(0, s.indexOf(LIQUID_END));
    region = s;
  } else {
    const t = text.trim().replace(/^<think>[\s\S]*?<\/think>\s*/, "").trim();
    if (!(t.startsWith("[") && t.endsWith("]"))) return [];
    region = t;
  }
  region = region.replace(/<\|tool_call_(?:start|end)\|>/g, "").replace(/<\|im_end\|>/g, "").trim();
  if (region.startsWith("[")) region = region.slice(1);
  if (region.endsWith("]")) region = region.slice(0, -1);
  region = region.trim();
  if (!region) return [];

  const calls: ExtractedCall[] = [];
  for (const part of splitTopLevel(region, ",")) {
    const call = parsePyCall(part);
    if (call) calls.push({ id: `call_text_${calls.length}`, name: call.name, input: call.input, format: "liquid" });
  }
  return calls;
}
