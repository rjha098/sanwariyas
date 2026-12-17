// FILE: server/services/bulkImportStock.js
// Only for the legacy product CSV importer. Call before assigning CSV fields.

function supplied(value) {
  return value != null && !(typeof value === "string" && value.trim() === "");
}

export function bulkStockConflict(product, stock) {
  if (!supplied(stock)) return null;
  if (!Number.isSafeInteger(stock) || stock < 0)
    return "Stock must be a non-negative safe integer.";
  if (!product) return null;
  const v = product.stockVersion;
  if (product.stockReceipt !== undefined ||
      (v !== undefined && (!Number.isSafeInteger(v) || v < 1 || v >= Number.MAX_SAFE_INTEGER)))
    return "Stock recovery or a stock version conflict needs review.";

  const sets = product.setConfigs;
  if (
    product.isSelected?.("setConfigs") === false ||
    (sets !== undefined && !Array.isArray(sets))
  ) {
    return "Cannot verify this product's set inventory. Review it before importing stock.";
  }
  if (!sets?.length) return null;

  return "This product uses set inventory. Leave Stock blank or update its sets in Colour-wise Inventory.";
}

export function guardBulkStockSave(product, fields) {
  if (!Object.hasOwn(fields, "stock")) return;

  // A blank cell means no stock change. An explicit zero is a stock change.
  if (!supplied(fields.stock)) {
    delete fields.stock;
    return;
  }

  const reason = bulkStockConflict(product, fields.stock);
  if (reason) throw new Error(reason);

  // Mongoose merges these conditions into the existing document's save.
  // Compare the stored stock, including a missing field masked by a default.
  const version = product.stockVersion;
  const absent = product.stock === undefined || product.$isDefault?.("stock");
  const match = {
    stockReceipt: { $exists: false },
    $expr: { $and: [
      version === undefined ? { $eq: [{ $type: "$stockVersion" }, "missing"] }
        : { $eq: ["$stockVersion", version] },
      absent ? { $eq: [{ $type: "$stock" }, "missing"] }
        : { $eq: ["$stock", { $literal: product.stock }] },
      { $or: [{ $eq: [{ $type: "$setConfigs" }, "missing"] },
        { $eq: ["$setConfigs", { $literal: [] }] }] },
    ] },
    stock:
      product.stock === undefined || product.$isDefault?.("stock")
        ? { $exists: false }
        : { $eq: product.stock },
    $or: [{ setConfigs: { $exists: false } }, { setConfigs: { $size: 0 } }],
  };

  if (absent || product.stock !== fields.stock)
    fields.stockVersion = (version ?? 0) + 1;
  if (product.updatedAt instanceof Date) {
    match.updatedAt = new Date(product.updatedAt.getTime());
  }

  product.$where =
    product.$where == null ? match : { $and: [product.$where, match] };
}
