// FILE: server/utils/combinedImportPlan.js
// ACTION: NEW
import { isDeepStrictEqual } from "node:util";
import { validateRow } from "./bulkImportRules.js";
import {
  colourKey,
  hasSetConfigs,
  normaliseColour,
  totalPiecesOfProduct,
} from "./setRules.js";
import {
  assignSetIds,
  checkImageReferences,
  cleanText,
  MAX_ROWS,
  parseImageNames,
  parseSetPattern,
  parseSets,
  skuKey,
} from "./combinedImportRules.js";

const details = [
  "name",
  "description",
  "price",
  "category",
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
// A receipt owns the entire product, including its other colours. Use raw
// catalogue documents so a missing legacy version stays distinct from null.
export function combinedStockReady(p) {
  return !p || (!Object.hasOwn(p, "stockReceipt") &&
    (!Object.hasOwn(p, "stockVersion") ||
      (Number.isSafeInteger(p.stockVersion) && p.stockVersion > 0 &&
        p.stockVersion < Number.MAX_SAFE_INTEGER)));
}

const supplied = (v) => v !== undefined && v !== null && v !== "";
const colourId = (c) => colourKey(cleanText(c));
const collect = (map, key, value) => {
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(value);
};

function readRows(rows) {
  const groups = new Map();
  const byRow = new Map();
  for (const source of [...rows].sort((a, b) => a.row - b.row)) {
    const { row, values } = source;
    if (!Number.isSafeInteger(row) || row < 2 || byRow.has(row)) {
      throw new Error("Invalid or repeated Excel row number.");
    }
    const sku = skuKey(values.sku);
    const line = {
      row,
      sku,
      values,
      errors: [...source.errors],
      warnings: [...source.warnings],
      colour: normaliseColour(values.colour),
      imageNames: [],
    };
    if (!sku) line.errors.push("SKU is required.");
    if (!line.colour) line.errors.push("Colour is required.");
    if (line.colour.length > 40)
      line.errors.push("Colour exceeds 40 characters.");
    for (const [name, parser, value] of [
      ["pattern", parseSetPattern, values.pattern],
      ["availableSets", parseSets, values.sets],
      ["imageNames", parseImageNames, values.imageFile],
    ]) {
      try {
        line[name] = parser(value);
      } catch (error) {
        line.errors.push(error.message);
      }
    }
    if (!values.imageFile) line.warnings.push("No colour image supplied.");
    byRow.set(row, line);
    // Rows without a usable SKU must not attach to a neighbouring product.
    collect(groups, sku || row, line);
  }
  return { groups, byRow };
}

function checkDetails(lines, current) {
  const first = lines[0];
  const seen = new Map();
  for (const line of lines) {
    if (line.colour) {
      const key = colourId(line.colour);
      const previous = seen.get(key);
      if (previous) {
        line.errors.push(
          `Duplicate colour "${line.colour}" on rows ${previous} and ${line.row}.`,
        );
      } else seen.set(key, line.row);
    }
    if (line === first) continue;
    for (const field of details) {
      const value = line.values[field];
      if (!supplied(value)) continue;
      if (!supplied(first.values[field])) {
        line.errors.push(
          `Enter ${field} on the first SKU row (row ${first.row}).`,
        );
      } else if (first.values[field] !== value) {
        line.errors.push(
          `Conflicting ${field} on rows ${first.row} and ${line.row}.`,
        );
      }
    }
  }

  // Resolve required fields for validation, but never write fallback values.
  const input = { sku: first.sku };
  for (const field of details) {
    if (supplied(first.values[field])) input[field] = first.values[field];
  }
  if (current) {
    for (const field of [
      "name",
      "description",
      "price",
      "category",
      "slug",
      "originalPrice",
    ]) {
      if (!supplied(input[field]) && supplied(current[field]))
        input[field] = String(current[field]);
    }
  }
  const photo = lines.find((line) => line.imageNames.length)?.imageNames[0];
  if (photo) input.image = photo;
  const { data, errors } = validateRow(input);
  for (const message of errors) {
    // CSV requires a main image on every row. Combined imports require one
    // real image anywhere in a NEW SKU, and accept image-free updates.
    if (!photo && message === "image (main image file name) is required") {
      if (!current)
        first.errors.push("A new product needs at least one colour image.");
      continue;
    }
    first.errors.push(message);
  }
  const fields = current ? {} : { sku: data.sku, slug: data.slug };
  for (const field of details) {
    if (!supplied(first.values[field])) continue;
    const value = data[field];
    if (
      value === undefined ||
      (typeof value === "number" &&
        (!Number.isFinite(value) || value > Number.MAX_SAFE_INTEGER))
    ) {
      first.errors.push(`Invalid value for ${field}.`);
      continue;
    }
    if (!current || !isDeepStrictEqual(current[field], value))
      fields[field] = value;
  }
  return { fields, slug: data.slug };
}

// Read-only lookup. A colour has one spelling and gallery across all sets.
function catalogue(current) {
  const names = new Map();
  const galleries = new Map();
  const stock = new Map();
  const record = (colour) => {
    const k = colourId(colour);
    if (!k || (names.has(k) && names.get(k) !== colour)) {
      throw new Error(
        "Existing colour spellings conflict. Review the product.",
      );
    }
    names.set(k, colour);
    return k;
  };
  for (const set of current?.setConfigs ?? []) {
    const colours = new Map();
    stock.set(set.setId, colours);
    if (
      !Number.isSafeInteger(set.piecesPerSet) ||
      set.piecesPerSet < 1 ||
      !set.sizes?.length ||
      set.sizes.reduce((n, s) => n + s.qty, 0) !== set.piecesPerSet
    ) {
      throw new Error("Existing set composition needs review.");
    }
    for (const c of set.colours ?? []) {
      const k = record(c.colour);
      if (
        colours.has(k) ||
        !Number.isSafeInteger(c.availableSets) ||
        c.availableSets < 0
      ) {
        throw new Error("Existing colour stock needs review.");
      }
      colours.set(k, c.availableSets);
    }
  }
  for (const entry of current?.colourImages ?? []) {
    const k = record(entry.colour);
    if (galleries.has(k))
      throw new Error("Existing colour galleries need review.");
    galleries.set(k, entry.images ?? []);
  }
  return { names, galleries, stock };
}

function previewChanges(lines, current, fields, reserved, options) {
  const { names, galleries, stock } = catalogue(current);
  const ids = assignSetIds(lines, current?.setConfigs, reserved);
  const newSets = [];
  const stockChanges = [];
  const imageChanges = [];
  let totalPieces = totalPiecesOfProduct(current);
  let totalSets = 0;
  let omitted = 0;
  for (const colours of stock.values()) {
    omitted += colours.size;
    for (const qty of colours.values()) totalSets += qty;
  }
  for (const line of lines) {
    const { pattern, imageNames, row } = line;
    const setId = ids.get(pattern.key);
    const k = colourId(line.colour);
    const colour = names.get(k) ?? line.colour;
    if (!stock.has(setId)) {
      newSets.push({
        setId,
        sizes: pattern.sizes,
        piecesPerSet: pattern.piecesPerSet,
      });
      stock.set(setId, new Map());
      if (current)
        line.warnings.push(
          `New pattern creates set ${setId}. Check for typing errors.`,
        );
    }
    const before = stock.get(setId).get(k) ?? null;
    if (before !== null) omitted--;
    const after =
      before === null || options.overwriteStock ? line.availableSets : before;
    const delta = after - (before ?? 0);
    totalPieces += delta * pattern.piecesPerSet;
    totalSets += delta;
    const pieces = after * pattern.piecesPerSet;
    if (![totalPieces, totalSets, pieces].every(Number.isSafeInteger)) {
      throw new Error(`Unsafe stock total at row ${row}.`);
    }
    const action =
      before === null ? "add" : before === after ? "preserve" : "update";
    stockChanges.push({
      row,
      setId,
      colour,
      before,
      supplied: line.availableSets,
      after,
      pieces,
      action,
    });
    const existingImages = galleries.get(k)?.length ?? 0;
    const imageAction = !imageNames.length
      ? "preserve"
      : !existingImages
        ? "add"
        : options.replaceImages
          ? "replace"
          : "preserve";
    imageChanges.push({
      row,
      colour,
      existingImages,
      action: imageAction,
      imageNames,
    });
    if (before === null && names.has(k)) {
      line.warnings.push(
        `${colour} in set ${setId} has separate stock and shares its colour gallery.`,
      );
    }
  }
  const hasPhotos =
    current?.image ||
    current?.images?.length ||
    [...galleries.values()].some((list) => list.length);
  const firstPhotos = lines.map((line) => line.imageNames[0]).filter(Boolean);
  const productImages =
    !hasPhotos && firstPhotos.length
      ? { main: firstPhotos[0], gallery: firstPhotos.slice(1, 5) }
      : null;
  return {
    fields,
    newSets,
    stockChanges,
    imageChanges,
    productImages,
    omitted,
    totalSets,
    totalPieces,
  };
}

function finish(group) {
  const { lines, sku, changes, conflicts } = group;
  const rejected = lines.some((line) => line.errors.length);
  let status;
  if (rejected) status = "rejected-SKU-group";
  else if (conflicts.length) status = "skipped-conflict";
  else if (!group.current) status = "will-create";
  else if (
    Object.keys(changes.fields).length ||
    changes.productImages ||
    changes.stockChanges.some((c) => c.action !== "preserve") ||
    changes.imageChanges.some((c) => c.action !== "preserve")
  )
    status = "will-update";
  else status = "unchanged";
  return {
    sku,
    status,
    rowNumbers: lines.map((line) => line.row),
    rows: lines.map(({ row, errors, warnings }) => ({
      row,
      status: errors.length ? "invalid" : status,
      errors,
      warnings,
    })),
    conflicts,
    // Invalid or unsafe groups have no executable change set.
    changes: rejected || conflicts.length ? null : changes,
  };
}

// Snapshot inputs only. products must cover normalized SKU matches and all
// potential slug owners, including products without an SKU. History comes
// from the caller, not the workbook. Never treat this preview as a commit.
export function buildCombinedPlan(
  sheet,
  {
    mode = "create",
    overwriteStock = false,
    replaceImages = false,
    products = [],
    entries = [],
    reservedIdsBySku = new Map(),
    activeReservations = [],
    changedSkus = [],
  } = {},
) {
  if (
    !["create", "update"].includes(mode) ||
    typeof overwriteStock !== "boolean" ||
    typeof replaceImages !== "boolean"
  ) {
    throw new Error("Invalid import mode or overwrite options.");
  }
  if (!sheet.rows.length || sheet.rows.length > MAX_ROWS)
    throw new Error("Invalid row count.");
  if (!(reservedIdsBySku instanceof Map))
    throw new Error("Expected a map of reserved set IDs.");
  const options = { mode, overwriteStock, replaceImages };
  const reservations = new Set(Array.from(activeReservations, skuKey));
  const changed = new Set(Array.from(changedSkus, skuKey));
  const reserved = new Map();
  for (const [sku, ids] of reservedIdsBySku) {
    if (!Array.isArray(ids) && !(ids instanceof Set))
      throw new Error("Invalid set ID history.");
    for (const id of ids) collect(reserved, skuKey(sku), id);
  }
  const existing = new Map();
  const owners = new Map();
  for (const product of products) {
    if (product.sku) collect(existing, skuKey(product.sku), product);
    if (product.slug)
      collect(owners, cleanText(product.slug).toLowerCase(), product);
  }
  const { groups, byRow } = readRows(sheet.rows);
  const imageIssues = checkImageReferences(entries, byRow.values());
  for (const issue of imageIssues) {
    for (const row of issue.rows) byRow.get(row).errors.push(issue.message);
  }
  const plans = [];
  const slugs = new Map();
  for (const lines of groups.values()) {
    const first = lines[0];
    const { sku } = first;
    const matches = existing.get(sku) ?? [];
    const current = matches[0];
    const group = { sku, lines, current, conflicts: [] };
    plans.push(group);
    if (matches.length > 1)
      first.errors.push("Multiple saved products match this normalized SKU.");
    if (current && mode === "create")
      first.errors.push("SKU already exists in create mode.");
    if (!combinedStockReady(current))
      group.conflicts.push("Stock recovery or version needs review. Product unchanged.");
    if (current && !hasSetConfigs(current)) {
      group.conflicts.push(
        "Legacy product preserved. Automatic conversion is disabled.",
      );
    }
    if (changed.has(sku))
      group.conflicts.push("Product changed after preview. Check it again.");
    const { fields, slug } = checkDetails(lines, current);
    if (slug && (!current || supplied(fields.slug))) {
      if (owners.get(slug)?.some((owner) => owner !== current)) {
        first.errors.push(`Slug "${slug}" already belongs to another product.`);
      }
      if (slugs.has(slug)) {
        const earlier = slugs.get(slug);
        const message = `Slug "${slug}" conflicts on rows ${earlier.row} and ${first.row}.`;
        earlier.errors.push(message);
        first.errors.push(message);
      } else slugs.set(slug, first);
    }
    if (lines.some((line) => line.errors.length) || group.conflicts.length)
      continue;
    try {
      group.changes = previewChanges(
        lines,
        current,
        fields,
        reserved.get(sku),
        options,
      );
      if (
        reservations.has(sku) &&
        group.changes.stockChanges.some((c) => c.action === "update")
      ) {
        group.conflicts.push(
          "Active order reservation. Stock overwrite skipped.",
        );
      }
    } catch (error) {
      first.errors.push(error.message);
    }
  }
  const results = plans.map(finish);
  const totals = {
    products: 0,
    sets: 0,
    pieces: 0,
    newConfigurations: 0,
    colourRows: 0,
    imageReferences: 0,
  };
  for (const { changes: c } of results) {
    if (!c) continue;
    totals.products++;
    totals.sets += c.totalSets;
    totals.pieces += c.totalPieces;
    totals.newConfigurations += c.newSets.length;
    totals.colourRows += c.stockChanges.length;
    totals.imageReferences += c.imageChanges.reduce(
      (sum, change) => sum + change.imageNames.length,
      0,
    );
  }
  if (!Number.isSafeInteger(totals.pieces))
    throw new Error("Combined piece total is too large.");
  return {
    options,
    groups: results,
    totals,
    imageIssues,
    warnings: [
      ...sheet.warnings,
      ...imageIssues.filter((i) => i.level === "warning").map((i) => i.message),
    ],
    info: [...sheet.info],
    hiddenRows: [...sheet.hiddenRows],
  };
}
