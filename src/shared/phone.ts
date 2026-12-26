import type { Approval, Change, ChatItem, ChatMeta, ChatView, GroupView, PlanStep, ProjectTab, SavedPrompt } from "./types";

/** Contracts between the Mac app and its page on a phone. */
export interface RemoteDevice { id: string; name: string; added: number; seen: number; online: boolean; notify: boolean }
/** The address on the internet, through the user's Cloudflare account. */
export interface CloudState {
  step: "off" | "downloading" | "signin" | "creating" | "connecting" | "on" | "error";
  /** The name that works now, or is about to. */
  host: string | null;
  /** The lasting address that was set up before. */
  name: string | null;
  temporary: boolean; percent: number; error?: string;
  /** Connected, but the address does not lead here yet. */
  slow: boolean;
}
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
  cloud: CloudState;
  devices: RemoteDevice[];
}
export interface TermInfo { id: string; kind: "shell" | "claude"; title: string }
export interface PhoneAi { id: string; name: string; model: string; local: boolean; ready: boolean; think: boolean }
/** Everything a phone shows about one project. Sent when it connects and after larger changes. */
export interface PhoneState {
  root: string | null; name: string;
  projects: ProjectTab[]; recents: string[];
  ais: PhoneAi[]; ai: string; power: "smart" | "auto" | "review"; prompts: SavedPrompt[];
  view: ChatView; chats: ChatMeta[]; busy: boolean; plan: PlanStep[]; approvals: Approval[]; changes: Change[]; group: GroupView;
  claude: boolean; terminals: TermInfo[];
}
/** Called when a message was sent or the AI goes on, from any screen. */
export interface Started { item: ChatItem | null }
