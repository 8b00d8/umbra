export type Row = { kind: "same" | "add" | "del" | "gap"; text: string; /** Its number in the new file, or in the old one when it was removed. */ line?: number };
/** Changed lines with a little of what is around them. */
export function diff(before: string, after: string): Row[] {
  if ((before.endsWith("\n") || !before) && (after.endsWith("\n") || !after)) { before = before.slice(0, -1); after = after.slice(0, -1); } // the end of the last line is not a line
  const a = before ? before.split("\n") : [], b = after ? after.split("\n") : [];
  let head = 0, tail = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const x = a.slice(head, a.length - tail), y = b.slice(head, b.length - tail), mid: Row[] = [];
  if (x.length * y.length > 1_000_000) mid.push(...x.map((text): Row => ({ kind: "del", text })), ...y.map((text): Row => ({ kind: "add", text })));
  else {
    const n = x.length, m = y.length, t = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) t[i]![j] = x[i] === y[j] ? t[i + 1]![j + 1]! + 1 : Math.max(t[i + 1]![j]!, t[i]![j + 1]!);
    let i = 0, j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && x[i] === y[j]) { mid.push({ kind: "same", text: x[i]! }); i++; j++; }
      else if (i < n && (j >= m || t[i + 1]![j]! >= t[i]![j + 1]!)) mid.push({ kind: "del", text: x[i++]! });
      else mid.push({ kind: "add", text: y[j++]! });
    }
  }
  const all: Row[] = [...a.slice(0, head).map((text): Row => ({ kind: "same", text })), ...mid, ...(tail ? a.slice(-tail) : []).map((text): Row => ({ kind: "same", text }))];
  let old = 1, now = 1;
  for (const r of all) { r.line = r.kind === "del" ? old : now; if (r.kind !== "add") old++; if (r.kind !== "del") now++; }
  const near = new Set<number>(); all.forEach((r, i) => { if (r.kind !== "same") for (let k = i - 3; k <= i + 3; k++) near.add(k); });
  const out: Row[] = [];
  all.forEach((r, i) => { if (near.has(i)) out.push(r); else if (out.at(-1)?.kind !== "gap") out.push({ kind: "gap", text: "" }); });
  return out.length === 1 && out[0]!.kind === "gap" ? [] : out;
}
