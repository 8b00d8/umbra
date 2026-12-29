import type { ComponentChildren } from "preact";

/** A group of things, with its name in the border like the box at the top of a chat. */
export function Box({ title, end, children, class: name = "" }: { title: string; end?: ComponentChildren; children: ComponentChildren; class?: string }) {
  return <section class={`box ${name}`}><header><h2>{title}</h2>{end}</header>{children}</section>;
}
