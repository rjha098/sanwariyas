// FILE: server/config/env.js
// PURPOSE: Load server/.env BEFORE any other module reads process.env.
// This file must be the FIRST import of server/index.js.
// Also warns (names only, never values) about duplicated keys in .env.

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import dotenv from "dotenv";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// ENV_FILE=/path/to/file lets you point the server at another env file (e.g. staging).
const envPath = process.env.ENV_FILE
  ? path.resolve(process.env.ENV_FILE)
  : path.resolve(__dirname, "..", ".env");

dotenv.config({ path: envPath });

try {
  if (fs.existsSync(envPath)) {
    const counts = {};
    fs.readFileSync(envPath, "utf8")
      .split(/\r?\n/)
      .forEach((line) => {
        const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/);
        if (m) counts[m[1]] = (counts[m[1]] || 0) + 1;
      });
    const dupes = Object.entries(counts)
      .filter(([, n]) => n > 1)
      .map(([k, n]) => `${k} (x${n})`);
    if (dupes.length) {
      console.warn(
        `[env] WARNING: duplicate keys in server/.env — the LAST value wins: ${dupes.join(", ")}`,
      );
    }
  }
} catch {
  /* env check must never stop the server from booting */
}
