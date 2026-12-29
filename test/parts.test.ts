import assert from "node:assert/strict";
import { test } from "node:test";
import { brokenScript, problems, unfinished } from "../src/main/ai/check";
import { finished, gist, inEnglish, isBig, milestone, opening, partsOfPlan, complete, partsOfWords, readParts, starting } from "../src/main/ai/parts";

test("big work is told apart from one change", () => {
  for (const t of ["make a big website for my bakery", "build me a full app from scratch", "I want a shop with products, a cart, a login and an admin page for my store please", "Create a dashboard for my shop. It needs:\n- sales\n- users\n- themes", "make a website for my bakery with a menu, opening hours, a contact form and dark mode"]) assert.ok(isBig(t), t);
  for (const t of ["add a button to the shop", "fix the total", "make the header blue", "what is a big website", "how do I make a full app", "rename the app to Nour", "make a website for my bakery", "why is the whole page white and not black"]) assert.ok(!isBig(t), t);
});
test("the list of parts is read from what small models write", () => {
  const a = readParts("GOAL: A shop for coffee\n1. Start page | shows all products\n2. **Cart** | add and remove\n3. Login: accounts with a password");
  assert.deepEqual(a, { goal: "A shop for coffee", parts: [{ title: "Start page", what: "shows all products" }, { title: "Cart", what: "add and remove" }, { title: "Login", what: "accounts with a password" }] });
  assert.equal(readParts("I would start with the page."), null); assert.equal(readParts("1. Only one | thing"), null);
  assert.deepEqual(partsOfPlan("It gets blue.\n\n1. Change `style.css`: blue in place of red.\n2. Look at the page.").map((p) => p.title), ["Change style.css", "Look at the page"]);
});
test("milestones read like a person", () => {
  assert.equal(milestone(["System"], "Security", true), "The system is finished. Now I'm starting on the security.");
  assert.equal(milestone(["Themes"], undefined, true), "The themes are finished."); assert.equal(finished("Add the login"), "I've added the login."); assert.equal(starting("Build the cart"), "Now I'm building the cart.");
  assert.equal(starting("Start page", true), "I'm starting with the start page."); assert.equal(finished("API keys"), "The API keys are finished."); assert.equal(finished("Menu and prices"), "The menu and prices are finished.");
  assert.equal(milestone(["النظام"], "الأمان", false), "✔ النظام\n→ الأمان"); assert.ok(inEnglish("make me a shop with a cart")); assert.ok(!inEnglish("سوي لي متجر فيه سلة"));
  assert.match(opening("You want a shop", [{ title: "Start page", what: "" }, { title: "Cart", what: "" }], true), /^You want a shop\. I'll do it in 2 parts:\n\n1\. Start page\n2\. Cart\n\nI'm starting with the start page\.$/);
  assert.equal(gist("Part 1 is now complete. The page shows six products with their prices. Let me know if you want more!"), "The page shows six products with their prices."); assert.equal(gist("Done.\n```js\nx\n```"), "");
});
test("what cannot work is found, and good code is left alone", () => {
  assert.equal(brokenScript('import { a } from "./a.js";\nimport b, {\n c,\n} from "./b.js";\nexport default function () {}\nexport const x = await a();\nexport { b };\n'), null);
  assert.match(brokenScript("const a = 1;\nfunction x( {\n}")!, /^line \d: /); assert.equal(brokenScript('import React from "react";\nconst A = () => <div/>;'), null);
  const texts = new Map([["index.html", '<link href="style.css" rel="stylesheet"><a href="about.html">x</a><img src="https://x.y/a.png"><button id="go"></button><script type="module" src="app.js"></script>'], ["app.js", 'import { add, gone } from "./cart.js";\ndocument.getElementById("go").onclick = add;\ndocument.querySelector("#total").textContent = 1;'], ["cart.js", "export function add() {}"], ["style.css", "a { color: red; "]]);
  const found = problems(texts, [...texts.keys()], [...texts.keys()]).join("\n");
  for (const m of [/about\.html, but there is no such file/, /imports gone from \.\/cart\.js/, /id "total"/, /style\.css has 1 missing/]) assert.match(found, m);
  assert.doesNotMatch(found, /"go"|x\.y|imports add/);
  assert.deepEqual(problems(new Map([["index.html", '<div id="a"></div><script>document.getElementById("a").textContent = `</b>`;</script>']]), ["index.html"], ["index.html"]), []);
});

test("a small model's list is read too, and without one the user's own words are enough", () => {
  assert.deepEqual(readParts("1. Start page\n2. Shopping cart\n3. Theme switcher (dark/white)")!.parts.map((p) => p.title), ["Start page", "Shopping cart", "Theme switcher"]);
  assert.equal(readParts("1. Title | A website\n2. Title | A website"), null);
  assert.deepEqual(partsOfWords("a big website for my bakery with the prices and a cart and also a login that is secure and like dark and light themes")!.parts.map((p) => p.title), ["Start page", "Products", "Cart", "Login", "Themes"]);
  const short = { goal: "", parts: [{ title: "Start page", what: "Bread and prices" }, { title: "Cart", what: "Order" }] };
  assert.deepEqual(complete(short, "a website with prices, a cart and dark and light themes").parts.map((p) => p.title), ["Start page", "Cart", "Themes"]);
  assert.equal(partsOfWords("make the logo bigger"), null);
});

test("a stub is not finished work", () => {
  const texts = new Map([["index.html", "<h1>Welcome</h1><p>Bread</p>"], ["cart.js", "const total = 0;\n// TODO: add the prices\n"], ["shop.html", "<style>h1 { color: brown }</style><h1>Bread</h1>"], ["note.md", "coming soon"]]);
  const said = unfinished(texts, [...texts.keys()]); assert.equal(said.length, 2); assert.match(said[0]!, /index\.html is only a rough start/); assert.match(said[1]!, /cart\.js has a placeholder in line 2/);
});
