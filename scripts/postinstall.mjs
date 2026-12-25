// node-pty ships N-API prebuilds for macOS and Windows. npm drops the executable
// bit on spawn-helper, which makes every terminal fail with "posix_spawnp failed".
import { chmodSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";

const pty = join(import.meta.dirname, "..", "node_modules", "node-pty");
for (const arch of ["arm64", "x64"]) {
  const helper = join(pty, "prebuilds", `darwin-${arch}`, "spawn-helper");
  if (existsSync(helper)) chmodSync(helper, 0o755);
}
if (process.platform === "linux" && !existsSync(join(pty, "build", "Release", "pty.node"))) {
  execFileSync("npm", ["run", "install"], { cwd: pty, stdio: "inherit" });
}
