import { signal } from "@preact/signals";
import type { SearchResult } from "../../shared/types";
export const query = signal("");
export const searchFocus = signal(0);
export const results = signal<SearchResult | null>(null);
export function focusSearch(text?: string): void {
  if (text && !text.includes("\n")) query.value = text;
  searchFocus.value++;
}
