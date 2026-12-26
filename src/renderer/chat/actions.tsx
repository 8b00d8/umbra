import { Copy, Volume2, VolumeX } from "lucide-preact";
import { IconButton, toast } from "../ui/overlays";
import { readAloud, speaking, stopReading } from "./speech";

export const copy = (text: string) => void navigator.clipboard.writeText(text).then(() => toast("Copied", "ok"), () => toast("Could not copy", "error"));

/** What can be done with an answer. */
export function ReplyActions({ text, name = "answer" }: { text: string; name?: string }) {
  const on = speaking.value === text;
  return <div class="actions"><IconButton small label={`Copy ${name}`} onClick={() => copy(text)}><Copy size={13} /></IconButton>
    <IconButton small active={on} label={on ? "Stop reading" : `Read ${name} aloud`} onClick={() => on ? stopReading() : readAloud(text)}>{on ? <VolumeX size={13} /> : <Volume2 size={13} />}</IconButton></div>;
}
