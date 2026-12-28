// Fetches the engine that runs Umbra's own local models: Ollama's open source server and the llama.cpp server it uses,
// as built by conda-forge. Each file is pinned by its SHA-256. The parts for Apple's MLX format are left out for size.
// Usage: node scripts/get-engine.mjs mac|linux
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdDecompressSync } from "node:zlib";

const FILES = {
  mac: [["osx-arm64/ollama-0.40.26-cpu_hb9ffbb8_0.conda", "1179d93d9102a3a56f11a03ba39372c2f58d26c0ef10b95277884bddda0553a2"], ["osx-arm64/libcxx-22.1.8-h55c6f16_1.conda", "03966d2a3b8e314421fc775af491b8c844ae0288532191cd89d0603f7a22381b"]],
  linux: [["linux-64/ollama-0.40.26-cpu_h3b4c4e6_0.conda", "15820c814c22278011fd0a5e1ae6445379c6f6dd3cc6495469f7c62180109d6c"]],
};
const os = process.argv[2], root = join(import.meta.dirname, "..");
if (!FILES[os]) throw new Error("Say mac or linux");
const out = join(root, "build", `engine-${os}`), stamp = JSON.stringify(FILES[os]);
if (existsSync(join(out, "stamp")) && readFileSync(join(out, "stamp"), "utf8") === stamp) process.exit(0);
rmSync(out, { recursive: true, force: true }); mkdirSync(join(out, "bin"), { recursive: true }); mkdirSync(join(out, "lib"), { recursive: true });
for (const [name, sha] of FILES[os]) {
  const res = await fetch(`https://conda.anaconda.org/conda-forge/${name}`);
  if (!res.ok) throw new Error(`${name}: error ${res.status}`);
  const data = Buffer.from(await res.arrayBuffer());
  if (createHash("sha256").update(data).digest("hex") !== sha) throw new Error(`${name} is not the expected file`);
  const work = mkdtempSync(join(tmpdir(), "engine-")), x = join(work, "x"); mkdirSync(x);
  writeFileSync(join(work, "p.zip"), data); execFileSync("unzip", ["-q", "p.zip"], { cwd: work });
  for (const f of readdirSync(work).filter((f) => f.endsWith(".tar.zst"))) { writeFileSync(join(work, "t.tar"), zstdDecompressSync(readFileSync(join(work, f)))); execFileSync("tar", ["-xf", join(work, "t.tar"), "-C", x]); }
  if (name.includes("/libcxx")) cpSync(join(x, "lib/libc++.1.0.dylib"), join(out, "lib/libc++.1.dylib"));
  else {
    cpSync(join(x, "bin/ollama"), join(out, "bin/ollama"));
    cpSync(join(x, "lib/ollama"), join(out, "lib/ollama"), { recursive: true, verbatimSymlinks: true, filter: (f) => !/mlx_metal|llama-quantize$/.test(f) });
  }
  cpSync(join(x, "info/licenses"), join(out, "licenses", name.includes("/libcxx") ? "libcxx" : "ollama"), { recursive: true });
  rmSync(work, { recursive: true, force: true });
}
chmodSync(join(out, "bin/ollama"), 0o755); writeFileSync(join(out, "stamp"), stamp);
