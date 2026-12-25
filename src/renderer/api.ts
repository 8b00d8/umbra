import type { Api, Bridge, Channel, EventName, Events } from "../shared/ipc";

declare global { interface Window { umbra: Bridge } }

export class ApiError extends Error { constructor(message: string, readonly code?: string) { super(message); } }

/** Typed call into the main process. Rejects with a readable message when the operation failed. */
export async function call<C extends Channel>(channel: C, ...args: Parameters<Api[C]>): Promise<ReturnType<Api[C]>> {
  const reply = await window.umbra.invoke(channel, args);
  if (!reply.ok) throw new ApiError(reply.error, reply.code);
  return reply.value as ReturnType<Api[C]>;
}
export function on<E extends EventName>(event: E, listener: (payload: Events[E]) => void): () => void {
  return window.umbra.on(event, listener as (p: unknown) => void);
}
export const isMac = window.umbra.platform === "darwin";
/** Formats "Mod+Shift+P" for the current platform. */
export const keys = (combo: string) => isMac
  ? combo.replace("Mod", "⌘").replace("Shift", "⇧").replace("Alt", "⌥").replace("Ctrl", "⌃").replace(/\+(?=.)/g, "")
  : combo.replace("Mod", "Ctrl");
