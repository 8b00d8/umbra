import { contextBridge, ipcRenderer, webUtils } from "electron";
import { CHANNELS, EVENTS, type Bridge } from "../shared/ipc";

const channels = new Set<string>(CHANNELS);
const events = new Set<string>(EVENTS);

const bridge: Bridge = {
  invoke: (channel, args) => channels.has(channel) ? ipcRenderer.invoke(channel, ...args) : Promise.reject(new Error("Unknown channel")),
  on: (event, listener) => {
    if (!events.has(event)) throw new Error("Unknown event");
    const handler = (_e: unknown, payload: unknown) => listener(payload);
    ipcRenderer.on(event, handler);
    return () => { ipcRenderer.removeListener(event, handler); };
  },
  pathForFile: (file) => webUtils.getPathForFile(file),
  platform: process.platform,
};
contextBridge.exposeInMainWorld("umbra", bridge);
