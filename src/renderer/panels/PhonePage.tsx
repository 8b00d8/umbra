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
const cloud = (what: "domain" | "fresh" | "link" | "off") => change(() => call("remote:cloud", what));

/** Setting up the address on the internet, one step at a time. */
function CloudSetup({ s }: { s: RemoteStatus }) {
  const c = s.cloud;
  if (c.step === "downloading" || c.step === "signin" || c.step === "creating" || c.step === "connecting") return <>
    <h3>{{ downloading: `Getting Cloudflare's connector… ${c.percent}%`, signin: "Finish in your browser", creating: "Making your address…", connecting: "Connecting…" }[c.step]}</h3>
    <p>{{
      downloading: "About 20 MB, once. Umbra checks that it is the original file from Cloudflare.",
      signin: "Sign in to Cloudflare in the page that opened, choose your domain and press Authorize. Then come back here; the rest happens by itself.",
      creating: "A tunnel and one name are added to your domain. Names that exist are not changed.",
      connecting: c.slow ? `${c.host} does not lead to this Mac yet. A new name can take some minutes. If Cloudflare Access or a security rule protects this domain, it has to let this name through.` : "A new address can take a minute before it works.",
    }[c.step]}</p>
    {c.error && <p class="problem">{c.error}</p>}
    <button class="btn small" onClick={() => cloud("off")}>Cancel</button>
  </>;
  return <>
    <h3>{c.name ? `${c.name} is off` : "Your own address, with Cloudflare"}</h3>
    {c.step === "error" && <p class="problem">{c.error}</p>}
    <p>{c.name ? "Turn it on to use Umbra on the iPhone from anywhere." : "Works from anywhere, encrypted, with notifications on the iPhone and no other app to install. You need a domain in your Cloudflare account. You sign in once; Umbra does the rest."}</p>
    <div class="ways"><button class="btn small primary" onClick={() => cloud("domain")}>{c.name ? "Turn on" : "Connect Cloudflare"}</button>
      {c.name ? <button class="btn small" onClick={() => cloud("fresh")}>Set up again</button> : <button class="btn small" onClick={() => void confirm("Use a temporary link?", "It needs no domain, but the address changes each time Umbra or the link restarts, and the iPhone then has to scan a new code. Cloudflare gives no guarantee that it keeps working, and its terms of use apply.", "Make a link").then((yes) => { if (yes) cloud("link"); })}>No domain? Temporary link</button>}</div>
    <p class="dim">The address is public, but only a phone with a code from this screen gets in.</p>
  </>;
}

/** Settings for using Umbra from a phone. */
export function PhonePage() {
  const s = remote.value, [chosen, choose] = useState<Way | null>(null);
  // Addresses and the code change while this is open, for example when the Mac joins another network.
  useEffect(() => { void load(); const t = setInterval(() => void load(), 5000); return () => clearInterval(t); }, []);
  if (!s) return null;
  const way: Way = chosen ?? (s.cloud.step !== "off" ? "cloudflare" : "home");
  const address = way === "home" ? s.home[0] : way === "tailscale" ? s.away : s.cloud.step === "on" ? `https://${s.cloud.host}` : null;
  return <>
    <p class="lead">Use Umbra from your iPhone: every project, every AI, Claude Code and the terminal. The work stays on this Mac, so it has to be on.</p>
    <div class="setting"><div><b>Allow my iPhone</b><p>Off by default. A phone can only connect with the code shown here.</p></div><button class={`toggle ${s.on ? "on" : ""}`} role="switch" aria-checked={s.on} aria-label="Allow my iPhone" onClick={() => change(() => call("remote:set", { on: !s.on }))}><i /></button></div>
    {s.on && s.error && <p class="error-text">{s.error}</p>}
    {s.on && !s.error && <>
      <div class="setting"><div><b>Keep this Mac awake</b><p>The screen may turn off, but the Mac does not fall asleep by itself. It still sleeps when you close the lid.</p></div><button class={`toggle ${s.awake ? "on" : ""}`} role="switch" aria-checked={s.awake} aria-label="Keep this Mac awake" onClick={() => change(() => call("remote:set", { awake: !s.awake }))}><i /></button></div>
      <div class="segmented ways" role="tablist">{([["home", "At home"], ["cloudflare", "Anywhere: Cloudflare"], ["tailscale", "Anywhere: Tailscale"]] as [Way, string][]).map(([id, label]) => <button key={id} role="tab" aria-selected={way === id} class={way === id ? "active" : ""} onClick={() => choose(id)}>{label}</button>)}</div>
      <div class="pairing">
        {address && <Qr text={`${address}/#${s.code}`} />}
        <div>
          {address ? <>
            <p>{{ home: "Point the iPhone's camera at the code. Both must be in the same Wi-Fi. It does not need to have internet.", cloudflare: s.cloud.temporary ? "Point the iPhone's camera at the code. This link works until Umbra or the link restarts." : "Point the iPhone's camera at the code. Works wherever both devices are online, also at home.", tailscale: "Works wherever both devices are online. Tailscale must be on in the iPhone. The connection is encrypted." }[way]}</p>
            <p class="address">{address}{way === "home" && s.home.length > 1 && <><br /><span class="dim">or, if that does not open: {s.home.slice(1).join(" or ")}</span></>}</p>
            <p class="code">{pretty(s.code)}</p>
            <button class="btn small" onClick={() => change(() => call("remote:code"))}>New code</button>
            {way === "cloudflare" && <> <button class="btn small" onClick={() => cloud("off")}>Turn off</button></>}
          </> : way === "cloudflare" ? <CloudSetup s={s} /> : way === "tailscale" ? <>
            <h3>Connect the two with Tailscale</h3>
            <ol class="steps-list"><li>Install Tailscale on this Mac and on the iPhone. It is free for personal use.</li><li>Sign in with the same account on both.</li><li>Come back here. The code to scan appears by itself.</li></ol>
            <p style={{ marginTop: "12px" }}>It joins your two devices in a private network. Nothing is opened to the internet.</p>
            <button class="btn small" onClick={() => void attempt(() => call("preview:external", "https://tailscale.com/download"))}>Get Tailscale</button>
          </> : <p>This Mac is not in a network. Connect it to the Wi-Fi your iPhone uses.</p>}
        </div>
      </div>
      {way === "home" && <p class="dim">In the home network the connection is not encrypted, so use it in networks you trust. Notifications need one of the Cloudflare addresses.</p>}
      {s.devices.length > 0 && <><h3 style={{ margin: "18px 0 4px" }}>Phones</h3>{s.devices.map((d) => <div key={d.id} class={`device ${d.online ? "online" : ""}`}><i /><Smartphone size={14} /><b>{d.name}</b><span class="grow dim">{d.online ? "Connected now" : `Last used ${when(d.seen)}`}{d.notify && " · notifications on"}</span>
        <button class="btn small" onClick={() => void confirm(`Remove ${d.name}?`, "It can no longer use Umbra until you scan a new code.", "Remove", true).then((yes) => { if (yes) change(() => call("remote:remove", d.id)); })}>Remove</button></div>)}</>}
    </>}
  </>;
}
