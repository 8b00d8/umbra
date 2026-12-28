# Umbra's own model

`src/main/ai/guide.bin` reads a message and says which of 17 kinds it is, such as "change the project" or "search the internet". It is a transformer with two layers and about 3.8 million numbers, nearly all of them word vectors. `src/main/ai/guide.ts` runs it.

- `data.py` makes the training messages from patterns, with typing and dictation mistakes, and adds questions from CLINC150.
- `held-out*.txt` are messages that are never trained on. The first two were written by hand, by the same author as the patterns, so they flatter the model. The third and fourth were written by another AI. Mistakes in the third led to more training patterns; the fourth was only measured, so it is the fairest test: 86% right, or 91% without the group of short replies, where most of its labels are wrong.
- `embed.py` makes the word vectors, `train.py` trains, `export.py` writes the file.

```
python3 -m venv v && v/bin/pip install jax optax numpy gguf
v/bin/python embed.py <all-minilm:22m model file of Ollama> work/emb.npz      # with Ollama running
curl -o work/dl/clinc.json https://raw.githubusercontent.com/clinc/oos-eval/master/data/data_full.json
v/bin/python train.py work small 0 && v/bin/python export.py work small-0
```
