import assert from "node:assert/strict";
import { test } from "node:test";
import { contrast, isLight, painter } from "../src/shared/colors";
import { ACCENTS, NAMES, PALETTES, type AccentName } from "../src/shared/palettes";

const accents = ["", ...Object.keys(ACCENTS)] as AccentName[];
test("every theme can be read, also with every accent colour", () => {
  const bad: string[] = [];
  for (const name of NAMES) for (const accent of accents) {
    const paint = painter(name, accent), bg = paint("#000000"), panel = paint("#0b0b0e");
    const need = (what: string, color: string, on: string, least: number) => { const c = contrast(paint(color), on); if (c < least) bad.push(`${name}${accent && `+${accent}`}: ${what} ${paint(color)} on ${on} is ${c.toFixed(2)}, not ${least}`); };
    need("text", "#dcdce4", bg, 7); need("text on a panel", "#dcdce4", panel, 6.5); need("quiet text", "#9898a8", bg, 4.5); need("small print", "#747485", bg, 3.2);
    for (const [what, c] of [["accent", "#a78bfa"], ["red", "#f0717a"], ["green", "#6fcf8b"], ["amber", "#e5b96a"], ["blue", "#7aa2f7"], ["cyan", "#6cc7dc"], ["pink", "#ff6fb5"]]) need(what!, c!, bg, 4.5);
    need("text on a main button", "#0b0714", paint("#a78bfa"), 4.4); need("added line", "#d3f7dc", paint("#12361f"), 5.5); need("removed line", "#ffd6d8", paint("#451a20"), 5.5); need("chosen row", "#dcdce4", paint("#211938"), 6);
    if (contrast(paint("#292933"), bg) < 1.18) bad.push(`${name}: borders cannot be seen`);
  }
  assert.deepEqual(bad.slice(0, 30), []);
});
test("a theme keeps its own background, text and see-through parts, and dark stays as it is written", () => {
  assert.equal(painter("dark")("#123456"), "#123456");
  for (const name of NAMES) { assert.equal(painter(name)("#000000"), PALETTES[name].bg, name); assert.match(painter(name)("#ffffff14"), /^#[\da-f]{6}14$/); assert.equal(isLight(PALETTES[name]), contrast(PALETTES[name].bg, "#000000") > 10, name); }
  assert.notEqual(painter("dark", "green")("#a78bfa"), "#a78bfa");
});
