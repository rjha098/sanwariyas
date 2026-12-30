// Exercise the real JSX in Node, without starting Next or contacting any provider.
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const sources = new Set([
  new URL("../src/components/home/FaqSection.js", import.meta.url).href,
  new URL("../src/components/layout/CookieSettings.js", import.meta.url).href,
]);
const hooks = registerHooks({
  resolve(name, context, next) {
    return next(name === "next/link" && sources.has(context.parentURL) ? "next/link.js" : name, context);
  },
  load(url, context, next) {
    if (!sources.has(url)) return next(url, context);
    const { outputText } = ts.transpileModule(readFileSync(new URL(url), "utf8"), {
      fileName: "component.jsx",
      compilerOptions: { allowJs: true, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    });
    return { format: "module", source: outputText, shortCircuit: true };
  },
});
let Faq, Cookies;
try {
  ({ default: Faq } = await import("../src/components/home/FaqSection.js"));
  ({ default: Cookies } = await import("../src/components/layout/CookieSettings.js"));
} finally {
  hooks.deregister();
}

test("FAQ schema preserves question and answer text without literal HTML delimiters", () => {
  const name = "Size < 42 & colours?", text = 'Cotton <linen> & "silk"';
  const html = renderToStaticMarkup(createElement(Faq, { injectSchema: true, faqs: [{ name, acceptedAnswer: { text } }] }));
  const blocks = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
  assert.equal(blocks.length, 1);
  const raw = blocks[0][1];
  assert.ok(!raw.includes("<"));
  const schema = JSON.parse(raw);
  assert.equal(schema["@type"], "FAQPage");
  assert.equal(schema.mainEntity[0].name, name);
  assert.equal(schema.mainEntity[0].acceptedAnswer.text, text);
  assert.ok(schema.mainEntity.length > 1);
});
test("FAQ schema is opt-in and the built-in FAQ renders", () => {
  const plain = renderToStaticMarkup(createElement(Faq, {}));
  assert.ok(plain.includes("faq-heading"));
  assert.ok(!plain.includes("application/ld+json"));
});
test("initial cookie settings markup loads no optional font or analytics resource", () => {
  const html = renderToStaticMarkup(createElement(Cookies, { path: "/faq" }));
  assert.doesNotMatch(html, /<link|<script|fonts\.googleapis\.com/i);
});
