import { signal } from "@preact/signals";
import type { PreviewMessage } from "../../shared/types";
import { call } from "../api";
import { layout } from "../state";

export const url = signal("");
export const reloads = signal(0);
export const messages = signal<PreviewMessage[]>([]);
/** Origin of the built-in server, which reloads its own pages. */
export const ownOrigin = signal("");
export const isOwn = () => ownOrigin.value !== "" && url.value.startsWith(ownOrigin.value + "/");
/** For other dev servers. Worth turning off when the server has its own hot reload. */
export const autoReload = signal(true);

export function previewUrl(next: string): void { messages.value = []; url.value = next; reloads.value++; layout.preview.value = true; layout.stage.value = true; layout.front.value = "page"; }
/** Opens an HTML file (or the project's index page) through the built-in live-reload server. */
export async function previewFile(path?: string): Promise<void> {
  ownOrigin.value = await call("preview:start");
  if (path && /\.html?$/i.test(path)) return previewUrl(`${ownOrigin.value}/${path.split("/").map(encodeURIComponent).join("/")}`);
  if (url.value) { layout.preview.value = true; layout.stage.value = true; layout.front.value = "page"; return; }
  const pages = (await call("fs:files")).filter((f) => /\.html$/i.test(f));
  const page = pages.find((f) => f === "index.html") ?? pages.filter((f) => f.endsWith("/index.html")).sort((a, b) => a.length - b.length)[0] ?? pages[0];
  previewUrl(`${ownOrigin.value}/${page ? page.split("/").map(encodeURIComponent).join("/") : ""}`);
}
export function resetPreview(): void { url.value = ""; messages.value = []; ownOrigin.value = ""; layout.preview.value = false; }
