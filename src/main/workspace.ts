import { promises as fs, realpathSync, statSync } from "node:fs";
import { randomBytes } from "node:crypto";
import path from "node:path";
import type { Entry, FileData, Workspace as Info } from "../shared/types";
import { UserError } from "./errors";
import { git } from "./exec";

const MAX_TEXT = 5 * 1024 * 1024;
const MAX_IMAGE = 20 * 1024 * 1024;
const IMAGES: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
  ".webp": "image/webp", ".ico": "image/x-icon", ".avif": "image/avif", ".bmp": "image/bmp",
};
/** Never walked for search, quick-open or AI context when the project is not a git repository. */
const SKIP_DIRS = new Set([".git", ".umbra", "node_modules", ".venv", "venv", "__pycache__", "dist", "build", ".build", "target", ".next", "DerivedData", "Pods", ".cache"]);
const MAX_FILES = 20000;

/** All file access for one open folder. Every path is confined to `root`, symlinks included. */
export class Workspace {
  readonly root: string;
  constructor(root: string) {
    const real = realpathSync(root);
    if (!statSync(real).isDirectory()) throw new UserError(`Not a folder: ${root}`);
    this.root = real;
  }
  get info(): Info { return { root: this.root, name: path.basename(this.root) || this.root }; }

  private inside(abs: string): boolean {
    const rel = path.relative(this.root, abs);
    return rel === "" || (rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel));
  }

  /** Normalises a user- or model-supplied path to a POSIX path relative to root. */
  rel(input: string): string {
    if (typeof input !== "string" || input.includes("\0")) throw new UserError("Invalid path");
    const abs = path.resolve(this.root, input);
    if (!this.inside(abs)) throw new UserError(`Path is outside the open folder: ${input}`);
    return path.relative(this.root, abs).split(path.sep).join("/");
  }

  /** Absolute path, after checking that no symlink on the way leaves the folder. */
  async resolve(input: string): Promise<string> {
    const abs = path.join(this.root, this.rel(input));
    let probe = abs;
    for (;;) {
      try {
        const real = await fs.realpath(probe);
        if (!this.inside(real)) throw new UserError(`Path is outside the open folder: ${input}`);
        return abs;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        // A dangling symlink would be followed on write, so refuse it.
        if (await fs.lstat(probe).then(() => true, () => false)) throw new UserError(`Broken symbolic link: ${input}`);
        probe = path.dirname(probe);
      }
    }
  }

  private notRoot(rel: string): string {
    if (rel === "") throw new UserError("This action cannot be used on the project folder itself");
    if (rel === ".git" || rel.startsWith(".git/")) throw new UserError("The .git folder is managed by Git and cannot be changed here");
    return rel;
  }

  async list(dir: string): Promise<Entry[]> {
    const abs = await this.resolve(dir);
    const base = this.rel(dir);
    const out: Entry[] = [];
    for (const item of await fs.readdir(abs, { withFileTypes: true })) {
      if (item.name === ".git" || item.name === ".umbra" || item.name === ".DS_Store") continue;
      let isDir = item.isDirectory();
      if (item.isSymbolicLink()) isDir = await fs.stat(path.join(abs, item.name)).then((s) => s.isDirectory(), () => false);
      out.push({ name: item.name, path: base ? `${base}/${item.name}` : item.name, kind: isDir ? "dir" : "file" });
    }
    return out.sort((a, b) => a.kind === b.kind ? a.name.localeCompare(b.name, undefined, { numeric: true }) : a.kind === "dir" ? -1 : 1);
  }

  async exists(p: string): Promise<boolean> {
    return fs.lstat(await this.resolve(p)).then(() => true, () => false);
  }

  async read(p: string): Promise<FileData> {
    const abs = await this.resolve(p);
    const stat = await fs.stat(abs);
    if (!stat.isFile()) throw new UserError(`Not a file: ${p}`);
    const data: FileData = { path: this.rel(p), content: "", mtime: stat.mtimeMs, size: stat.size };
    const mime = IMAGES[path.extname(abs).toLowerCase()];
    if (mime && stat.size <= MAX_IMAGE) {
      return { ...data, unsupported: "binary", image: `data:${mime};base64,${(await fs.readFile(abs)).toString("base64")}` };
    }
    if (stat.size > MAX_TEXT) return { ...data, unsupported: "too-large" };
    const text = decode(await fs.readFile(abs));
    return text === null ? { ...data, unsupported: "binary" } : { ...data, content: text };
  }

  /** Text content, or null when the file does not exist. Throws for binary files. */
  async text(p: string): Promise<string | null> {
    try {
      const file = await this.read(p);
      if (file.unsupported) throw new UserError(`${p} is ${file.unsupported === "binary" ? "a binary file" : "larger than 5 MB"}`);
      return file.content;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  async write(p: string, content: string, expectedMtime: number | null = null): Promise<number> {
    this.notRoot(this.rel(p));
    const abs = await this.resolve(p);
    // Write through symlinks instead of replacing them.
    const target = await fs.realpath(abs).catch(() => abs);
    const stat = await fs.stat(target).catch(() => null);
    if (expectedMtime !== null && stat && Math.abs(stat.mtimeMs - expectedMtime) > 1) {
      throw new UserError(`${path.basename(p)} was changed on disk by another program`, "CONFLICT");
    }
    await fs.mkdir(path.dirname(target), { recursive: true });
    // Write to a sibling then rename, so a crash can never leave a half-written file.
    const tmp = path.join(path.dirname(target), `.${path.basename(target)}.${randomBytes(4).toString("hex")}.tmp`);
    try {
      await fs.writeFile(tmp, content, { mode: stat ? stat.mode & 0o777 : 0o666 });
      if (stat) await fs.chmod(tmp, stat.mode & 0o777);
      await fs.rename(tmp, target);
    } catch (error) {
      await fs.rm(tmp, { force: true });
      throw error;
    }
    return (await fs.stat(target)).mtimeMs;
  }

  /** Saves a new picture and gives back its path in the project. */
  async addPhoto(p: string, data: Buffer): Promise<string> {
    const abs = await this.resolve(p); await fs.mkdir(path.dirname(abs), { recursive: true }); await fs.writeFile(abs, data, { flag: "wx" }); return this.rel(p);
  }
  async create(p: string, kind: "file" | "dir"): Promise<void> {
    this.notRoot(this.rel(p));
    const abs = await this.resolve(p);
    if (await this.exists(p)) throw new UserError(`"${this.rel(p)}" already exists`);
    if (kind === "dir") { await fs.mkdir(abs, { recursive: true }); return; }
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, "", { flag: "wx" });
  }

  async move(from: string, to: string): Promise<void> {
    const a = this.notRoot(this.rel(from)), b = this.notRoot(this.rel(to));
    if (a === b) return;
    if (b.startsWith(a + "/")) throw new UserError("A folder cannot be moved into itself");
    const src = await this.resolve(a), dst = await this.resolve(b);
    if (await this.exists(b)) {
      // Case-only renames hit the same file on case-insensitive macOS volumes.
      const [s, d] = await Promise.all([fs.lstat(src), fs.lstat(dst)]);
      if (s.ino !== d.ino || s.dev !== d.dev) throw new UserError(`"${b}" already exists`);
    }
    await fs.mkdir(path.dirname(dst), { recursive: true });
    await fs.rename(src, dst);
  }

  /** Path for a destructive operation (never the root or .git). */
  async resolveForDelete(p: string): Promise<string> {
    const rel = this.notRoot(this.rel(p));
    // Check the parent only: deleting a symlink removes the link, not its target.
    const parent = await this.resolve(path.posix.dirname(rel));
    const abs = path.join(parent, path.posix.basename(rel));
    await fs.lstat(abs);
    return abs;
  }

  /** Copies files dropped from Finder into the project. Never overwrites. */
  async import(sources: string[], targetDir: string): Promise<string[]> {
    const dir = await this.resolve(targetDir);
    const done: string[] = [];
    for (const source of sources) {
      const dest = path.join(dir, path.basename(source));
      if (await fs.lstat(dest).then(() => true, () => false)) throw new UserError(`"${path.basename(source)}" already exists in this folder`);
      await fs.cp(source, dest, { recursive: true, errorOnExist: true, force: false });
      done.push(this.rel(dest));
    }
    return done;
  }

  /** Project files, honouring .gitignore when the folder is a git repository. */
  async files(): Promise<string[]> {
    try {
      const { stdout } = await git(this.root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]);
      const names = [...new Set(stdout.split("\0").filter(Boolean))];
      const present = await Promise.all(names.slice(0, MAX_FILES).map((n) =>
        fs.lstat(path.join(this.root, n)).then((s) => s.isFile(), () => false)));
      return names.filter((n, i) => present[i] && !n.startsWith(".umbra/")).sort();
    } catch { /* not a repository, or git is not installed */ }
    const out: string[] = [];
    const queue = [""];
    while (queue.length && out.length < MAX_FILES) {
      const dir = queue.shift()!;
      const items = await fs.readdir(path.join(this.root, dir), { withFileTypes: true }).catch(() => []);
      for (const item of items) {
        const rel = dir ? `${dir}/${item.name}` : item.name;
        if (item.isDirectory()) { if (!SKIP_DIRS.has(item.name)) queue.push(rel); }
        else if (item.isFile() && item.name !== ".DS_Store") out.push(rel);
      }
    }
    return out.sort();
  }
}

/** UTF-8 text, or null for binary data and other encodings (which a save would corrupt). */
function decode(buffer: Buffer): string | null {
  if (buffer.subarray(0, 8000).includes(0)) return null;
  try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(buffer); } catch { return null; }
}
