"""Trains Umbra's own model. Usage: train.py work-folder [linear|small] [seed]"""
import re, sys, time, json, unicodedata, numpy as np, jax, jax.numpy as jnp, optax
import data
work, kind = sys.argv[1], (sys.argv[2:] + ["small"])[0]; seed = int((sys.argv[3:] + ["0"])[0])
z = np.load(work + "/emb.npz"); toks = [str(t) for t in z["tokens"]]; index = {t: i + 2 for i, t in enumerate(toks)}  # 0 nothing, 1 unknown
E0 = np.concatenate([np.zeros((2, 128), np.float32), z["vectors"]]); LEN = 48; C = len(data.INTENTS)

def tidy(t):
    t = "".join(c for c in unicodedata.normalize("NFD", t.lower()) if not unicodedata.combining(c))
    t = re.sub(r"['\u2019`]", "", t); return re.sub(r"[.!?,;:]+(?=\s|$)", " ", t)
def pieces(t):
    out = []
    for w in re.findall(r"[a-z0-9]+|[./:%+*=@#-]", tidy(t)):
        i = 0; got = []
        while i < len(w):
            for j in range(len(w), i, -1):
                k = index.get(("##" if i else "") + w[i:j])
                if k: got.append(k); i = j; break
            else: got = [1]; break
        out += got
    return out if len(out) <= LEN else out[:36] + out[-12:]
def pack(texts):
    X = np.zeros((len(texts), LEN), np.int32)
    for i, t in enumerate(texts): p = pieces(t); X[i, :len(p)] = p
    return X
clinc, clinc_test = data.load_clinc(work + "/dl/clinc.json")
read = lambda f: [tuple(x.strip() for x in l.split("|", 1)) for l in open(f) if "|" in l and l[0] != "#"]
held, held2 = read("held-out-3.txt"), read("held-out-2.txt") + read("held-out.txt")
Y = {k: i for i, k in enumerate(data.INTENTS)}
def ready(rows): return pack([t for t, _ in rows]), np.array([Y[k] for _, k in rows])
train = ready(data.make(3300, 10 + seed, clinc)); same = ready(data.make(60, 999, clinc))
H = pack([t for _, t in held]), np.array([Y[k] for k, _ in held]); T = ready(clinc_test); H2 = pack([t for t in [t for _, t in held2]]), np.array([Y[k] for k, _ in held2])

D, HEADS, FF, LAYERS = 128, 4, 256, 2 if kind == "small" else 0
rng = np.random.default_rng(seed); n = lambda *s, k=.02: jnp.array(rng.normal(0, k, s), jnp.float32)
params = {"emb": jnp.array(E0), "pos": n(LEN, D), "pool": n(D), "head": n(D, C), "bias": jnp.zeros(C), "layers": [{"q": n(D, D, k=.09), "v": n(D, D, k=.09), "k": n(D, D, k=.09), "o": n(D, D, k=.03), "a": n(D, FF, k=.09), "b": n(FF, D, k=.03), "ab": jnp.zeros(FF), "n1": jnp.ones(D), "n2": jnp.ones(D)} for _ in range(LAYERS)]}
rms = lambda x, g: x / jnp.sqrt(jnp.mean(x * x, -1, keepdims=True) + 1e-6) * g
def forward(p, X, key=None):
    m = (X > 0).astype(jnp.float32); x = p["emb"][X] * 4
    if key is not None:  # some words go missing, so that it does not hang on single ones
        k1, k2 = jax.random.split(key); m = m * jnp.maximum(jax.random.bernoulli(k1, .92, m.shape), jnp.arange(LEN) == 0); x = x * jax.random.bernoulli(k2, .9, x.shape) / .9
    if p["layers"]: x = x + p["pos"]
    for l in p["layers"]:
        h = rms(x, l["n1"]); s = lambda w: (h @ w).reshape(*h.shape[:2], HEADS, D // HEADS).transpose(0, 2, 1, 3)
        a = s(l["q"]) @ s(l["k"]).transpose(0, 1, 3, 2) / np.sqrt(D // HEADS); a = jax.nn.softmax(jnp.where(m[:, None, None] > 0, a, -1e9), -1)
        x = x + (a @ s(l["v"])).transpose(0, 2, 1, 3).reshape(x.shape) @ l["o"]
        x = x + jax.nn.relu(rms(x, l["n2"]) @ l["a"] + l["ab"]) @ l["b"]
    w = jax.nn.softmax(jnp.where(m > 0, x @ p["pool"], -1e9), -1)
    v = jnp.einsum("bl,bld->bd", w, x); return rms(v, 1.0) @ p["head"] + p["bias"], v
def loss(p, X, y, key):
    out, _ = forward(p, X, key)
    return optax.softmax_cross_entropy(out, optax.smooth_labels(jax.nn.one_hot(y, C), .05)).mean() + 2e-3 * jnp.mean(jnp.sum((p["emb"] - E0) ** 2, -1)) * 10
B, EP = 512, 4; steps = EP * len(train[1]) // B
opt = optax.adamw(optax.warmup_cosine_decay_schedule(0, 2e-3, 100, steps), weight_decay=.02); st = opt.init(params)
@jax.jit
def step(p, st, X, y, key):
    l, g = jax.value_and_grad(loss)(p, X, y, key); u, st = opt.update(g, st, p); return optax.apply_updates(p, u), st, l
test = jax.jit(lambda p, X: forward(p, X)[0]); key = jax.random.PRNGKey(seed); t0 = time.time(); i = 0
for ep in range(EP):
    o = rng.permutation(len(train[1]))
    for b in range(0, len(o) - B + 1, B): key, k = jax.random.split(key); params, st, l = step(params, st, train[0][o[b:b+B]], train[1][o[b:b+B]], k)
def acc(d): L = np.array(jax.nn.softmax(test(params, d[0]))); return L, L.argmax(1)
print(kind, seed, f"{time.time()-t0:.0f}s loss {float(l):.3f}")
for name, d in (("patterns", same), ("clinc", T), ("HELD OUT 3", H), ("HELD OUT 1+2", H2)):
    L, a = acc(d); ok = a == d[1]; sure = L.max(1) >= .7
    print(f"  {name}: {ok.mean():.3f}  sure {sure.mean():.2f} right when sure {ok[sure].mean():.3f}")
L1, a1 = acc(H)
for (k, t), g, s, ok in [*zip(held, a1, L1.max(1), a1 == H[1]), *(zip(held2, a, L.max(1), ok) if "show" in sys.argv else [])]:
    if not ok: print(f"   {k:9}-> {data.INTENTS[g]:9}{s:.2f} {t}")
leaves = {"emb": params["emb"], **{k: params[k] for k in ("pos", "pool", "head", "bias")}, **{f"l{i}.{k}": v for i, l in enumerate(params["layers"]) for k, v in l.items()}}
np.savez(f"{work}/{kind}-{seed}.npz", **{k: np.array(v) for k, v in leaves.items()})
