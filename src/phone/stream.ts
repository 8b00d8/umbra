/** Messages from the Mac. Normally over a connection that stays open; where that does not pass, by asking again and again. */
export interface Stream { close(): void }
let asks = false;

export function listen(url: string, onMessage: (m: any) => void, onError: () => void): Stream {
  let closed = false, stop = () => {};
  const fail = () => { if (!closed) { closed = true; stop(); onError(); } };
  const ask = async () => {
    const box = crypto.getRandomValues(new Uint32Array(4)).join("-").slice(0, 40), abort = new AbortController(); stop = () => abort.abort();
    try {
      for (let next = `${url}&box=${box}`; !closed; next = `/api/poll?box=${box}`) {
        const res = await fetch(next, { signal: AbortSignal.any ? AbortSignal.any([abort.signal, AbortSignal.timeout(40000)]) : abort.signal });
        if (!res.ok) return fail();
        for (const m of await res.json()) if (!closed) onMessage(m);
      }
    } catch { fail(); }
  };
  if (asks) void ask();
  else {
    // Its number lets the page say goodbye: on the way, nobody else may notice at once that it hung up.
    const id = crypto.getRandomValues(new Uint32Array(4)).join("-"), source = new EventSource(`${url}&id=${id}`);
    // Connected without a first message: something on the way keeps it back.
    const timer = window.setTimeout(() => { source.close(); if (!closed) { asks = true; void ask(); } }, 9000);
    stop = () => { clearTimeout(timer); source.close(); navigator.sendBeacon?.("/api/bye", new Blob([JSON.stringify({ id })], { type: "application/json" })); };
    source.onmessage = (m) => { clearTimeout(timer); if (!closed) onMessage(JSON.parse(m.data)); };
    source.onerror = fail;
    addEventListener("pagehide", () => stop(), { once: true });
  }
  return { close: () => { closed = true; stop(); } };
}
