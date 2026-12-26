/** Messages from the Mac. Normally over a connection that stays open; where that does not pass, by asking again and again. */
export interface Stream { close(): void }
let asks = location.hostname.endsWith(".trycloudflare.com"); // Cloudflare's temporary links hold open streams back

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
    const source = new EventSource(url);
    // Connected without a first message: something on the way keeps it back.
    const timer = window.setTimeout(() => { source.close(); if (!closed) { asks = true; void ask(); } }, 9000);
    stop = () => { clearTimeout(timer); source.close(); };
    source.onmessage = (m) => { clearTimeout(timer); if (!closed) onMessage(JSON.parse(m.data)); };
    source.onerror = fail;
  }
  return { close: () => { closed = true; stop(); } };
}
