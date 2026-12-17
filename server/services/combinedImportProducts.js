// FILE: server/services/combinedImportProducts.js
// ACTION: NEW
import Product from "../models/Product.js";
import { isDeepStrictEqual } from "node:util";
import { combinedStockReady } from "../utils/combinedImportPlan.js";
import {
  colourKey,
  findSet,
  findColour,
  totalPiecesOfProduct,
} from "../utils/setRules.js";
import { digest } from "./combinedImportStore.js";
import { blockedProducts } from "./combinedImportHolds.js";
import { requireImport } from "./combinedImportStage.js";

const equal = (a, b) => digest(a) === digest(b);
const gallery = (p, name) =>
  p.colourImages?.find((c) => colourKey(c.colour) === colourKey(name));
const copyInventory = (p) => ({
  ...p,
  setConfigs: structuredClone(p?.setConfigs ?? []),
  colourImages: structuredClone(p?.colourImages ?? []),
});
const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

const changedStock = (before, after) => !before ||
  before.stock !== after.stock || !isDeepStrictEqual(before.setConfigs, after.setConfigs);

// Recheck journal snapshots on resume. Never repair an old prepared write
// by guessing a version or clearing a receipt.
export function safeCombinedWrite(before, after, undo, forward) {
  if (!combinedStockReady(before)) return false;
  if (!after) return undo && Boolean(before) && forward?.before === null &&
    isDeepStrictEqual(before, forward.after);
  if (undo && !before) return false;
  if (has(after, "stockReceipt") || !Array.isArray(after.setConfigs) ||
      !Number.isSafeInteger(after.stock) || after.stock < 0 ||
      totalPiecesOfProduct(after) !== after.stock) return false;
  if (before && (!isDeepStrictEqual(before._id, after._id) || before.sku !== after.sku)) return false;
  if (changedStock(before, after))
    return after.stockVersion === (before?.stockVersion ?? 0) + 1;
  return has(before, "stockVersion") === has(after, "stockVersion") &&
    before.stockVersion === after.stockVersion;
}

function finish(p, before, time) {
  p.stock = totalPiecesOfProduct(p);
  requireImport(
    Number.isSafeInteger(p.stock) && p.stock >= 0,
    "Invalid derived stock.",
  );
  requireImport(combinedStockReady(before) && !has(p, "stockReceipt"),
    "Stock recovery or version needs review.");
  if (changedStock(before, p)) p.stockVersion = (before?.stockVersion ?? 0) + 1;
  p.updatedAt = time;
  p.__v = before ? (before.__v ?? 0) + 1 : 0;
  if (!before) p.createdAt = time;
  const doc = new Product(p);
  requireImport(!doc.validateSync(), "Product schema validation failed.");
  return before ? p : { _id: doc._id, ...doc.toObject({ minimize: false }) };
}

export function prepareProduct(before, changes, photos, time = new Date()) {
  requireImport(!["stock", "setConfigs", "stockVersion", "stockReceipt", "_id"]
    .some(k => has(changes.fields, k)), "Invalid import fields.");
  const p = Object.assign(copyInventory(before), changes.fields);
  for (const set of changes.newSets)
    p.setConfigs.push({ ...set, label: "", colours: [] });
  const movements = [];
  for (const change of changes.stockChanges) {
    const { setId, colour, after, action } = change;
    if (action === "preserve") continue;
    const set = findSet(p, setId);
    const line = findColour(set, colour);
    requireImport(
      set && (line?.availableSets ?? null) === change.before,
      "Colour stock changed.",
    );
    if (line) line.availableSets = after;
    else set.colours.push({ colour, availableSets: after });
    movements.push({ setId, colour, before: change.before, after });
  }
  const photo = (name) => {
    requireImport(photos.has(name), "Missing verified image.");
    return photos.get(name);
  };
  const galleries = [];
  for (const { colour, action, imageNames } of changes.imageChanges) {
    if (action === "preserve") continue;
    const images = imageNames.map(photo);
    const line = gallery(p, colour);
    if (line) line.images = images;
    else p.colourImages.push({ colour, images });
    galleries.push(colour);
  }
  const fields = Object.keys(changes.fields);
  if (changes.productImages) {
    p.image = photo(changes.productImages.main);
    p.images = changes.productImages.gallery.map(photo);
    fields.push("image", "images");
  }
  const after = finish(p, before, time);
  requireImport(
    after.stock === changes.totalPieces,
    "Preview stock total differs.",
  );
  return { before, after, time, movements, galleries, fields, conflicts: [] };
}

export async function hasHold(store, product) {
  return (await blockedProducts(store, [product])).has(String(product));
}
async function activity(store, forward, jobId) {
  const product = forward.after._id;
  const since = { $gte: forward.time };
  const lines = new Set();
  const record = (line) => {
    if (!line.setId || !line.colour) lines.add("*");
    else lines.add(JSON.stringify([line.setId, colourKey(line.colour)]));
  };
  const query = {
    product,
    createdAt: since,
    note: { $ne: "Combined import " + jobId },
  };
  for await (const row of store.moves.find(query)) record(row);
  // A settled order predating this import is history. Any later reference
  // still matters, even if the order has settled or its quantity now matches.
  const blocked = await blockedProducts(store, [product], (item, order) => {
    if (String(item.product) !== String(product)) return;
    if (
      forward.before &&
      order.createdAt instanceof Date && order.createdAt < forward.time &&
      order.updatedAt instanceof Date && order.updatedAt < forward.time
    )
      return;
    record(item);
  });
  if (blocked.size) lines.add("*");
  for await (const q of store.quotes.find({
    "checkoutItems.productId": String(product),
  })) {
    if (
      forward.before &&
      q.createdAt < forward.time &&
      q.updatedAt < forward.time
    )
      continue;
    for (const item of q.checkoutItems)
      if (item.productId === String(product)) record(item);
  }
  if (
    !forward.before &&
    ((await store.db
      .collection("wishlists")
      .findOne({ "products.product": product })) ||
      (await store.db.collection("inquiries").findOne({ product })))
  )
    lines.add("*");
  return lines;
}

export async function prepareRollback(store, forward, jobId) {
  const { before: original, after: imported } = forward;
  const before = await store.products.findOne({ _id: imported._id });
  const conflicts = [],
    movements = [];
  const time = new Date();
  const skip = (message) => ({
    conflicts: [...conflicts, message],
    skip: true,
  });
  if (!before || before.sku !== imported.sku)
    return skip("Product is missing or reassigned.");
  if (![before, imported, original].every(combinedStockReady))
    return skip("Stock recovery or version needs review. Rollback skipped.");
  // Equal balances do not prove that no stock writer intervened.
  if (changedStock(original, imported) && before.stockVersion !== imported.stockVersion)
    return skip("Stock version changed after import. Rollback skipped.");
  const touched = await activity(store, forward, jobId);
  if (!original) {
    if (!equal(before, imported) || touched.size)
      return skip("New product has subsequent activity.");
    for (const m of forward.movements)
      movements.push({ ...m, before: m.after, after: null });
    return { before, after: null, movements, time, conflicts };
  }
  const p = copyInventory(before);
  const added = new Set(
    imported.setConfigs
      .filter((s) => !findSet(original, s.setId))
      .map((s) => s.setId),
  );
  const blocked = new Set();
  const unsafe = (m) =>
    touched.has("*") ||
    touched.has(JSON.stringify([m.setId, colourKey(m.colour)]));
  for (const id of added) {
    if (
      !equal(findSet(p, id), findSet(imported, id)) ||
      forward.movements.some((m) => m.setId === id && unsafe(m))
    )
      blocked.add(id);
  }
  const retained = new Set();
  for (const m of forward.movements) {
    const { setId, colour } = m;
    const set = findSet(p, setId);
    const line = findColour(set, colour);
    const expected = findSet(imported, setId);
    if (
      blocked.has(setId) ||
      unsafe(m) ||
      !line ||
      line.availableSets !== m.after ||
      !equal(set.sizes, expected.sizes) ||
      set.piecesPerSet !== expected.piecesPerSet
    ) {
      conflicts.push(
        `Set ${setId}, ${colour} has changed or has order activity.`,
      );
      retained.add(colour);
      continue;
    }
    if (m.before === null) set.colours = set.colours.filter((c) => c !== line);
    else line.availableSets = m.before;
    movements.push({ setId, colour, before: m.after, after: m.before });
  }
  // An admin may have emptied a new set after import. Preserve it on conflict.
  p.setConfigs = p.setConfigs.filter(
    (s) => !added.has(s.setId) || blocked.has(s.setId) || s.colours.length,
  );
  for (const name of forward.galleries) {
    const current = gallery(p, name);
    const prior = gallery(original, name);
    const laterUse = p.setConfigs.some(
      (s) =>
        findColour(s, name) && !findColour(findSet(original, s.setId), name),
    );
    if (
      retained.has(name) ||
      laterUse ||
      !equal(current, gallery(imported, name))
    ) {
      conflicts.push(`Preserved later gallery or stock for ${name}.`);
    } else if (prior) current.images = [...prior.images];
    else p.colourImages = p.colourImages.filter((c) => c !== current);
  }
  for (const field of forward.fields) {
    if (
      !equal(p[field], imported[field]) ||
      has(p, field) !== has(imported, field)
    ) {
      conflicts.push(`Preserved later change to ${field}.`);
    } else if (has(original, field)) p[field] = original[field];
    else delete p[field];
  }
  if (equal(p, before)) return skip("No safe changes remain.");
  return { before, after: finish(p, before, time), movements, time, conflicts };
}
