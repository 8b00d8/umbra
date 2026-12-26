import { signal } from "@preact/signals";
import { useEffect, useState } from "preact/hooks";
import qrcode from "qrcode-generator";
import { Smartphone } from "lucide-preact";
import type { RemoteStatus } from "../../shared/phone";
import { call, on } from "../api";
import { attempt, confirm } from "../ui/overlays";

const remote = signal<RemoteStatus | null>(null);
on("remote:changed", (s) => { remote.value = s; });
const load = () => attempt(async () => { remote.value = await call("remote:status"); });
const change = (run: () => Promise<RemoteStatus>) => void attempt(async () => { remote.value = await run(); });

function Qr({ text }: { text: string }) {
  const code = qrcode(0, "M"); code.addData(text); code.make();
  const n = code.getModuleCount(); let d = "";
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (code.isDark(y, x)) d += `M${x + 3} ${y + 3}h1v1h-1z`;
  return <svg viewBox={`0 0 ${n + 6} ${n + 6}`} role="img" aria-label="Code to scan with the iPhone camera" shape-rendering="crispEdges"><path d={d} fill="#000" /></svg>;
}
const pretty = (code: string) => `${code.slice(0, 4)}-${code.slice(4)}`;
const when = (t: number) => new Date(t).toLocaleDateString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** Settings for using Umbra from a phone. */
export function PhonePage() {
  const [away, setAway] = useState(false), s = remote.value;
  // Addresses and the code change while this is open, for example when the Mac joins another network.
  useEffect(() => { void load(); const t = setInterval(() => void load(), 5000); return () => clearInterval(t); }, []);
  if (!s) return null;
  const address = away ? s.away : s.home[0];
  return <>
    <p class="lead">Use Umbra from your iPhone: every project, every AI, Claude Code and the terminal. The work stays on this Mac, so it has to be on.</p>
    <div class="setting"><div><b>Allow my iPhone</b><p>Off by default. A phone can only connect with the code shown here.</p></div><button class={`toggle ${s.on ? "on" : ""}`} role="switch" aria-checked={s.on} aria-label="Allow my iPhone" onClick={() => change(() => call("remote:set", { on: !s.on }))}><i /></button></div>
    {s.on && s.error && <p class="error-text">{s.error}</p>}
    {s.on && !s.error && <>
      <div class="setting"><div><b>Keep this Mac awake</b><p>The screen may turn off, but the Mac does not fall asleep by itself. It still sleeps when you close the lid.</p></div><button class={`toggle ${s.awake ? "on" : ""}`} role="switch" aria-checked={s.awake} aria-label="Keep this Mac awake" onClick={() => change(() => call("remote:set", { awake: !s.awake }))}><i /></button></div>
      <div class="pairing">
        {address && <Qr text={`${address}/#${s.code}`} />}
        <div>
          <div class="segmented" role="tablist"><button role="tab" aria-selected={!away} class={away ? "" : "active"} onClick={() => setAway(false)}>At home</button><button role="tab" aria-selected={away} class={away ? "active" : ""} onClick={() => setAway(true)}>Anywhere</button></div>
          {address ? <>
            <p>{away ? "Works wherever both devices are online. Tailscale must be on in the iPhone. The connection is encrypted." : "Point the iPhone's camera at the code. Both must be in the same Wi-Fi. It does not need to have internet."}</p>
            <p class="address">{address}{!away && s.home.length > 1 && <><br /><span class="dim">or, if that does not open: {s.home.slice(1).join(" or ")}</span></>}</p>
            <p class="code">{pretty(s.code)}</p>
            <button class="btn small" onClick={() => change(() => call("remote:code"))}>New code</button>
          </> : away ? <>
            <h3>Connect the two with Tailscale</h3>
            <ol class="steps-list"><li>Install Tailscale on this Mac and on the iPhone. It is free for personal use.</li><li>Sign in with the same account on both.</li><li>Come back here. The code to scan appears by itself.</li></ol>
            <p style={{ marginTop: "12px" }}>It joins your two devices in a private network. Nothing is opened to the internet, which matters because this controls your Mac.</p>
            <button class="btn small" onClick={() => void attempt(() => call("preview:external", "https://tailscale.com/download"))}>Get Tailscale</button>
          </> : <p>This Mac is not in a network. Connect it to the Wi-Fi your iPhone uses.</p>}
        </div>
      </div>
      {!away && <p class="dim">In the home network the connection is not encrypted, so use it in networks you trust. For others, use Anywhere.</p>}
      {s.devices.length > 0 && <><h3 style={{ margin: "18px 0 4px" }}>Phones</h3>{s.devices.map((d) => <div key={d.id} class={`device ${d.online ? "online" : ""}`}><i /><Smartphone size={14} /><b>{d.name}</b><span class="grow dim">{d.online ? "Connected now" : `Last used ${when(d.seen)}`}</span>
        <button class="btn small" onClick={() => void confirm(`Remove ${d.name}?`, "It can no longer use Umbra until you scan a new code.", "Remove", true).then((yes) => { if (yes) change(() => call("remote:remove", d.id)); })}>Remove</button></div>)}</>}
    </>}
  </>;
}
