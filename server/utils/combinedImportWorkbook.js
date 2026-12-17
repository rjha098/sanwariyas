// FILE: server/utils/combinedImportWorkbook.js
// ACTION: NEW
import {
  Worker,
  workerData,
  parentPort,
  isMainThread,
} from "node:worker_threads";
import { crc32 } from "node:zlib";
import { canonicalHeader } from "./bulkImportRules.js";
import { cleanText, MAX_ROWS } from "./combinedImportRules.js";

const required = {
  sku: "SKU",
  name: "Product Name",
  description: "Description",
  price: "Price",
  category: "Category",
  colour: "Colour",
  pattern: "Set Pattern",
  sets: "Sets",
  imageFile: "Image File",
};
const optional = [
  "originalPrice",
  "shortDescription",
  "tags",
  "fabric",
  "occasion",
  "hsnCode",
  "gstRate",
  "lowStockThreshold",
  "isAvailable",
  "isFeatured",
  "slug",
  "metaTitle",
  "metaDescription",
];
const fields = new Set([...Object.keys(required), ...optional]);
const aliases = new Map([
  ["color", "colour"],
  ["colour", "colour"],
  ["setpattern", "pattern"],
  ["pattern", "pattern"],
  ["setcomposition", "pattern"],
  ["sets", "sets"],
  ["availablesets", "sets"],
  ["numberofsets", "sets"],
  ["priceperpiece", "price"],
  ...[
    "image",
    "images",
    "mainimage",
    "imagefile",
    "imagefiles",
    "imagefilename",
    "imagefilenames",
    "colourimages",
    "colorimages",
    "imagereferences",
    "colourimagereferences",
    "colorimagereferences",
  ].map((k) => [k, "imageFile"]),
]);
const numeric = new Set([
  "sku",
  "sets",
  "price",
  "originalPrice",
  "lowStockThreshold",
  "hsnCode",
  "gstRate",
  "isFeatured",
  "isAvailable",
]);
const flags = new Set(["isFeatured", "isAvailable"]);
const key = (text) => text.toLowerCase().replace(/[\s_-]+/g, "");
const limits = {
  maxBytes: 20 * 1024 ** 2,
  maxExpandedBytes: 96 * 1024 ** 2,
  maxEntries: 2048,
  maxRatio: 250,
  maxRows: MAX_ROWS,
  timeoutMs: 45_000,
};

class InputError extends Error {}
const fail = (message) => {
  throw new InputError(message);
};

function readCell(cell, field, warnings) {
  let value = cell.value;
  if (cell.isMerged) throw new Error("Unmerge this cell before importing.");
  if (value && typeof value === "object") {
    if ("formula" in value || "sharedFormula" in value || cell.type === 6) {
      // ExcelJS 3.x omits falsy results from cell.value. cell.result preserves them.
      value = cell.result ?? value.result;
      if (value == null || value === "")
        throw new Error("Formula has no cached result.");
      warnings.push(
        `${cell.address} uses a cached formula result. Check that it is current.`,
      );
    } else if (Array.isArray(value.richText)) {
      value = value.richText.map((run) => run.text).join("");
    } else if (typeof value.text === "string" && value.hyperlink) {
      value = value.text; // Never follow a hyperlink.
    }
  }
  if (value == null) return "";
  if (
    typeof value === "number" &&
    numeric.has(field) &&
    Number.isFinite(value)
  ) {
    if (field === "sku" && !Number.isSafeInteger(value))
      throw new Error("Enter the SKU as text.");
    return String(value);
  }
  if (typeof value === "boolean" && flags.has(field)) return String(value);
  if (typeof value !== "string") throw new Error("Unexpected cell type.");
  return cleanText(value);
}

export function readImportSheet(workbook, maxRows = MAX_ROWS) {
  const matches = workbook.worksheets.filter((s) => key(s.name) === "import");
  if (matches.length !== 1) fail('Expected exactly one sheet named "Import".');
  const sheet = matches[0];
  const warnings = [];
  const info = [];
  const hiddenRows = [];
  if (sheet.state && sheet.state !== "visible")
    warnings.push("The Import sheet is hidden.");
  const columns = new Map();
  const seen = new Set();
  const problems = [];
  sheet.getRow(1).eachCell((cell, col) => {
    let label;
    try {
      label = readCell(cell, "header", warnings);
    } catch (error) {
      problems.push(`${cell.address} - ${error.message}`);
      return;
    }
    if (!label) return;
    const field = aliases.get(key(label)) ?? canonicalHeader(label);
    const known = fields.has(field);
    const identity = known ? field : `other:${key(label)}`;
    if (seen.has(identity))
      problems.push(`Duplicate column "${label}" at ${cell.address}.`);
    seen.add(identity);
    if (known) columns.set(col, field);
    else info.push(`Ignored column "${label}" at ${cell.address}.`);
  });
  const missing = Object.keys(required)
    .filter((k) => !seen.has(k))
    .map((k) => required[k]);
  if (missing.length) problems.push(`Missing columns: ${missing.join(", ")}.`);
  if (problems.length) fail(problems.join(" "));
  const rows = [];
  sheet.eachRow((source, row) => {
    if (source.hidden) hiddenRows.push(row);
    if (row === 1) return;
    const values = {};
    const errors = [];
    const notices = [];
    let populated = false;
    for (const [col, field] of columns) {
      const cell = source.findCell(col);
      try {
        values[field] = cell ? readCell(cell, field, notices) : "";
        if (values[field] !== "") populated = true;
      } catch (error) {
        values[field] = "";
        errors.push(
          `${cell.address} (${required[field] ?? field}) - ${error.message}`,
        );
      }
    }
    if (!populated && !errors.length && !notices.length) return;
    if (rows.length >= maxRows) fail(`Import exceeds ${maxRows} data rows.`);
    rows.push({ row, values, errors, warnings: notices });
  });
  if (!rows.length) fail("The Import sheet has no product rows.");
  if (hiddenRows.length)
    warnings.push(
      `Hidden rows included (${hiddenRows.length}): ${hiddenRows.join(", ")}.`,
    );
  return { columns: [...columns.values()], rows, warnings, info, hiddenRows };
}

// ExcelJS 3.x expands all parts on load. Check their real sizes first,
// including parts outside the Import sheet. No path is written to disk.
async function inspectXlsx(buffer, config) {
  const { default: unzipper } = await import("unzipper");
  const archive = await unzipper.Open.buffer(buffer);
  if (archive.files.length > config.maxEntries)
    fail("Too many files inside the workbook.");
  const names = new Set();
  let total = 0;
  for (const file of archive.files) {
    const path = file.path;
    const parts = path.replace(/\/$/, "").split("/");
    const type = (file.externalFileAttributes >>> 16) & 0xf000;
    if (
      parts.some((p) => !p || p === "." || p === "..") ||
      /[\\:\p{Cc}\uFFFD]/u.test(path) ||
      names.has(path) ||
      file.flags & 1 ||
      ![0, 8].includes(file.compressionMethod) ||
      (type && type !== 0x8000 && type !== 0x4000) ||
      /vbaProject\.bin$/i.test(path)
    ) {
      fail("Unsupported or unsafe XLSX entry.");
    }
    names.add(path);
    if (file.type === "Directory") {
      if (file.uncompressedSize) fail("Invalid workbook directory.");
      continue;
    }
    const cap = Math.max(file.compressedSize, 1) * config.maxRatio;
    if (
      file.uncompressedSize > cap ||
      total + file.uncompressedSize > config.maxExpandedBytes
    ) {
      fail("Workbook expansion exceeds the configured limit.");
    }
    let actual = 0;
    let checksum = 0;
    for await (const chunk of file.stream()) {
      actual += chunk.length;
      total += chunk.length;
      if (
        actual > file.uncompressedSize ||
        actual > cap ||
        total > config.maxExpandedBytes ||
        total > buffer.length * config.maxRatio
      ) {
        fail("Unsafe XLSX expansion or incorrect entry size.");
      }
      checksum = crc32(chunk, checksum);
    }
    if (actual !== file.uncompressedSize || checksum !== file.crc32) {
      fail("A workbook entry is corrupt or truncated.");
    }
  }
  if (!names.has("[Content_Types].xml") || !names.has("xl/workbook.xml")) {
    fail("Invalid XLSX workbook structure.");
  }
}

const invalid =
  "Cannot read this Excel workbook. Save it again as .xlsx and retry.";
const task = "sanwariyas-combined-workbook";

// Confine untrusted XML and ExcelJS parsing to a bounded, short-lived worker.
// Call once per staged workbook. No database, credential or image ZIP access.
export async function parseCombinedWorkbook(buffer, options = {}) {
  const config = { ...limits, ...options };
  for (const [name, value] of Object.entries(config)) {
    if (
      !Object.hasOwn(limits, name) ||
      !Number.isSafeInteger(value) ||
      value < 1
    ) {
      fail(`Invalid workbook limit "${name}".`);
    }
  }
  if (config.maxRows > MAX_ROWS) fail(`Row limit cannot exceed ${MAX_ROWS}.`);
  if (
    !Buffer.isBuffer(buffer) ||
    buffer.length < 4 ||
    buffer.readUInt32LE() !== 0x04034b50
  ) {
    fail("Expected an .xlsx Excel workbook.");
  }
  if (buffer.length > config.maxBytes)
    fail("Workbook exceeds the configured file size.");
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), {
      workerData: { task, config, buffer },
      execArgv: [],
      env: { SHARP_CONCURRENCY: process.env.SHARP_CONCURRENCY || "2" },
      resourceLimits: {
        maxOldGenerationSizeMb: 512,
        maxYoungGenerationSizeMb: 32,
      },
    });
    const timer = setTimeout(
      () => finish(null, "Workbook processing timed out."),
      config.timeoutMs,
    );
    let finished = false;
    function finish(result, error) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      void worker.terminate();
      if (error) reject(new InputError(error));
      else resolve(result);
    }
    worker.once("message", (message) => finish(message.result, message.error));
    worker.once("error", () => finish(null, invalid));
    worker.once("exit", () => finish(null, invalid));
  });
}

if (!isMainThread && workerData?.task === task) {
  try {
    const buffer = Buffer.from(workerData.buffer);
    await inspectXlsx(buffer, workerData.config);
    const { default: ExcelJS } = await import("exceljs");
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(buffer);
    parentPort.postMessage({
      result: readImportSheet(book, workerData.config.maxRows),
    });
  } catch (error) {
    parentPort.postMessage({
      error: error instanceof InputError ? error.message : invalid,
    });
  }
}
