import { build, transformSync } from "esbuild";
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

const production = process.argv.includes("--production");
const root = join(import.meta.dirname, "..");
// The style sheets hold the dark theme. Every colour in them gets a name, and the other themes give these names other values.
const { shift, LIGHT_AI } = await import(`data:text/javascript,${encodeURIComponent(transformSync(readFileSync(join(root, "src/shared/colors.ts"), "utf8"), { loader: "ts", format: "esm" }).code)}`);
const themes = { name: "themes", setup(b) {
  b.onLoad({ filter: /[\\/]src[\\/].*\.css$/ }, ({ path }) => {
    const colors = new Set(), css = readFileSync(path, "utf8").replace(/#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{3,4})\b(?=[^{}]*\})/gi, (c) => { colors.add(c.toLowerCase()); return `var(--c${c.slice(1).toLowerCase()}, ${c})`; }).replace(/var\(--ai\b/g, "var(--tint");
    const theme = (name, light, blind) => `:root[data-theme="${name}"]{${[...colors].map((c) => `--c${c.slice(1)}:${shift(c, light, blind)}`).join(";")}}`;
    return { loader: "css", contents: `${css}\n[style*="--ai:"]{--tint:color-mix(in oklab, var(--ai) var(--ai-part, 100%), black)}\n:root[data-theme^="light"]{--ai-part:${LIGHT_AI}%}\n${theme("light", true, false)}\n${theme("dark-colorblind", false, true)}\n${theme("light-colorblind", true, true)}` };
  });
} };
const common = { bundle: true, minify: production, sourcemap: production ? false : "linked", logLevel: "warning", absWorkingDir: root, plugins: [themes] };
const node = { ...common, plugins: [], platform: "node", target: "node22", format: "cjs", external: ["electron", "node-pty"] };

if (process.argv.includes("--tests")) {
  rmSync(join(root, "dist-test"), { recursive: true, force: true });
  const tests = readdirSync(join(root, "test")).filter((f) => f.endsWith(".test.ts")).map((f) => `test/${f}`);
  await build({ ...node, entryPoints: tests, outdir: "dist-test", outExtension: { ".js": ".cjs" } });
} else {
  rmSync(join(root, "dist"), { recursive: true, force: true });
  mkdirSync(join(root, "dist/ui"), { recursive: true });
  const monaco = "node_modules/monaco-editor/esm/vs";
  await Promise.all([
    build({ ...node, entryPoints: { main: "src/main/main.ts", preload: "src/preload/preload.ts" }, outdir: "dist" }),
    build({
      ...common, entryPoints: { app: "src/renderer/main.tsx" }, outdir: "dist/ui", format: "esm", splitting: true, target: "chrome140",
      jsx: "automatic", jsxImportSource: "preact", loader: { ".ttf": "file", ".woff2": "file" }, assetNames: "assets/[name]-[hash]", chunkNames: "chunks/[name]-[hash]",
      alias: { react: "preact/compat", "react-dom": "preact/compat" },
    }),
    build({
      ...common, sourcemap: false, entryPoints: { app: "src/phone/main.tsx" }, outdir: "dist/phone", format: "esm", target: "safari16.4",
      jsx: "automatic", jsxImportSource: "preact", loader: { ".woff2": "file" }, assetNames: "assets/[name]-[hash]",
    }),
    build({
      ...common, sourcemap: false, minify: true, outdir: "dist/ui/workers", format: "iife", target: "chrome140",
      entryPoints: {
        editor: `${monaco}/editor/editor.worker.js`, json: `${monaco}/language/json/json.worker.js`, css: `${monaco}/language/css/css.worker.js`,
        html: `${monaco}/language/html/html.worker.js`, ts: `${monaco}/language/typescript/ts.worker.js`,
      },
    }),
  ]);
  for (const f of ["index.html", "icon.png", "sw.js"]) copyFileSync(join(root, "src/phone", f), join(root, "dist/phone", f));
  copyFileSync(join(root, "src/main/ai/guide.bin"), join(root, "dist/guide.bin"));
  copyFileSync(join(root, "src/renderer/index.html"), join(root, "dist/ui/index.html"));
}
