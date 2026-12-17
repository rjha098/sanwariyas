// FILE: server/services/wishlistService.js
import mongoose from "mongoose";
import Wishlist from "../models/Wishlist.js";
import Product from "../models/Product.js";
import { hasSetConfigs, stockStatus, totalSetsOf } from "../utils/setRules.js";

const MAX_ITEMS = 500;

const fail = (message, statusCode = 400) => {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
};

// Current availability of a product, for display only (orders re-check stock on the server).
export const availabilityOf = (product) => {
  if (product.isAvailable === false)
    return { status: "unavailable", label: "Currently unavailable" };
  if (hasSetConfigs(product)) {
    const sets = product.setConfigs.reduce((n, s) => n + totalSetsOf(s), 0);
    const status = stockStatus(sets, product.lowStockSets);
    return {
      status,
      sets,
      label:
        status === "out"
          ? "Out of stock"
          : status === "low"
            ? "Low stock"
            : "In stock",
    };
  }
  if (typeof product.stock === "number") {
    const status =
      product.stock <= 0
        ? "out"
        : product.stock <= (product.lowStockThreshold ?? 5)
          ? "low"
          : "in";
    return {
      status,
      label:
        status === "out"
          ? "Out of stock"
          : status === "low"
            ? "Low stock"
            : "In stock",
    };
  }
  return { status: "in", label: "In stock" };
};

export const listWishlist = async (userId) => {
  const doc = await Wishlist.findOne({ userId }).lean();
  const ids = (doc?.products || []).map((p) => p.product);
  if (!ids.length) return [];
  const products = await Product.find({ _id: { $in: ids } })
    .select(
      "name slug image images price category isAvailable stock lowStockThreshold lowStockSets setConfigs",
    )
    .lean();
  const byId = new Map(products.map((p) => [String(p._id), p]));
  const items = [];
  for (const entry of doc.products) {
    const p = byId.get(String(entry.product));
    if (!p) continue; // product was deleted
    items.push({
      productId: String(p._id),
      name: p.name,
      slug: p.slug,
      image: p.image || p.images?.[0] || "",
      price: p.price,
      category: p.category || "",
      availability: availabilityOf(p),
      addedAt: entry.addedAt,
    });
  }
  return items.sort((a, b) => new Date(b.addedAt) - new Date(a.addedAt));
};

export const listWishlistIds = async (userId) => {
  const doc = await Wishlist.findOne({ userId })
    .select("products.product")
    .lean();
  return (doc?.products || []).map((p) => String(p.product));
};

export const addToWishlist = async (userId, productId) => {
  if (!mongoose.isValidObjectId(productId)) throw fail("Invalid product.");
  const product = await Product.findById(productId)
    .select("_id isAvailable")
    .lean();
  if (!product || product.isAvailable === false)
    throw fail("This product is not available.", 404);
  const current = await Wishlist.findOne({ userId }).select("products").lean();
  if ((current?.products || []).length >= MAX_ITEMS)
    throw fail("Your wishlist is full.", 409);
  // Filtering on "not already present" makes a duplicate add a harmless no-op, even under double-clicks.
  const res = await Wishlist.updateOne(
    { userId, "products.product": { $ne: product._id } },
    { $push: { products: { product: product._id, addedAt: new Date() } } },
  );
  if (!res.matchedCount) {
    const exists = await Wishlist.exists({ userId });
    if (!exists) {
      try {
        await Wishlist.create({ userId, products: [{ product: product._id }] });
      } catch (error) {
        if (error.code !== 11000) throw error;
        await Wishlist.updateOne(
          { userId, "products.product": { $ne: product._id } },
          {
            $push: { products: { product: product._id, addedAt: new Date() } },
          },
        );
      }
    }
  }
  return { saved: true };
};

export const removeFromWishlist = async (userId, productId) => {
  if (!mongoose.isValidObjectId(productId)) throw fail("Invalid product.");
  await Wishlist.updateOne(
    { userId },
    { $pull: { products: { product: productId } } },
  );
  return { saved: false };
};
