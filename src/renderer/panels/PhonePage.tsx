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

type Way = "home" | "cloudflare" | "tailscale";
const site = (what: { address?: string; on?: boolean }) => change(() => call("remote:site", what));
const DEPLOY = "https://deploy.workers.cloudflare.com/?url=https://github.com/8b00d8/umbra/tree/main/web";

/** Connecting the website in the user's Cloudflare account. */
function SiteSetup({ s }: { s: RemoteStatus }) {
  const { step, address, error } = s.site, [text, setText] = useState(address ?? "");
  if (step === "connecting") return <><h3>Connecting…</h3><p>{error ?? "Calling your website."}</p><button class="btn small" onClick={() => site({ on: false })}>Cancel</button></>;
  return <>
    <h3>Your own website, on Cloudflare</h3>
    <p>Umbra as a website in your Cloudflare account. It works from anywhere, is encrypted, sends notifications and needs no domain. It is free for normal use.</p>
    <ol class="steps-list"><li>Put the website on Cloudflare. Sign in, keep what is filled in, and press the button at the end. <button class="btn small" onClick={() => void attempt(() => call("preview:external", DEPLOY))}>Put it on Cloudflare</button></li>
      <li>When it is ready, Cloudflare shows its address, which ends in workers.dev. Enter it here.
        <form class="site" onSubmit={(e) => { e.preventDefault(); site({ address: text }); }}><input class="field" aria-label="Website address" placeholder="umbra.name.workers.dev" value={text} spellcheck={false} onInput={(e) => setText(e.currentTarget.value)} /><button class="btn small primary" disabled={!text.trim()}>Connect</button></form></li></ol>
    {error && <p class="problem">{error}</p>}
    <p class="dim">Anyone can open the website, but only a phone with a code from this screen gets in.</p>
  </>;
}

/** Settings for using Umbra from a phone. */
export function PhonePage() {
  const s = remote.value, [chosen, choose] = useState<Way | null>(null);
  // Addresses and the code change while this is open, for example when the Mac joins another network.
  useEffect(() => { void load(); const t = setInterval(() => void load(), 5000); return () => clearInterval(t); }, []);
  if (!s) return null;
  const way: Way = chosen ?? (s.site.step !== "off" ? "cloudflare" : "home");
  const address = way === "home" ? s.home[0] : way === "tailscale" ? s.away : s.site.step === "on" ? s.site.address : null;
  return <>
    <p class="lead">Use Umbra from your iPhone: every project, every AI, Claude Code and the terminal. The work stays on this Mac, so it has to be on.</p>
    <div class="setting"><div><b>Allow my iPhone</b><p>Off by default. A phone can only connect with the code shown here.</p></div><button class={`toggle ${s.on ? "on" : ""}`} role="switch" aria-checked={s.on} aria-label="Allow my iPhone" onClick={() => change(() => call("remote:set", { on: !s.on }))}><i /></button></div>
    {s.on && s.error && <p class="error-text">{s.error}</p>}
    {s.on && !s.error && <>
      <div class="setting"><div><b>Keep this Mac awake</b><p>The screen may turn off, but the Mac does not fall asleep by itself. It still sleeps when you close the lid.</p></div><button class={`toggle ${s.awake ? "on" : ""}`} role="switch" aria-checked={s.awake} aria-label="Keep this Mac awake" onClick={() => change(() => call("remote:set", { awake: !s.awake }))}><i /></button></div>
      <div class="segmented ways" role="tablist">{((s.site.step === "on" ? [["cloudflare", "Cloudflare, and at home"], ["home", "At home only"], ["tailscale", "Tailscale"]] : [["home", "At home"], ["cloudflare", "Anywhere: Cloudflare"], ["tailscale", "Anywhere: Tailscale"]]) as [Way, string][]).map(([id, label]) => <button key={id} role="tab" aria-selected={way === id} class={way === id ? "active" : ""} onClick={() => choose(id)}>{label}</button>)}</div>
      <div class="pairing">
        {address && <Qr text={`${address}/#${s.code}`} />}
        <div>
          {address ? <>
            <p>{{ home: "Point the iPhone's camera at the code. Both must be in the same Wi-Fi. It does not need to have internet.", cloudflare: "Point the iPhone's camera at the code. One app for everywhere: online it works from any place, and in your home Wi-Fi it also opens without internet.", tailscale: "Works wherever both devices are online. Tailscale must be on in the iPhone. The connection is encrypted." }[way]}</p>
            <p class="address">{address}{way === "home" && s.home.length > 1 && <><br /><span class="dim">or, if that does not open: {s.home.slice(1).join(" or ")}</span></>}</p>
            <p class="code">{pretty(s.code)}</p>
            <button class="btn small" onClick={() => change(() => call("remote:code"))}>New code</button>
            {way === "cloudflare" && <> <button class="btn small" onClick={() => site({ on: false })}>Disconnect</button></>}
          </> : way === "cloudflare" ? <SiteSetup s={s} /> : way === "tailscale" ? <>
            <h3>Connect the two with Tailscale</h3>
            <ol class="steps-list"><li>Install Tailscale on this Mac and on the iPhone. It is free for personal use.</li><li>Sign in with the same account on both.</li><li>Come back here. The code to scan appears by itself.</li></ol>
            <p style={{ marginTop: "12px" }}>It joins your two devices in a private network. Nothing is opened to the internet.</p>
            <button class="btn small" onClick={() => void attempt(() => call("preview:external", "https://tailscale.com/download"))}>Get Tailscale</button>
          </> : <p>This Mac is not in a network. Connect it to the Wi-Fi your iPhone uses.</p>}
        </div>
      </div>
      {way === "home" && <p class="dim">In the home network the connection is not encrypted, so use it in networks you trust. Notifications need the Cloudflare website.</p>}
      {s.devices.length > 0 && <><h3 style={{ margin: "18px 0 4px" }}>Phones</h3>{s.devices.map((d) => <div key={d.id} class={`device ${d.online ? "online" : ""}`}><i /><Smartphone size={14} /><b>{d.name}</b><span class="grow dim">{d.online ? "Connected now" : `Last used ${when(d.seen)}`}{d.notify && " · notifications on"}</span>
        <button class="btn small" onClick={() => void confirm(`Remove ${d.name}?`, "It can no longer use Umbra until you scan a new code.", "Remove", true).then((yes) => { if (yes) change(() => call("remote:remove", d.id)); })}>Remove</button></div>)}</>}
    </>}
  </>;
}
