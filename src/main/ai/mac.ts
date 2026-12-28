import { execFile } from "node:child_process";
import { UserError } from "../errors";

// Asks the apps to quit the way the Dock does, so that they can still offer to save. No special permission is needed.
const SCRIPT = `ObjC.import("AppKit");
function run(argv) {
  const plain = (s) => s.toLowerCase().replace(/[^\\p{L}\\p{N}]/gu, ""), want = plain(argv[1] || "");
  const list = () => ObjC.unwrap($.NSWorkspace.sharedWorkspace.runningApplications).filter((a) => a.activationPolicy === 0);
  const name = (a) => ObjC.unwrap(a.localizedName);
  if (argv[0] === "list") return list().map(name).join("\\n");
  const hit = list().find((a) => plain(name(a)) === want) || list().find((a) => plain(name(a)).startsWith(want));
  if (!hit) return "none\\n" + list().map(name).join(", ");
  const found = name(hit);
  if (["Umbra", "Finder"].includes(found)) return "refused\\n" + found;
  hit.terminate;
  for (let i = 0; i < 25; i++) { $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.2)); if (hit.terminated) return "quit\\n" + found; }
  return "open\\n" + found;
}`;

const exec = (file: string, args: string[], timeout = 15000) => new Promise<string>((resolve, reject) =>
  execFile(file, args, { timeout }, (error, stdout, stderr) => error ? reject(new UserError(stderr.trim().slice(0, 300) || error.message)) : resolve(stdout.trim())));

/** Opens or quits an app on the user's Mac and says what really happened. */
export async function macApp(action: "open_app" | "quit_app", target: string, run = exec, platform: string = process.platform): Promise<string> {
  if (platform !== "darwin") throw new UserError("Apps can only be opened and quit on a Mac");
  const name = target.trim().replace(/\.app$/i, "");
  if (!name || /[\x00-\x1f/]/.test(name)) throw new UserError("Give the name of an app, such as Safari");
  if (action === "open_app") { await run("open", ["-a", name]); return `${name} is open.`; }
  const [state, detail = ""] = (await run("osascript", ["-l", "JavaScript", "-e", SCRIPT, "quit", name])).split("\n");
  if (state === "quit") return `${detail} has quit.`;
  if (state === "none") return `${name} is not running, so there was nothing to quit. Running apps: ${detail}`;
  if (state === "refused") throw new UserError(`${detail} cannot be quit from here`);
  throw new UserError(`${detail} was asked to quit but is still open. It may be waiting for the user to save something.`);
}


// Enter goes to the app in front, so it is only pressed when that is WhatsApp.
const SEND = `ObjC.import("AppKit");
function run() {
  const front = () => { $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.25)); const a = $.NSWorkspace.sharedWorkspace.frontmostApplication; return a.isNil() ? "" : ObjC.unwrap(a.bundleIdentifier) || ""; };
  const there = () => /whatsapp/i.test(front());
  let n = 0;
  for (let i = 0; i < 100 && n < 16; i++) n = there() ? n + 1 : 0;
  if (n < 16 || !there()) return "away";
  Application("System Events").keyCode(36);
  return "pressed";
}`;

/** Opens a chat in WhatsApp with the message in it, and sends it. `trusted` says whether macOS lets Umbra press keys. */
export async function whatsapp(to: string, text: string, trusted: () => boolean, run = exec, platform: string = process.platform): Promise<string> {
  if (platform !== "darwin") throw new UserError("WhatsApp messages can only be sent on a Mac");
  if (!trusted()) throw new UserError("Not sent. macOS does not let Umbra press Enter yet: turn Umbra on in System Settings › Privacy & Security › Accessibility");
  try { await run("open", [`whatsapp://send?phone=${to}&text=${encodeURIComponent(text)}`]); } catch { throw new UserError("Not sent. WhatsApp could not be opened. Is the WhatsApp app installed on this Mac?"); }
  let state: string;
  try { state = await run("osascript", ["-l", "JavaScript", "-e", SEND], 45000); }
  catch (error) { throw new UserError(`Not sent. The message is written in WhatsApp, but Enter could not be pressed. Allow Umbra in System Settings › Privacy & Security, under Accessibility and Automation. (${error instanceof Error ? error.message.slice(0, 160) : error})`); }
  if (state !== "pressed") throw new UserError("Not sent. WhatsApp did not come to the front, maybe because the Mac was locked");
  return "WhatsApp opened the chat with the message, and Enter was pressed";
}
