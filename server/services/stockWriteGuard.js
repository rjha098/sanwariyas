// server/services/stockWriteGuard.js
import Product from "../models/Product.js";

// Use the original lean snapshot. Legacy fields can be absent. An explicit
// null, array or invalid version must never match a missing version.
const same = (p, key) => Object.hasOwn(p, key)
  ? { $eq: ["$" + key, { $literal: p[key] }] }
  : { $eq: [{ $type: "$" + key }, "missing"] };

const count = n => Number.isSafeInteger(n) && n >= 0;

export function productConflict() {
  return Object.assign(new Error(
    "Product changed or stock recovery is in progress. Refresh and retry."
  ), { statusCode: 409 });
}

// Match the database snapshot, including fields hidden on the public model.
export function productWriteFilter(p, until) {
  if (Object.hasOwn(p, "stockReceipt") ||
      (Object.hasOwn(p, "stockVersion") && (!count(p.stockVersion) ||
        p.stockVersion < 1 || p.stockVersion >= Number.MAX_SAFE_INTEGER)) ||
      (Object.hasOwn(p, "setConfigs") && !Array.isArray(p.setConfigs)) ||
      (p.stock != null && !count(p.stock))) throw productConflict();

  const checks = ["sku", "stock", "stockVersion", "setConfigs", "zohoItemId",
    "updatedAt", "__v"].map(key => same(p, key));
  if (until !== undefined) {
    if (!(until instanceof Date) || !Number.isFinite(+until)) throw productConflict();
    checks.push({ $lt: ["$$NOW", { $literal: until }] },
      { $eq: ["$$ROOT", { $literal: p }] });
  }
  return { stockReceipt: { $exists: false }, $expr: { $and: checks } };
}

async function commit(p, stock, condition, fields = {}, pull) {
  const version = p.stockVersion;
  if (Object.hasOwn(p, "stockReceipt") || !count(stock) ||
      (Object.hasOwn(p, "stockVersion") &&
        (!count(version) || version < 1 || version >= Number.MAX_SAFE_INTEGER)))
    return false;

  const result = await Product.collection.updateOne({
    _id: p._id,
    stockReceipt: { $exists: false },
    $expr: { $and: [
      same(p, "sku"), same(p, "stock"), same(p, "stockVersion"), condition,
    ] },
  }, {
    $set: { ...fields, stock, stockVersion: (version ?? 0) + 1 },
    ...(pull ? { $pull: pull } : {}),
    $currentDate: { updatedAt: true },
  }, { writeConcern: { w: "majority", j: true } });
  return result.acknowledged && result.modifiedCount === 1;
}

export async function writePieceStock(p, stock) {
  if (p.stock != null && !count(p.stock)) return false;
  return commit(p, stock, { $or: [
    { $eq: [{ $type: "$setConfigs" }, "missing"] },
    { $eq: ["$setConfigs", { $literal: [] }] },
  ] });
}

export async function writeSetColours(p, index, colours, removeImage) {
  if (!Number.isSafeInteger(index) || index < 0 || !Array.isArray(p.setConfigs) ||
      !p.setConfigs[index] || !Array.isArray(colours)) return false;
  let total = 0;
  for (const [i, s] of p.setConfigs.entries()) {
    if (!count(s?.piecesPerSet) || !s.piecesPerSet || !Array.isArray(s.colours))
      return false;
    for (const c of i === index ? colours : s.colours) {
      if (!count(c?.availableSets)) return false;
      total += c.availableSets * s.piecesPerSet;
    }
  }
  return commit(p, total, same(p, "setConfigs"),
    { ["setConfigs." + index + ".colours"]: colours },
    removeImage ? { colourImages: { colour: removeImage } } : undefined);
}
