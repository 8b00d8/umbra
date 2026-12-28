import { execFile } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, watch, writeFileSync, type FSWatcher } from "node:fs";
import { appendFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import type { UpdateState } from "../shared/types";
import { UserError, messageOf } from "./errors";

const ID = "dev.umbra.editor", ZIP = /^Umbra-(\d+\.\d+\.\d+)-mac-arm64(?: ?\(\d+\)|[ -]\d+)?\.zip$/i, APP = /^Umbra(?: ?\(\d+\)|[ -]\d+)?\.app$/i, STAGE = ".umbra-update-";
export type Run = (command: string, args: string[]) => Promise<string>;
export const run: Run = (command, args) => new Promise((done, no) => { execFile(command, args, { timeout: 180000, maxBuffer: 1e7 }, (error, out, err) => error ? no(new Error((err || error.message).trim().slice(0, 300))) : done(out)); });
export interface UpdateDeps {
  version: string; downloads: string; data: string;
  /** The app that is running, or null when Umbra was not started from one. */
  bundle: string | null;
  run: Run; changed(state: UpdateState): void;
  /** Asks the app to quit. `swap` is called on the way out, unless the user stays. */
  quit(): void;
}
/** Whether version a is newer than b. */
export function newer(a: string, b: string): boolean {
  const x = a.split(".").map(Number), y = b.split(".").map(Number), i = x.findIndex((n, k) => n !== y[k]);
  return i >= 0 && x[i]! > y[i]!;
}

/**
 * Finds a newer Umbra in the Downloads folder and puts it in the place of this one. It only looks by itself; the user
 * starts the update, because anything may have put a file there.
 */
export class Updater {
  private found: { version: string; file: string } | null = null;
  private later = ""; private step: UpdateState["step"] = "idle"; private error: string | undefined; private updated: string | undefined; private blocked = false;
  private staged: { stage: string; target: string } | null = null;
  private watcher: FSWatcher | null = null; private timer: NodeJS.Timeout | undefined; private file: string;
  /** Where a version sent from a phone arrives. */
  private inbox: string; private coming: { version: string; size: number; part: string } | null = null; private adding: Promise<unknown> = Promise.resolve();
  constructor(private deps: UpdateDeps) { this.file = path.join(deps.data, "update.json"); this.inbox = path.join(deps.data, "received"); }

  state(): UpdateState {
    const f = this.found;
    return { able: !!this.deps.bundle, now: this.deps.version, version: f?.version ?? null, file: f && path.basename(f.file), show: !!f && this.later !== f.version, step: this.step, error: this.error, updated: this.updated, blocked: this.blocked };
  }
  private tell(): void { this.deps.changed(this.state()); }

  /** Clears away the last update, then keeps looking. */
  async start(): Promise<void> {
    if (!this.deps.bundle) return;
    try {
      const last = JSON.parse(readFileSync(this.file, "utf8")) as { version: string; stage: string; error?: string };
      rmSync(this.file, { force: true });
      if (path.basename(last.stage).startsWith(STAGE)) await this.deps.run("/bin/rm", ["-rf", last.stage]).catch(() => {});
      if (last.version === this.deps.version) this.updated = last.version; else if (last.error) this.error = last.error;
      this.tell();
    } catch { /* no update before this start */ }
    this.tidy((v) => v !== null && newer(v, this.deps.version));
    await this.look();
    this.follow();
  }
  private follow(): void {
    if (this.watcher) return;
    try {
      this.watcher = watch(this.deps.downloads, { persistent: false }, () => { clearTimeout(this.timer); this.timer = setTimeout(() => void this.look(), 1500); });
      this.watcher.on("error", () => { this.watcher?.close(); this.watcher = null; });
    } catch { /* it still looks when Umbra comes to the front */ }
  }
  stop(): void { this.watcher?.close(); this.watcher = null; clearTimeout(this.timer); }

  /** Safari unpacks a download by itself, so it may be the file or the app. */
  async look(): Promise<UpdateState> {
    if (!this.deps.bundle || this.step !== "idle") return this.state();
    const before = JSON.stringify(this.state()), all: { version: string; file: string }[] = [];
    for (const name of await readdir(this.inbox).catch(() => [])) { const zip = ZIP.exec(name); if (zip) all.push({ version: zip[1]!, file: path.join(this.inbox, name) }); }
    try {
      for (const name of await readdir(this.deps.downloads)) {
        const file = path.join(this.deps.downloads, name), zip = ZIP.exec(name);
        if (zip) all.push({ version: zip[1]!, file });
        else if (APP.test(name) && file !== this.deps.bundle) { const v = await this.read(file).catch(() => null); if (v?.id === ID) all.push({ version: v.version, file }); }
      }
      this.blocked = false;
    } catch (error) { this.blocked = ["EPERM", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? ""); }
    const best = all.filter((a) => newer(a.version, this.deps.version)).sort((a, b) => newer(b.version, a.version) ? 1 : newer(a.version, b.version) ? -1 : 0)[0] ?? null;
    if (this.found && best?.file !== this.found.file) this.error = undefined;
    this.found = best;
    if (this.watcher === null && !this.blocked) this.follow();
    if (JSON.stringify(this.state()) !== before) this.tell();
    return this.state();
  }
  /** A file the user chose. */
  async choose(file: string): Promise<UpdateState> {
    const zip = ZIP.exec(path.basename(file)), version = zip?.[1] ?? (file.endsWith(".app") ? (await this.read(file).catch(() => null))?.version : undefined);
    if (!version) throw new UserError("Choose Umbra's download, such as Umbra-1.2.3-mac-arm64.zip");
    if (!newer(version, this.deps.version)) throw new UserError(`This is Umbra ${version}. You already have ${this.deps.version}.`);
    this.found = { version, file }; this.later = ""; this.error = undefined; this.tell(); return this.state();
  }
  private tidy(keep: (version: string | null) => boolean): void {
    let all: string[] = []; try { all = readdirSync(this.inbox); } catch { return; }
    for (const name of all) if (!keep(ZIP.exec(name)?.[1] ?? null)) rmSync(path.join(this.inbox, name), { force: true });
  }
  /** A phone wants to send a new version. Gives back how much of it is here already, so that a broken transfer goes on. */
  async receive(name: string, size: number): Promise<number> {
    const version = ZIP.exec(name)?.[1];
    if (!this.deps.bundle) throw new UserError("This Umbra cannot replace itself");
    if (this.step !== "idle") throw new UserError("Umbra is updating already");
    if (!version) throw new UserError("Choose Umbra's download, such as Umbra-1.2.3-mac-arm64.zip");
    if (!newer(version, this.deps.version)) throw new UserError(`This is Umbra ${version}. Your Mac already has ${this.deps.version}.`);
    if (!Number.isInteger(size) || size < 1 || size > 1.5e9) throw new UserError("This file is not Umbra's download");
    mkdirSync(this.inbox, { recursive: true, mode: 0o700 });
    const part = path.join(this.inbox, `${version}-${size}.part`);
    if (this.coming?.part !== part) { await this.adding.catch(() => {}); for (const f of readdirSync(this.inbox)) if (f.endsWith(".part") && f !== path.basename(part)) rmSync(path.join(this.inbox, f), { force: true }); }
    this.coming = { version, size, part };
    return this.have(part);
  }
  private async have(part: string): Promise<number> { return (await stat(part).catch(() => null))?.size ?? 0; }
  /** The next piece. One that came twice, or not in its turn, changes nothing. Gives back where to go on; the end is the size. */
  add(at: number, data: Buffer): Promise<number> {
    const next = this.adding.catch(() => {}).then(async () => {
      const c = this.coming; if (!c) throw new UserError("Choose the file again");
      const here = await this.have(c.part); if (at !== here) return here;
      if (here + data.length > c.size) throw new UserError("The file changed while it was sent. Choose it again.");
      await appendFile(c.part, data, { mode: 0o600 }).catch((e: NodeJS.ErrnoException) => { throw new UserError(e.code === "ENOSPC" ? "Your Mac has no space left for the new version" : `Your Mac could not save it: ${e.message}`); });
      if (here + data.length < c.size) return here + data.length;
      this.coming = null; renameSync(c.part, path.join(this.inbox, `Umbra-${c.version}-mac-arm64.zip`)); this.later = ""; this.error = undefined; await this.look(); this.tell();
      return c.size;
    });
    this.adding = next; return next;
  }
  postpone(): void { this.later = this.found?.version ?? ""; this.error = undefined; this.tell(); }

  private async read(app: string): Promise<{ id: string; version: string; program: string }> {
    const p = JSON.parse(await this.deps.run("/usr/bin/plutil", ["-convert", "json", "-o", "-", path.join(app, "Contents/Info.plist")]));
    return { id: String(p.CFBundleIdentifier), version: String(p.CFBundleShortVersionString), program: String(p.CFBundleExecutable) };
  }
  /** Unpacks and checks the new app beside the old one, then asks Umbra to quit. Until then nothing is replaced. */
  async install(): Promise<void> {
    const f = this.found, bundle = this.deps.bundle;
    if (!f || !bundle) throw new UserError("There is no newer Umbra to install");
    if (this.step !== "idle") return;
    this.step = "preparing"; this.error = undefined; this.tell();
    // macOS runs a freshly downloaded app from a hidden read-only copy; it then moves to where apps belong.
    const target = bundle.includes("/AppTranslocation/") || bundle.startsWith("/Volumes/") || bundle.startsWith(this.deps.downloads + path.sep) ? "/Applications/Umbra.app" : bundle;
    let stage = "";
    try {
      if (!(await stat(f.file).catch(() => null))) throw new UserError(`${path.basename(f.file)} is not there any more`);
      try { stage = mkdtempSync(path.join(path.dirname(target), STAGE)); } catch { throw new UserError(`Umbra may not change the folder ${path.dirname(target)}. Replace the app there yourself.`); }
      const fresh = path.join(stage, "Umbra.app");
      await this.deps.run("/usr/bin/ditto", f.file.toLowerCase().endsWith(".zip") ? ["-x", "-k", f.file, stage] : [f.file, fresh]).catch((e) => { throw new UserError(`The download could not be unpacked. It may be incomplete. (${messageOf(e)})`); });
      if (!existsSync(fresh) || !lstatSync(fresh).isDirectory()) throw new UserError("There is no Umbra in this download");
      const is = await this.read(fresh).catch(() => null);
      if (is?.id !== ID) throw new UserError("This download is not Umbra");
      if (is.version !== f.version || !newer(is.version, this.deps.version)) throw new UserError(`This download is Umbra ${is.version}, not ${f.version}`);
      if (is.program !== "Umbra" || !existsSync(path.join(fresh, "Contents/MacOS/Umbra"))) throw new UserError("This download is damaged");
      await this.deps.run("/usr/bin/codesign", ["--verify", "--deep", fresh]).catch(() => { throw new UserError("This download is damaged or was changed. Download it again."); });
      this.staged = { stage, target };
    } catch (error) {
      if (stage) await this.deps.run("/bin/rm", ["-rf", stage]).catch(() => {});
      this.step = "idle"; this.error = messageOf(error); this.tell(); throw error;
    }
    this.step = "restarting"; this.tell(); this.deps.quit();
  }
  /** The user did not want to quit after all, or something was in the way. */
  cancel(why?: string): void {
    if (!this.staged) return;
    this.error = why;
    const { stage } = this.staged; this.staged = null; this.step = "idle"; this.tell();
    void this.deps.run("/bin/rm", ["-rf", stage]).catch(() => {});
  }
  /** The last step while quitting: the new app takes the old one's place. Gives back the program to start, if there was an update. */
  swap(): string | null {
    if (!this.staged) return null;
    const { stage, target } = this.staged, old = path.join(stage, "old.app"), version = this.found!.version; this.staged = null;
    let moved = false, error: string | undefined;
    try {
      if (existsSync(target)) { renameSync(target, old); moved = true; }
      renameSync(path.join(stage, "Umbra.app"), target);
    } catch (e) {
      if (moved) renameSync(old, target);
      const code = (e as NodeJS.ErrnoException).code;
      error = `Umbra ${version} could not be installed. ${code === "EPERM" || code === "EACCES" ? "macOS did not allow it: in System Settings, Privacy & Security, App Management, turn on Umbra and try again, or replace the app yourself." : messageOf(e)}`;
    }
    try { writeFileSync(this.file, JSON.stringify({ version, stage, error }), { mode: 0o600 }); } catch { /* only the message and the cleaning up are lost */ }
    return path.join(existsSync(target) ? target : this.deps.bundle!, "Contents/MacOS/Umbra");
  }
}
