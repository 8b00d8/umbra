import { computed, signal } from "@preact/signals";
import type { GroupView } from "../../shared/types";
import { CLAUDE_CODE, personaOf, statusOf, type Persona } from "../ais";
import { call, on } from "../api";
import { layout, settings } from "../state";

/** Owner of the group chats in the list of saved chats. */
export const TOGETHER = "together", CLAUDE = "claude-code";
export const group = signal<GroupView>({ meta: null, rounds: [], busy: false });
export const claudeInstalled = signal(false);
export const checkClaude = () => call("claude:status").then((s) => { claudeInstalled.value = !!s.path; }, () => {});

/** How a member presents itself; one that was removed from Settings keeps its name. */
export function memberOf(id: string, name = "AI"): Persona {
  if (id === CLAUDE) return CLAUDE_CODE;
  const p = settings.value?.providers.find((x) => x.id === id);
  return p ? personaOf(p) : { ...CLAUDE_CODE, name, color: "var(--violet)", mark: name.slice(0, 2) };
}
/** Everyone who can answer now. */
export const members = computed(() => [...(claudeInstalled.value ? [CLAUDE] : []), ...(settings.value?.providers ?? []).filter((p) => statusOf(p).ready).map((p) => p.id)]);
export const chosen = computed(() => members.value.filter((id) => !layout.leftOut.value.includes(id)));

on("group:updated", (view) => { group.value = view; });
export const loadGroup = async () => { group.value = await call("group:get"); };
export async function openGroup(id: string): Promise<void> { group.value = group.value.meta?.id === id ? group.value : await call("group:open", id); layout.screen.value = "together"; layout.chat.value = true; }
export async function newGroup(): Promise<void> { group.value = await call("group:open", null); }
