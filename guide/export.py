"""Packs a trained model into src/main/ai/guide.bin: a JSON header and small whole numbers."""
import json, struct, sys, numpy as np, data
work, name = sys.argv[1:3]; z = np.load(f"{work}/{name}.npz"); toks = [str(t) for t in np.load(work + "/emb.npz")["tokens"]]
head, blob = {"intents": data.INTENTS, "tokens": " ".join(toks), "parts": {}}, b""
for k in sorted(z.files, key=lambda k: k != "emb"):  # the wide numbers must start at an even place
    v = z[k]; wide = k != "emb"; top = 32000 if wide else 127
    scale = float(np.abs(v).max() / top) or 1.0
    if wide and len(blob) % 2: blob += b"\0"
    head["parts"][k] = {"at": len(blob), "shape": list(v.shape), "scale": scale, "wide": wide}
    blob += np.round(v / scale).astype("<i2" if wide else "i1").tobytes()
h = json.dumps(head, separators=(",", ":")).encode(); h += b" " * (-(len(h) + 4) % 4)
open("../src/main/ai/guide.bin", "wb").write(struct.pack("<I", len(h)) + h + blob); print(len(h) + 4 + len(blob))
