/** What a message to the AI is about. The order is that of the trained model. */
export type Intent = "talk" | "know" | "web" | "explain" | "find" | "change" | "run" | "git" | "open" | "share" | "unshare" | "look" | "ui" | "project" | "mac" | "remember" | "follow";

/** What the user reads under a message. */
export const INTENTS: Record<Intent, string> = {
  talk: "Just talking", know: "Just an answer", web: "Search the internet", explain: "Look into the project", find: "Find something in the project", change: "Change the project", run: "Run something", git: "Git",
  open: "Open something", share: "Put on the Wi-Fi", unshare: "Stop sharing", look: "Look at the app", ui: "Use the app", project: "Go to another project", mac: "Open or quit a Mac app", remember: "Remember something", follow: "Goes on with the last message",
};
/** The choices when it understood something else. */
export const CHOICES: Intent[] = ["know", "web", "explain", "change", "open", "run", "share", "ui"];
export const isIntent = (x: unknown): x is Intent => typeof x === "string" && Object.hasOwn(INTENTS, x);
/** How Umbra's own model understood a message. */
export interface Understood { intent: Intent; sure: boolean; /** The user chose it. */ chosen?: boolean }
