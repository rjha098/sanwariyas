// FILE: server/utils/combinedImportRules.js
// ACTION: NEW
import {
  normaliseSetId,
  normaliseSize,
  toWholeNumber,
  validateComposition,
} from "./setRules.js";
import { extensionOf, normalizeImageName } from "./bulkImportRules.js";
import { ALLOWED_IMAGE_EXTENSIONS } from "../services/imageService.js";

export const MAX_ROWS = 20_000;
export const MAX_COLOUR_IMAGES = 8;
const MAX_IMAGE_BYTES = 30 * 1024 * 1024;

export function cleanText(value) {
  const text = String(value ?? "");
  if (text.length > 32767) throw new Error("Cell exceeds 32,767 characters.");
  if (/[\p{Cc}\p{Cs}\uFFFD\u202A-\u202E\u2066-\u2069]/u.test(text)) {
    throw new Error("Invalid Unicode or control character.");
  }
  return text
    .replace(/[\uFEFF\u200B-\u200D\u2060]/gu, "")
    .normalize("NFC")
    .replace(/\s+/gu, " ")
    .trim();
}

export const skuKey = (value) => cleanText(value).toUpperCase();

export function parseSets(value) {
  const text = cleanText(value);
  // A numeric Excel 10.0 is a whole number. Do not accept 1,5 as 15.
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.0+)?$/.test(text)) {
    throw new Error("Sets must be a whole number of zero or more.");
  }
  const n = toWholeNumber(text.split(".")[0]);
  if (!Number.isSafeInteger(n)) throw new Error("Sets is too large.");
  return n;
}

// Include quantities in the key so a saved, older XL2 never matches XL1.
export const compositionKey = (sizes) =>
  JSON.stringify(
    sizes
      .map(({ size, qty }) => [normaliseSize(cleanText(size)), qty])
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );

export function parseSetPattern(value) {
  const text = cleanText(value);
  if (!text) throw new Error("Set Pattern is required.");
  const pairs = text.split("-").map((part) => {
    // Leading digits are part of names such as 2XL. A size ending in
    // digits requires a separating space, e.g. "32 1", to avoid ambiguity.
    const token = part.trim();
    let split = token.length;
    while (split > 0 && /[0-9]/.test(token[split - 1])) split--;
    if (!split || split === token.length) {
      throw new Error("Use a size followed by 1 in each Set Pattern segment.");
    }
    const size = normaliseSize(token.slice(0, split));
    if (
      !/^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._/]*$/u.test(size) ||
      /[._/]$/.test(size)
    ) {
      throw new Error("Invalid size in Set Pattern.");
    }
    if (token.slice(split) !== "1") {
      throw new Error(`Each size must have exactly one piece. Check ${size}.`);
    }
    return { size, qty: 1 };
  });
  const { sizes, piecesPerSet, errors } = validateComposition(pairs);
  if (errors.length) throw new Error(errors.join(" "));
  return { sizes, piecesPerSet, key: compositionKey(sizes) };
}

// Zero-based ordinal, matching spreadsheet column order.
export function setIdAt(index) {
  if (
    !Number.isSafeInteger(index) ||
    index < 0 ||
    index === Number.MAX_SAFE_INTEGER
  ) {
    throw new Error("Invalid set ID index.");
  }
  let id = "";
  for (let n = index + 1; n; n = Math.floor((n - 1) / 26)) {
    id = String.fromCharCode(65 + ((n - 1) % 26)) + id;
  }
  return id;
}

// Each call is scoped to one SKU. No database or permanent reservation writes.
export function assignSetIds(rows, existing = [], reserved = []) {
  const used = new Set(Array.from(reserved, normaliseSetId));
  const active = new Set();
  const matches = new Map();
  for (const set of existing) {
    const id = normaliseSetId(set.setId);
    if (!id || active.has(id))
      throw new Error("Existing set IDs need manual review.");
    active.add(id);
    used.add(id);
    if (!set.sizes?.length) continue;
    const key = compositionKey(set.sizes);
    matches.set(key, matches.has(key) ? null : set.setId);
  }
  let next = 0;
  const assigned = new Map();
  for (const { pattern } of [...rows].sort((a, b) => a.row - b.row)) {
    if (assigned.has(pattern.key)) continue;
    let id = matches.get(pattern.key);
    if (id === null)
      throw new Error(
        "Multiple active sets match this pattern. Review their IDs.",
      );
    if (!id) {
      do {
        id = setIdAt(next++);
      } while (used.has(id));
      used.add(id);
    }
    assigned.set(pattern.key, id);
  }
  return assigned;
}

function imageKey(path) {
  // Preserve exact original ZIP paths for diagnostics. Never extract to a path.
  if (
    typeof path !== "string" ||
    /[\\:]/.test(path) ||
    path.split("/").some((p) => ["", ".", ".."].includes(cleanText(p)))
  ) {
    throw new Error("Unsafe image path.");
  }
  return normalizeImageName(cleanText(path));
}

export function parseImageNames(value) {
  const text = cleanText(value);
  if (!text) return [];
  const parts = text.split("|");
  if (parts.length > MAX_COLOUR_IMAGES)
    throw new Error("At most 8 images per colour.");
  const seen = new Set();
  return parts.map((part) => {
    if (!part.trim()) throw new Error("Empty filename in Image File.");
    const filename = imageKey(part);
    if (!ALLOWED_IMAGE_EXTENSIONS.includes(extensionOf(filename))) {
      throw new Error(`Unsupported image type for "${filename}".`);
    }
    if (seen.has(filename))
      throw new Error(`Duplicate image "${filename}" for one colour.`);
    seen.add(filename);
    return filename;
  });
}

// Pure metadata check. Accept exact regular-file paths or {path, uncompressedSize}.
// Reading and verifying streamed image bytes belongs to the storage service.
export function checkImageReferences(entries, rows) {
  const byName = new Map();
  for (const raw of entries) {
    const entry = typeof raw === "string" ? { path: raw } : raw;
    if (typeof entry?.path !== "string")
      throw new Error("Invalid image ZIP entry.");
    if (
      entry.type === "Directory" ||
      (!entry.type && entry.path.endsWith("/"))
    ) {
      imageKey(entry.path.replace(/\/$/, "")); // Validate the directory before ignoring it.
      continue;
    }
    if (entry.type && entry.type !== "File")
      throw new Error("Unsupported ZIP entry type.");
    const name = imageKey(entry.path);
    if (!byName.has(name)) byName.set(name, []);
    byName.get(name).push(entry);
  }
  const references = new Map();
  for (const { row, imageNames } of rows) {
    for (const name of imageNames) {
      if (!references.has(name)) references.set(name, []);
      references.get(name).push(row);
    }
  }
  const issues = [];
  for (const name of new Set([...references.keys(), ...byName.keys()])) {
    const files = byName.get(name) || [];
    const numbers = references.get(name) || [];
    let message;
    if (!files.length) message = `Image "${name}" was not found in the ZIP.`;
    else if (files.length > 1)
      message = `Multiple ZIP entries match "${name}".`;
    else if (numbers.length && files[0].uncompressedSize !== undefined) {
      const bytes = files[0].uncompressedSize;
      if (
        !Number.isSafeInteger(bytes) ||
        bytes < 1 ||
        bytes > MAX_IMAGE_BYTES
      ) {
        message = `Image "${name}" has an invalid size or exceeds 30 MB.`;
      }
    }
    if (message) {
      issues.push({
        level: numbers.length ? "error" : "warning",
        name,
        message,
        rows: numbers,
        paths: files.map((file) => file.path),
      });
    }
  }
  return issues;
}
