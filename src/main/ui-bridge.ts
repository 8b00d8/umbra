import { randomUUID } from "node:crypto";
import type { UiAction } from "../shared/types";
import { UserError } from "./errors";

/** Lets an AI operate the window. Each action reports what really happened, so the AI never has to assume. */
export class UiBridge {
  private waiting = new Map<string, { resolve(text: string): void; reject(error: Error): void; timer: NodeJS.Timeout }>();
  constructor(private send: (request: { id: string; action: UiAction }) => void) {}

  request(action: UiAction, timeoutMs = 120000): Promise<string> { // long, because closing a tab may ask the user to save
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.waiting.delete(id); reject(new UserError("The app did not respond, so this may not have happened")); }, timeoutMs);
      this.waiting.set(id, { resolve, reject, timer });
      this.send({ id, action });
    });
  }
  settle(id: string, ok: boolean, text: string): void {
    const w = this.waiting.get(id);
    if (!w) return;
    clearTimeout(w.timer); this.waiting.delete(id);
    if (ok) w.resolve(text); else w.reject(new UserError(text));
  }
}
