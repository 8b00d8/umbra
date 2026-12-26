import { signal } from "@preact/signals";
import { call, say } from "./store";

/** What this phone can do: notifications, and being on the Home Screen. */
export const installed = matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
export const apple = /iPhone|iPad/.test(navigator.userAgent) || (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
export const secure = isSecureContext && location.protocol === "https:";
export type Notify = "on" | "off" | "needs-https" | "needs-install" | "blocked" | "unsupported";
export const notify = signal<Notify>("off");

export async function start(): Promise<void> {
  if (!secure) { notify.value = "needs-https"; return; }
  if (!("serviceWorker" in navigator)) { notify.value = "unsupported"; return; }
  const ready = await navigator.serviceWorker.register("/sw.js").catch(() => null);
  if (!("PushManager" in window) || !ready) { notify.value = apple && !installed ? "needs-install" : "unsupported"; return; }
  if (Notification.permission === "denied") { notify.value = "blocked"; return; }
  notify.value = await ready.pushManager.getSubscription() ? "on" : "off";
}
/** Must run directly from a tap, or the iPhone does not ask. */
export async function turnOn(): Promise<void> {
  const answer = await Notification.requestPermission();
  if (answer !== "granted") { notify.value = answer === "denied" ? "blocked" : "off"; return; }
  const worker = await navigator.serviceWorker.ready, key: string = await call("phone:key");
  await (await worker.pushManager.getSubscription())?.unsubscribe(); // it may belong to an older key
  const mine = await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  try { await call("phone:notify", mine.toJSON()); notify.value = "on"; say("Notifications are on"); }
  catch (error) { await mine.unsubscribe(); throw error; }
}
export async function turnOff(): Promise<void> {
  await call("phone:notify", null);
  await (await (await navigator.serviceWorker.ready).pushManager.getSubscription())?.unsubscribe(); notify.value = "off";
}
/** Sends a picture to the project on the Mac, not larger than needed, and gives back its path there. */
export async function photo(file: File): Promise<string> {
  const image = await createImageBitmap(file, { imageOrientation: "from-image" }).catch(() => { throw new Error("This picture could not be read"); });
  const scale = Math.min(1, 2048 / Math.max(image.width, image.height)), canvas = document.createElement("canvas");
  canvas.width = Math.round(image.width * scale); canvas.height = Math.round(image.height * scale);
  const c = canvas.getContext("2d")!; c.fillStyle = "#fff"; c.fillRect(0, 0, canvas.width, canvas.height); c.drawImage(image, 0, 0, canvas.width, canvas.height); image.close();
  return call("phone:photo", canvas.toDataURL("image/jpeg", 0.86).split(",")[1]);
}
