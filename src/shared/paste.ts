/** Long text that was pasted. The box shows one short line for it, and the AI gets all of it. */
const pasted = new Map<number, string>();
const LINE = /\[Pasted text #(\d+)(?: \+\d+ lines?| \d+ characters)\]/g;
/** The short line for a long text, or null when it is short enough to show. */
export function fold(text: string): string | null {
  const clean = text.replace(/\r\n?/g, "\n"), lines = clean.split("\n").length;
  if (clean.length <= 800 && lines <= 4) return null;
  const n = pasted.size + 1; pasted.set(n, clean);
  return `[Pasted text #${n} ${lines > 1 ? `+${lines} lines` : `${clean.length} characters`}]`;
}
export const unfold = (text: string): string => text.replace(LINE, (line, n) => pasted.get(Number(n)) ?? line);
/** Whether everything that a line stands for is still known. */
export const known = (text: string): boolean => [...text.matchAll(LINE)].every((m) => pasted.has(Number(m[1])));
