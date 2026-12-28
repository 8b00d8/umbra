# Other people's work in Umbra's AI

- **little-coder** by Itay Inbar, Apache License 2.0, https://github.com/itayinbarr/little-coder. `src/main/ai/repair.ts` is adapted from its `output-parser` extension and was changed for Umbra. The limit on thinking, reading before editing, help after a failed tool, and the checks for empty and repeated answers follow its design and are written anew. Its licence and notice are in `licenses/`.
- **Aider** (https://github.com/Aider-AI/aider) gave the idea of a map of the project's code, and **OpenCode** (https://github.com/sst/opencode) the idea of finding a block by its first and last line. No code was taken from either.
- **all-MiniLM-L6-v2** (sentence-transformers), Apache License 2.0, https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2. The word vectors in Umbra's own small model, `src/main/ai/guide.bin`, were made from it, reduced to 128 numbers and trained further.
- **CLINC150** by Larson et al., Creative Commons Attribution 3.0, https://github.com/clinc/oos-eval. Some of its questions, grouped into three kinds, are part of the training messages for that model.
