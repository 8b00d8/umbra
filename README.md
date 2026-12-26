# Umbra

A dark app for working with AI, on macOS (Apple Silicon first), built with Electron, TypeScript, Preact, Monaco and xterm.js.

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

## The AI is the app

The chat is the main screen. A workspace with tabs, pictures, a live web preview and a terminal opens beside it when there is something to show. **Chat** and **Editor** at the top switch between this and a classic editor layout (⇧⌘L). Chats can be renamed and exported as Markdown from their ⋯ menu.

- **Every AI can operate the app.** It can open files and pictures, look at what is open, show the web preview, show or hide panels, close tabs and switch layouts. It is told what really happened, including when something did not work.
- **Every AI has its own space:** its own chats for each folder, its own instructions, and its own notes of what you asked it to remember. Edit the last two in Settings.
- **No project needed.** Pick an AI on the first screen and Umbra uses a folder named `Umbra` in your home folder.

### Together

Ask once, and every AI you have set up answers on its own, side by side (⇧⌘A). Then let one of them combine the answers into one, or continue with the one you liked. In a group, AIs can read files in the folder but cannot change anything or run commands, and files that may hold secrets stay closed. AIs on this computer answer one after another to save memory. Cloud AIs are billed by their provider, and Claude Code counts toward your Claude plan.

An AI can also ask another one while it works. If the question would leave this computer or use your Claude plan, Umbra shows it to you and asks first.

### Small things that help

- **Undo everything since a message.** Point at a message and choose the clock: the files go back to how they were before it. This covers the AI's own edits since Umbra was opened, not what commands did. A file you changed afterwards is left alone.
- **Prompts.** Type `/` to use a saved text. Save any message as one, or edit them in Settings.
- **Search all chats** (⇧⌘O), including the answers.
- **Read aloud** uses the voices of your Mac. Nothing is sent anywhere.
- **Quick key.** ⇧⌘Space brings Umbra forward from any app and puts it away again. Turn it off in Settings → About.

### Claude Code

Claude Code has its own screen. It is your own installed `claude` program, signed in with your own Claude account, so it needs no API key. Umbra gives it the same controls through a small MCP server that only listens on your computer and needs a token that changes on every start. Those controls are pre-approved; everything else follows your Claude Code permissions, and its edits are written directly instead of going through Umbra's review list. Umbra never reads its sign-in. If it is missing, the screen offers Anthropic's install command.

## Connect the other AIs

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

1. The AI reads and searches the project, then proposes edits. Proposals are held in memory, not on disk.
2. You review diffs and accept or reject each file, or all at once. An edit is refused if the file changed in the meantime or has unsaved edits, and accepted edits can be undone.
3. Every shell command needs approval. Reading files that usually hold secrets (`.env`, keys) needs approval too.

"Write immediately" mode skips step 2 except for files matching the protected patterns in Settings. Unreviewed edits are not kept after you quit.

Chats are saved as plain files in the app's own folder (`~/Library/Application Support/Umbra/chats`), readable only by your user account. Contents of files that usually hold secrets are left out, but anything else in a chat, such as command output or a key you type yourself, is stored as it is. Deleting a chat removes its file.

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
src/main/ai/   Agent loop, tools, app controls, saved chats, staged changes, provider adapters
src/preload/   The only bridge between the two processes (allow-listed channels)
src/renderer/  Interface: editor, chat, panels, styles
```

To add an AI provider with its own protocol, implement `Provider` in `src/main/ai/provider.ts`.

## Limits

- Full language intelligence (types, go to definition, errors) covers TypeScript, JavaScript, JSON, HTML and CSS. Other languages get highlighting plus keyword, snippet and word completion.
- TypeScript does not load types from `node_modules`, so errors about missing packages are hidden.
- Files must be UTF-8 and at most 5 MB to be edited.
- One window and one folder at a time.
