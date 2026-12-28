/** Messages from the Mac. Normally over a connection that stays open; where that does not pass, by asking again and again. */
export interface Stream { close(): void }
// Where a connection that stays open does not pass, the phone knows it for a day and does not wait for it again.
let asks = false; try { asks = Date.now() - Number(localStorage.getItem("asks") ?? 0) < 86400000; } catch { /* private browsing */ }
const QUIET = 40000; // the Mac says something every 15 seconds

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
    const timer = window.setTimeout(() => { source.close(); if (!closed) { asks = true; try { localStorage.setItem("asks", String(Date.now())); } catch { /* it finds out again */ } void ask(); } }, 5000);
    // A dead connection does not always say so, above all after the iPhone was asleep or changed its network.
    let quiet = 0; const heard = () => { clearTimeout(quiet); quiet = window.setTimeout(fail, QUIET); };
    stop = () => { clearTimeout(timer); clearTimeout(quiet); source.close(); navigator.sendBeacon?.("/api/bye", new Blob([JSON.stringify({ id })], { type: "application/json" })); };
    source.onmessage = (m) => { clearTimeout(timer); if (closed) return; heard(); const what = JSON.parse(m.data); if (what[0] !== "here") onMessage(what); };
    source.onerror = fail;
    addEventListener("pagehide", () => stop(), { once: true });
  }
  return { close: () => { closed = true; stop(); } };
}
