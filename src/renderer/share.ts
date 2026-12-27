import { signal } from "@preact/signals";
import type { ShareState } from "../shared/types";
import { call, on } from "./api";

/** The website that is open to the Wi-Fi now. */
export const shared = signal<ShareState | null>(null);
on("share:changed", (s) => { shared.value = s; });
void call("share:state").then((s) => { shared.value = s; }, () => {});
