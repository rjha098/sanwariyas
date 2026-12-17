// FILE: server/services/inventoryService.js
// SKU-wise stock: list, low-stock alerts, manual changes, CSV bulk updates and
// a full movement history. Product.stock === null means "not tracked".

import mongoose from "mongoose";
import { parse } from "csv-parse/sync";
import Product from "../models/Product.js";
import StockMovement from "../models/StockMovement.js";
import { isStockMasterZoho } from "./zohoService.js";
import { writePieceStock } from "./stockWriteGuard.js";
import Notification from "../models/Notification.js";

const fail = (message, statusCode = 400) => {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
};

// "50", "+50", "-20" → number; anything else → null
const parseSignedInteger = (value) => {
  const text = String(value ?? "")
    .trim()
    .replace(/,/g, "");
  return /^[+-]?\d+$/.test(text) ? parseInt(text, 10) : null;
};

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Best-effort: history must never block a stock change.
export const notifyIfLowStock = async (product, before, after) => {
  if (
    typeof after !== "number" ||
    typeof before !== "number" ||
    after >= before
  )
    return;
  const p = await Product.findById(product._id)
    .select("lowStockThreshold name sku")
    .lean();
  if (!p) return;
  const threshold =
    typeof p.lowStockThreshold === "number" ? p.lowStockThreshold : 5;
  const outOfStock = after === 0 && before > 0;
  const crossedLow = before > threshold && after <= threshold && after > 0;
  if (!outOfStock && !crossedLow) return; // only on crossing, so no repeat spam
  await Notification.create({
    isGlobalAdmin: true,
    type: "system",
    title: outOfStock ? "Out of stock" : "Low stock",
    message: `${p.name}${p.sku ? ` (${p.sku})` : ""}: ${after} left${outOfStock ? "" : ` (alert level ${threshold})`}.`,
    link: "/operations-center",
  });
};

export const logMovement = async ({
  product,
  type,
  before,
  after,
  note = "",
  actor = "system",
}) => {
  try {
    await StockMovement.create({
      product: product._id,
      sku: product.sku || "",
      productName: product.name || "",
      type,
      before: before ?? null,
      after: after ?? null,
      change:
        typeof before === "number" && typeof after === "number"
          ? after - before
          : 0,
      note: String(note).slice(0, 300),
      actor: String(actor),
    });
  } catch (error) {
    console.error("Stock movement log failed:", error.message);
  }
  try {
    await notifyIfLowStock(product, before, after);
  } catch (error) {
    console.error("Low-stock notification failed:", error.message);
  }
};
export const getInventory = async ({
  page = 1,
  limit = 25,
  search = "",
  filter = "all",
} = {}) => {
  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 25));

  const query = {};
  if (search) {
    const rx = new RegExp(escapeRegex(search.trim()), "i");
    query.$or = [{ name: rx }, { sku: rx }, { category: rx }];
  }
  const lowExpr = {
    $and: [
      { $isNumber: "$stock" },
      { $gt: ["$stock", 0] },
      { $lte: ["$stock", { $ifNull: ["$lowStockThreshold", 5] }] },
    ],
  };
  if (filter === "low") query.$expr = lowExpr;
  else if (filter === "out") query.stock = 0;
  else if (filter === "untracked") query.stock = null;
  else if (filter === "in") query.stock = { $gt: 0 };

  const [total, products, summaryRows] = await Promise.all([
    Product.countDocuments(query),
    Product.find(query)
      .select(
        "name sku category image stock lowStockThreshold isAvailable updatedAt",
      )
      .sort({ updatedAt: -1 })
      .skip((pageNum - 1) * limitNum)
      .limit(limitNum)
      .lean(),
    Product.aggregate([
      {
        $group: {
          _id: null,
          total: { $sum: 1 },
          out: { $sum: { $cond: [{ $eq: ["$stock", 0] }, 1, 0] } },
          untracked: { $sum: { $cond: [{ $eq: ["$stock", null] }, 1, 0] } },
          low: { $sum: { $cond: [lowExpr, 1, 0] } },
        },
      },
    ]),
  ]);

  const summary = summaryRows[0] || { total: 0, out: 0, untracked: 0, low: 0 };
  return {
    products,
    summary: {
      total: summary.total,
      out: summary.out,
      untracked: summary.untracked,
      low: summary.low,
    },
    pagination: {
      total,
      page: pageNum,
      limit: limitNum,
      pages: Math.ceil(total / limitNum),
    },
  };
};

// mode "set"    → stock becomes `value` (also starts tracking an untracked product)
// mode "adjust" → stock changes by `value` (+/-), only for tracked products

export const changeStock = async ({
  productId,
  expectedSku,
  mode,
  value,
  note = "",
  actor = "admin",
  type,
}) => {
  if (!mongoose.Types.ObjectId.isValid(productId))
    throw fail("Invalid product id.");
  const amount = Number(value);
  if (!Number.isSafeInteger(amount)) throw fail("Quantity must be a whole number.");
  const product = await Product.findById(productId)
    .select("sku name stock setConfigs +stockVersion +stockReceipt")
    .lean();
  if (!product) throw fail("Product not found.", 404);
  if (expectedSku !== undefined && product.sku !== expectedSku)
    throw fail("Product SKU changed. Refresh inventory.", 409);
  if (product.setConfigs?.length) {
    throw fail(
      "This product uses set and colour stock. Change the available sets per colour in the Colour-wise Inventory section.",
      409,
    );
  }
  // Zoho is the stock master: a Zoho-linked product (has SKU) can't be edited manually.
  if (isStockMasterZoho()) {
    if (product.sku) {
      throw fail(
        "Stock for this product is managed by Zoho Inventory. Change it in Zoho and run a sync.",
        409,
      );
    }
  }

  const before = product.stock ?? null;
  let after;
  if (mode === "set") {
    if (amount < 0) throw fail("Stock cannot be negative.");
    after = amount;
  } else if (mode === "adjust") {
    if (amount === 0) throw fail("Adjustment cannot be zero.");
    if (typeof before !== "number")
      throw fail("Stock is not tracked for this product - use 'set' to start tracking.");
    after = before + amount;
    if (after < 0) throw fail("Not enough stock. Current stock is " + before + ".");
  } else {
    throw fail("mode must be 'set' or 'adjust'.");
  }
  if (!await writePieceStock(product, after))
    throw fail("Stock changed, is under recovery or needs review. Refresh inventory.", 409);
  await logMovement({
    product, type: type || (mode === "set" ? "manual_set" : "manual_adjust"),
    before, after, note, actor,
  });
  return { productId, before, after };
};

export const getHistory = async ({ productId, page = 1, limit = 30 }) => {
  if (!mongoose.Types.ObjectId.isValid(productId))
    throw fail("Invalid product id.");
  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 30));
  const [total, movements] = await Promise.all([
    StockMovement.countDocuments({ product: productId }),
    StockMovement.find({ product: productId })
      .sort({ createdAt: -1 })
      .skip((pageNum - 1) * limitNum)
      .limit(limitNum)
      .lean(),
  ]);
  return {
    movements,
    pagination: {
      total,
      page: pageNum,
      limit: limitNum,
      pages: Math.ceil(total / limitNum),
    },
  };
};

// CSV columns: sku + (stock | delta). "stock" sets an exact quantity,
// "delta" adds / removes. Each row is applied independently.
export const bulkStockFromCsv = async (csvBuffer, actor = "admin") => {
  let rows;
  try {
    rows = parse(csvBuffer, {
      columns: (header) =>
        header.map((h) =>
          String(h)
            .replace(/^\uFEFF/, "")
            .trim()
            .toLowerCase(),
        ),
      skip_empty_lines: true,
      trim: true,
      bom: true,
      relax_column_count: true,
    });
  } catch (error) {
    throw fail(`CSV could not be read: ${error.message}`);
  }
  if (!rows.length) throw fail("CSV has no data rows.");
  if (rows.length > 5000) throw fail("CSV has more than 5000 rows.");
  if (!("sku" in rows[0]) || !("stock" in rows[0] || "delta" in rows[0]))
    throw fail(
      "CSV needs a 'sku' column and a 'stock' (exact) or 'delta' (+/-) column.",
    );

  const results = [];
  let updated = 0;
  for (let i = 0; i < rows.length; i++) {
    const rowNumber = i + 2; // header is row 1
    const sku = String(rows[i].sku || "")
      .trim()
      .toUpperCase();
    const hasStock = String(rows[i].stock ?? "").trim() !== "";
    const hasDelta = String(rows[i].delta ?? "").trim() !== "";
    try {
      if (!sku) throw fail("sku is empty");
      if (hasStock === hasDelta)
        throw fail("fill exactly one of stock / delta");
      const raw = hasStock ? rows[i].stock : rows[i].delta;
      const signed = parseSignedInteger(raw);
      if (signed === null) throw fail("quantity must be a whole number");
      const product = await Product.findOne({ sku }).select("_id").lean();
      if (!product) throw fail(`no product with sku ${sku}`);
      await changeStock({
        productId: product._id,
        expectedSku: sku,
        mode: hasStock ? "set" : "adjust",
        value: signed,
        note: "CSV stock update",
        actor,
        type: hasStock ? "csv_set" : "csv_adjust",
      });
      updated++;
      results.push({ row: rowNumber, sku, status: "updated" });
    } catch (error) {
      results.push({
        row: rowNumber,
        sku,
        status: "failed",
        message: error.message,
      });
    }
  }
  return {
    total: rows.length,
    updated,
    failed: rows.length - updated,
    results,
  };
};
