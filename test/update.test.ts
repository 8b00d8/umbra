import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { newer, Updater, type Run } from "../src/main/update";
import { tempDir } from "./helpers";

/** Stands in for the Mac's own tools; files are really unpacked, moved and removed. */
function setup(version = "1.2.0") {
  const root = tempDir(), downloads = path.join(root, "Downloads"), apps = path.join(root, "Applications"), data = path.join(root, "data"), bundle = path.join(apps, "Umbra.app"), calls = { quit: 0, signed: true };
  for (const d of [downloads, apps, data]) mkdirSync(d);
  const make = (at: string, v: string, id = "dev.umbra.editor") => { mkdirSync(path.join(at, "Contents/MacOS"), { recursive: true }); writeFileSync(path.join(at, "Contents/Info.plist"), JSON.stringify({ CFBundleIdentifier: id, CFBundleShortVersionString: v, CFBundleExecutable: "Umbra" })); writeFileSync(path.join(at, "Contents/MacOS/Umbra"), `program ${v}`); };
  make(bundle, version);
  const zip = (name: string, v: string, id?: string) => { const dir = tempDir(); make(path.join(dir, "Umbra.app"), v, id); execFileSync("zip", ["-qry", path.join(downloads, name), "Umbra.app"], { cwd: dir }); };
  const run: Run = async (command, a) => {
    if (command.endsWith("ditto")) { if (a[0] === "-x") execFileSync("unzip", ["-q", a[2]!, "-d", a[3]!], { stdio: "pipe" }); else cpSync(a[0]!, a[1]!, { recursive: true }); return ""; }
    if (command.endsWith("plutil")) return readFileSync(a.at(-1)!, "utf8");
    if (command.endsWith("codesign")) { if (!calls.signed) throw new Error("invalid signature"); return ""; }
    assert.equal(command, "/bin/rm"); execFileSync("rm", a); return "";
  };
  const start = (v = version) => new Updater({ version: v, downloads, data, bundle, run, changed: () => {}, quit: () => { calls.quit++; } });
  return { downloads, apps, bundle, calls, make, zip, start, now: () => readFileSync(path.join(bundle, "Contents/MacOS/Umbra"), "utf8") };
}

test("versions are compared as numbers", () => { assert.ok(newer("0.10.0", "0.9.0") && newer("1.0.0", "0.99.9") && !newer("0.9.0", "0.10.0") && !newer("1.0.0", "1.0.0")); });
test("a newer download is found, and takes the place of the app when it quits", async () => {
  const t = setup(), u = t.start();
  t.zip("Umbra-1.1.0-mac-arm64.zip", "1.1.0"); assert.equal((await u.look()).version, null); // older
  t.zip("Umbra-1.9.0-mac-arm64.zip", "1.9.0"); t.zip("Umbra-1.10.0-mac-arm64 (1).zip", "1.10.0"); writeFileSync(path.join(t.downloads, "Umbra-9.0.0-mac-arm64.zip.download"), "");
  assert.equal((await u.look()).version, "1.10.0"); assert.equal(u.state().show, true); u.postpone(); assert.equal(u.state().show, false);
  assert.equal(u.swap(), null); // nothing happens unless the user asks
  await u.install(); assert.equal(t.calls.quit, 1); assert.equal(t.now(), "program 1.2.0");
  u.cancel(); assert.equal(u.swap(), null); assert.equal(t.now(), "program 1.2.0"); // stayed after all
  await u.install(); assert.equal(u.swap(), path.join(t.bundle, "Contents/MacOS/Umbra")); assert.equal(t.now(), "program 1.10.0");
  const next = t.start("1.10.0"); await next.start(); next.stop(); assert.equal(next.state().updated, "1.10.0"); assert.equal(next.state().version, null); assert.deepEqual(readdirSync(t.apps), ["Umbra.app"]);
  assert.equal(readdirSync(t.downloads).length, 4); // the user's files stay
});
test("an app that Safari has unpacked already is found too", async () => {
  const t = setup(), u = t.start(); t.make(path.join(t.downloads, "Umbra 2.app"), "1.3.0"); t.make(path.join(t.downloads, "Umbra.app"), "7.0.0", "com.other.app");
  assert.equal((await u.look()).version, "1.3.0"); await u.install(); u.swap(); assert.equal(t.now(), "program 1.3.0"); assert.ok(existsSync(path.join(t.downloads, "Umbra 2.app")));
});
test("a wrong, broken or changed download never replaces the app", async () => {
  const cases: [string, (t: ReturnType<typeof setup>) => void, RegExp][] = [
    ["other app", (t) => t.zip("Umbra-2.0.0-mac-arm64.zip", "2.0.0", "com.other.app"), /not Umbra/], ["wrong version", (t) => t.zip("Umbra-2.0.0-mac-arm64.zip", "1.0.0"), /is Umbra 1\.0\.0/],
    ["incomplete", (t) => writeFileSync(path.join(t.downloads, "Umbra-2.0.0-mac-arm64.zip"), "PK half"), /could not be unpacked/], ["changed", (t) => { t.zip("Umbra-2.0.0-mac-arm64.zip", "2.0.0"); t.calls.signed = false; }, /was changed/],
  ];
  for (const [name, prepare, message] of cases) {
    const t = setup(), u = t.start(); prepare(t); assert.equal((await u.look()).version, "2.0.0", name);
    await assert.rejects(u.install(), message, name); assert.match(u.state().error!, message); assert.equal(t.calls.quit, 0); assert.equal(u.swap(), null); assert.equal(t.now(), "program 1.2.0"); assert.deepEqual(readdirSync(t.apps), ["Umbra.app"], name);
  }
});
test("when the new app cannot be put in place, the old one comes back and says why", async () => {
  const t = setup(), u = t.start(); t.zip("Umbra-2.0.0-mac-arm64.zip", "2.0.0"); await u.look(); await u.install();
  execFileSync("rm", ["-rf", path.join(t.apps, readdirSync(t.apps).find((f) => f.startsWith(".umbra"))!, "Umbra.app")]);
  assert.ok(u.swap()); assert.equal(t.now(), "program 1.2.0"); const next = t.start(); await next.start(); next.stop(); assert.match(next.state().error!, /could not be installed/); assert.equal(next.state().version, "2.0.0");
});
