import { createCipheriv, createECDH, createPrivateKey, hkdfSync, randomBytes, sign } from "node:crypto";

/** Notifications for phones, encrypted so that only the phone can read them (RFC 8291 and RFC 8292). */
export interface Subscription { endpoint: string; p256dh: string; auth: string }
export interface PushKeys { publicKey: string; privateKey: string }

export function newKeys(): PushKeys { const e = createECDH("prime256v1"); e.generateKeys(); return { publicKey: e.getPublicKey("base64url"), privateKey: pad(e.getPrivateKey()).toString("base64url") }; }
const pad = (key: Buffer): Buffer => Buffer.concat([Buffer.alloc(32 - key.length), key]);

/** Only the notification services of the browser makers; a phone cannot make the Mac call any other address. */
export function subscription(value: any): Subscription | null {
  try {
    const { endpoint, keys } = value, url = new URL(endpoint);
    if (url.protocol !== "https:" || url.port || url.username || !/(^|\.)push\.apple\.com$|^fcm\.googleapis\.com$|(^|\.)push\.services\.mozilla\.com$|\.notify\.windows\.com$/.test(url.hostname) || endpoint.length > 1000) return null;
    if (Buffer.from(keys.p256dh, "base64url").length !== 65 || Buffer.from(keys.auth, "base64url").length !== 16) return null;
    return { endpoint: url.href, p256dh: keys.p256dh, auth: keys.auth };
  } catch { return null; }
}

export function encrypt(text: string, to: Subscription, salt = randomBytes(16), own?: Buffer): Buffer {
  const ecdh = createECDH("prime256v1"); if (own) ecdh.setPrivateKey(own); else ecdh.generateKeys();
  const mine = ecdh.getPublicKey(), theirs = Buffer.from(to.p256dh, "base64url");
  const derive = (key: Buffer, s: Buffer, info: Buffer | string, n: number) => Buffer.from(hkdfSync("sha256", key, s, info, n));
  const key = derive(ecdh.computeSecret(theirs), Buffer.from(to.auth, "base64url"), Buffer.concat([Buffer.from("WebPush: info\0"), theirs, mine]), 32);
  const cipher = createCipheriv("aes-128-gcm", derive(key, salt, "Content-Encoding: aes128gcm\0", 16), derive(key, salt, "Content-Encoding: nonce\0", 12));
  const body = Buffer.concat([cipher.update(Buffer.concat([Buffer.from(text), Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const size = Buffer.alloc(4); size.writeUInt32BE(4096);
  return Buffer.concat([salt, size, Buffer.from([mine.length]), mine, body]);
}
export function authorization(endpoint: string, keys: PushKeys, now = Date.now()): string {
  const part = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url"), pub = Buffer.from(keys.publicKey, "base64url");
  const text = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: "https://github.com/8b00d8/umbra" })}`;
  const key = createPrivateKey({ format: "jwk", key: { kty: "EC", crv: "P-256", d: keys.privateKey, x: pub.subarray(1, 33).toString("base64url"), y: pub.subarray(33).toString("base64url") } });
  return `vapid t=${text}.${sign("sha256", Buffer.from(text), { key, dsaEncoding: "ieee-p1363" }).toString("base64url")}, k=${keys.publicKey}`;
}
/** Whether the phone still wants notifications. A failure on the way is reported as an error. */
export async function push(to: Subscription, message: unknown, keys: PushKeys, topic: string, send: typeof fetch = fetch): Promise<boolean> {
  const res = await send(to.endpoint, { method: "POST", signal: AbortSignal.timeout(15000), body: new Uint8Array(encrypt(JSON.stringify(message), to)), headers: { "content-type": "application/octet-stream", "content-encoding": "aes128gcm", ttl: "43200", urgency: "high", topic, authorization: authorization(to.endpoint, keys) } });
  if (res.status === 404 || res.status === 410) return false;
  if (!res.ok) throw new Error(`The notification service answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return true;
}
