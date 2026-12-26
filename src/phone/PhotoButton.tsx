import { useRef, useState } from "preact/hooks";
import { ImagePlus, LoaderCircle } from "lucide-preact";
import { photo } from "./device";
import { attempt } from "./store";

/** Takes or chooses a picture and puts it into the project on the Mac. */
export function PhotoButton({ onPhoto }: { onPhoto(path: string): void }) {
  const input = useRef<HTMLInputElement>(null), [busy, setBusy] = useState(false);
  return <>
    <button type="button" class="photo" aria-label="Add a photo" disabled={busy} onClick={() => input.current!.click()}>{busy ? <LoaderCircle class="spin" size={18} /> : <ImagePlus size={19} />}</button>
    <input ref={input} type="file" accept="image/*" hidden aria-label="Photo" onChange={(e) => {
      const file = e.currentTarget.files?.[0]; e.currentTarget.value = "";
      if (file) { setBusy(true); void attempt(async () => onPhoto(await photo(file))).then(() => setBusy(false)); }
    }} />
  </>;
}
