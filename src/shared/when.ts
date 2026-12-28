import type { Task } from "./types";

const NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
/** When a task runs, in words. */
export function whenOf(t: Pick<Task, "time" | "days" | "date">): string {
  if (t.date) return `On ${t.date} at ${t.time}`;
  const d = t.days.join();
  return `${!d || t.days.length === 7 ? "Every day" : d === "1,2,3,4,5" ? "On weekdays" : d === "0,6" ? "On weekends" : `Every ${t.days.map((x) => NAMES[x]).join(", ")}`} at ${t.time}`;
}
