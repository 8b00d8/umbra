import { signal } from "@preact/signals";
import type { ProjectTab } from "../shared/types";
import { call, on } from "./api";
import { toast, untoast } from "./ui/overlays";

/** The open projects. Each has a window view of its own, so switching never stops or loses anything. */
export const projects = signal<ProjectTab[]>([]);
const needs = (name: string) => `${name} needs your answer`, finished = (name: string) => `${name} is done`;
on("projects:changed", (list) => {
  projects.value = list;
  // Answered or seen in the meantime.
  for (const p of list) untoast((text) => (text === needs(p.name) && p.state !== "waiting") || (text === finished(p.name) && p.state !== "done"));
});
on("projects:news", ({ root, name, state }) => toast(state === "waiting" ? needs(name) : finished(name), state === "waiting" ? "info" : "ok", { label: "Go there", run: () => void call("projects:open", root) }));
export const loadProjects = async () => { projects.value = await call("projects:list"); };
