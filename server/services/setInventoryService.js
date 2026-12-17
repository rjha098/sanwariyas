// FILE: server/services/setInventoryService.js
// Set composition + colour-wise inventory.
// Source of truth: Product.setConfigs[].colours[].availableSets (sets are the ordering unit).
// Product.stock is only a cached TOTAL of pieces, recomputed from that source after every
// change, so set, colour, size and piece counts can never drift apart.

import crypto from "crypto";
import ExcelJS from "exceljs";
import Product from "../models/Product.js";
import StockMovement from "../models/StockMovement.js";
import SetImportBatch from "../models/SetImportBatch.js";
import { productWriteFilter, writeSetColours, productConflict } from "./stockWriteGuard.js";
import Notification from "../models/Notification.js";
import {
  DEFAULT_LOW_STOCK_SETS,
  colourKey,
  compositionLabel,
  findColour,
  findSet,
  hasSetConfigs,
  normaliseColour,
  normaliseSetId,
  normaliseSize,
  stockStatus,
  toWholeNumber,
  totalPiecesOfProduct,
  totalSetsOf,
  validateComposition,
} from "../utils/setRules.js";

const fail = (message, statusCode = 400) => {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
};

const MAX_IMPORT_ROWS = 20000;
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const PREVIEW_TTL_MS = 30 * 60 * 1000;
const MAX_PREVIEWS = 20;
const MAX_COLOUR_IMAGES = 8;
const SHEET_COMPOSITION = "Set Composition";
const SHEET_STOCK = "Colour Stock";

const escapeRegex = (text) =>
  String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// ───────────────────────── derived stock + movements ─────────────────────────

// Build a fresh stage for each update. Sum pieces across every set and colour.
const derivedStockStage = () => ({
  $set: {
    stock: {
      $sum: {
        $map: {
          input: "$setConfigs",
          as: "s",
          in: {
            $multiply: [
              "$$s.piecesPerSet",
              { $sum: "$$s.colours.availableSets" },
            ],
          },
        },
      },
    },
  },
});

const writableVersion = () => ({ $or: [
  { $eq: [{ $type: "$stockVersion" }, "missing"] },
  { $cond: [{ $isNumber: "$stockVersion" }, { $and: [
    { $gt: ["$stockVersion", 0] }, { $lt: ["$stockVersion", Number.MAX_SAFE_INTEGER] },
    { $eq: [{ $mod: ["$stockVersion", 1] }, 0] },
  ] }, false] },
] });
const nextStockVersion = () => ({ $add: [{ $ifNull: ["$stockVersion", 0] }, 1] });

export const syncDerivedStock = productId => Product.updateOne(
  { _id: productId, "setConfigs.0": { $exists: true },
    stockReceipt: { $exists: false }, $expr: writableVersion() },
  [derivedStockStage(), { $set: { stockVersion: nextStockVersion() } }],
  { updatePipeline: true },
);

export const notifyColourLowStock = async (product, setId, colour, before, after) => {
  if (
    typeof before !== "number" ||
    typeof after !== "number" ||
    after >= before
  )
    return;
  const threshold =
    typeof product.lowStockSets === "number"
      ? product.lowStockSets
      : DEFAULT_LOW_STOCK_SETS;
  const out = after === 0 && before > 0;
  const crossedLow = before > threshold && after <= threshold && after > 0;
  if (!out && !crossedLow) return;

  const title = out ? "Colour out of stock" : "Colour low in stock";
  const prefix = `${product.name}${product.sku ? ` (${product.sku})` : ""} — ${colour}, set ${setId}:`;
  // The same colour of the same set alerts at most once per cooldown (default 24 h), so holds
  // that are released and re-taken, or repeated small orders, do not flood the admin.
  const cooldownMs =
    (Number(process.env.LOW_STOCK_ALERT_COOLDOWN_HOURS) >= 0
      ? Number(process.env.LOW_STOCK_ALERT_COOLDOWN_HOURS)
      : 24) *
    60 *
    60 *
    1000;
  if (cooldownMs > 0) {
    const recent = await Notification.exists({
      isGlobalAdmin: true,
      title,
      message: { $regex: `^${escapeRegex(prefix)}` },
      createdAt: { $gt: new Date(Date.now() - cooldownMs) },
    });
    if (recent) return;
  }
  await Notification.create({
    isGlobalAdmin: true,
    type: "system",
    title,
    message: `${prefix} ${after} set${after === 1 ? "" : "s"} left${out ? "" : ` (alert at ${threshold})`}.`,
    link: "/operations-center/products",
  });
};

const logSetMovement = async ({
  product,
  type,
  setId,
  colour,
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
      unit: "sets",
      setId,
      colour,
      before: before ?? null,
      after: after ?? null,
      change:
        typeof before === "number" && typeof after === "number"
          ? after - before
          : (after ?? 0),
      note: String(note).slice(0, 300),
      actor: String(actor),
    });
  } catch (error) {
    console.error("Stock movement log failed:", error.message);
  }
  try {
    await notifyColourLowStock(product, setId, colour, before, after);
  } catch (error) {
    console.error("Low-stock notification failed:", error.message);
  }
};

const colourFilter = (setId, colour, min) => ({
  setConfigs: {
    $elemMatch: {
      setId,
      colours: {
        $elemMatch:
          min === undefined
            ? { colour }
            : { colour, availableSets: { $gte: min } },
      },
    },
  },
});

const workbookRevision = plan => crypto.createHash("sha256").update(JSON.stringify(
  plan.products.map(({ product: p }) => [p._id, p.sku, p.stockVersion, p.stock, p.setConfigs, p.colourImages]),
)).digest("hex");

// ───────────────────── order integration (called by orderService) ─────────────────────

const exactlyOne = (input, as, cond) => ({
  $eq: [
    { $size: { $filter: { input: { $ifNull: [input, []] }, as, cond } } },
    1,
  ],
});

const updateMatching = (input, as, cond, fields) => ({
  $map: {
    input,
    as,
    in: {
      $cond: [cond, { $mergeObjects: ["$$" + as, fields] }, "$$" + as],
    },
  },
});

const changeOrderSets = async (item, direction) => {
  const { product, setId, colour, sets } = item;
  if (
    !product ||
    typeof setId !== "string" || !setId.trim() ||
    typeof colour !== "string" || !colour.trim() ||
    !Number.isSafeInteger(sets) || sets <= 0
  ) {
    throw fail("Invalid set stock line.", 409);
  }

  const delta = direction * sets;
  const isSet = { $eq: ["$$s.setId", { $literal: setId }] };
  const isColour = { $eq: ["$$c.colour", { $literal: colour }] };
  const colours = updateMatching("$$s.colours", "c", isColour, {
    availableSets: { $add: ["$$c.availableSets", delta] },
  });

  // Only one set and one colour may receive this adjustment.
  const filter = colourFilter(setId, colour, Math.max(0, -delta));
  const qty = filter.setConfigs.$elemMatch.colours.$elemMatch.availableSets;
  qty.$lte = Number.MAX_SAFE_INTEGER - Math.max(0, delta);
  qty.$mod = [1, 0];

  return Product.findOneAndUpdate({ _id: product, ...filter,
  stockReceipt: { $exists: false }, $expr: { $and: [writableVersion(),
  exactlyOne("$setConfigs", "s", isSet),
          exactlyOne("$setConfigs", "s", {
            $and: [isSet, exactlyOne("$$s.colours", "c", isColour)],
          }),
        ],
      },
    },
    [
      {
        $set: {
          stockVersion: nextStockVersion(),
  setConfigs: updateMatching("$setConfigs", "s", isSet, { colours }),
        },
      },
      derivedStockStage(),
    ],
    { new: true, updatePipeline: true },
  );
};

export const deductSetLine = async (
  item,
  { note = "", actor = "system", type = "order_sale" } = {},
) => {
  const updated = await changeOrderSets(item, -1);
  if (!updated) return null;
  const after =
    findColour(findSet(updated, item.setId), item.colour)?.availableSets ?? 0;
  await logSetMovement({
    product: updated,
    type,
    setId: item.setId,
    colour: item.colour,
    before: after + item.sets,
    after,
    note,
    actor,
  });
  return updated;
};

export const restoreSetLine = async (
  item,
  { note = "", actor = "system", type = "order_cancel" } = {},
) => {
  const updated = await changeOrderSets(item, 1);
  if (!updated) return null;
  const after =
    findColour(findSet(updated, item.setId), item.colour)?.availableSets ?? 0;
  await logSetMovement({
    product: updated,
    type,
    setId: item.setId,
    colour: item.colour,
    before: after - item.sets,
    after,
    note,
    actor,
  });
  return updated;
};

// ───────────────────────────── admin: view ─────────────────────────────

const imagesFor = (product, colour) =>
  (product.colourImages || []).find(
    (c) => colourKey(c.colour) === colourKey(colour),
  )?.images || [];

export const shapeProductInventory = (product) => {
  const threshold =
    typeof product.lowStockSets === "number"
      ? product.lowStockSets
      : DEFAULT_LOW_STOCK_SETS;
  let out = 0;
  let low = 0;
  let colourCount = 0;
  const sets = (product.setConfigs || []).map((set) => {
    const colours = (set.colours || []).map((c) => {
      const status = stockStatus(c.availableSets, threshold);
      colourCount += 1;
      if (status === "out") out += 1;
      if (status === "low") low += 1;
      return {
        colour: c.colour,
        availableSets: c.availableSets,
        totalPieces: c.availableSets * set.piecesPerSet,
        status,
        images: imagesFor(product, c.colour),
      };
    });
    return {
      setId: set.setId,
      label: set.label || "",
      piecesPerSet: set.piecesPerSet,
      sizes: set.sizes.map((s) => ({ size: s.size, qty: s.qty })),
      compositionLabel: compositionLabel(set.sizes),
      totalSets: totalSetsOf(set),
      totalPieces: totalSetsOf(set) * set.piecesPerSet,
      colours,
    };
  });
  const totalSets = sets.reduce((n, s) => n + s.totalSets, 0);
  return {
    productId: String(product._id),
    name: product.name,
    sku: product.sku || "",
    category: product.category || "",
    image: product.image || "",
    isAvailable: product.isAvailable !== false,
    lowStockSets: threshold,
    sets,
    totals: {
      sets: totalSets,
      pieces: totalPiecesOfProduct(product),
      colours: colourCount,
      outColours: out,
      lowColours: low,
    },
    status:
      colourCount === 0 || totalSets === 0
        ? "out"
        : out + low > 0
          ? "low"
          : "in",
  };
};

export const listColourInventory = async ({
  page = 1,
  limit = 20,
  search = "",
  colour = "",
  status = "all",
} = {}) => {
  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const limitNum = Math.min(50, Math.max(1, parseInt(limit, 10) || 20));
  const query = { "setConfigs.0": { $exists: true } };
  if (search && String(search).trim()) {
    const rx = new RegExp(escapeRegex(String(search).trim().slice(0, 80)), "i");
    query.$or = [{ name: rx }, { sku: rx }, { category: rx }];
  }

  const colourText = String(colour || "")
    .trim()
    .slice(0, 40);
  const colourRx = colourText ? new RegExp(escapeRegex(colourText), "i") : null;
  const wanted = ["in", "low", "out"].includes(status) ? status : null;
  const match = {};
  if (colourRx) match.colour = colourRx;
  if (wanted) match.status = wanted;
  const filtered = Boolean(colourRx || wanted);
  const skip = (pageNum - 1) * limitNum;
  if (!Number.isSafeInteger(skip)) throw fail("Invalid inventory page.");

  // Use the same set thresholds as stockStatus. Match both filters on one
  // colour, then total every colour of each matching product as before.
  const qty = { $ifNull: ["$$c.availableSets", 0] };
  const threshold = { $ifNull: ["$lowStockSets", DEFAULT_LOW_STOCK_SETS] };
  const count = (status) => ({
    $size: {
      $filter: {
        input: "$rows",
        as: "r",
        cond: { $eq: ["$$r.status", status] },
      },
    },
  });
  const pageRows = await Product.aggregate([
    { $match: query },
    {
      $project: {
        updatedAt: 1,
        rows: {
          $reduce: {
            input: "$setConfigs",
            initialValue: [],
            in: {
              $concatArrays: [
                "$$value",
                {
                  $map: {
                    input: { $ifNull: ["$$this.colours", []] },
                    as: "c",
                    in: {
                      colour: "$$c.colour",
                      sets: qty,
                      status: {
                        $cond: [
                          { $lte: [qty, 0] },
                          "out",
                          { $cond: [{ $lte: [qty, threshold] }, "low", "in"] },
                        ],
                      },
                    },
                  },
                },
              ],
            },
          },
        },
      },
    },
    ...(filtered ? [{ $match: { rows: { $elemMatch: match } } }] : []),
    { $sort: { updatedAt: -1, _id: -1 } },
    {
      $facet: {
        page: [{ $skip: skip }, { $limit: limitNum }, { $project: { _id: 1 } }],
        totals: [
          {
            $group: {
              _id: null,
              products: { $sum: 1 },
              colours: { $sum: { $size: "$rows" } },
              lowColours: { $sum: count("low") },
              outColours: { $sum: count("out") },
              totalSets: { $sum: { $sum: "$rows.sets" } },
            },
          },
          { $project: { _id: 0 } },
        ],
      },
    },
    // Load galleries only for this page. An empty page still returns its totals.
    { $unwind: { path: "$page", preserveNullAndEmptyArrays: true } },
    {
      $lookup: {
        from: Product.collection.name,
        localField: "page._id",
        foreignField: "_id",
        as: "item",
      },
    },
    {
      $project: {
        summary: { $arrayElemAt: ["$totals", 0] },
        product: { $arrayElemAt: ["$item", 0] },
      },
    },
  ]).allowDiskUse(true);

  const summary = pageRows[0]?.summary ?? {
    products: 0,
    colours: 0,
    lowColours: 0,
    outColours: 0,
    totalSets: 0,
  };
  const total = summary.products;
  const products = pageRows
    .filter((r) => r.product)
    .map((r) => shapeProductInventory(r.product));
  if (filtered) {
    for (const product of products) {
      for (const set of product.sets) {
        for (const c of set.colours) {
          c.matches =
            (!colourRx || colourRx.test(c.colour)) &&
            (!wanted || c.status === wanted);
        }
      }
    }
  }
  return {
    products,
    summary,

    pagination: {
      total,
      page: pageNum,
      limit: limitNum,
      pages: Math.max(1, Math.ceil(total / limitNum)),
    },
  };
};

export const listSetMovements = async ({ productId, limit = 30 }) => {
  const rows = await StockMovement.find({ product: productId, unit: "sets" })
    .sort({ createdAt: -1 })
    .limit(Math.min(100, Math.max(1, parseInt(limit, 10) || 30)))
    .lean();
  return rows;
};

// ───────────────────────────── admin: edit ─────────────────────────────

const loadSetProduct = async (productId, setId) => {
  const product = await Product.findById(productId)
    .select("name sku stock setConfigs lowStockSets +stockVersion +stockReceipt")
    .lean();
  if (!product) throw fail("Product not found.", 404);
  const set = findSet(product, setId);
  if (!set) throw fail("Set not found on this product.", 404);
  const seen = new Set();
  for (const row of product.setConfigs) {
    const key = normaliseSetId(row?.setId);
    if (!key || seen.has(key) || !Array.isArray(row.colours))
      throw fail("Check set composition before editing stock.", 409);
    seen.add(key);
    const names = new Set();
    for (const c of row.colours) {
      const name = colourKey(c?.colour);
      if (!name || names.has(name) || !Number.isSafeInteger(c.availableSets) ||
          c.availableSets < 0) throw fail("Check colour stock before editing.", 409);
      names.add(name);
    }
  }
  return { product, set, setId: set.setId };
};

async function saveColours(product, set, colours, removeImage) {
  const index = product.setConfigs.indexOf(set);
  if (!await writeSetColours(product, index, colours, removeImage))
    throw fail("Stock changed, is under recovery or needs review. Refresh inventory.", 409);
}

export const changeColourStock = async ({
  productId,
  setId,
  colour,
  mode,
  value,
  note = "",
  actor = "admin",
}) => {
  const { product, set } = await loadSetProduct(productId, setId);
  const existing = findColour(set, colour);
  if (!existing) throw fail("Colour not found on this set.", 404);
  const n = toWholeNumber(String(value).replace(/^\+/, ""));
  const signed = /^-\d+$/.test(String(value).trim())
    ? parseInt(String(value).trim(), 10)
    : n;
  if (mode === "set") {
    if (n === null || n < 0)
      throw fail("Enter a whole number of sets (0 or more).");
  } else if (mode === "adjust") {
    if (signed === null || signed === 0)
      throw fail(
        "Enter a whole number to add or remove (for example 5 or -3).",
      );
  } else {
    throw fail('Mode must be "set" or "adjust".');
  }

  const before = existing.availableSets;
  const after = mode === "set" ? n : before + signed;
  if (after < 0)
    throw fail("Cannot remove " + (-signed) + " sets: fewer than that are available.", 409);
  if (!Number.isSafeInteger(after)) throw fail("Invalid available set count.");
  await saveColours(product, set, set.colours.map(c =>
    c === existing ? { ...c, availableSets: after } : c
  ));
  await logSetMovement({
    product,
    type: mode === "set" ? "colour_set" : "colour_adjust",
    setId: set.setId,
    colour: existing.colour,
    before,
    after,
    note,
    actor,
  });
  return { before, after };
};

export const addColour = async ({
  productId,
  setId,
  colour,
  availableSets = 0,
  actor = "admin",
}) => {
  const { product, set } = await loadSetProduct(productId, setId);
  const name = normaliseColour(colour);
  if (!name) throw fail("Colour name is required.");
  if (name.length > 40) throw fail("Colour name is too long.");
  const qty = toWholeNumber(availableSets);
  if (qty === null || qty < 0)
    throw fail("Available sets must be a whole number (0 or more).");
  if (findColour(set, name))
    throw fail(`${name} already exists on this set.`, 409);
  if (!Number.isSafeInteger(qty)) throw fail("Invalid available set count.");
  await saveColours(product, set, [...set.colours, { colour: name, availableSets: qty }]);
  await logSetMovement({
    product,
    type: "colour_set",
    setId: set.setId,
    colour: name,
    before: null,
    after: qty,
    note: "Colour added",
    actor,
  });
  return { colour: name, availableSets: qty };
};

export const removeColour = async ({
  productId,
  setId,
  colour,
  confirm = false,
  actor = "admin",
}) => {
  const { product, set } = await loadSetProduct(productId, setId);
  const existing = findColour(set, colour);
  if (!existing) throw fail("Colour not found on this set.", 404);
  if (existing.availableSets > 0 && !confirm) {
    throw fail(
      `${existing.colour} still has ${existing.availableSets} sets. Confirm to delete it with its stock.`,
      409,
    );
  }
  const stillUsed = product.setConfigs.some(s =>
    s !== set && findColour(s, existing.colour)
  );
  await saveColours(product, set, set.colours.filter(c => c !== existing),
    stillUsed ? undefined : existing.colour);
  await logSetMovement({
    product,
    type: "colour_set",
    setId: set.setId,
    colour: existing.colour,
    before: existing.availableSets,
    after: 0,
    note: "Colour deleted",
    actor,
  });
  return { removed: existing.colour };
};

const isSafeImageRef = (u) =>
  typeof u === "string" &&
  (/^https:\/\//i.test(u) || /^\/uploads\//.test(u)) &&
  u.length <= 600;

export const setColourImages = async ({ productId, colour, images }) => {
  const product = await Product.findById(productId)
    .select("setConfigs colourImages")
    .lean();
  if (!product) throw fail("Product not found.", 404);
  const canonical = (product.setConfigs || [])
    .map((s) => findColour(s, colour))
    .find(Boolean)?.colour;
  if (!canonical) throw fail("Colour not found on this product.", 404);
  const clean = [
    ...new Set(
      (Array.isArray(images) ? images : [])
        .map((u) => String(u).trim())
        .filter(Boolean),
    ),
  ];
  if (clean.length > MAX_COLOUR_IMAGES)
    throw fail(`A colour can have at most ${MAX_COLOUR_IMAGES} images.`);
  if (!clean.every(isSafeImageRef)) throw fail("Invalid image address.");
  const res = await Product.updateOne(
    { _id: productId, "colourImages.colour": canonical },
    { $set: { "colourImages.$.images": clean } },
  );
  if (!res.matchedCount) {
    await Product.updateOne(
      { _id: productId },
      { $push: { colourImages: { colour: canonical, images: clean } } },
    );
  }
  return { colour: canonical, images: clean };
};

export const updateLowStockSets = async ({ productId, value }) => {
  const n = toWholeNumber(value);
  if (n === null || n < 0 || n > 100000)
    throw fail("Low-stock level must be a whole number (0 or more).");
  const res = await Product.updateOne(
    { _id: productId },
    { $set: { lowStockSets: n } },
  );
  if (!res.matchedCount) throw fail("Product not found.", 404);
  return { lowStockSets: n };
};

// ───────────────────────────── Excel template ─────────────────────────────

export const buildTemplateWorkbook = async () => {
  const wb = new ExcelJS.Workbook();
  const comp = wb.addWorksheet(SHEET_COMPOSITION);
  comp.columns = [
    { header: "SKU", key: "sku", width: 18 },
    { header: "Set ID", key: "setId", width: 12 },
    { header: "Size", key: "size", width: 12 },
    { header: "Pieces per Set", key: "pieces", width: 16 },
  ];
  [
    ["SW-1001", "A", "M", 1],
    ["SW-1001", "A", "L", 1],
    ["SW-1001", "A", "XL", 2],
    ["SW-1001", "A", "XXL", 1],
    ["SW-1002", "A", "M", 1],
    ["SW-1002", "A", "L", 1],
    ["SW-1002", "A", "XL", 1],
    ["SW-1002", "A", "XXL", 1],
  ].forEach((r) => comp.addRow(r));

  const stock = wb.addWorksheet(SHEET_STOCK);
  stock.columns = [
    { header: "SKU", key: "sku", width: 18 },
    { header: "Set ID", key: "setId", width: 12 },
    { header: "Colour", key: "colour", width: 16 },
    { header: "Available Sets", key: "available", width: 16 },
    { header: "Colour Image References", key: "images", width: 60 },
  ];
  [
    ["SW-1001", "A", "Pink", 20, ""],
    ["SW-1001", "A", "Red", 12, ""],
    ["SW-1001", "A", "Black", 8, ""],
    ["SW-1002", "A", "Maroon", 15, ""],
  ].forEach((r) => stock.addRow(r));

  const help = wb.addWorksheet("Read Me");
  help.columns = [{ width: 110 }];
  [
    "SET COMPOSITION sheet: one row per size of a set. Pieces per Set = how many pieces of THAT size one set contains.",
    "The pieces of all sizes of a set must add up to 4 or 5. Leave out a size that the set does not contain.",
    "The composition is shared by every colour of that SKU + Set ID.",
    "COLOUR STOCK sheet: one row per colour of a set. Available Sets = number of complete sets in stock for that colour.",
    "Colour Image References (optional): full https image addresses, or part of an image address already on the product, separated by commas. The order is the display order.",
    "SKUs must already exist (create products with the product import first). Existing stock is only changed if you tick 'Overwrite existing values' after reviewing the preview.",
  ].forEach((t) => help.addRow([t]));

  [comp, stock].forEach((ws) => {
    ws.getRow(1).font = { bold: true };
    ws.views = [{ state: "frozen", ySplit: 1 }];
  });
  return wb;
};

// ───────────────────────────── Excel parsing ─────────────────────────────

const cellText = (cell) => {
  const v = cell?.value;
  if (v === null || v === undefined) return "";
  if (typeof v === "object") {
    if (v instanceof Date) return v.toISOString();
    if (Array.isArray(v.richText))
      return v.richText
        .map((t) => t.text)
        .join("")
        .trim();
    if (v.result !== undefined && v.result !== null)
      return String(v.result).trim();
    if (v.text !== undefined) return String(v.text).trim();
    return "";
  }
  return String(v).trim();
};

const headerKey = (text) =>
  String(text || "")
    .toLowerCase()
    .replace(/[^a-z]/g, "");
const sheetKey = (text) => headerKey(text).replace("color", "colour");

const COMPOSITION_HEADERS = {
  sku: ["sku"],
  setId: ["setid", "set"],
  size: ["size"],
  pieces: ["piecesperset", "pieces", "qty"],
};
const STOCK_HEADERS = {
  sku: ["sku"],
  setId: ["setid", "set"],
  colour: ["colour", "color"],
  available: ["availablesets", "available", "sets"],
  images: [
    "colourimagereferences",
    "colorimagereferences",
    "imagereferences",
    "images",
  ],
};

const mapColumns = (sheet, spec, sheetName, required) => {
  const header = sheet.getRow(1);
  const columns = {};
  header.eachCell((cell, col) => {
    const key = headerKey(cellText(cell));
    for (const [name, aliases] of Object.entries(spec)) {
      if (aliases.includes(key) && columns[name] === undefined)
        columns[name] = col;
    }
  });
  const missing = required.filter((name) => columns[name] === undefined);
  if (missing.length) {
    throw fail(
      `Sheet "${sheetName}" is missing column(s): ${missing.join(", ")}. Download the template for the exact headings.`,
    );
  }
  return columns;
};

const readSheetRows = (sheet, columns) => {
  const rows = [];
  for (let r = 2; r <= sheet.rowCount; r += 1) {
    const row = sheet.getRow(r);
    const values = {};
    let any = false;
    for (const [name, col] of Object.entries(columns)) {
      values[name] = cellText(row.getCell(col));
      if (values[name]) any = true;
    }
    if (any) rows.push({ row: r, ...values });
    if (rows.length > MAX_IMPORT_ROWS)
      throw fail(`A sheet has more than ${MAX_IMPORT_ROWS} rows.`);
  }
  return rows;
};

export const parseWorkbook = async (buffer) => {
  if (
    !buffer ||
    buffer.length < 4 ||
    buffer[0] !== 0x50 ||
    buffer[1] !== 0x4b
  ) {
    throw fail("This is not a valid .xlsx Excel file.");
  }
  if (buffer.length > MAX_FILE_BYTES)
    throw fail("The Excel file is larger than 5 MB.");
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buffer);
  } catch {
    throw fail(
      "The Excel file could not be read. Save it again as .xlsx and retry.",
    );
  }
  const find = (name) =>
    wb.worksheets.find((w) => sheetKey(w.name) === sheetKey(name));
  const compSheet = find(SHEET_COMPOSITION);
  const stockSheet = find(SHEET_STOCK);
  if (!compSheet) throw fail(`Sheet "${SHEET_COMPOSITION}" was not found.`);
  if (!stockSheet) throw fail(`Sheet "${SHEET_STOCK}" was not found.`);
  const compCols = mapColumns(
    compSheet,
    COMPOSITION_HEADERS,
    SHEET_COMPOSITION,
    ["sku", "setId", "size", "pieces"],
  );
  const stockCols = mapColumns(stockSheet, STOCK_HEADERS, SHEET_STOCK, [
    "sku",
    "setId",
    "colour",
    "available",
  ]);
  return {
    composition: readSheetRows(compSheet, compCols),
    stock: readSheetRows(stockSheet, stockCols),
  };
};

// ───────────────────────────── import plan ─────────────────────────────

const splitRefs = (text) =>
  String(text || "")
    .split(/[\n,;|]+/)
    .map((t) => t.trim())
    .filter(Boolean);

const resolveImageRef = (product, ref) => {
  if (/^https:\/\//i.test(ref)) return { url: ref };
  if (/^http:\/\//i.test(ref))
    return { error: "Image address must start with https://" };
  const pool = [
    product.image,
    ...(product.images || []),
    ...(product.colourImages || []).flatMap((c) => c.images || []),
  ].filter(Boolean);
  const needle = ref.toLowerCase();
  const matches = [
    ...new Set(pool.filter((u) => u.toLowerCase().includes(needle))),
  ];
  if (needle.length < 4)
    return { error: `Image reference "${ref}" is too short to match.` };
  if (matches.length === 1) return { url: matches[0] };
  if (matches.length === 0)
    return {
      error: `Image reference "${ref}" does not match any image of this product.`,
    };
  return {
    error: `Image reference "${ref}" matches more than one image. Use a longer reference.`,
  };
};

const sameSizes = (a, b) =>
  a.length === b.length &&
  a.every((x) => b.some((y) => y.size === x.size && y.qty === x.qty));

export const buildPlan = async (buffer) => {
  const { composition, stock } = await parseWorkbook(buffer);
  const errors = [];
  const rows = [];
  const addError = (sheet, row, sku, message) =>
    errors.push({ sheet, row, sku: sku || "", message });

  const skuOf = (v) =>
    String(v || "")
      .trim()
      .toUpperCase();
  const skuSet = new Set(
    [...composition, ...stock].map((r) => skuOf(r.sku)).filter(Boolean),
  );
  const candidates = [...skuSet];
  const found = candidates.length
    ? await Product.find({ sku: { $in: candidates } })
        .select("name sku image images stock setConfigs colourImages lowStockSets updatedAt __v zohoItemId +stockVersion +stockReceipt")
        .lean()
    : [];
  const bySku = new Map(found.map((p) => [skuOf(p.sku), p]));

  // 1) composition groups
  const groups = new Map();
  for (const r of composition) {
    const sku = skuOf(r.sku);
    const setId = normaliseSetId(r.setId);
    if (!sku) {
      addError(SHEET_COMPOSITION, r.row, sku, "SKU is empty.");
      continue;
    }
    if (!setId) {
      addError(SHEET_COMPOSITION, r.row, sku, "Set ID is empty.");
      continue;
    }
    if (!bySku.has(sku)) {
      addError(
        SHEET_COMPOSITION,
        r.row,
        sku,
        "SKU not found. Create the product first, then import its sets.",
      );
      continue;
    }
    const size = normaliseSize(r.size);
    if (!size) {
      addError(SHEET_COMPOSITION, r.row, sku, "Size is empty.");
      continue;
    }
    const qty = toWholeNumber(r.pieces);
    if (qty === null || qty < 1) {
      addError(
        SHEET_COMPOSITION,
        r.row,
        sku,
        `Size ${size}: Pieces per Set must be a whole number of 1 or more.`,
      );
      continue;
    }
    const key = `${sku}|${setId}`;
    if (!groups.has(key))
      groups.set(key, { sku, setId, rows: [], sizes: [], seen: new Map() });
    const g = groups.get(key);
    if (g.seen.has(size)) {
      addError(
        SHEET_COMPOSITION,
        r.row,
        sku,
        `Size ${size} is already listed for set ${setId} on row ${g.seen.get(size)}.`,
      );
      continue;
    }
    g.seen.set(size, r.row);
    g.rows.push(r.row);
    g.sizes.push({ size, qty });
  }

  const setPlans = new Map(); // key -> {sku,setId,sizes,piecesPerSet,action,before}
  for (const g of groups.values()) {
    const product = bySku.get(g.sku);
    const check = validateComposition(g.sizes);
    const firstRow = g.rows[0];
    if (check.errors.length) {
      check.errors.forEach((m) =>
        addError(SHEET_COMPOSITION, firstRow, g.sku, `Set ${g.setId}: ${m}`),
      );
      continue;
    }
    const existing = findSet(product, g.setId);
    let action = "create";
    if (existing)
      action = sameSizes(existing.sizes, check.sizes) ? "unchanged" : "change";
    setPlans.set(`${g.sku}|${g.setId}`, {
      sku: g.sku,
      setId: g.setId,
      sizes: check.sizes,
      piecesPerSet: check.piecesPerSet,
      action,
      before: existing
        ? existing.sizes.map((s) => ({ size: s.size, qty: s.qty }))
        : null,
      rows: g.rows,
    });
    rows.push({
      sheet: SHEET_COMPOSITION,
      row: g.rows.join(", "),
      sku: g.sku,
      setId: g.setId,
      colour: "",
      detail: compositionLabel(check.sizes),
      pieces: check.piecesPerSet,
      action,
      needsOverwrite: action === "change",
      note:
        action === "change"
          ? `Differs from the saved composition (${compositionLabel(existing.sizes)}).`
          : "",
    });
  }

  // 2) colour stock rows
  const colourPlans = [];
  const seenColour = new Map();
  const imagesByColour = new Map(); // `${sku}|${colourKey}` -> {urls, row}
  for (const r of stock) {
    const sku = skuOf(r.sku);
    const setId = normaliseSetId(r.setId);
    const colour = normaliseColour(r.colour);
    if (!sku) {
      addError(SHEET_STOCK, r.row, sku, "SKU is empty.");
      continue;
    }
    if (!setId) {
      addError(SHEET_STOCK, r.row, sku, "Set ID is empty.");
      continue;
    }
    if (!colour) {
      addError(SHEET_STOCK, r.row, sku, "Colour is empty.");
      continue;
    }
    if (colour.length > 40) {
      addError(
        SHEET_STOCK,
        r.row,
        sku,
        "Colour name is longer than 40 characters.",
      );
      continue;
    }
    const product = bySku.get(sku);
    if (!product) {
      addError(
        SHEET_STOCK,
        r.row,
        sku,
        "SKU not found. Create the product first.",
      );
      continue;
    }
    const available = toWholeNumber(r.available);
    if (available === null || available < 0) {
      addError(
        SHEET_STOCK,
        r.row,
        sku,
        `${colour}: Available Sets must be a whole number (0 or more).`,
      );
      continue;
    }
    const dupKey = `${sku}|${setId}|${colourKey(colour)}`;
    if (seenColour.has(dupKey)) {
      addError(
        SHEET_STOCK,
        r.row,
        sku,
        `${colour} for set ${setId} is already listed on row ${seenColour.get(dupKey)}.`,
      );
      continue;
    }
    seenColour.set(dupKey, r.row);

    const inFile = setPlans.get(`${sku}|${setId}`);
    const inDb = findSet(product, setId);
    if (!inFile && !inDb) {
      addError(
        SHEET_STOCK,
        r.row,
        sku,
        `Set ${setId} has no size composition. Add it to the "${SHEET_COMPOSITION}" sheet.`,
      );
      continue;
    }
    if (!inFile && groups.has(`${sku}|${setId}`)) continue; // composition itself was invalid; already reported

    let canonical = colour;
    let before = null;
    if (inDb) {
      const existing = findColour(inDb, colour);
      if (existing) {
        canonical = existing.colour;
        before = existing.availableSets;
      }
    }
    // keep one spelling per colour within a product
    const seenSpelling = (product.setConfigs || [])
      .flatMap((s) => s.colours || [])
      .find((c) => colourKey(c.colour) === colourKey(colour));
    if (seenSpelling) canonical = seenSpelling.colour;

    let imageUrls = null;
    const refs = splitRefs(r.images);
    if (refs.length) {
      const resolved = [];
      let bad = false;
      for (const ref of refs) {
        const res = resolveImageRef(product, ref);
        if (res.error) {
          addError(SHEET_STOCK, r.row, sku, `${colour}: ${res.error}`);
          bad = true;
        } else resolved.push(res.url);
      }
      if (bad) continue;
      imageUrls = [...new Set(resolved)];
      if (imageUrls.length > MAX_COLOUR_IMAGES) {
        addError(
          SHEET_STOCK,
          r.row,
          sku,
          `${colour}: at most ${MAX_COLOUR_IMAGES} images per colour.`,
        );
        continue;
      }
      const imgKey = `${sku}|${colourKey(colour)}`;
      const prior = imagesByColour.get(imgKey);
      if (prior && JSON.stringify(prior.urls) !== JSON.stringify(imageUrls)) {
        addError(
          SHEET_STOCK,
          r.row,
          sku,
          `${colour} has different image references than on row ${prior.row}. Use the same list for every set of a colour.`,
        );
        continue;
      }
      imagesByColour.set(imgKey, { urls: imageUrls, row: r.row });
    }

    const action =
      before === null
        ? "create"
        : before === available
          ? "unchanged"
          : "update";
    colourPlans.push({
      sku,
      setId,
      colour: canonical,
      before,
      after: available,
      action,
      imageUrls,
      row: r.row,
    });
    rows.push({
      sheet: SHEET_STOCK,
      row: String(r.row),
      sku,
      setId,
      colour: canonical,
      detail:
        before === null ? `${available} sets` : `${before} → ${available} sets`,
      pieces: available * (inFile?.piecesPerSet ?? inDb.piecesPerSet),
      action,
      needsOverwrite: action === "update",
      note: action === "update" ? "Existing stock will change." : "",
    });
  }

  if (!composition.length && !stock.length)
    errors.push({
      sheet: "",
      row: "",
      sku: "",
      message: "Both sheets are empty.",
    });

  // 3) group by product for apply
  const products = new Map();
  const forProduct = (sku) => {
    if (!products.has(sku))
      products.set(sku, {
        sku,
        product: bySku.get(sku),
        sets: [],
        colours: [],
      });
    return products.get(sku);
  };
  for (const sp of setPlans.values()) forProduct(sp.sku).sets.push(sp);
  for (const cp of colourPlans) forProduct(cp.sku).colours.push(cp);

  const summary = {
    products: products.size,
    setsCreated: [...setPlans.values()].filter((s) => s.action === "create")
      .length,
    setsChanged: [...setPlans.values()].filter((s) => s.action === "change")
      .length,
    coloursCreated: colourPlans.filter((c) => c.action === "create").length,
    coloursUpdated: colourPlans.filter((c) => c.action === "update").length,
    coloursUnchanged: colourPlans.filter((c) => c.action === "unchanged")
      .length,
    conflicts: rows.filter((r) => r.needsOverwrite).length,
    errors: errors.length,
  };
  return { errors, rows, summary, products: [...products.values()] };
};

// ───────────────────────────── preview store ─────────────────────────────

const previews = new Map();
let committing = false;

const prunePreviews = () => {
  const now = Date.now();
  for (const [id, p] of previews)
    if (now - p.createdAt > PREVIEW_TTL_MS) previews.delete(id);
  while (previews.size > MAX_PREVIEWS)
    previews.delete(previews.keys().next().value);
};

export const previewImport = async ({
  buffer,
  fileName = "",
  actor = "admin",
}) => {
  const plan = await buildPlan(buffer);
  prunePreviews();
  const fileHash = crypto.createHash("sha256").update(buffer).digest("hex");
  const previewId = crypto.randomBytes(16).toString("hex");
  previews.set(previewId, {
    revision: workbookRevision(plan),
    buffer,
    fileName: String(fileName).slice(0, 200),
    actor: String(actor),
    fileHash,
    createdAt: Date.now(),
  });
  const earlier = await SetImportBatch.findOne({ fileHash, rolledBackAt: null })
    .sort({ createdAt: -1 })
    .select("createdAt")
    .lean();
  return {
    previewId,
    canCommit: plan.errors.length === 0 && plan.rows.length > 0,
    summary: plan.summary,
    errors: plan.errors.slice(0, 500),
    errorsTruncated: plan.errors.length > 500,
    rows: plan.rows.slice(0, 3000),
    rowsTruncated: plan.rows.length > 3000,
    alreadyImportedAt: earlier?.createdAt || null,
  };
};

// ───────────────────────────── commit ─────────────────────────────

const snapshotProduct = (product) => ({
  product: product._id,
  sku: product.sku || "",
  createdSets: [],
  createdColours: [],
  sizesBefore: [],
  colourImagesBefore: (product.colourImages || []).map((c) => ({
    colour: c.colour,
    images: [...(c.images || [])],
  })),
  hadColourImages: false,
  stockBefore: typeof product.stock === "number" ? product.stock : null,
});

// Commit the colours, piece cache and version together for one product.
async function writeWorkbookProduct(p, sets, images, fallback) {
  const filter = productWriteFilter(p);
  if (images) filter.$expr.$and.push(Object.hasOwn(p, "colourImages")
    ? { $eq: ["$colourImages", { $literal: p.colourImages }] }
    : { $eq: [{ $type: "$colourImages" }, "missing"] });
  for (const s of sets) {
    if (!Number.isSafeInteger(s.piecesPerSet) || s.piecesPerSet < 1 ||
        !Array.isArray(s.colours) || s.colours.some(c =>
          !Number.isSafeInteger(c.availableSets) || c.availableSets < 0)) throw productConflict();
  }
  const stock = sets.length ? totalPiecesOfProduct({ setConfigs: sets }) : fallback;
  if (stock !== null && (!Number.isSafeInteger(stock) || stock < 0)) throw productConflict();
  const result = await Product.collection.updateOne({ _id: p._id, ...filter }, {
    $set: { setConfigs: sets, stock, stockVersion: (p.stockVersion ?? 0) + 1,
      ...(images ? { colourImages: images } : {}) },
    $currentDate: { updatedAt: true },
  }, { writeConcern: { w: "majority", j: true } });
  if (result.modifiedCount !== 1) throw productConflict();
}

const applyProductPlan = async (entry, { overwrite }, batch, counters) => {
  const p = entry.product, snap = snapshotProduct(p);
  const sets = structuredClone(p.setConfigs ?? []);
  const images = structuredClone(p.colourImages ?? []);
  const movements = [];
  for (const sp of entry.sets) {
    if (sp.action === "create") {
      sets.push({ setId: sp.setId, label: "", piecesPerSet: sp.piecesPerSet,
        sizes: sp.sizes, colours: [] });
      snap.createdSets.push(sp.setId);
    } else if (sp.action === "change") {
      if (!overwrite) { counters.skipped++; continue; }
      const set = findSet({ setConfigs: sets }, sp.setId);
      if (!set || !sameSizes(set.sizes, sp.before)) throw productConflict();
      snap.sizesBefore.push({ setId: set.setId, piecesPerSet: set.piecesPerSet, sizes: sp.before });
      set.piecesPerSet = sp.piecesPerSet;
      set.sizes = sp.sizes;
    }
  }
  const seen = new Set();
  for (const cp of entry.colours) {
    const set = findSet({ setConfigs: sets }, cp.setId);
    if (!set) throw productConflict();
    const current = findColour(set, cp.colour);
    if (cp.action === "update" && !overwrite) counters.skipped++;
    else if (cp.action !== "unchanged") {
      if (cp.action === "create") {
        if (current) throw productConflict();
        set.colours.push({ colour: cp.colour, availableSets: cp.after });
        snap.createdColours.push({ setId: set.setId, colour: cp.colour });
      } else {
        if (!current || current.availableSets !== cp.before) throw productConflict();
        current.availableSets = cp.after;
      }
      movements.push({ product: p._id, sku: entry.sku, setId: set.setId, colour: cp.colour,
        before: cp.before, after: cp.after });
    }
    const key = colourKey(cp.colour);
    if (!cp.imageUrls || seen.has(key)) continue;
    seen.add(key);
    const image = images.find(c => colourKey(c.colour) === key);
    if (image && JSON.stringify(image.images) === JSON.stringify(cp.imageUrls)) continue;
    if (image && !overwrite) { counters.skipped++; continue; }
    if (image) image.images = cp.imageUrls;
    else images.push({ colour: cp.colour, images: cp.imageUrls });
    snap.hadColourImages = true;
    counters.imagesSet++;
  }
  if (!movements.length && !snap.createdSets.length && !snap.sizesBefore.length && !snap.hadColourImages) return;
  await writeWorkbookProduct(p, sets, snap.hadColourImages ? images : null, snap.stockBefore);
  batch.products.push(snap);
  counters.changes.push(...movements);
  for (const m of movements) await logSetMovement({ ...m, product: p, type: "set_import",
    note: "Excel import", actor: batch.actor });
};

export const commitImport = async ({
  previewId,
  actor = "admin",
  overwriteExisting = false,
}) => {
  const stored = previews.get(previewId);
  if (!stored || Date.now() - stored.createdAt > PREVIEW_TTL_MS) {
    previews.delete(previewId);
    throw fail("This preview has expired. Upload the file again.", 410);
  }
  if (stored.actor !== String(actor))
    throw fail("This preview belongs to another admin.", 403);
  if (committing)
    throw fail("Another import is running. Try again in a moment.", 409);
  committing = true;
  const batch = { actor: String(actor), products: [] };
  const counters = { changes: [], skipped: 0, imagesSet: 0 };
  try {
    const plan = await buildPlan(stored.buffer); // re-validated against the CURRENT database
    if (plan.errors.length)
      throw fail("The file has errors. Fix them and upload again.", 400);
    if (!plan.rows.length)
      throw fail("The file contains nothing to import.", 400);
    if (stored.revision !== workbookRevision(plan)) throw productConflict();
    for (const { product } of plan.products) productWriteFilter(product);
    const overwrite = overwriteExisting === true;
    try {
      for (const entry of plan.products) {
        await applyProductPlan(entry, { overwrite }, batch, counters);
      }
    } catch (error) {
      await reverseChanges(
        { products: batch.products, changes: counters.changes },
        { actor: batch.actor, silent: true },
      );
      throw error.statusCode
        ? error
        : fail(`Import failed and was rolled back: ${error.message}`, 500);
    }
    previews.delete(previewId);
    if (
      !counters.changes.length &&
      !batch.products.some(
        (p) =>
          p.createdSets.length || p.sizesBefore.length || p.hadColourImages,
      )
    ) {
      return {
        batchId: null,
        summary: {
          ...plan.summary,
          applied: 0,
          skippedExisting: counters.skipped,
        },
        message: "Nothing needed to change.",
      };
    }
    const summary = {
      ...plan.summary,
      applied: counters.changes.length,
      skippedExisting: counters.skipped,
      imagesSet: counters.imagesSet,
    };
    const saved = await SetImportBatch.create({
      actor: batch.actor,
      fileName: stored.fileName,
      fileHash: stored.fileHash,
      overwriteExisting: overwrite,
      summary,
      changes: counters.changes,
      products: batch.products,
    });
    return { batchId: String(saved._id), summary };
  } finally {
    committing = false;
  }
};

// ───────────────────────────── rollback ─────────────────────────────

const reverseChanges = async (batch, { actor, silent = false, claim }) => {
  const warnings = [], plans = [], changes = new Map();
  for (const ch of batch.changes) {
    if (!changes.has(String(ch.product))) changes.set(String(ch.product), []);
    changes.get(String(ch.product)).push(ch);
  }
  // Freeze and check every affected product before claiming a rollback.
  const rows = await Product.collection.find({
    _id: { $in: batch.products.map(s => s.product) },
  }, { readPreference: "primary", readConcern: { level: "majority" } }).toArray();
  const byId = new Map(rows.map(p => [String(p._id), p]));
  if (byId.size !== batch.products.length) throw productConflict();
  for (const snap of batch.products) {
    const p = byId.get(String(snap.product));
    productWriteFilter(p);
    let sets = structuredClone(p.setConfigs ?? []);
    const logs = [];
    for (const ch of changes.get(String(p._id)) ?? []) {
      const set = findSet({ setConfigs: sets }, ch.setId);
      const c = set && findColour(set, ch.colour);
      if (!c || !Number.isSafeInteger(c.availableSets) || c.availableSets < 0) throw productConflict();
      const before = c.availableSets;
      const target = before - (ch.after - (ch.before ?? 0));
      if (target < 0) warnings.push(ch.sku + " " + ch.colour +
        ": some imported sets were already sold, stock was set to 0.");
      c.availableSets = Math.max(0, target);
      logs.push({ setId: ch.setId, colour: ch.colour, before, after: c.availableSets });
    }
    for (const s of snap.sizesBefore ?? []) {
      const set = findSet({ setConfigs: sets }, s.setId);
      if (!set) throw productConflict();
      set.sizes = s.sizes;
      set.piecesPerSet = s.piecesPerSet;
    }
    for (const c of snap.createdColours ?? []) {
      const set = findSet({ setConfigs: sets }, c.setId);
      if (!set) throw productConflict();
      set.colours = set.colours.filter(x => x.colour !== c.colour || x.availableSets !== 0);
    }
    sets = sets.filter(s => s.colours.length || !(snap.createdSets ?? []).includes(s.setId));
    plans.push({ p, sets, snap, logs });
  }
  if (claim) await claim();
  for (const { p, sets, snap, logs } of plans) {
    await writeWorkbookProduct(p, sets, snap.hadColourImages ? snap.colourImagesBefore : null,
      snap.stockBefore ?? null);
    if (!silent) for (const m of logs) await logSetMovement({ ...m, product: p,
      type: "set_import_rollback", note: "Excel import rolled back", actor });
  }
  return warnings;
};

export const rollbackImport = async ({ batchId, actor = "admin" }) => {
  const batch = await SetImportBatch.findById(batchId);
  if (!batch) throw fail("Import not found.", 404);
  if (batch.rolledBackAt)
    throw fail("This import was already rolled back.", 409);
  const productIds = batch.products.map((p) => p.product);
  const later = await SetImportBatch.findOne({
    _id: { $ne: batch._id },
    createdAt: { $gt: batch.createdAt },
    rolledBackAt: null,
    "products.product": { $in: productIds },
  }).select("createdAt fileName");
  if (later)
    throw fail(
      "A newer import changed the same products. Roll that one back first.",
      409,
    );
  const token = "pending-" + crypto.randomUUID();
  const claim = async () => {
    const result = await SetImportBatch.updateOne({
      _id: batch._id, rolledBackAt: null, rolledBackBy: { $in: [null, ""] },
    }, { $set: { rolledBackBy: token } }, { writeConcern: { w: "majority", j: true } });
    if (result.modifiedCount !== 1) throw fail("Rollback is already claimed. Review this batch.", 409);
  };
  const warnings = await reverseChanges(batch.toObject(), { actor, claim });
  const closed = await SetImportBatch.updateOne({
    _id: batch._id, rolledBackAt: null, rolledBackBy: token,
  }, { $set: { rolledBackAt: new Date(), rolledBackBy: String(actor) } },
  { writeConcern: { w: "majority", j: true } });
  if (closed.modifiedCount !== 1) throw fail("Rollback needs review.", 409);
  return { rolledBack: true, warnings };
};

export const listImportBatches = async ({ limit = 10 } = {}) =>
  SetImportBatch.find()
    .sort({ createdAt: -1 })
    .limit(Math.min(50, Math.max(1, parseInt(limit, 10) || 10)))
    .select(
      "actor fileName summary createdAt rolledBackAt rolledBackBy overwriteExisting",
    )
    .lean();

export { hasSetConfigs };
