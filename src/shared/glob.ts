/** Small glob matcher: `*`, `**`, `?`, `{a,b}`. A pattern without "/" matches the file name anywhere. */
export function globToRegExp(glob: string): RegExp {
  let source = "";
  let depth = 0;
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*") {
      if (glob[i + 1] === "*") {
        i++;
        if (glob[i + 1] === "/") { i++; source += "(?:.*/)?"; } else source += ".*";
      } else source += "[^/]*";
    } else if (c === "?") source += "[^/]";
    else if (c === "{") { depth++; source += "(?:"; }
    else if (c === "}" && depth) { depth--; source += ")"; }
    else if (c === "," && depth) source += "|";
    else source += c.replace(/[.+^$()|[\]\\{}]/, "\\$&");
  }
  source += ")".repeat(depth);
  return new RegExp(`^${glob.includes("/") ? "" : "(?:.*/)?"}${source}$`, "i");
}

export function matchesAny(path: string, patterns: string[]): boolean {
  return patterns.some((p) => p.trim() && globToRegExp(p.trim()).test(path));
}
