/** What a source file offers, by kind of file: the first group is the name. */
const NAMES: [RegExp, RegExp][] = [
  [/\.(m?[jt]sx?|cjs|vue|svelte)$/, /^(?:export\s+(?:default\s+)?)?(?:async\s+)?(?:function\*?|class|interface|type|enum)\s+([\w$]+)|^export\s+(?:const|let|var)\s+([\w$]+)|^(?:const|let|var)\s+([\w$]+)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[\w$]+)\s*=>/gm],
  [/\.py$/, /^(?:async\s+)?(?:def|class)\s+(\w+)/gm],
  [/\.(swift|kt|java|cs|go|rs|php|rb)$/, /^\s*(?:(?:public|private|internal|open|final|static|pub|async|override)\s+)*(?:func|fun|fn|def|class|struct|enum|protocol|interface|trait|type)\s+(?:\([^)]*\)\s*)?(\w+)/gm],
  [/\.html?$/, /<title>([^<]{1,80})<\/title>|\sid="([\w-]+)"/g],
];

/** Files with code or markup. */
export const SOURCE = /\.(m?[jt]sx?|cjs|vue|svelte|html?|css|scss|py|swift|kt|java|cs|go|rs|php|rb)$/i;

/** The files a script or page loads, as names without folder and ending. */
export const importsOf = (text: string): string[] => [...text.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\(\s*|\ssrc=|\shref=)["']([^"']+)["']/g)].map((m) => m[1]!.split("/").at(-1)!.replace(/\.\w+$/, ""));

/** Whether a script both imports a name and does something with it. A style or a text with the same word is no use of it. */
const uses = (text: string, name: string, whole: RegExp): boolean => {
  const imports = [...text.matchAll(/\b(?:import|export)\s+([^;'"]*?)\s*from\b|\b(?:const|let|var)\s+(\{[^}]*\})\s*=\s*(?:await\s+import|require)\b/g)].map((m) => m[0]);
  if (!imports.some((i) => new RegExp(whole.source).test(i))) return /\*\s*as\s|require\(|import\(/.test(text) && text.includes(`.${name}`);
  const rest = imports.reduce((t, i) => t.replace(i, ""), text).replace(/(class|className|id)=("[^"]*"|'[^']*')|classList\.\w+\([^)]*\)|\bon[a-z]+=("[^"]*"|'[^']*')/g, ""); // onclick="…" in a page cannot reach what a module imports
  return new RegExp(whole.source).test(rest) || imports.some((i) => i.startsWith("export"));
};

/** Functions that changed scripts offer to others and nobody uses: a sign that a feature is not connected. */
export function unused(texts: Map<string, string>, changed: string[]): { file: string; name: string }[] {
  return changed.filter((f) => /\.(m?[jt]sx?)$/.test(f)).flatMap((file) => {
    const text = texts.get(file)!, name = (n: string) => new RegExp(`(?<![\\w$.])${n.replace(/\$/g, "\\$")}(?![\\w$])`, "g");
    return [...text.matchAll(/^export\s+(?:async\s+)?function\s+([\w$]+)/gm)].map((m) => m[1]!)
      .filter((n) => (text.match(name(n)) ?? []).length < 2 && ![...texts].some(([f, t]) => f !== file && importsOf(t).includes(file.split("/").at(-1)!.replace(/\.\w+$/, "")) && uses(t, n, name(n))))
      .map((n) => ({ file, name: n }));
  });
}

/** The files of a small project with the names in them, so that a model knows where to look before it reads anything. */
export async function mapOf(files: string[], read: (path: string) => Promise<string | null>, budget = 3000): Promise<string> {
  const out: string[] = [];
  for (const file of files) {
    const names = budget > 0 ? NAMES.find(([kind]) => kind.test(file))?.[1] : undefined;
    const text = names ? await read(file) : null;
    const found = text && text.length < 200000 ? [...new Set([...text.matchAll(names!)].map((m) => m.slice(1).find(Boolean)!))].slice(0, 15).join(", ") : "";
    budget -= found.length;
    out.push(found ? `${file}: ${found}` : file);
  }
  return out.join("\n");
}
