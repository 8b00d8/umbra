import { signal } from "@preact/signals";
export const palette = signal<"files" | "commands" | "branches" | "chats" | "projects" | null>(null);
