import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";

const FLAG = "--handover=", LIFE = 10 * 60000;
/**
 * What this Umbra knows and the updated one needs at once. macOS asks at the Mac before a new version may use the
 * Keychain, and nobody may be there to answer. The file is encrypted; its key goes to the new Umbra as it is started,
 * which reads the file once and deletes it.
 */
export function handOver(file: string, value: unknown, now = Date.now()): string[] {
  const key = randomBytes(32), iv = randomBytes(12), c = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([c.update(JSON.stringify({ at: now, value })), c.final()]);
  writeFileSync(file, Buffer.concat([iv, c.getAuthTag(), body]), { mode: 0o600 });
  return [FLAG + key.toString("base64url")];
}
export function takeOver(file: string, args: string[], now = Date.now()): any {
  let data: Buffer; try { data = readFileSync(file); } catch { return null; }
  rmSync(file, { force: true });
  try {
    const d = createDecipheriv("aes-256-gcm", Buffer.from(args.find((a) => a.startsWith(FLAG))!.slice(FLAG.length), "base64url"), data.subarray(0, 12));
    d.setAuthTag(data.subarray(12, 28));
    const { at, value } = JSON.parse(Buffer.concat([d.update(data.subarray(28)), d.final()]).toString("utf8"));
    return Math.abs(now - at) < LIFE ? value : null;
  } catch { return null; }
}
