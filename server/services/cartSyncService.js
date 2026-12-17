// FILE: server/services/cartSyncService.js
// Compares a customer's saved cart lines with the CURRENT product data and reports what changed.
// It never edits anything: the customer decides whether to accept each change.

import mongoose from "mongoose";
import Product from "../models/Product.js";
import {
  colourKey,
  findColour,
  findSet,
  hasSetConfigs,
  normaliseSetId,
  toWholeNumber,
  totalSetsOf,
} from "../utils/setRules.js";

const MAX_LINES = 100;
const SIZE_KEY = (sizes = []) =>
  sizes.map((s) => `${s.size}:${s.qty}`).join("|");
const inr = (n) => `₹${Number(n).toLocaleString("en-IN")}`;

export const syncCart = async (lines) => {
  if (!Array.isArray(lines))
    return { lines: [], summary: { changed: 0, unavailable: 0 } };
  const clean = lines
    .slice(0, MAX_LINES)
    .filter((l) => l && mongoose.isValidObjectId(l.productId));
  const ids = [...new Set(clean.map((l) => String(l.productId)))];
  const products = await Product.find({ _id: { $in: ids } }).lean();
  const byId = new Map(products.map((p) => [String(p._id), p]));

  const report = clean.map((line) => {
    const product = byId.get(String(line.productId));
    const base = {
      lineKey: line.lineKey || String(line.productId),
      productId: String(line.productId),
      name: line.name || "",
      messages: [],
      status: "ok",
    };
    const flag = (message, status = "changed") => {
      base.messages.push(message);
      if (base.status !== "unavailable") base.status = status;
    };

    if (!product || product.isAvailable === false) {
      flag(
        `${base.name || "This product"} is no longer available.`,
        "unavailable",
      );
      return base;
    }
    base.name = product.name;
    const current = {
      name: product.name,
      price: product.price,
      bulkDiscountTiers: product.bulkDiscountTiers || [],
      image: product.image,
    };

    const tiers = (rows) => (Array.isArray(rows) ? rows : [])
      .map((r) => [r?.minPieces, r?.discountPercent]);
    if (JSON.stringify(tiers(line.bulkDiscountTiers)) !== JSON.stringify(tiers(current.bulkDiscountTiers)))
      flag(`${product.name}: bulk discounts changed. Review your subtotal.`);
    const price = Number(line.price);
    if (Number.isFinite(price) && Math.abs(price - product.price) > 0.001) {
      flag(
        `${product.name}: price changed from ${inr(price)} to ${inr(product.price)} per piece.`,
      );
    }

    if (hasSetConfigs(product)) {
      const set = findSet(product, normaliseSetId(line.setId));
      if (!line.setId || !set) {
        flag(
          `${product.name}: the selected set is no longer offered.`,
          "unavailable",
        );
        return { ...base, current };
      }
      const colourRow = findColour(set, line.colour);
      if (!colourRow) {
        flag(
          `${product.name}: the colour ${line.colour} is no longer offered.`,
          "unavailable",
        );
        return { ...base, current };
      }
      const requested = toWholeNumber(line.sets) || 0;
      const available = colourRow.availableSets;
      Object.assign(current, {
        colour: colourRow.colour,
        setId: set.setId,
        piecesPerSet: set.piecesPerSet,
        sizes: set.sizes.map((s) => ({ size: s.size, qty: s.qty })),
        available,
        totalSetsInProduct: totalSetsOf(set),
      });
      if (available <= 0) {
        flag(
          `${product.name} (${colourRow.colour}) is now out of stock.`,
          "unavailable",
        );
      } else if (requested > available) {
        flag(
          `${product.name} (${colourRow.colour}): only ${available} set${available === 1 ? "" : "s"} available now (you have ${requested}).`,
        );
        current.suggestedSets = available;
      } else if (
        typeof line.available === "number" &&
        line.available !== available
      ) {
        flag(
          `${product.name} (${colourRow.colour}): availability is now ${available} set${available === 1 ? "" : "s"} (was ${line.available}).`,
          "info",
        );
      }
      const savedSizes = Array.isArray(line.sizes) ? line.sizes : [];
      if (savedSizes.length && SIZE_KEY(savedSizes) !== SIZE_KEY(set.sizes)) {
        flag(
          `${product.name}: the size composition of the set changed. Please review it.`,
        );
      } else if (
        Number(line.piecesPerSet) &&
        Number(line.piecesPerSet) !== set.piecesPerSet
      ) {
        flag(`${product.name}: pieces per set changed to ${set.piecesPerSet}.`);
      }
      return { ...base, current };
    }

    // Legacy piece-based product
    const pieces = toWholeNumber(line.pieces) || 0;
    current.available =
      typeof product.stock === "number" ? product.stock : null;
    if (typeof product.stock === "number") {
      if (product.stock <= 0)
        flag(`${product.name} is now out of stock.`, "unavailable");
      else if (pieces > product.stock) {
        flag(
          `${product.name}: only ${product.stock} pieces available now (you have ${pieces}).`,
        );
        current.suggestedPieces = Math.floor(product.stock / 5) * 5;
      }
    }
    return { ...base, current };
  });

  return {
    lines: report,
    summary: {
      changed: report.filter((r) => r.status === "changed").length,
      unavailable: report.filter((r) => r.status === "unavailable").length,
      syncedAt: new Date().toISOString(),
    },
  };
};
