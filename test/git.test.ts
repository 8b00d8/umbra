import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Git, parseStatus } from "../src/main/git";
import { Workspace } from "../src/main/workspace";
import { tempDir } from "./helpers";

for (const [k, v] of Object.entries({ GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.com", GIT_CONFIG_GLOBAL: "/dev/null" })) process.env[k] = v;

test("full workflow", async () => {
  const ws = new Workspace(tempDir({ "a.txt": "one\n", "sp ace.txt": "x\n" })), git = new Git(ws);
  const put = (f: string, t: string) => writeFileSync(path.join(ws.root, f), t);
  assert.equal((await git.status()).isRepo, false);
  await git.init();
  assert.deepEqual((await git.status()).files.map((f) => [f.path, f.work]), [["a.txt", "?"], ["sp ace.txt", "?"]]);
  await git.stage(["a.txt"]);
  await git.unstage(["a.txt"]); // before the first commit
  assert.match(await git.commit("first", true), /^[0-9a-f]{7,}$/);
  assert.equal((await git.status()).files.length, 0);
  put("a.txt", "two\n");
  assert.deepEqual(await git.diff("a.txt", false), { original: "one\n", modified: "two\n", binary: false });
  await git.stage(["a.txt"]); put("a.txt", "three\n");
  assert.equal((await git.diff("a.txt", true)).modified, "two\n");
  assert.equal((await git.diff("a.txt", false)).original, "two\n");
  assert.deepEqual((await git.status()).files, [{ path: "a.txt", index: "M", work: "M", conflicted: false }]);
  await git.commit("second", false);
  await git.discard("a.txt");
  assert.equal((await ws.read("a.txt")).content, "two\n");
  rmSync(path.join(ws.root, "sp ace.txt"));
  assert.deepEqual(await git.diff("sp ace.txt", false), { original: "x\n", modified: "", binary: false });
  await assert.rejects(git.commit("  ", true), /message/);

  const main = (await git.status()).branch!;
  await git.createBranch("feature/x");
  put("b.txt", "b"); await git.commit("third", true);
  await git.switch(main, false);
  assert.equal((await git.branches()).find((b) => b.current)!.name, main);
  await assert.rejects(git.deleteBranch("feature/x", false), (e: any) => e.code === "UNMERGED");
  await git.deleteBranch("feature/x", true);
  for (const bad of ["-D", "a b", "a..b"]) await assert.rejects(git.createBranch(bad), /not a valid/);
  assert.deepEqual((await git.log()).map((c) => c.subject), ["second", "first"]);
  await assert.rejects(git.sync("push"), /no remote/);
});
test("push sets the upstream and status reports ahead", async () => {
  const remote = tempDir(); execFileSync("git", ["init", "-q", "--bare", remote]);
  const ws = new Workspace(tempDir({ a: "1" })), git = new Git(ws);
  await git.init(); await git.commit("c", true);
  execFileSync("git", ["remote", "add", "origin", remote], { cwd: ws.root });
  await git.sync("push");
  writeFileSync(path.join(ws.root, "a"), "2"); await git.commit("d", true);
  const s = await git.status();
  assert.deepEqual([s.ahead, s.upstream], [1, `origin/${s.branch}`]);
});
test("a folder inside a repository only sees its own files", async () => {
  const root = tempDir({ "top.txt": "1", "pkg/in.txt": "1" }); execFileSync("git", ["init", "-q"], { cwd: root });
  mkdirSync(path.join(root, "pkg"), { recursive: true });
  const git = new Git(new Workspace(path.join(root, "pkg")));
  assert.deepEqual((await git.status()).files.map((f) => f.path), ["in.txt"]);
});
test("parses renames, conflicts and detached heads", () => {
  const s = parseStatus("# branch.head (detached)\x002 R. N... 100644 100644 100644 a b R100 new name.ts\0old.ts\0u UU N... 1 2 3 4 a b c both.ts\0");
  assert.ok(s.detached && s.branch === null);
  assert.deepEqual(s.files.map((f) => [f.path, f.origPath, f.conflicted]), [["both.ts", undefined, true], ["new name.ts", "old.ts", false]]);
});
