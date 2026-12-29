import type { Looks } from "./palettes";
import type { JobInfo, UpdateState, Think, Approval, Change, ChatItem, ChatMeta, ChatView, GroupView, PlanStep, ProjectTab, SavedPrompt } from "./types";

/** Contracts between the Mac app and its page on a phone. */
export interface RemoteDevice { id: string; name: string; added: number; seen: number; online: boolean; notify: boolean }
/** Umbra's website in the user's Cloudflare account. */
export interface SiteState { step: "off" | "connecting" | "on" | "error"; address: string | null; error?: string }
export interface RemoteStatus {
  on: boolean; port: number;
  /** Keep the Mac from falling asleep by itself while this is on. */
  awake: boolean;
  error?: string;
  /** Addresses in the home network, the best one first. */
  home: string[];
  /** Address in the user's private Tailscale network, reachable from anywhere. */
  away: string | null;
  /** Lets one new phone in. */
  code: string; expires: number;
  site: SiteState;
  devices: RemoteDevice[];
}
/** How the app from the website finds the Mac inside the home network: its addresses there, and a key for this phone. */
export interface Near { id: string; key: string; at: string[] }
export interface TermInfo { id: string; kind: "shell" | "claude"; title: string }
export interface PhoneAi { id: string; name: string; model: string; local: boolean; ready: boolean; think: Think }
/** Everything a phone shows about one project. Sent when it connects and after larger changes. */
export interface PhoneState {
  root: string | null; name: string;
  projects: ProjectTab[]; recents: string[];
  ais: PhoneAi[]; ai: string; power: "own" | "smart" | "auto" | "review"; prompts: SavedPrompt[];
  view: ChatView; chats: ChatMeta[]; busy: boolean; /** How long the AI has worked, and what it wrote. */ running: { ms: number; tokens: number } | null; plan: PlanStep[]; approvals: Approval[]; changes: Change[]; group: GroupView;
  looks: Looks; jobs: { waiting: boolean; jobs: JobInfo[] };
  claude: boolean; terminals: TermInfo[]; update: UpdateState;
}
/** A project on the start screen, with its newest chats. */
export interface PhoneProject { root: string; name: string; state: ProjectTab["state"]; open: boolean; chats: ChatMeta[] }
/** Called when a message was sent or the AI goes on, from any screen. */
export interface Started { item: ChatItem | null }
