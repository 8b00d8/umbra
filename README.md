# Umbra

A dark, AI-native code editor for macOS (Apple Silicon first), built with Electron, TypeScript, Preact, Monaco and xterm.js.

## Run it

Needs Node.js 22.12 or later and, for Git features, the Xcode command line tools (`xcode-select --install`).

```bash
npm install
npm start
```

Build `Umbra.app` and a DMG into `release/`:

```bash
npm run package:mac
```

The app is signed ad hoc, not notarized. A copy you build yourself opens normally. A copy that was downloaded is blocked by Gatekeeper until you choose **System Settings → Privacy & Security → Open Anyway**. Distributing it to other people needs an Apple Developer ID; set `mac.identity` in `electron-builder.json`, turn on `hardenedRuntime`, and add notarization.

## Connect an AI provider

Open **Settings** (⌘,), choose a provider, and paste its key.

| Provider | What you need |
| --- | --- |
| Anthropic (default, `claude-opus-5-6`) | API key from platform.claude.com. Without a saved key, `ANTHROPIC_API_KEY` or an `ant auth login` profile is used. This model requires 30-day data retention on your Anthropic organization. |
| OpenAI, Google Gemini, OpenRouter | API key from that provider, then **Load models** and choose one |
| Ollama, LM Studio | No key. Start the local server; Umbra lists its models and picks the loaded one. Use a model that supports tool calling |
| Any OpenAI-compatible server | Its address, plus a key if it needs one |

Local models get extra instructions to act through tools (`list_files`, `open_file`, `read_file` and so on) instead of asking. For Ollama, Umbra requests a 16,384-token context, because Ollama's usual default of 4,096 is too small for a coding assistant. Very small models (about 3B) still make mistakes; 7B or larger is recommended.

For Anthropic, requests that the model's safety system declines may be answered by another Claude model (server-side fallback). The chat says so when it happens.

Keys are encrypted with a key in the macOS Keychain. macOS may ask for permission to use "Umbra Safe Storage", again after each rebuild because the ad-hoc signature changes. The interface can save and remove keys but never read them back.

## How AI edits work

1. The assistant reads and searches the project, then proposes edits. Proposals are held in memory, not on disk.
2. You review diffs and accept or reject each file, or all at once. An edit is refused if the file changed in the meantime or has unsaved edits, and accepted edits can be undone.
3. Every shell command needs approval. Reading files that usually hold secrets (`.env`, keys) needs approval too.

"Write immediately" mode skips step 2 except for files matching the protected patterns in Settings. Chats and unreviewed edits are not kept after you quit.

Approved commands run with your full user permissions; there is no sandbox. Read them before you allow them.

## Develop

```bash
npm run typecheck
npm test
npm run test:e2e
```

`test:e2e` drives the real app and needs Playwright available to Node. On Linux, prefix it with `xvfb-run -a`.

```
src/shared/    Types and the typed IPC contract
src/main/      Privileged process: files, Git, terminal, preview server, settings
src/main/ai/   Agent loop, tools, staged changes, provider adapters
src/preload/   The only bridge between the two processes (allow-listed channels)
src/renderer/  Interface: editor, chat, panels, styles
```

To add an AI provider with its own protocol, implement `Provider` in `src/main/ai/provider.ts`.

## Limits

- Full language intelligence (types, go to definition, errors) covers TypeScript, JavaScript, JSON, HTML and CSS. Other languages get highlighting plus keyword, snippet and word completion.
- TypeScript does not load types from `node_modules`, so errors about missing packages are hidden.
- Files must be UTF-8 and at most 5 MB to be edited.
- One window and one folder at a time.
