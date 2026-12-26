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

const exec = (file: string, args: string[]) => new Promise<string>((resolve, reject) =>
  execFile(file, args, { timeout: 15000 }, (error, stdout, stderr) => error ? reject(new UserError(stderr.trim().slice(0, 300) || error.message)) : resolve(stdout.trim())));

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
