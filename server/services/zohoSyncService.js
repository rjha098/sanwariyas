import Product from "../models/Product.js";
import Order from "../models/Order.js";
import ZohoSyncRun from "../models/ZohoSyncRun.js";
import { logMovement } from "./inventoryService.js";
import { writePieceStock } from "./stockWriteGuard.js";
import {
  zohoConfig,
  isZohoActive,
  listAllItems,
  findItemIdBySku,
  createStockAdjustment,
  zohoPushBlockReason,
} from "./zohoService.js";

const MAX_LISTED = 200; // how many SKU names to keep inside the run summary
const PUSH_LOCK_MS = 5 * 60 * 1000;
let syncRunning = false;

// ── Zoho -> Website ─────────────────────────────────────────────────────────
const numberFromZoho = (item, field) => {
  const raw = item[field] ?? item.stock_on_hand;
  if (typeof raw !== "number" && (typeof raw !== "string" || !raw.trim())) return null;
  const n = Math.floor(Number(raw));
  // Negative stock in Zoho (oversold) is shown as 0 on the website.
  return Number.isSafeInteger(n) ? Math.max(0, n) : null;
};

export const syncStockFromZoho = async ({
  trigger = "manual",
  actor = "system",
} = {}) => {
  if (!isZohoActive()) {
    const error = new Error("Zoho integration is not enabled/configured.");
    error.statusCode = 503;
    throw error;
  }
  if (syncRunning) {
    const error = new Error("A Zoho sync is already running. Please wait.");
    error.statusCode = 409;
    throw error;
  }
  syncRunning = true;
  let run;
  try {
    run = await ZohoSyncRun.create({ trigger, actor });
    const cfg = zohoConfig();

    // Step 0 — pehle wo orders dobara Zoho me bhejo jo pichhli baar fail hue the,
    // warna neeche Zoho ka (abhi bhi purana) stock website ke stock ko upar kar dega.
    const ordersRetried = await retryFailedOrderPushes();

    // Pin local quantities and versions before waiting for the remote listing.
    const products = await Product.find({
      sku: { $exists: true, $nin: [null, ""] },
    }).select("sku name stock zohoItemId +stockVersion +stockReceipt").lean();

    // Keep both snapshots: a push can finish while Zoho prepares a stale listing.
    const pendingPushProducts = new Set();
    const since = new Date(Date.now() - 15 * 60 * 1000);
    async function collectPending() {
      if (!cfg.stockMaster) return;
      const conditions = [
        { zohoNeedsReview: true },
        { zohoPushLockedAt: { $ne: null } },
        { zohoPushError: { $nin: ["", null] } },
      ];
      if (cfg.pushOrders) conditions.push({ paidAt: { $gt: since } });
      const pending = Order.find({
        paymentStatus: "paid", status: { $ne: "cancelled" },
        zohoPushed: { $ne: true }, $or: conditions,
      }).select("items.product").read("primary").lean().cursor();
      for await (const order of pending)
        for (const line of order.items || [])
          if (line.product) pendingPushProducts.add(String(line.product));
    }
    await collectPending();

    // Step 1 — Zoho ke saare items (SKU -> item).
    const zohoItems = await listAllItems();
    const bySku = new Map();
    for (const item of zohoItems) {
      const sku = String(item.sku || "")
        .trim()
        .toUpperCase();
      if (sku && bySku.has(sku)) throw new Error("Duplicate SKU in Zoho. Resolve it before syncing.");
      if (sku) bySku.set(sku, item);
    }

    // Step 2 — website ke products jinke paas SKU hai.
    const totalProducts = await Product.estimatedDocumentCount();

    await collectPending();
    let skippedPendingPush = 0;

    const bulkOps = [];
    const movements = [];
    const stockOps = [];
    const notInZoho = [];
    const seenSkus = new Set();
    let unchanged = 0;
    let linked = 0;

    for (const product of products) {
      const item = bySku.get(product.sku);
      if (!item) {
        notInZoho.push(product.sku);
        continue;
      }
      seenSkus.add(product.sku);
      linked++;

      let changed = false;
      if (product.zohoItemId !== item.item_id) {
        bulkOps.push({
          updateOne: {
            filter: { _id: product._id, sku: product.sku },
            update: { $set: { zohoItemId: item.item_id } },
          },
        });
        changed = true;
      }

      if (cfg.stockMaster && pendingPushProducts.has(String(product._id))) {
        skippedPendingPush++;
      } else if (cfg.stockMaster) {
        const newStock = numberFromZoho(item, cfg.stockField);

        if (product.stock !== newStock) {
          // CONDITIONAL write below: skipped if a paid order changed stock meanwhile.
          stockOps.push({
            product,
            before: typeof product.stock === "number" ? product.stock : null,
            after: newStock,
          });
          changed = true;
        }
      }

      if (!changed) unchanged++;
    }

    if (bulkOps.length) await Product.bulkWrite(bulkOps, { ordered: false });
    let skippedConcurrent = 0;
    for (const m of stockOps) {
      if (await writePieceStock(m.product, m.after)) {
        movements.push(m);
        await logMovement({
          product: m.product,
          type: "zoho_sync",
          before: m.before,
          after: m.after,
          note: `Zoho sync (${trigger})`,
          actor,
        });
      } else {
        skippedConcurrent++;
      }
    }

    // Items jo Zoho me hain par website par nahi (inhe bulk import se add karo).
    const zohoOnly = [...bySku.keys()].filter((sku) => !seenSkus.has(sku));

    const summary = {
      zohoItems: zohoItems.length,
      siteProducts: totalProducts,
      linked,
      stockUpdated: movements.length,
      unchanged,
      skippedNoSku: totalProducts - products.length,
      notInZoho: notInZoho.slice(0, MAX_LISTED),
      notInZohoCount: notInZoho.length,
      zohoOnly: zohoOnly.slice(0, MAX_LISTED),
      zohoOnlyCount: zohoOnly.length,
      ordersRetried,
       skippedConcurrent,
      skippedPendingPush,
      stockMaster: cfg.stockMaster,
    };
    run.status = "success";
    run.summary = summary;
    run.finishedAt = new Date();
    await run.save();
    return { runId: run._id, ...summary };
  } catch (error) {
    if (!run) throw error;
    run.status = "failed";
    run.error = error.message;
    run.finishedAt = new Date();
    await run.save().catch(() => {});
    throw error;
  } finally {
    syncRunning = false;
  }
};

// ── Website -> Zoho ─────────────────────────────────────────────────────────
// Never replay a stale claim automatically. The adjustment might have arrived
// even when no response or database acknowledgement survived.
const durable = { writeConcern: { w: "majority", j: true } };
const eligible = {
  "stockShortLines.0":{$exists:false},
  paymentStatus: "paid", stockDeducted: true, stockRestored: { $ne: true },
  status: { $ne: "cancelled" }, zohoPushed: { $ne: true }, zohoNeedsReview: { $ne: true },
};
async function quarantineStale(filter = {}) {
  await Order.updateMany({
    ...filter, zohoPushed: { $ne: true },
    zohoPushLockedAt: { $type: "date", $lt: new Date(Date.now() - PUSH_LOCK_MS) },
  }, { $set: {
    zohoNeedsReview: true, zohoPushLockedAt: null,
    zohoPushError: "NEEDS REVIEW: interrupted Zoho push. Check the order reference before retrying.",
  } }, durable);
}

export const pushOrderToZoho = async (orderId) => {
  try {
    const cfg = zohoConfig();
    if (!isZohoActive() || !cfg.pushOrders) return { skipped: true };
    const lockedAt = new Date();
    const order = await Order.findOneAndUpdate(
      { _id: orderId, ...eligible, zohoPushLockedAt: null },
      { $set: { zohoPushLockedAt: lockedAt } },
      { returnDocument: "after", ...durable },
    );
    if (!order) {
      await quarantineStale({ _id: orderId });
      return { skipped: true };
    }
    const claim = { _id: order._id, zohoPushLockedAt: lockedAt, zohoPushed: { $ne: true } };
    let adjustmentId = "";
    try {
      const lines = [];
      for (const item of order.items || []) {
        if (!item.product) throw new Error("Missing order product. Check the Zoho link.");
        const product = await Product.findById(item.product).select(
          "sku stock zohoItemId",
        );
        // Untracked (stock = null) ya SKU-less product Zoho me nahi jata.
        if (!product || (item.sku && item.sku !== product.sku))
          throw new Error("Order product or SKU changed. Check the Zoho link.");
        if (!product.sku || typeof product.stock !== "number") continue;
        if (!Number.isSafeInteger(item.pieces) || item.pieces <= 0)
          throw new Error("Invalid Zoho adjustment quantity.");

        let itemId = product.zohoItemId;
        if (!itemId) {
          itemId = await findItemIdBySku(product.sku);
          if (!itemId) throw new Error("Missing Zoho SKU. Link it before retrying the order.");
          const link = await Product.updateOne(
            { _id: product._id, sku: product.sku, zohoItemId: { $in: [null, "", itemId] } },
            { $set: { zohoItemId: itemId } },
          );
          if (link.matchedCount !== 1) throw new Error("Zoho product link changed. Retry the order.");
        }
        lines.push({ itemId, quantity: -Math.abs(item.pieces) });
      }

      if (!lines.length) {
        await Order.updateOne(claim, { $set: { zohoPushLockedAt:null, zohoPushError:"" } }, durable);
        return { skipped:true };
      }
      if (Date.now() - lockedAt >= PUSH_LOCK_MS ||
          !await Order.exists({ ...eligible, ...claim }).read("primary"))
        throw new Error("Zoho sale claim changed before submission.");
      adjustmentId = await createStockAdjustment({
        lines,
        reference: order.orderNumber || String(order._id),
        reason: "Sales - Website order",
        description: `SANWARIYAS website order ${order.orderNumber || order._id}`,
      });
      const saved = await Order.updateOne(
        { ...eligible, ...claim },
        { $set: {
          zohoPushed: true, zohoAdjustmentId: adjustmentId,
          zohoPushError: "", zohoPushLockedAt: null,
        } }, durable,
      );
      if (saved.matchedCount !== 1) throw new Error("Zoho sale changed before acknowledgement.");
      return { pushed: true, lines: lines.length, adjustmentId };
    } catch (error) {
      const review = Boolean(adjustmentId) || error.ambiguous;
      // A lost local reply can follow an already committed success. Never undo it.
      await Order.updateOne(claim, { $set: {
        zohoPushError: String(review
          ? "NEEDS REVIEW: check the Zoho adjustment before retrying."
          : error.message).slice(0, 300),
        zohoPushLockedAt: null,
        ...(review ? { zohoNeedsReview: true } : {}),
        ...(adjustmentId ? { zohoAdjustmentId: adjustmentId } : {}),
      } }, durable);
      console.error(
        `Zoho push failed for order ${order.orderNumber || order._id}:`,
        error.message,
      );
      return { pushed: false, error: error.message };
    }
  } catch (error) {
    console.error("Zoho push crashed:", error.message);
    return { pushed: false, error: error.message };
  }
};

// Sirf wahi orders jinka push pehle FAIL hua tha (zohoPushError bhara hai).
// Is wajah se Zoho enable hone se pehle ke purane orders kabhi push nahi hote.
export const retryFailedOrderPushes = async () => {
  if (!isZohoActive() || !zohoConfig().pushOrders) return 0;
  await quarantineStale();
  const failed = await Order.find({
    ...eligible, zohoPushLockedAt: null,
    zohoPushError: { $nin: ["", null] },
  })
    .select("_id")
    .limit(25)
    .lean();
  let done = 0;
  for (const { _id } of failed) {
    const result = await pushOrderToZoho(_id);
    if (result.pushed) done++;
  }
  return done;
};

// ── Status for the admin panel ──────────────────────────────────────────────
export const getZohoStatus = async () => {
  const cfg = zohoConfig();
  const runs = await ZohoSyncRun.find({})
    .sort({ startedAt: -1 })
    .limit(5)
    .lean();
  const pendingOrders = await Order.countDocuments({
    paymentStatus: "paid",
    zohoPushed: { $ne: true },
    zohoPushError: { $nin: ["", null] },
    stockDeducted: true, stockRestored: { $ne:true }, status: { $ne:"cancelled" },
    zohoNeedsReview: { $ne: true },
  });
  const needsReviewOrders = await Order.countDocuments({
    zohoNeedsReview: true,
  });
  return {
    enabled: cfg.enabled,
    active: isZohoActive(),
    stockMaster: isZohoActive() && cfg.stockMaster,
    pushOrders: cfg.pushOrders,

    pushRequested: cfg.pushRequested,
    pushBlockReason: cfg.pushOrders ? "" : zohoPushBlockReason(),
    needsReviewOrders,
    dataCenter: cfg.dc,
    stockField: cfg.stockField,
    syncMinutes: cfg.syncMinutes,
    failedOrderPushes: pendingOrders,
    lastRun: runs[0] || null,
    recentRuns: runs,
  };
};

// ── Automatic scheduler ─────────────────────────────────────────────────────
// Simple setInterval (no extra package). Single server instance maan kar chalta
// hai; pm2 cluster mode me multiple instances alag-alag sync chala denge (lock
// sirf ek process ke andar hai) — isliye pm2 ko 1 instance par rakho.
export const startZohoScheduler = () => {
  const cfg = zohoConfig();
  if (!isZohoActive() || cfg.syncMinutes <= 0) return;
  const run = (trigger) =>
    syncStockFromZoho({ trigger }).catch((error) => {
      if (error.statusCode !== 409)
        console.error("Zoho scheduled sync failed:", error.message);
    });
  setTimeout(() => run("scheduler"), 60 * 1000).unref(); // first run 1 min after boot
  setInterval(() => run("scheduler"), cfg.syncMinutes * 60 * 1000).unref();
  console.log(`Zoho sync scheduler on: every ${cfg.syncMinutes} min.`);
};
