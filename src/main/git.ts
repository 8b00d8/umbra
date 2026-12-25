import type { DiffContent, GitBranch, GitCommit, GitFile, GitStatus } from "../shared/types";
import { UserError } from "./errors";
import { git, type GitError } from "./exec";
import type { Workspace } from "./workspace";

const NO_REPO: GitStatus = { available: true, isRepo: false, branch: null, detached: false, upstream: null, ahead: 0, behind: 0, files: [] };

export class Git {
  constructor(private ws: Workspace) {}
  private run(args: string[], timeout?: number) { return git(this.ws.root, args, { timeout }); }

  /** Path of the open folder inside the repository ("" or "sub/dir/"). */
  private async prefix(): Promise<string> { return (await this.run(["rev-parse", "--show-prefix"])).stdout.trim(); }

  async status(): Promise<GitStatus> {
    let prefix: string;
    try { prefix = await this.prefix(); }
    catch (error) {
      if ((error as GitError).exitCode === "ENOENT") return { ...NO_REPO, available: false };
      if (/not a git repository/i.test((error as Error).message)) return NO_REPO;
      throw error;
    }
    const { stdout } = await this.run(["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all", "--", "."]);
    return parseStatus(stdout, prefix);
  }

  async init(): Promise<void> { await this.run(["init"]); }

  private async show(spec: string): Promise<string | null> {
    try { return (await this.run(["show", spec])).stdout; } catch { return null; }
  }

  async diff(path: string, staged: boolean, origPath?: string): Promise<DiffContent> {
    const rel = this.ws.rel(path);
    const before = origPath ? this.ws.rel(origPath) : rel;
    const index = await this.show(`:./${rel}`);
    const original = staged ? await this.show(`HEAD:./${before}`) : index;
    let modified: string | null;
    if (staged) modified = index;
    else {
      const file = await this.ws.read(rel).catch((e: NodeJS.ErrnoException) => { if (e.code === "ENOENT") return null; throw e; });
      if (file?.unsupported) return { original: "", modified: "", binary: true };
      modified = file?.content ?? null;
    }
    const binary = [original, modified].some((t) => t?.slice(0, 8000).includes("\0"));
    return binary ? { original: "", modified: "", binary } : { original: original ?? "", modified: modified ?? "", binary };
  }

  async stage(paths: string[]): Promise<void> { await this.run(["add", "-A", "--", ...paths.map((p) => literal(this.ws.rel(p)))]); }

  async unstage(paths: string[]): Promise<void> {
    const specs = paths.map((p) => literal(this.ws.rel(p)));
    const hasHead = await this.run(["rev-parse", "--verify", "-q", "HEAD"]).then(() => true, () => false);
    await this.run(hasHead ? ["restore", "--staged", "--", ...specs] : ["rm", "--cached", "-r", "-q", "--", ...specs]);
  }

  async discard(path: string): Promise<void> { await this.run(["restore", "--worktree", "--", literal(this.ws.rel(path))]); }

  async commit(message: string, all: boolean): Promise<string> {
    if (!message.trim()) throw new UserError("Write a commit message first");
    if (all) await this.run(["add", "-A", "--", "."]);
    try { await this.run(["commit", "-m", message], 120000); }
    catch (error) {
      if (/tell me who you are|unable to auto-detect email/i.test((error as Error).message)) {
        throw new UserError('Git needs your name and email. Run in the terminal: git config --global user.name "…" and git config --global user.email "…"');
      }
      throw error;
    }
    return (await this.run(["rev-parse", "--short", "HEAD"])).stdout.trim();
  }

  async branches(): Promise<GitBranch[]> {
    const { stdout } = await this.run(["for-each-ref", "--sort=-committerdate",
      "--format=%(refname)%00%(HEAD)%00%(upstream:short)%00%(contents:subject)%00%(symref)", "refs/heads", "refs/remotes"]);
    return stdout.split("\n").filter(Boolean).flatMap((line) => {
      const [ref = "", head, upstream = "", subject = "", symref] = line.split("\0");
      if (symref) return [];
      const remote = ref.startsWith("refs/remotes/");
      return [{ name: ref.replace(/^refs\/(heads|remotes)\//, ""), current: head === "*", remote, upstream, subject }];
    });
  }

  private async branchName(name: string): Promise<string> {
    const clean = name.trim();
    await this.run(["check-ref-format", "--branch", clean]).catch(() => { throw new UserError(`"${clean}" is not a valid branch name`); });
    if (clean.startsWith("-")) throw new UserError(`"${clean}" is not a valid branch name`);
    return clean;
  }
  async switch(name: string, remote: boolean): Promise<void> {
    const branch = await this.branchName(name);
    if (!remote) { await this.run(["switch", branch]); return; }
    const local = branch.slice(branch.indexOf("/") + 1);
    const exists = await this.run(["show-ref", "--verify", "-q", `refs/heads/${local}`]).then(() => true, () => false);
    await this.run(exists ? ["switch", local] : ["switch", "--track", "-c", local, branch]);
  }
  async createBranch(name: string): Promise<void> { await this.run(["switch", "-c", await this.branchName(name)]); }
  async deleteBranch(name: string, force: boolean): Promise<void> {
    try { await this.run(["branch", force ? "-D" : "-d", await this.branchName(name)]); }
    catch (error) {
      if (/not fully merged/.test((error as Error).message)) throw new UserError(`"${name}" has commits that are not merged`, "UNMERGED");
      throw error;
    }
  }

  async log(): Promise<GitCommit[]> {
    try {
      const { stdout } = await this.run(["log", "-n", "50", "--format=%H%x00%h%x00%an%x00%cr%x00%s"]);
      return stdout.split("\n").filter(Boolean).map((line) => {
        const [hash = "", short = "", author = "", date = "", subject = ""] = line.split("\0");
        return { hash, short, author, date, subject };
      });
    } catch (error) {
      if (/does not have any commits/.test((error as Error).message)) return [];
      throw error;
    }
  }

  async sync(action: "push" | "pull" | "fetch"): Promise<string> {
    let args: string[] = { push: ["push"], pull: ["pull", "--ff-only"], fetch: ["fetch", "--prune"] }[action];
    if (action === "push") {
      const status = await this.status();
      if (status.detached || !status.branch) throw new UserError("Switch to a branch before pushing");
      if (!status.upstream) {
        const remotes = (await this.run(["remote"])).stdout.split("\n").filter(Boolean);
        if (!remotes.length) throw new UserError("This repository has no remote. Add one in the terminal: git remote add origin <url>");
        args = ["push", "-u", remotes.includes("origin") ? "origin" : remotes[0]!, status.branch];
      }
    }
    const { stdout, stderr } = await this.run(args, 180000);
    return (stdout + stderr).trim();
  }

  /** Diff text used by the AI. Staged changes win; otherwise everything that changed. */
  async patch(): Promise<string> {
    const staged = (await this.run(["diff", "--cached", "--no-ext-diff", "--no-textconv"])).stdout;
    if (staged.trim()) return staged;
    const work = (await this.run(["diff", "--no-ext-diff", "--no-textconv"])).stdout;
    const fresh = (await this.status()).files.filter((f) => f.work === "?").map((f) => `new file: ${f.path}`).join("\n");
    return [work, fresh].filter(Boolean).join("\n");
  }
}

const literal = (p: string) => `:(literal)${p || "."}`;

export function parseStatus(raw: string, prefix = ""): GitStatus {
  const status: GitStatus = { ...NO_REPO, isRepo: true, files: [] };
  const strip = (p: string) => p.startsWith(prefix) ? p.slice(prefix.length) : p;
  const parts = raw.split("\0");
  for (let i = 0; i < parts.length; i++) {
    const line = parts[i]!;
    if (line.startsWith("# branch.head ")) {
      const head = line.slice(14);
      status.detached = head === "(detached)";
      status.branch = status.detached ? null : head;
    } else if (line.startsWith("# branch.upstream ")) status.upstream = line.slice(18);
    else if (line.startsWith("# branch.ab ")) {
      const m = /\+(\d+) -(\d+)/.exec(line);
      if (m) { status.ahead = Number(m[1]); status.behind = Number(m[2]); }
    } else if (line[0] === "1" || line[0] === "2" || line[0] === "u") {
      const skip = { "1": 8, "2": 9, u: 10 }[line[0]]!;
      const fields = line.split(" ");
      const file: GitFile = { path: strip(fields.slice(skip).join(" ")), index: line[2]!, work: line[3]!, conflicted: line[0] === "u" };
      if (line[0] === "2") file.origPath = strip(parts[++i] ?? "");
      status.files.push(file);
    } else if (line.startsWith("? ")) status.files.push({ path: strip(line.slice(2)), index: ".", work: "?", conflicted: false });
  }
  status.files.sort((a, b) => a.path.localeCompare(b.path));
  return status;
}
