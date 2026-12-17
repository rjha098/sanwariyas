// File ->> Server/tests/clientIntegrity.test.js
// Guards against copy/paste mistakes in the client: a named import that the target file does not
// export (the "Export X doesn't exist in target module" build error), and service-worker code pasted
// into app files. Runs without a browser. Set CLIENT_ROOT to check another copy of the client.

import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const here = path.dirname(fileURLToPath(import.meta.url));
const clientRoot =
  process.env.CLIENT_ROOT || path.join(here, "..", "..", "client");
const srcRoot = path.join(clientRoot, "src");
const present = fs.existsSync(srcRoot);

const walk = (dir) =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory())
      return e.name === "node_modules" || e.name === ".next" ? [] : walk(p);
    return /\.(js|jsx)$/.test(e.name) ? [p] : [];
  });

// Live code only: whole-line // comments are ignored (this project keeps old versions commented out).
const live = (file) =>
  fs
    .readFileSync(file, "utf8")
    .replace(/\r/g, "")
    .split("\n")
    .filter((l) => !l.trim().startsWith("//"))
    .join("\n");

const exportsOf = (file) => {
  const code = live(file);
  const names = new Set();
  for (const m of code.matchAll(
    /export\s+(?:async\s+)?(?:const|let|var|function\*?|class)\s+([A-Za-z_$][\w$]*)/g,
  ))
    names.add(m[1]);
  for (const m of code.matchAll(/export\s*\{([^}]*)\}/g)) {
    m[1]
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .forEach((s) =>
        names.add(
          s
            .split(/\s+as\s+/)
            .pop()
            .trim(),
        ),
      );
  }
  if (/export\s+default\b/.test(code)) names.add("default");
  return names;
};

const resolveImport = (from, spec) => {
  const base = spec.startsWith("@/")
    ? path.join(srcRoot, spec.slice(2))
    : path.resolve(path.dirname(from), spec);
  for (const c of [
    base,
    `${base}.js`,
    `${base}.jsx`,
    path.join(base, "index.js"),
  ]) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
  }
  return null;
};

describe.skipIf(!present)("client integrity", () => {
  const files = present ? walk(srcRoot) : [];

  it("every named import points at something the target file really exports", () => {
    const problems = [];
    for (const file of files) {
      const code = live(file);
      for (const m of code.matchAll(
        /import\s+([\s\S]*?)\s+from\s+["']([^"']+)["']/g,
      )) {
        const spec = m[2];
        if (!(spec.startsWith("@/") || spec.startsWith("."))) continue;
        if (/\.(css|json|svg|png)$/.test(spec)) continue;
        const target = resolveImport(file, spec);
        if (!target) {
          problems.push(
            `${path.relative(srcRoot, file)}: cannot find "${spec}"`,
          );
          continue;
        }
        const braces = /\{([\s\S]*)\}/.exec(m[1]);
        const available = exportsOf(target);
        if (braces) {
          for (const raw of braces[1].split(",")) {
            const name = raw
              .trim()
              .split(/\s+as\s+/)[0]
              .trim();
            if (name && !available.has(name))
              problems.push(
                `${path.relative(srcRoot, file)}: "${name}" is not exported by ${spec}`,
              );
          }
        }
        if (
          /^\s*[A-Za-z_$][\w$]*\s*(,|$)/.test(m[1]) &&
          !available.has("default")
        ) {
          problems.push(
            `${path.relative(srcRoot, file)}: ${spec} has no default export`,
          );
        }
      }
    }
    expect(problems).toEqual([]);
  });

  it("no service-worker code is pasted into application files", () => {
    const bad = files
      .filter((f) => /self\.addEventListener|importScripts\(/.test(live(f)))
      .map((f) => path.relative(srcRoot, f));
    expect(bad).toEqual([]);
  });

  it("the service worker and its guard are present and wired together", () => {
    const sw = path.join(clientRoot, "public", "sw.js");
    const guard = path.join(clientRoot, "public", "push-guard.js");
    expect(fs.existsSync(sw) && fs.existsSync(guard)).toBe(true);
    const swCode = live(sw);
    expect(swCode).toContain('importScripts("/push-guard.js")');
    expect(swCode).toContain("SWPushGuard.shouldShowPush");
    expect(swCode).toContain("/notification/push/drop");
  });
});
