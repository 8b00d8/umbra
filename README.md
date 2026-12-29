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

The main screen is a terminal in which you talk to the AI. A workspace with tabs, pictures, a live web preview and a terminal opens beside it when there is something to show, and ⌘B shows the list of AIs, chats and files. ⇧⌘L switches to a classic editor layout and back. `/rename` and `/export` name a chat and save it as Markdown.

- **Every AI can operate the app.** It sees what is open and selected, problems in open files, the terminal and errors of the web preview. It can run commands out of sight, open files and pictures, show or hide panels, change how the app looks, go to another project, and open or quit apps on your Mac. It is told what really happened, including when something did not work.
- **Local models run in Umbra itself.** Umbra finds the models you have in LM Studio and Ollama and offers to move them in, which takes no extra space on the same disk. After that it needs neither app. `/models` shows what you have, downloads more from the Ollama library or Hugging Face, and marks the version that suits your computer's memory. Umbra runs models in the GGUF format; those in Apple's MLX format cannot move, and Umbra helps to find the same one as GGUF.
- **It works on its own.** Commands and scripts run without a question. Umbra still asks before it deletes folders, publishes, uses passwords or private data, or changes the Mac's settings. `/permissions` or ⇧Tab brings the questions back: "smart" and "asks first".
- **Folders outside the project.** AIs can read files elsewhere on the Mac when you name them. Writing asks once per folder, and the version from before is kept in `.umbra/before` in the project. Places such as `~/.ssh` and `~/Library` are asked about every time.
- **Tasks at a set time.** Say "every day at 12, …" or use **Tasks** in the sidebar. An AI does the work in its project, or Umbra sends a WhatsApp message through the WhatsApp app. Umbra has to be open and the Mac awake; for WhatsApp also unlocked, with Umbra allowed under Privacy & Security › Accessibility. macOS may ask for that again after an update. Umbra knows that it pressed Enter in WhatsApp, not that the message arrived.
- **Umbra has a very small model of its own.** It reads each message to a local AI first, in a few milliseconds, and decides what it is about: just an answer, the internet, the project or the app. The big model then gets only what it needs and is told where to start. Clear requests, such as "open the website", "hide the terminal" or "put it on my Wi-Fi", are done at once without the big model. Under your newest message you see how it was understood. Click that to correct it: Umbra asks again the right way and remembers. What it learns stays on your computer, and Settings, **Permissions** can delete it or turn the model off. It reads English; for other languages, simpler rules decide. How it is made is in `guide/`.
- **A website on your Wi-Fi in one sentence.** Say "put it on my Wi-Fi" and the AI gives you an address to open on your iPhone. Umbra serves only that website's folder, read only, without hidden files or files that usually hold secrets, to devices in the same network, until you stop it under the message box or quit. It needs no terminal and no administrator password.
- **A big wish becomes parts.** "Make a website with a cart, a login and themes" is split into parts that you can follow. Each part is built and checked for broken code, missing files and dead links between them, and then you hear it: "The security is finished. Now I'm starting on the themes." A part that could not be finished is named as such.
- **Every AI has its own space:** its own chats for each folder, its own instructions, and its own notes of what you asked it to remember. Edit the last two in Settings.
- **No project needed.** Pick an AI on the first screen and Umbra uses a folder named `Umbra` in your home folder.

### Several projects at once

Each open folder has a tab at the top, with its own chat, AI, files and terminal. All of them keep working while you look at another one. A dot shows what the AI there is doing: pulsing violet is working, amber needs your answer, green is done. Umbra also tells you when another project finishes or needs you.

| | |
| --- | --- |
| Open another project | **+** beside the tabs, or ⌘O |
| Go to a project | click its tab, ⌘1 to ⌘9, ⌃Tab for the next one, or ⇧⌘J to search by name |

Open projects come back the next time you start Umbra. A project is only loaded when you first look at it.

### Local AIs

Umbra sends an AI on your computer only what a message needs: a greeting or a general question goes without tools, project files or long rules, so the answer starts quickly. It gets everything when the message is about your files, the app or the internet. The words under the message box say how it thinks; click them to change it: **Thinks if needed** answers easy things right away and takes its time for bugs and new features, **Thinks first** always thinks, and **Fast** never does. Thinking that goes on too long is stopped, and the AI goes on from the thoughts it had. If a local AI explains what you could type instead of doing it, asks you before it looked, or says that something is done when nothing was, Umbra tells it to do the work.

Small models need more guidance than large ones, so Umbra also gives them a map of a small project, does not let them replace a file they have not read, understands tool calls with small mistakes, explains a tool again after it failed, points out names and functions they forgot, and has them check a new feature against your request. If something is still not connected, Umbra says so. Much of this comes from [little-coder](https://github.com/itayinbarr/little-coder); see [THIRD-PARTY.md](THIRD-PARTY.md). In LM Studio a model is often loaded with too little memory (4,096 tokens). Umbra loads it again with 16,384, or 32,768 on a Mac with 32 GB or more, and says so.

While it works you see every step as it happens: what it read, ran and searched with the first lines of the result, each edit with its changed lines, a checklist for longer work, how long it has worked and how much it wrote, and in its own words what is finished and what comes next. `⌃O` opens the full record with every line and every thought, and `/` searches it; files that may hold secrets are never shown. Settings, Permissions, **Updates while working** turns the spoken updates off. If it stops after only announcing the next step, Umbra tells it to go on. Write while it works and your message is sent when it is done. `/` lists everything you can do, `@` attaches a file, `!` runs a command yourself and lets the AI see the result, `?` shows the keys, `↑` brings back earlier messages, `Shift+Tab` changes what it may do, `Esc` stops it. When it needs your permission, the question takes the place of the message box and you answer with a number.

### Internet

AIs can search the web and read pages. No key is needed: searches go to DuckDuckGo, or to Wikipedia when DuckDuckGo does not answer. A page is opened without asking when you named it or it came from a search or another page. An address that the AI made up is shown to you first, because it could carry your data to a stranger. Addresses on your computer or in your home network are never read this way. Turn all of this off in Settings → Permissions.

### Together

Ask once, and every AI you have set up answers on its own, side by side (⇧⌘A). Then let one of them combine the answers into one, or continue with the one you liked. In a group, AIs can read files in the folder but cannot change anything or run commands, and files that may hold secrets stay closed. AIs on this computer answer one after another to save memory. Cloud AIs are billed by their provider, and Claude Code counts toward your Claude plan.

An AI can also ask another one while it works. If the question would leave this computer or use your Claude plan, Umbra shows it to you and asks first.

### Small things that help

- **Undo everything since a message.** Point at a message and choose the clock: the files go back to how they were before it. This covers the AI's own edits since Umbra was opened, not what commands did. A file you changed afterwards is left alone.
- **Go back.** `Esc` twice in an empty box, or `/rewind`, goes back to before a message: the files and the chat, only the chat, or only the files. With text in the box, `Esc` twice clears it and `↑` brings it back.
- **Plan mode** (`/plan` or ⇧Tab). The AI looks around, shows a plan and changes nothing until you agree. If you say no, tell it what should be different.
- **Comment on an answer.** `Tab` on a permission question adds a few words to your yes or no.
- **Ask on the side.** `/btw` and a question, also while the AI works. The answer is not part of the chat. A local model answers after the step it is on.
- **Background commands.** `⌃B` lets a running command go on by itself while the AI does something else. `/background` shows what they print and stops them.
- **The next message** is suggested in grey, and `Tab` takes it. For this a cloud AI reads the end of the chat once more; a local model is not asked. `/suggestions` turns it off.
- **Hide the checklist** with `⌃T`. **Long pasted text** becomes one short line, and the AI still gets all of it.
- **The whole window is a terminal you can click.** Words and characters in place of icons and buttons, one flat background, and arrows, numbers and Enter wherever there is something to choose.
- **Simple view.** You read what is finished and what comes next. The single steps are one grey line, and a click shows them. `/simple` turns it on or off.
- **Themes.** 36 of them, 25 dark and 11 light, from plain black and paper to Nord, Dracula, Gruvbox and two for colour blindness, each with an accent colour of your choice. Settings → Appearance shows them all; `/theme` or "use the Nord theme" works too. "Like the device" takes one theme for the light and one for the dark mode. The iPhone uses the same one.
- **Settings are a page of their own.** They cover the window and leave everything behind them as it was; Esc goes back. A field finds any setting.
- **Status line.** `/statusline` puts a line of your own under the message box. A shell command gets the state as JSON on its input, and what it prints is shown.
- **Prompts.** Type `/` to use a saved text. Save any message as one, or edit them in Settings.
- **Search all chats** (⇧⌘O), including the answers.
- **Read aloud** uses the voices of your Mac. Nothing is sent anywhere.
- **Quick key.** ⇧⌘Space brings Umbra forward from any app and puts it away again. Turn it off in Settings → About.

### Claude Code

Claude Code has its own screen. It is your own installed `claude` program, signed in with your own Claude account, so it needs no API key. Umbra gives it the same controls through a small MCP server that only listens on your computer and needs a token that changes on every start. Those controls are pre-approved, but Umbra still asks before anything risky is typed into the terminal or an app is quit; everything else follows your Claude Code permissions, and its edits are written directly instead of going through Umbra's review list. Umbra never reads its sign-in. If it is missing, the screen offers Anthropic's install command.

### On your iPhone

Settings, **iPhone** turns it on and shows a code to scan. It starts with all your projects, their newest chats and what is going on there; from there you go on with a chat or write a new task. Inside a project it looks and works like on the Mac: the same steps, `/`, `@` and `!`, with files, edits and the terminal one tap away. Swipe from the left edge to go back. Both screens show the same chat. The work is done by the Mac, which must be on with Umbra open.

- **At home**: both in the same Wi-Fi. It works without internet, because the page comes from the Mac.
- **Anywhere, with Cloudflare**: Umbra as a website in your own Cloudflare account, without a domain. [Put it on Cloudflare](https://deploy.workers.cloudflare.com/?url=https://github.com/8b00d8/umbra/tree/main/web), then enter its address in Settings, iPhone, Anywhere: Cloudflare. The website (the folder [`web`](web)) is small and stores nothing but a fingerprint of the Mac it belongs to, which is the first one that connects. The Mac calls it and keeps the call open; no port is opened on your side. The key for that call is encrypted with the Keychain.
  This one app also works at home without internet: it opens from what the iPhone kept, and **Open over Wi-Fi** goes to the Mac directly, already signed in. It has to have been online with the Mac once before.
- **Anywhere, with Tailscale**: install [Tailscale](https://tailscale.com/download) on both and sign in with the same account. Umbra finds its address and shows a code. Nothing is on the public internet.
- In Safari, Share, **Add to Home Screen** makes it an app, already signed in. If it asks for a code, use a new one from the Mac.
- **Notifications** say when an AI is done or needs your answer. They need the Cloudflare website, iOS 16.4 or later and the app on the Home Screen. They are encrypted for the phone and pass through Apple's service.
- The picture button puts a photo into the project's `photos` folder and gives it to the AI. Claude Code can look at it; the other AIs get the file to work with, but do not see what it shows.

It is off by default. A code lets in one phone, for ten minutes at most, and a few wrong tries replace it. The phone then holds a secret of which the Mac keeps only a fingerprint; remove a phone in Settings and it is out at once. API keys and the full settings never reach the phone. In the home network the connection is not encrypted, so use it in networks you trust. The Cloudflare website is encrypted on the way and public: anyone can see the page that asks for a code, nobody gets further without one. Cloudflare could technically read what passes through it.

### Updates

**From the iPhone**: save the new zip to Files, then in Umbra on the iPhone tap ⋯ on the first screen, **Update Umbra**, **Choose the new version**. It goes to the Mac in pieces (after a break it goes on where it stopped), is checked there, and Umbra restarts; the iPhone connects again by itself and says which version runs. Files with unsaved typing are saved first. Edits of the AI that wait for you have to be accepted or rejected before. A version that is in the Mac's Downloads already is offered on the iPhone too. The keys in use go to the new version in a file that is encrypted, read once and deleted, so that macOS does not first ask about the Keychain at the Mac.

**At the Mac**: Save a new `Umbra-…-mac-arm64.zip` in Downloads, or send it there with AirDrop. Umbra finds it and offers **Update and restart**: it unpacks the new version, checks that it is Umbra, newer and undamaged, and takes its own place. The builds are not signed by a known developer, so the check cannot tell who made a file; only update from a file you got yourself.

## Connect the other AIs

Open **Settings** (⌘,), choose a provider, and paste its key.

| Provider | What you need |
| --- | --- |
| Anthropic (default, `claude-opus-5-6`) | API key from platform.claude.com. Without a saved key, `ANTHROPIC_API_KEY` or an `ant auth login` profile is used. This model requires 30-day data retention on your Anthropic organization. |
| OpenAI, Google Gemini, OpenRouter | API key from that provider, then **Load models** and choose one |
| Ollama, LM Studio | No key. Start the local server; Umbra lists its models and picks the loaded one. Use a model that supports tool calling |
| Any OpenAI-compatible server | Its address, plus a key if it needs one |

Local models get extra instructions to act through tools (`list_files`, `open_file`, `read_file` and so on) instead of asking. For Ollama, Umbra requests a 16,384-token context (32,768 with more than 30 GB of memory), because Ollama's usual default of 4,096 is too small for a coding assistant. Very small models (about 3B) still make mistakes; 7B or larger is recommended.

For Anthropic, requests that the model's safety system declines may be answered by another Claude model (server-side fallback). The chat says so when it happens.

Keys are encrypted with a key in the macOS Keychain. macOS may ask for permission to use "Umbra Safe Storage", again after each rebuild because the ad-hoc signature changes. The interface can save and remove keys but never read them back.

## How AI edits work

Choose how much the AI may do alone, under the message box:

- **On its own** (default). Like Smart, but ordinary commands, such as installing, building or starting something, run without a question. Umbra still asks before a command that could do lasting damage or reach outside: deleting folders, `git push`, publishing, sending data, or files outside the project. This check catches accidents; it is not a wall against a hostile program.
- **Smart.** Edits are written at once and can be undone; protected files, such as `package.json` and `.env`, wait for your review. Harmless commands run without a question: looking around (`cd`, `ls`, `git status`, reading ordinary files of the project) and making new folders and empty files in the project. Everything else asks, such as deleting, moving, installing, running programs, or anything Umbra does not fully understand. One answer, **Yes, and don't ask again in this chat**, covers the rest of the chat except dangerous commands. Plain code in `src/main/ai/safety.ts` decides this, not the AI.
- **Asks first.** Every edit waits as a diff, and every command asks.
- **Read only.** The AI answers and changes nothing.

In every mode, an edit is refused if the file changed in the meantime or has unsaved edits, and reading files that usually hold secrets (`.env`, keys) needs approval. Unreviewed edits are not kept after you quit.

Chats are saved in the project itself, as plain files in a hidden folder named `.umbra`, readable only by your user account. They move with the folder, and opening the folder brings them back, also on another Mac. `.umbra/history.md` is a short, readable note of everything the AIs were asked and did there; local AIs get its end when a new chat starts. Git leaves the folder out, so your chats are not published with the project. Umbra does not show it among your files, and never puts it on the Wi-Fi. Chats of earlier versions move there when you open their project. If you copy or send a project folder to someone, delete `.umbra` first when they should not read your chats. A chat that was not written by your own Umbra never opens by itself. Contents of files that usually hold secrets are left out, but anything else in a chat, such as command output or a key you type yourself, is stored as it is. Deleting a chat removes its file.

Approved commands run with your full user permissions; there is no sandbox. Read them before you allow them.

## Develop

```bash
npm run typecheck
npm test
npm run test:e2e
```

`test:e2e` drives the real app and needs Playwright available to Node. On Linux, prefix it with `xvfb-run -a`. The `site` scenario runs the website in Cloudflare's local runtime and needs `npm install` in `web` first.

```
src/shared/    Types and the typed IPC contract
src/main/      Privileged process: files, Git, terminal, preview server, settings
src/main/ai/   Agent loop, tools, app controls, saved chats, staged changes, provider adapters
guide/         Training of Umbra's own small model, and the messages it is tested with
src/preload/   The only bridge between the two processes (allow-listed channels)
src/renderer/  Interface: editor, chat, panels, styles
```

To add an AI provider with its own protocol, implement `Provider` in `src/main/ai/provider.ts`.

## Limits

- Full language intelligence (types, go to definition, errors) covers TypeScript, JavaScript, JSON, HTML and CSS. Other languages get highlighting plus keyword, snippet and word completion.
- TypeScript does not load types from `node_modules`, so errors about missing packages are hidden.
- Files must be UTF-8 and at most 5 MB to be edited.
- One window. Every open project that you have looked at uses memory of its own.
- Quitting apps works on macOS only.
- The web page preview stays on the Mac.
