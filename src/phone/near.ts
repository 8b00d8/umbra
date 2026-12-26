import { signal } from "@preact/signals";
import type { Near } from "../shared/phone";

/**
 * One app for everywhere. It lives at the website, and a page from there may not talk to the Mac inside the home network.
 * It may open the Mac's own page there though. So it remembers the Mac's address at home, and a key that signs it in.
 */
const NEAR = "near", AT_HOME = "at-home";
/** The page came from the Mac itself, opened by the app because the website could not be reached. */
export const atHome = (() => { try { return location.protocol === "http:" && localStorage.getItem(AT_HOME) === "1"; } catch { return false; } })();
export const setAtHome = () => { try { localStorage.setItem(AT_HOME, "1"); } catch { /* private browsing */ } };
const read = (): Near | null => { try { return JSON.parse(localStorage.getItem(NEAR) ?? "null"); } catch { return null; } };
export const near = signal<Near | null>(isSecureContext ? read() : null);
export function keep(value: Near | null): void { near.value = value; try { if (value) localStorage.setItem(NEAR, JSON.stringify(value)); else localStorage.removeItem(NEAR); } catch { /* private browsing */ } }

const text = (bytes: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
/** The key itself never leaves the app: a wrong device at that address only gets a proof that is good once, there, for some minutes. */
export async function doors(n: Near): Promise<string[]> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(n.key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return Promise.all(n.at.map(async (address) => {
    const what = `${n.id}.${Date.now()}.${crypto.randomUUID()}`;
    return `${address}/#near=${what}.${text(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${new URL(address).host} ${what}`)))}`;
  }));
}
