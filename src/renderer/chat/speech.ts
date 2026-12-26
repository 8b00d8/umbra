import { signal } from "@preact/signals";
import { toast } from "../ui/overlays";

/** The text being read aloud, or null. */
export const speaking = signal<string | null>(null);

/** Markdown as it should sound: no symbols, and code blocks are only mentioned. */
export function spoken(markdown: string): string {
  return markdown.replace(/```[^]*?(```|$)/g, "\n(Code is shown on screen.)\n").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/https?:\/\/\S+/g, "a link")
    .replace(/^\s*\|?[\s:|-]+\|[\s:|-]*$/gm, "").replace(/\|/g, ", ").replace(/^\s*(#{1,6}|>|[-*+])\s+/gm, "").replace(/[*`~]|\b_|_\b/g, "").replace(/([^\s.!?:,;)])[ \t]*\n+/g, "$1.\n").replace(/\n{2,}/g, "\n").trim();
}
/** Short pieces, because voices stop in the middle of very long ones. */
export function pieces(text: string, max = 220): string[] {
  const out: string[] = [];
  for (const s of text.match(/[^.!?\n]+[.!?]*[\s]*/g) ?? []) {
    for (let rest = s.trim(); rest;) {
      const cut = rest.length <= max ? rest.length : rest.lastIndexOf(" ", max) > 0 ? rest.lastIndexOf(" ", max) : max;
      out.push(rest.slice(0, cut).trim()); rest = rest.slice(cut).trim();
    }
  }
  return out;
}

export function stopReading(): void { speaking.value = null; speechSynthesis.cancel(); }
/** Uses the voices of this computer, so nothing is sent anywhere. */
export function readAloud(markdown: string): void {
  stopReading();
  const list = pieces(spoken(markdown));
  if (!list.length) { toast("There is nothing to read"); return; }
  // The user's language when the text is in Latin letters; otherwise a voice that knows the script.
  const script = ([["ar", /[\u0600-\u06ff]/], ["he", /[\u0590-\u05ff]/], ["ja", /[\u3040-\u30ff]/], ["zh", /[\u4e00-\u9fff]/], ["ko", /[\uac00-\ud7af]/], ["ru", /[\u0400-\u04ff]/], ["hi", /[\u0900-\u097f]/]] as const).find(([, test]) => test.test(markdown))?.[0];
  const voice = script && speechSynthesis.getVoices().find((v) => v.lang.toLowerCase().startsWith(script));
  if (script && !voice && speechSynthesis.getVoices().length) { toast("This computer has no voice for this language. You can add one in System Settings.", "error"); return; }
  speaking.value = markdown;
  list.forEach((text, i) => {
    const u = new SpeechSynthesisUtterance(text);
    if (voice) { u.voice = voice; u.lang = voice.lang; }
    if (i === list.length - 1) u.onend = () => { if (speaking.value === markdown) speaking.value = null; };
    u.onerror = (e) => { if (speaking.value !== markdown || e.error === "canceled" || e.error === "interrupted") return; stopReading(); toast("This computer could not read the text aloud", "error"); };
    speechSynthesis.speak(u);
  });
}
