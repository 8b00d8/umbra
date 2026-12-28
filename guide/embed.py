"""Word vectors: what all-MiniLM-L6-v2 (Apache 2.0) says about each word piece, reduced to 128 numbers."""
import json, sys, urllib.request, numpy as np
from gguf import GGUFReader
blob, out = sys.argv[1:3]
r = GGUFReader(blob); f = r.fields["tokenizer.ggml.tokens"]; tokens = [bytes(f.parts[i]).decode() for i in f.data]
def clean(t): return t[1:] if t.startswith("\u2581") else "##" + t
vocab = [clean(t) if not t.startswith("[") or t == "[" else None for t in tokens]
keep = [v for v in vocab if v and all(ord(c) < 0x250 for c in v)]
seen = set(); keep = [v for v in keep if not (v in seen or seen.add(v))]
print(len(tokens), len(keep), keep[2000:2010], [k for k in keep if k.startswith("##")][:5])
vecs = []
for i in range(0, len(keep), 512):
    b = json.dumps({"model": "all-minilm:22m", "input": [k.replace("##", "") for k in keep[i:i+512]]}).encode()
    vecs += json.load(urllib.request.urlopen(urllib.request.Request("http://127.0.0.1:11434/api/embed", b, {"content-type": "application/json"})))["embeddings"]
X = np.array(vecs, np.float32); X -= X.mean(0)
u, s, vt = np.linalg.svd(X, full_matrices=False); Y = X @ vt[:128].T; Y /= np.linalg.norm(Y, axis=1, keepdims=True) + 1e-6
print("kept variance", (s[:128]**2).sum() / (s**2).sum())
np.savez(out, tokens=np.array(keep), vectors=Y.astype(np.float32))
