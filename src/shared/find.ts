/** Finds words in what is shown, and marks them without changing the page. */
const BLOCK = "p, pre, div, li, button, small, h1, h2, h3, h4, td, th";
export function findIn(root: Element, query: string): Range[] {
  const q = query.toLowerCase(), out: Range[] = [];
  if (!q.trim()) return out;
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), nodes: { node: Text; from: number }[] = [];
  let all = "", block: Element | null = null;
  for (let n = walk.nextNode() as Text | null; n; n = walk.nextNode() as Text | null) {
    const b = n.parentElement!.closest(BLOCK); if (b !== block) { all += "\n"; block = b; } // words of two paragraphs do not belong together
    nodes.push({ node: n, from: all.length }); all += n.data;
  }
  const low = all.toLowerCase(), place = (at: number): [Text, number] => { let lo = 0, hi = nodes.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (nodes[mid]!.from <= at) lo = mid; else hi = mid - 1; } const { node, from } = nodes[lo]!; return [node, Math.min(node.length, at - from)]; };
  for (let at = low.indexOf(q); at >= 0 && out.length < 5000; at = low.indexOf(q, at + q.length)) {
    const [a, x] = place(at), [b, y] = place(at + q.length - 1), r = document.createRange();
    r.setStart(a, x); r.setEnd(b, Math.min(b.length, y + 1)); out.push(r);
  }
  return out;
}
/** Colours all matches, the one at `at` more, and scrolls to it. Without matches the marks go away. */
export function markIn(root: Element, found: Range[], at: number): void {
  const marks = (globalThis as any).CSS?.highlights as Map<string, unknown> | undefined, H = (globalThis as any).Highlight, now = found[at];
  if (marks && H) { if (found.length) { marks.set("found", new H(...found)); marks.set("found-now", new H(...(now ? [now] : []))); } else { marks.delete("found"); marks.delete("found-now"); } }
  if (now) { const r = now.getBoundingClientRect(), box = root.getBoundingClientRect(); root.scrollTop += r.top - box.top - root.clientHeight * 0.4; }
}
