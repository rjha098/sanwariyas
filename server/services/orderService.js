import { heldPieces } from "./heldPieces.js";
import { auditIdentity } from "../utils/authUtils.js";
import { isOrderNumber } from "../utils/validators.js";
// FILE: server/services/orderService.js

import mongoose from "mongoose";
import Order, { ORDER_CONSTANTS } from "../models/Order.js";
import Product from "../models/Product.js";
import Notification from "../models/Notification.js";
import crypto from "crypto";
import Counter from "../models/Counter.js";
import { stockPlan, finishSale, finishShortage, publishHold, unwindHold } from "./orderStockWork.js";
import { notifyIfLowStock } from "./inventoryService.js";
import { changeOrderSets, notifyColourLowStock } from "./setInventoryService.js";
import {
  QUOTE_MESSAGE, validCheckout, requirePayableShipping,
  findMyQuoteForCart,
  markQuoteUsed,
  releaseUnusedQuote,
  resolveShipping,
} from "./shippingService.js";
import { validateGstin } from "../utils/gstin.js";
import { sendOrderConfirmationEmail } from "./orderEmailService.js";
import {
  cartMinSetsError,
  hasSetConfigs,
  resolveSetLine,
  normaliseSetId,
  colourKey,
} from "../utils/setRules.js";
import { pushOrderToZoho } from "./zohoSyncService.js";
import * as paymentService from "./paymentService.js";
import { expiryGuard, runPaymentSweep, sweepSnapshot } from "./paymentReconciliation.js";
import { claimVerifiedPayment, checkFailureReceipts, localReturnScope,
  settlePaidSale, hasHeldSale } from "./stockRecoveryPayment.js";
import StockMovement from "../models/StockMovement.js";
import {
  claimPaymentFailure,
  failureMovements,
  failureRecoveryKey,
} from "./paymentFailureReplay.js";
import { inspectOrderStock } from "./orderStockEvidence.js";
import { planPaidReturn } from "./paidStockReturn.js";
import { getQuantityError } from "../utils/quantityRules.js";
import { computeGst, getCountryCode, isIndiaCountry } from "../utils/gst.js";
import { getCompanyDetails } from "../config/company.js";
import { getGstConfig, isLutActive, LUT_DECLARATION } from "../config/gst.js";

const { SET_SIZE, MIN_PIECES } = ORDER_CONSTANTS;

// Hard upper bound per cart line (stops typo quantities like 1,000,000).
const MAX_PIECES_PER_LINE = Number(process.env.MAX_PIECES_PER_LINE) || 50000;
// for checking  the  dublicate   order  in 30 minutes
const DUPLICATE_ORDER_WINDOW_MIN = 30;

const httpError = (message, statusCode = 400) => {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
};

export const computeMoq = (pieces) => {
  const p = Math.max(0, parseInt(pieces, 10) || 0);
  const sets = Math.floor(p / SET_SIZE);
  const remainderPieces = p % SET_SIZE;
  const moqMet = p >= MIN_PIECES;
  const progressPercent = Math.min(100, Math.round((p / MIN_PIECES) * 100));
  return { pieces: p, sets, remainderPieces, moqMet, progressPercent };
};

// Continue the existing counter. A failed checkout can leave a gap, but
// never recycle a reservation or change an already-issued order number.
const generateOrderNumber = async () => {
  const writeConcern = { w: "majority", j: true };
  const key = { _id: "orderId" };
  if (!(await Counter.exists(key))) {
    // Seed a missing counter from existing numeric references, once only.
    const last = await Order.findOne({ orderNumber: /^[0-9]{5,16}$/ })
      .collation({ locale: "en", numericOrdering: true })
      .sort({ orderNumber: -1 }).select("orderNumber").lean();
    const seq = last ? Number(last.orderNumber) : 0;
    if (!Number.isSafeInteger(seq)) throw httpError("Order numbering requires review.", 503);
    await Counter.updateOne(key, { $max: { seq } }, { upsert:true, setDefaultsOnInsert:false, writeConcern });
  }
  const counter = await Counter.findOneAndUpdate(
    { ...key, seq: { $gte: 0, $lt: Number.MAX_SAFE_INTEGER, $mod: [1, 0] } },
    { $inc: { seq: 1 } }, { new: true, writeConcern },
  );
  if (!counter || !Number.isSafeInteger(counter.seq)) throw httpError("Order numbering requires review.", 503);
  const number = String(counter.seq).padStart(5, "0");
  if (await Order.exists({ orderNumber: number })) throw httpError("Order numbering requires review.", 503);
  return number;
};

// Unique invoice number: date + millisecond timestamp + crypto random.
const generateInvoiceNumber = async () => {
  const dateString = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const timeMs = Date.now().toString(36).toUpperCase();
  const randomStr = crypto.randomBytes(2).toString("hex").toUpperCase();
  return `INV-${dateString}-${timeMs}-${randomStr}`;
};

// it is used to validate and convert product quantity into a safe integer before processing an order.
const parsePieces = (value) => {
  if (typeof value === "number") return Number.isInteger(value) ? value : null;
  if (typeof value === "string" && /^\d+$/.test(value.trim()))
    return Number(value.trim());
  return null;
};

// ───────────── stock reservation for set-based lines ─────────────
const RESERVE_MS =
  (Number(process.env.SET_RESERVATION_MINUTES) > 0
    ? Number(process.env.SET_RESERVATION_MINUTES)
    : 30) *
  60 *
  1000;
const isSetLine = (i) => Boolean(i.setId && i.colour);
// A repeated SKU can span several piece lines. Only restore the lines
// actually deducted, even if the retailer replenishes stock before cancellation.
const shortPieceId = (item, index) => "pieces:" + index + ":" + item.product;
const shortLineId = (i) =>
  `${i.product}|${i.setId}|${String(i.colour).toLowerCase()}`;

// All-or-nothing, atomic per line (conditional decrement): either every set line is held or none is.
const pieceFilter = (item, credit) => ({
  _id: item.product,
  "setConfigs.0": { $exists: false },
  stockReceipt: { $exists: false },
  stock: { $type: "number", $mod: [1, 0], $gte: credit ? 0 : item.pieces,
    $lte: Number.MAX_SAFE_INTEGER - (credit ? item.pieces : 0) },
  $or: [{ stockVersion: { $exists: false } },
    { stockVersion: { $type: "number", $gte: 1, $lt: Number.MAX_SAFE_INTEGER, $mod: [1, 0] } }],
  $expr: { $and: [{ $isNumber: "$stock" },
    { $or: [{ $isNumber: "$stockVersion" }, { $eq: [{ $type: "$stockVersion" }, "missing"] }] },
    { $or: [{ $eq: [{ $type: "$setConfigs" }, "missing"] },
      { $eq: ["$setConfigs", { $literal: [] }] }] }] },
});

async function completeHold(orderId,pin,hold) {
  try {
    const moves=await publishHold(orderId,pin,hold);
    await saleAlerts(moves);
  } catch (error) {
    const reversed=await unwindHold(orderId,pin);
    if(reversed?.stockWork.kind==="fresh" && reversed.shipping?.quoteId)
      await releaseUnusedQuote(reversed.shipping.quoteId,reversed.userId,orderId);
    if (!reversed && await Order.exists({_id:orderId,setStockReserved:true,
        "setReservation.cycleId":hold.setReservation.cycleId,stockRecoveryId:{$exists:false}})) return;
    throw error;
  }
}

// Idempotent: holds the order's set lines if it does not hold them yet, otherwise extends the hold.
// Local checkout uses the same product receipt and conditional write as a return.
// The order becomes held only after every debit and movement can be proven.
async function checkoutPlan(row, fresh = false) {
  const cycle = row.setReservation?.cycleId;
  requireReturn(row.status === "pending" && ["pending", "failed"].includes(row.paymentStatus) &&
    row.paidAt == null && !row.cfPaymentId && row.stockDeducted === false &&
    row.stockRestored === false && row.setStockReserved === false &&
    cycle instanceof mongoose.Types.ObjectId && row.setReservation.startedAt instanceof Date &&
    row.setReservedUntil instanceof Date && row.setReservedUntil > row.setReservation.startedAt &&
    !Object.hasOwn(row, "paidReturnKey") && !Object.hasOwn(row.setReservation, "releaseKey") &&
    Array.isArray(row.stockShortLines) && !row.stockShortLines.length && Array.isArray(row.items));
  checkFailureReceipts(row);
  const lines = row.items.filter(isSetLine).map(item => ({
    item, id: failureMovementId(row, item, true),
  }));
  const ids = new Set(lines.map(l => String(l.id)));
  requireReturn(ids.size && ids.size === lines.length);
  const all = await failureMovements(row.orderNumber);
  const prior = all.filter(m => !ids.has(String(m._id)));
  requireReturn(!fresh || !all.length);
  if (prior.length) {
    const previous = inspectOrderStock({ ...row, setReservedUntil: undefined }, prior);
    requireReturn(!previous.needsReview &&
      previous.lines.every(l => l.state === (isSetLine(row.items[l.index]) ? "released" : "no-hold")));
  }
  const last = new Date(Math.max(0, ...prior.map(m => +m.createdAt)));
  const verify = (m, o, i, id) => requireReturn(id.equals(m?._id) && i.product.equals(m.product) &&
    m.type === "order_reserve" && m.unit === "sets" && m.actor === "system" &&
    m.setId === i.setId && m.colour === i.colour && m.note === "Held for " + o.orderNumber &&
    Number.isSafeInteger(m.before) && Number.isSafeInteger(m.after) && m.after >= 0 &&
    m.change === -i.sets && m.before - m.after === i.sets && m.createdAt instanceof Date && m.createdAt > last);
  const products = new Map();
  let unfinished = false;
  for (const line of lines) {
    const { item: i, id } = line;
    requireReturn(i.product instanceof mongoose.Types.ObjectId && Number.isSafeInteger(i.sets) &&
      i.sets > 0 && Number.isSafeInteger(i.pieces) && i.pieces === i.sets * i.piecesPerSet);
    const key = String(i.product);
    if (!products.has(key)) {
      const p = await failureProduct(i.product);
      requireReturn(p && p.isAvailable !== false);
      products.set(key, { p, base: p.stockVersion ?? 0, count: 0, matched: false });
    }
    const entry = products.get(key), p = entry.p, r = p.stockReceipt;
    const receipt = id.equals(r?.movementId) ? r : undefined;
    const m = all.find(x => id.equals(x._id));
    if (m || receipt) {
      requireReturn(!unfinished && !fresh);
      entry.base--;
      if (m) verify(m, row, i, id);
      if (receipt) {
        requireReturn(cycle.equals(receipt.recoveryId) && receipt.version === p.stockVersion &&
          receipt.type === "order_reserve" && receipt.unit === "sets" &&
          (!m || (+receipt.appliedAt === +m.createdAt && m.before === receipt.before)));
        entry.matched = true;
      }
    }
    if (!m || receipt) unfinished = true;
    const build = (p, item, o, r) => failureTarget(p, item, o, r, true);
    const plan = build(p, i, row, receipt || m);
    line.before = plan.move.before;
    line.offset = entry.count++;
    line.spec = { id, cycle, type: "order_reserve", unit: "sets", quantity: -i.sets, build, verify };
  }
  const bases = [];
  for (const { p, base, matched } of products.values()) {
    requireReturn(Number.isSafeInteger(base) && base >= 0 &&
      (!Object.hasOwn(p, "stockReceipt") || matched));
    bases.push(base);
  }
  for (const l of lines) l.version = products.get(String(l.item.product)).base + l.offset;
  const state = { ...row };
  for (const k of ["stockRecoveryId", "createdAt", "updatedAt"]) delete state[k];
  const hash = crypto.createHash("sha256").update("checkout-reserve-v1").update(
    mongoose.mongo.BSON.serialize({ _id: row._id, snapshot: sweepSnapshot(state), prior,
      bases, balances: lines.map(l => l.before) }));
  const pin = new mongoose.Types.ObjectId(hash.digest().subarray(0, 12));
  return { pin, lines, last, unfinished, all };
}

async function finishCheckout(row, guard) {
  requireReturn(localReturnScope() && typeof guard === "function");
  const plan = await checkoutPlan(row);
  requireReturn(plan.pin.equals(row.stockRecoveryId));
  const owner = { _id: row._id, stockRecoveryId: plan.pin, $expr: sweepSnapshot(row) };
  for (const l of plan.lines) {
    await applyFailureItem(row, owner, l.item, plan.last, guard, l.version, l.spec);
  }
  const final = await checkoutPlan(row);
  requireReturn(!final.unfinished && final.pin.equals(plan.pin) &&
    !inspectOrderStock({ ...row, setStockReserved: true }, final.all).needsReview);
  const until = await guard();
  requireReturn(until instanceof Date && localReturnScope());
  const done = await Order.collection.updateOne({ ...owner,
    $expr: { $and: [owner.$expr, { $lt: ["$$NOW", { $literal: until }] }] } },
    { $set: { setStockReserved: true }, $unset: { stockRecoveryId: 1 },
      $currentDate: { updatedAt: true } }, failureWrite);
  requireReturn(done.modifiedCount === 1);
  const ids = new Set(final.lines.map(l => String(l.id)));
  await saleAlerts(final.all.filter(m => ids.has(String(m._id))));
}

async function reserveCheckout(order, draft) {
  const db = Order.db.db;
  const { reserveImport } = await import("./importGuard.js");
  requireReturn(localReturnScope() && Order.db.db === db);
  const lease = await reserveImport("checkout-reserve");
  const guard = async () => {
    const until = await lease.guard();
    requireReturn(until instanceof Date && localReturnScope() && Order.db.db === db);
    return until;
  };
  try {
    await guard();
    const _id = order._id;
    const original = draft ? order.toObject({ transform: false }) :
      await Order.collection.findOne({ _id, status: "pending", stockRecoveryId: { $exists: false },
        paymentStatus: { $in: ["pending", "failed"] }, paidAt: null, ...noOpenFailure }, failureRead);
    if (!original || (order.setReservation &&
        !order.setReservation.cycleId?.equals(original.setReservation?.cycleId)))
      throw httpError("Reservation changed. Please refresh the order.", 409);
    const hold = newSetHold();
    if (!draft && original.setStockReserved === true) {
      requireReturn(original.setReservation?.cycleId && original.setReservedUntil instanceof Date);
      await guard();
      const extension = await Order.collection.updateOne({ _id, $expr: sweepSnapshot(original) },
        { $max: { setReservedUntil: hold.setReservedUntil } }, failureWrite);
      requireReturn(extension.matchedCount === 1);
      return;
    }
    requireReturn(original.setStockReserved === false && original.setReservedUntil == null);
    const next = { ...original, ...hold };
    const { pin, all } = await checkoutPlan(next, true === draft || !original.setReservation);
    requireReturn(!original.setReservation || all.length > 0);
    const until = await guard();
    if (draft) {
      order.set({ ...hold, stockRecoveryId: pin });
      await order.save(failureWrite);
    } else {
      const claimed = await Order.collection.updateOne({ _id, $expr: { $and: [
        sweepSnapshot(original), { $lt: ["$$NOW", { $literal: until }] }] } },
        { $set: { ...hold, stockRecoveryId: pin }, $currentDate: { updatedAt: true } }, failureWrite);
      requireReturn(claimed.modifiedCount === 1);
    }
    const row = await Order.collection.findOne({ _id, stockRecoveryId: pin }, failureRead);
    requireReturn(row);
    await finishCheckout(row, guard);
  } finally { await lease.release(); }
}

export const reserveForOrder = async (order) => {
  if (!(order.items || []).some(isSetLine)) return;
  if (localReturnScope() && order.setStockReserved !== true) return reserveCheckout(order, false);
  const hold = newSetHold();
  const eligible = {
    _id: order._id,
    status: "pending",
    paymentStatus: { $ne: "paid" },
    paidAt: null,
    stockDeducted: { $ne: true },
    stockRestored: { $ne: true },
    stockRecoveryId: { $exists: false },
    ...noOpenFailure,
  };
  const opts = { writeConcern: { w: "majority", j: true } };
  const observed = order.setReservation
    ? { "setReservation.cycleId": order.setReservation.cycleId }
    : {};
  const job=stockPlan(order,"renew");
  const claim = localReturnScope() ? null : await Order.findOneAndUpdate(
    { ...eligible, ...observed, setStockReserved: { $ne: true } },
    { $set: { setStockReserved:false, stockRecoveryId:job.id, stockWork:job } },
    { ...opts, new: false, runValidators: true },
  )
    .select("+setReservation")
    .lean();
  if (!claim) {
    // Extending a live hold does not deduct again or replace its identity.
    const extended = await Order.updateOne(
      { ...eligible, ...observed, setStockReserved: true },
      { $max: { setReservedUntil: hold.setReservedUntil } },
      opts,
    );
    if (extended.matchedCount !== 1)
      throw httpError("Reservation changed. Please refresh the order.", 409);
    return;
  }
  await completeHold(order._id,job.id,hold);
};

function newSetHold() {
  const startedAt = new Date();
  return {
    setReservation: { cycleId: new mongoose.Types.ObjectId(), startedAt },
    setReservedUntil: new Date(startedAt.getTime() + RESERVE_MS),
  };
}

// Do not overwrite a failure that still owns the reservation.
const noOpenFailure = {
  restoreJob: { $exists: false },
  paidReturnKey: { $exists: false },
  "setReservation.releaseKey": { $exists: false },
  paymentFailureReceipts: { $not: { $elemMatch: { state: { $ne: "done" } } } },
};

// Payment failure and cancellation can release a hold before it expires.
export const releaseReservation = async (orderId, why = "Hold released") =>
  releaseHeldReservation(orderId, why);

const releaseHeldReservation = async (
  orderId,
  why,
  expectedExpiry,
  failure,
) => {
  if (localReturnScope())
    return returnHeldStock(orderId, why, expectedExpiry, failure);
  const row = await Order.findById(orderId).select("+restoreJob +setReservation").lean();
  if (!row) return false;
  if (row.restoreJob) {
    await finishRestoration(orderId);
    return false;
  }
  const claim = await Order.findOneAndUpdate(
    {
      _id: orderId, updatedAt:row.updatedAt,
      stockRecoveryId: { $exists: false },
      ...(failure ? { $expr: failureSnapshot(failure) } : {}),
      ...noOpenFailure,
      ...(expectedExpiry === undefined
        ? {}
        : {
            setReservedUntil: expectedExpiry.setReservedUntil,
            setReservation:
              expectedExpiry.setReservation === undefined
                ? { $exists: false }
                : { $eq: expectedExpiry.setReservation },
          }),
      setStockReserved: true,
      stockDeducted: { $ne: true },
      paymentStatus: { $ne: "paid" },
    },
    { $set: { restoreJob: restorationPlan(row, "order_release", "system", why) } },
    { writeConcern: { w: "majority", j: true } },
  );
  if (!claim) return false;
  await finishRestoration(orderId);
  return true;
};

// Share an overlapping pre-check only. A later request must see new expiries.
const pendingExpiry = new WeakMap();
function sweepForCheckout() {
  const db=Order.db.getClient();
  if(!pendingExpiry.has(db)) {
    const task=releaseExpiredReservations().finally(()=>pendingExpiry.delete(db));
    pendingExpiry.set(db,task);
  }
  return pendingExpiry.get(db);
}
const expiryPages = new WeakMap();
export const releaseExpiredReservations = async () => {
  const cutoff = new Date();
  const client = localReturnScope() ? Order.db.getClient() : null;
  const after = client && expiryPages.get(client);
  const due = await Order.find({
    ...(after ? { _id: { $gt: after } } : {}),
    stockRecoveryId: { $exists: false },
    "setReservation.releaseKey": { $exists: false },
    setStockReserved: true,
    stockDeducted: { $ne: true },
    paymentStatus: { $ne: "paid" },
    setReservedUntil: { $lt: cutoff },
  })
    .select("_id setReservedUntil setReservation")
    .sort(client ? { _id: 1 } : {})
    .limit(200)
    .lean();
  if (client) expiryPages.set(client, due.length === 200 ? due.at(-1)._id : undefined);
  let released = 0, deferred = 0;
  for (const o of due) {
    const expiry = o.setReservedUntil;
    if (!(expiry instanceof Date) || !(expiry < cutoff)) continue;
    // Match the exact expiry we read so a later renewal wins.
    try {
      if (await releaseHeldReservation(o._id, "Hold expired", o)) released++;
    } catch (error) {
      if (!client) throw error;
      deferred++;
    }
  }
  if (deferred) console.warn("[stock] Expired holds deferred:", deferred);
  return released;
};

const lineKeyOf = (raw) => JSON.stringify([
  String(raw.productId).toLowerCase(), normaliseSetId(raw.setId), colourKey(raw.colour),
]);

const heldForQuote = (userId, quoteId) =>
  userId && mongoose.isObjectIdOrHexString(quoteId)
    ? Order.findOne({
        userId, "shipping.quoteId": quoteId, status: "pending", paidAt: null,
        paymentStatus: { $in: ["pending", "failed"] }, setStockReserved: true,
        stockRecoveryId: { $exists: false }, ...noOpenFailure,
      }).select("items").lean()
    : null;

const buildOrderItems = async (cartItems, held = null, checkHolds = false) => {
  if (!Array.isArray(cartItems) || cartItems.length === 0) {
    throw httpError("Cart is empty.");
  }
  if (cartItems.length > 100) throw httpError("Too many items in one order.");

  // Merge duplicate lines first (same product + set + colour, or the same legacy product),
  // so two lines can never be used to get past a stock limit.
  const merged = new Map();
  for (const raw of cartItems) {
    if (!raw || !mongoose.isObjectIdOrHexString(raw.productId)) {
      throw httpError("Invalid cart item.");
    }
    const isSetLine = Boolean(raw.setId || raw.colour);
    if (isSetLine && (typeof raw.setId !== "string" || !raw.setId.trim() ||
        typeof raw.colour !== "string" || !raw.colour.trim())) throw httpError("Invalid cart item.");
    const qty = parsePieces(isSetLine ? raw.sets : raw.pieces);
    if (!Number.isSafeInteger(qty) || qty < 1) throw httpError("Invalid cart item.");
    const key = lineKeyOf(raw);
    const prev = merged.get(key);
    merged.set(key, {
      productId: String(raw.productId).toLowerCase(),
      setId: isSetLine ? raw.setId : undefined,
      colour: isSetLine ? raw.colour : undefined,
      isSetLine,
      qty: (prev?.qty || 0) + qty,
    });
  }

  const claims = checkHolds ? await heldPieces([...new Set([...merged.values()]
    .filter(line=>!line.isSetLine).map(line=>line.productId))]
    .map(id=>new mongoose.Types.ObjectId(id)),held?._id) : new Map();
  const productCache = new Map();
  const loadProduct = async (productId) => {
    if (!productCache.has(productId)) {
      productCache.set(productId, await Product.findById(productId).lean());
    }
    return productCache.get(productId);
  };

  // Resolve every line against the SAVED product (composition and stock are never client values).
  const resolved = [];
  for (const line of merged.values()) {
    const product = await loadProduct(line.productId);
    if (!product || !product.isAvailable) {
      throw httpError(`A product in your cart is no longer available.`);
    }
    if (hasSetConfigs(product)) {
      if (!line.isSetLine) {
        throw httpError(
          `${product.name}: please choose a colour and number of sets.`,
        );
      }
      const reserved = held?.items.find((i) =>
        String(i.product) === line.productId && i.setId === normaliseSetId(line.setId) &&
        colourKey(i.colour) === colourKey(line.colour) && i.sets === line.qty);
      const setLine = resolveSetLine(
        product,
        { setId: line.setId, colour: line.colour, sets: line.qty },
        httpError, reserved?.sets ?? 0,
      );
      resolved.push({ product, kind: "set", ...setLine });
      continue;
    }
    if (line.isSetLine) {
      throw httpError(`${product.name} is not sold by colour and set.`);
    }
    const pieces = line.qty;
    if (pieces > MAX_PIECES_PER_LINE) {
      throw httpError(
        `Quantity too large. Maximum ${MAX_PIECES_PER_LINE} pieces per product.`,
      );
    }
    if (typeof product.stock === "number" && claims.has(line.productId) &&
        product.stock - claims.get(line.productId) < pieces) {
      throw httpError("This quantity is unavailable. Check My Orders for pending reservations.",409);
    }
    if (typeof product.stock === "number" && product.stock < pieces) {
      throw httpError(
        `Insufficient stock for ${product.name}. Available: ${product.stock} pieces.`,
      );
    }
    // Legacy piece-based product: one set = SET_SIZE pieces, so pieces must be whole sets.
    const qtyError = getQuantityError(pieces, {
      min: SET_SIZE,
      step: SET_SIZE,
    });
    if (qtyError) throw httpError(`${product.name}: ${qtyError}`);
    resolved.push({ product, kind: "legacy", pieces, sets: pieces / SET_SIZE });
  }

  // Minimum order: MIN_SETS sets in TOTAL across the whole cart (any mix of products/colours).
  const totalSets = resolved.reduce((sum, r) => sum + r.sets, 0);
  const minError = cartMinSetsError(totalSets);
  if (minError) throw httpError(minError);

  // Bulk-discount tiers use the product's total pieces across all of its lines.
  const piecesByProduct = new Map();
  for (const r of resolved) {
    const id = String(r.product._id);
    piecesByProduct.set(id, (piecesByProduct.get(id) || 0) + r.pieces);
  }

  const items = [];
  for (const r of resolved) {
    const { product } = r;
    const productPieces = piecesByProduct.get(String(product._id));
    const listPricePerPiece = +Number(product.price).toFixed(2);
    let pricePerPiece = listPricePerPiece;
    if (
      Array.isArray(product.bulkDiscountTiers) &&
      product.bulkDiscountTiers.length > 0
    ) {
      const applicable = product.bulkDiscountTiers
        .filter((t) => productPieces >= t.minPieces)
        .sort((a, b) => b.minPieces - a.minPieces)[0];
      if (applicable) {
        pricePerPiece = +(
          product.price *
          (1 - applicable.discountPercent / 100)
        ).toFixed(2);
      }
    }
    if (!Number.isSafeInteger(Math.round(pricePerPiece * 100) * r.pieces) || pricePerPiece <= 0) {
      throw httpError(
        `${product.name} cannot be ordered online right now (price not set).`,
      );
    }
    const gstCfg = getGstConfig();
    const hsnCode = product.hsnCode || gstCfg.defaultHsn;
    const gstRate =
      typeof product.gstRate === "number"
        ? product.gstRate
        : gstCfg.defaultRate;
    if (!hsnCode || gstRate === null) {
      throw httpError(
        `${product.name} cannot be ordered online right now (tax details not set).`,
      );
    }
    const base = {
      product: product._id,
      name: product.name,
      image: product.image,
      // Only the server-resolved product can supply invoice metadata.
      ...(product.sku ? { sku: product.sku } : {}),
      ...(listPricePerPiece > pricePerPiece ? { listPricePerPiece } : {}),
      pricePerPiece,
      pieces: r.pieces,
      sets: r.sets,
      remainderPieces: 0,
      moqMet: true,
      subtotal: (Math.round(pricePerPiece * 100) * r.pieces) / 100,
      hsnCode,
      gstRate,
      taxDefaulted: !product.hsnCode || typeof product.gstRate !== "number",
      unitWeightGrams:
        typeof product.weightGrams === "number" && product.weightGrams > 0
          ? product.weightGrams
          : 0,
    };
    if (r.kind === "set") {
      Object.assign(base, {
        colour: r.colour,
        setId: r.setId,
        piecesPerSet: r.piecesPerSet,
        setSizes: r.setSizes,
      });
    }
    items.push(base);
  }
  return items;
};

// Same cart + same total => same order (stops double-click / retry duplicates).
const itemsSignature = (items) =>
  JSON.stringify(items.map((i) => JSON.stringify([
    String(i.product), i.setId || "", i.colour || "", i.pieces, i.sets, i.pricePerPiece,
    i.piecesPerSet, (i.setSizes || []).map((s) => [s.size, s.qty]),
    i.hsnCode, i.gstRate, i.shippingShare, i.taxableValue, i.cgst, i.sgst, i.igst,
  ])).sort());

// Server-side GST for an order: the only place tax is calculated for new orders and quotes.
// Domestic: CGST+SGST (Rajasthan) or IGST. Export: zero-rated under LUT, only when the LUT is active.
// Shipping is part of the value of supply, so it is spread over the goods lines in proportion
// to their value and taxed at each line's own rate (the extra paise land on the last line).
const allocateShipping = (items, charge) => {
  if (!(charge > 0) || items.length === 0) return items.map(() => 0);
  const total = Math.round(charge * 100);
  const weights = items.map(
    (i) => Math.round(i.pricePerPiece * 100) * i.pieces,
  );
  const sum = weights.reduce((a, b) => a + b, 0);
  if (!Number.isSafeInteger(sum + total) || sum <= 0)
    throw httpError("Order amount is too large.");
  let used = 0;
  return weights.map((w, idx) => {
    if (idx === weights.length - 1) return (total - used) / 100;
    // Never charge a negative remainder when many small lines round up.
    const numerator = BigInt(total) * BigInt(w);
    const rounded = Number((2n * numerator + BigInt(sum)) / (2n * BigInt(sum)));
    const part = Math.min(total - used, rounded);
    used += part;
    return part / 100;
  });
};

const buildTaxSnapshot = (
  items,
  shipping,
  at = new Date(),
  shippingCharge = 0,
) => {
  const cfg = getGstConfig();
  const isExport = !isIndiaCountry(shipping.country);
  if (isExport && !isLutActive(at)) {
    if (cfg.lutEnabled) {
      console.warn(
        "[gst] LUT_EXPORT_ENABLED is true but LUT_ARN / validity dates are missing or today is outside them: international order blocked.",
      );
    }
    throw httpError(
      "International orders cannot be placed online yet. Please contact us to place an export order.",
    );
  }
  let r;
  const shares = allocateShipping(items, shippingCharge);
  try {
    r = computeGst({
      items: items.map((i, idx) => ({
        pricePerPiece: i.pricePerPiece,
        pieces: i.pieces,
        gstRate: i.gstRate,
        extraTaxable: shares[idx],
      })),
      shippingState: shipping.state,
      sellerState: cfg.sellerState,
      isExport,
    });
  } catch (e) {
    if (String(e.message).startsWith("Unknown Indian state")) {
      throw httpError(
        `"${shipping.state}" is not a recognised Indian state. Please correct the delivery address.`,
      );
    }
    throw httpError("Tax could not be calculated for this order.", 500);
  }
  const country = shipping.country || "India";
  const taxedItems = items.map((it, idx) => ({
    ...it,
    gstRate: r.lines[idx].gstRate,
    taxableValue: r.lines[idx].taxableValue,
    shippingShare: shares[idx],
    cgst: r.lines[idx].cgst,
    sgst: r.lines[idx].sgst,
    igst: r.lines[idx].igst,
  }));
  const tax = {
    treatment: isExport ? "export_lut" : "domestic",
    sellerGstin: getCompanyDetails().gstin,
    placeOfSupply: isExport ? country : shipping.state,
    placeOfSupplyCode: r.placeOfSupplyCode,
    customerCountry: country,
    customerCountryCode: getCountryCode(country),
    currency: "INR",
    taxableAmount: r.taxableAmount,
    shippingAmount: shippingCharge > 0 ? shippingCharge : 0,
    cgstAmount: r.cgstAmount,
    sgstAmount: r.sgstAmount,
    igstAmount: r.igstAmount,
    totalTax: r.totalTax,
    roundOff: r.roundOff,
    usedDefaultTaxConfig: items.some((i) => i.taxDefaulted),
  };
  if (isExport) {
    tax.lutArn = cfg.lutArn;
    tax.lutValidFrom = cfg.lutValidFrom;
    tax.lutValidTo = cfg.lutValidTo;
    tax.lutDeclaration = LUT_DECLARATION;
  }
  return { items: taxedItems, tax, totalAmount: r.totalAmount };
};

// Read-only price breakdown for checkout (nothing is saved).
// Used by the shipping-quote endpoints: the same server-side cart validation as checkout.
export const buildOrderItemsForShipping = (cartItems) =>
  buildOrderItems(cartItems);

const CUSTOMER_GST_TEXT_MAX = 200;

// Validates the customer-provided GST details. Nothing is inferred: only what the customer typed.
const normaliseCustomerGst = (input) => {
  if (!input || typeof input !== "object")
    return { gstin: "", legalName: "", registeredAddress: "" };
  const { value, error } = validateGstin(input.gstin);
  if (error) throw httpError(error);
  const text = (v) =>
    String(v ?? "")
      .trim()
      .replace(/\s+/g, " ")
      .slice(0, CUSTOMER_GST_TEXT_MAX);
  return {
    gstin: value,
    legalName: value ? text(input.legalName) : "",
    registeredAddress: value ? text(input.registeredAddress) : "",
  };
};

const shippingForOrder = (s) => ({
  method: s.method,
  charge: s.charge || 0,
  currency: "INR",
  estimatedDays: s.estimatedDays || "",
  totalWeightKg: s.totalWeightKg || 0,
  chargeableKg: s.chargeableKg || 0,
  rateKey: s.rateKey || "",
  rateName: s.rateName || "",
  baseCharge: s.baseCharge || 0,
  perKgCharge: s.perKgCharge || 0,
  quoteId: s.quoteId || undefined,
  ...(s.checkoutId ? { checkoutId: s.checkoutId, shippingAddressId: s.shippingAddressId } : {}),
  ...(s.calculation ? { calculation: s.calculation, quoteRevision: s.quoteRevision } : {}),
  quoteCurrency: s.quoteCurrency || "",
  quoteAmount: s.quoteAmount || 0,
});

const quoteRequiredError = () => {
  const error = httpError(
    `${QUOTE_MESSAGE}. Request a shipping quote and wait for approval before paying.`,
    409,
  );
  error.code = "SHIPPING_QUOTE_REQUIRED";
  return error;
};

export const quoteOrder = async (cartItems, shippingAddress, options = {}) => {
  const held = await heldForQuote(options.userId, options.shippingQuoteId);
  const built = await buildOrderItems(cartItems, held, true);
  const address = {
    state: shippingAddress.state,
    country: shippingAddress.country || "India",
  };
  const ship = await resolveShipping({
    items: built,
    address: { ...shippingAddress, ...address },
    userId: options.userId,
    quoteId: options.shippingQuoteId,
    checkoutId: options.checkoutId, shippingAddressId: options.shippingAddressId,
  });
  if (held && !held._id.equals(ship.orderId)) throw httpError("Shipping quote changed.", 409);
  const { items, tax, totalAmount } = buildTaxSnapshot(
    built,
    address,
    new Date(),
    ship.charge,
  );
  const productSubtotal = +items
    .reduce((sum, i) => sum + i.subtotal, 0)
    .toFixed(2);
  const existingQuote = ship.requiresQuote
    ? await findMyQuoteForCart({
        userId: options.userId,
        checkoutId: options.checkoutId, shippingAddressId: options.shippingAddressId,
        items: built,
        address: { ...shippingAddress, ...address },
      })
    : null;
  return {
    ...tax,
    totalAmount: ship.requiresQuote ? null : totalAmount,
    productSubtotal,
    gstAmount: tax.totalTax,
    shipping: {
      enabled: ship.enabled,
      estimate:ship.estimate, estimateUnavailable:ship.estimateUnavailable,
      method: ship.method,
      charge: ship.charge || 0,
      requiresQuote: Boolean(ship.requiresQuote),
      message: ship.message || "",
      estimatedDays: ship.estimatedDays || "",
      chargeableKg: ship.chargeableKg || 0,
      totalWeightKg: ship.totalWeightKg || 0,
      quote: existingQuote,
      calculation: ship.calculation,
    },
    items: items.map((i) => ({
      productId: String(i.product),
      name: i.name,
      colour: i.colour || "",
      setId: i.setId || "",
      sets: i.sets,
      piecesPerSet: i.piecesPerSet,
      setSizes: i.setSizes,
      pieces: i.pieces,
      pricePerPiece: i.pricePerPiece,
      subtotal: i.subtotal,
      hsnCode: i.hsnCode,
      gstRate: i.gstRate,
      taxableValue: i.taxableValue,
      cgst: i.cgst,
      sgst: i.sgst,
      igst: i.igst,
    })),
  };
};

// A review changes only the shipping share of the submitted items and its GST.
// The signed-in owner must accept this exact revision when opening Cashfree.
const hour = 3600000;
const stale = () => httpError("Order changed or expired. Refresh the order before continuing.",409);
const unpaidReview = row => ({
  _id:row._id, userId:row.userId, status:"pending", paymentStatus:row.paymentStatus,
  paidAt:null, cfPaymentId:{$in:["",null]}, stockRestored:false, stockDeducted:false,
  paymentIssue:{$in:["",null]}, refundRequired:{$ne:true}, stockRecoveryId:{$exists:false},
  "cancellation.state":{$nin:["requested","approved"]}, ...noOpenFailure,
  "review.revision":row.review.revision, "review.dueAt":{$gt:new Date()},
  totalAmount:row.totalAmount,
});
const unissued = { paymentAttempt:0, cfOrderId:"", paymentSessionId:"",
  $or:[{"review.sessionUntil":{$exists:false}},{"review.sessionUntil":{$lte:new Date()}}] };

async function newReview(userId,cart,shipping,gst,options) {
  if (!validCheckout(options.checkoutId)) throw httpError("Refresh checkout and try again.");
  const checkoutId=options.checkoutId;
  const replaces=options.replaces;
  if (replaces) {
    if (typeof replaces!=="string" || !mongoose.isObjectIdOrHexString(replaces)) throw stale();
    const old=await Order.findOne({_id:replaces,userId,status:"cancelled",paidAt:null,
      paymentStatus:{$in:["pending","failed"]},refundRequired:{$ne:true}}).lean();
    if (!old) throw stale();
    if (old.cfOrderId || old.paymentAttempt || old.paymentSessionId) {
      const id=old.cfOrderId;
      if (!id || !paymentService.issuedAttempt(old,id) ||
          paymentService.attemptNumber(old,id)!==old.paymentAttempt) throw stale();
      const cf=await paymentService.fetchCashfreeOrder(id);
      if (cf?.order_id!==id || !["EXPIRED","TERMINATED"].includes(cf.order_status) ||
          !paymentService.matchesBuyer(cf,old,true) || !paymentService.matchesOrder(cf,old) ||
          !(await paymentService.paymentEvidence(old,cf))?.clear) throw stale();
    }
  }
  const signature=crypto.createHash("sha256").update(JSON.stringify([
    cart.map(x=>[x?.productId,x?.setId,x?.colour,x?.pieces,x?.sets]), shipping,gst,
    options.shippingQuoteId,options.shippingAddressId,replaces,
  ])).digest("hex");
  // Quote IDs and their expiry can change on refresh. Only a deliberate new
  // purchase gets its own key. Old orders remain protected by checkoutId.
  const lines=cart.map(x=>JSON.stringify([String(x?.productId).toLowerCase(),x?.setId||"",
    x?.colour||"",Number(x?.setId?x?.sets:x?.pieces)])).sort();
  const address=["addressLine1","addressLine2","city","state","pincode","country","alternatePhone"]
    .map(k=>String(shipping[k]||"").trim().toLowerCase().replace(/\s+/g," "));
  const activeIntent=crypto.createHash("sha256").update(JSON.stringify([
    lines,address,gst,replaces||"",options.newPurchase===true?checkoutId:""
  ])).digest("hex");
  const prior=await Order.findOne({userId,"review.checkoutId":checkoutId}).select("+review +cancellation +stockRecoveryId").lean();
  if (prior && prior.review.signature!==signature) throw stale();
  if (prior?.stockRecoveryId) throw stale();
  const existing = prior || await Order.findOne({userId,activeIntent,status:"pending",paidAt:null})
    .select("+review +cancellation +stockRecoveryId").lean();
  if (existing && String(existing.shipping?.quoteId || "") !== String(options.shippingQuoteId || ""))
    throw stale();
  if (existing && (existing.stockRecoveryId || existing.status!=="pending" ||
      existing.paymentStatus==="paid" || !existing.review || +existing.review.dueAt<=Date.now()))
    throw stale();
  return {prior:existing,activeIntent,initial:{checkoutId,signature,revision:0,dueAt:new Date(Date.now()+48*hour),
    ...(replaces?{replaces}:{})}};
}

function publicReview(row) {
  const r=row.review;
  if (!r) return;
  const expired=!(r.dueAt instanceof Date && +r.dueAt>Date.now());
  const approved=r.revision>0 && r.amount===row.totalAmount;
  const canPay=approved && !expired && row.status==="pending" && row.paymentStatus!=="paid" &&
    !row.paymentIssue && !row.refundRequired && row.cancellation?.state!=="requested";
  return {...pick(r,"revision estimate dueAt actualKg amount approvedAt note replaces"),approved,expired,canPay,
    canRevise: !row.paymentAttempt && !row.cfOrderId && !row.paymentSessionId && !expired &&
      row.status==="pending" && row.paymentStatus!=="paid" && !row.paymentIssue && !row.refundRequired};
}

// A held set already belongs to this order. Credit only those exact lines
// during validation. Never accept quantities, prices or tax sent by an admin.
async function validateLines(row) {
  const now=await buildOrderItems(row.items.map(i=>({productId:String(i.product),
    pieces:i.pieces,sets:i.sets,setId:i.setId,colour:i.colour})),row.setStockReserved?row:null);
  if (itemsSignature(buildTaxSnapshot(now,row.shippingAddress,new Date(),row.shipping.charge).items)
      !==itemsSignature(row.items))
    throw httpError("Products, prices or composition changed. Use a replacement checkout.",409);
}

// A short piece review should not reject an unrelated checkout. Queue locally
// to avoid a polling storm. The existing MongoDB lease remains authoritative.
const pieceTurns = new WeakMap();
async function reservePieceReview() {
  const db = Order.db.db;
  const busy = () => httpError("Stock review is busy. Refresh My Orders.", 409);
  if (!db || Order.db.readyState !== 1) throw busy();
  // Bound the local backlog inside the 30s HTTP budget. A different
  // process holding the lease gets at most two seconds of contention wait.
  const maxQueueMs = 10000;
  const started = performance.now();
  const waiting = pieceTurns.get(db);
  const queue = waiting || new Set();
  if (!waiting) pieceTurns.set(db, queue);
  else {
    if (queue.size >= 100) throw busy();
    await new Promise((resolve, reject) => {
      const resume = () => { clearTimeout(timer); resolve(); };
      const timer = setTimeout(() => { queue.delete(resume); reject(busy()); }, maxQueueMs);
      queue.add(resume);
    });
  }
  const next = () => {
    const resume = queue.values().next().value;
    if (resume) { queue.delete(resume); resume(); }
    else pieceTurns.delete(db);
  };
  const queueDeadline = started + maxQueueMs;
  const contentionDeadline = Math.min(queueDeadline, performance.now() + 2000);
  const available = (until) => db === Order.db.db && Order.db.readyState === 1 && performance.now() < until;
  try {
    const { reserveImport } = await import("./importGuard.js");
    let contended = false;
    while (available(contentionDeadline)) {
      let lease;
      try { lease = await reserveImport("review-pieces"); }
      catch (err) {
        if (err.statusCode !== 409 || !available(contentionDeadline)) throw err;
        const lock = await db.collection("combinedImportLocks").findOne(
          { _id: "catalogue-import" },
          { projection: { jobId: 1 }, readPreference: "primary", maxTimeMS: 250 },
        );
        if (lock && lock.jobId !== "review-pieces") throw err;
        contended = true;
        await new Promise(resolve => setTimeout(resolve, 30 + Math.floor(Math.random() * 30)));
        continue;
      }
      // A slow first majority acknowledgement is not a competing owner.
      // Revalidate the order after that delay. Never extend a contention wait.
      if (!available(contended ? contentionDeadline : queueDeadline)) {
        await lease.release();
        throw busy();
      }
      const waited = Boolean(waiting) || contended || performance.now() >= contentionDeadline;
      return { waited, guard: lease.guard, async release() {
        try { await lease.release(); } finally { next(); }
      }};
    }
    throw busy();
  } catch (err) {
    next();
    throw err;
  }
}

// Legacy piece lines are deducted only on settlement. Serialize their temporary
// claims with the existing catalogue lease so standalone databases also work.
async function commitReview(row,filter,fields) {
  await reserveForOrder(row);
  const pieces=row.items.filter(i=>!isSetLine(i));
  const started = Date.now();
  const lease=pieces.length ? await reservePieceReview() : null;
  try {
    if (pieces.length) {
      if (lease.waited) {
        await requirePayableShipping(row);
        await validateLines(row);
        if (fields["review.dueAt"] && +fields["review.dueAt"] <= Date.now()) throw stale();
        if (fields["review.sessionKey"] && (+row.review.dueAt <= Date.now()+350000 ||
            (row.setStockReserved && +row.setReservedUntil <= Date.now()+350000) ||
            (+row.review.pieceUntil > started && +row.review.pieceUntil <= Date.now()+350000))) throw stale();
      }
      const ids=pieces.map(i=>i.product);
      const held=await heldPieces(ids,row._id);
      const products=await Product.find({_id:{$in:ids},isAvailable:true}).select("stock setConfigs").lean();
      for (const item of pieces) {
        const p=products.find(x=>x._id.equals(item.product));
        const used=held.get(String(item.product)) ?? 0;
        if (!p || hasSetConfigs(p) || (p.stock!=null && (!Number.isSafeInteger(p.stock) || p.stock < item.pieces+used)))
          throw httpError("Stock needs review. Please contact support.",409);
      }
      // A repeated status check must not extend an active gateway reservation.
      if (!fields["review.sessionKey"] || !row.paymentAttempt || !(+row.review.pieceUntil>Date.now()))
        fields["review.pieceUntil"]=new Date(Date.now()+RESERVE_MS);
      await lease.guard();
    }
    const now=new Date();
    const snapshot=await Order.findOneAndUpdate({...filter,
      "review.dueAt":{$gt:now},
      ...(row.items.some(isSetLine)?{setStockReserved:true,setReservedUntil:{$gt:now}}:{}),
      $expr:{$and:["items","shipping","shippingAddress","tax"].map(k=>({$eq:["$"+k,{$literal:row[k]}]}))},
    },{$set:fields},{new:true,timestamps:!fields["review.sessionKey"],runValidators:true,writeConcern:{w:"majority",j:true}})
      .select("+review +setReservation").lean();
    if (!snapshot) throw stale();
    return snapshot;
  } finally {await lease?.release();}
}

export async function decideAmount(id,actor,body) {
  if (actor?.role!=="admin" || !auditIdentity(actor)) throw httpError("Access denied.",403);
  const row=await getOrderById(id);
  const r=row.review;
  if (!r || !publicReview(row).canRevise || row.cancellation?.state==="requested" ||
      body.revision!==r.revision || !["preview","confirm"].includes(body.action)) throw stale();
  const {actualKg,charge}=body;
  if (![actualKg,charge].every(Number.isFinite) || actualKg<=0 || actualKg>100000 ||
      Math.round(actualKg*1000)/1000!==actualKg || charge<0 || charge>10000000 ||
      Math.round(charge*100)/100!==charge || typeof body.note!=="string" || !body.note.trim() ||
      body.note.length>350 || /[\u0000-\u001f]/.test(body.note))
    throw httpError("Check parcel weight, shipping and the customer note.");
  const expiry=await requirePayableShipping(row);
  if (row.shipping.method==="quote" && (charge!==row.shipping.charge ||
      (row.shipping.calculation?.actualKg && actualKg!==row.shipping.calculation.actualKg)))
    throw httpError("A changed quoted parcel requires a fresh quote and replacement checkout.",409);
  await validateLines(row);
  const {tax,items,totalAmount}=buildTaxSnapshot(row.items,row.shippingAddress,new Date(),charge);
  if (body.action==="preview") return {totalAmount,charge,gst:tax.totalTax,roundOff:tax.roundOff};
  if (body.totalAmount!==totalAmount) throw stale();
  const time=new Date(), revision=r.revision+1;
  const history=[...(r.history||[]),{amount:totalAmount,charge,actualKg,revision,note:body.note.trim(),
    approvedAt:time,approvedBy:auditIdentity(actor)}];
  const dueAt=new Date(Math.min(+time+24*hour,expiry?+expiry:Infinity,r.revision?+r.dueAt:Infinity));
  if (+dueAt<=Date.now()) throw stale();
  const result=await commitReview(row,{...unpaidReview(row),...unissued},{
    items,tax,totalAmount,"shipping.charge":charge,confirmedAt:time,confirmedBy:auditIdentity(actor),
    "review.revision":revision,"review.dueAt":dueAt,"review.actualKg":actualKg,
    "review.amount":totalAmount,"review.history":history,"review.approvedBy":auditIdentity(actor),
    "review.approvedAt":time,"review.note":body.note.trim(),
  });
  await reviewNotice(result,"ready-"+revision,"Final shipping confirmed. Review the amount and pay in My Orders.");
  return {totalAmount,charge,revision,dueAt};
}

export async function openReviewedPayment(row,body) {
  const r=row.review;
  if (!publicReview(row).canPay || body?.revision!==r.revision || body?.amount!==r.amount ||
      row.shipping.charge!==row.tax.shippingAmount ||
      r.history?.at(-1)?.amount!==r.amount || r.history.at(-1).charge!==row.shipping.charge)
    throw httpError("Review the latest confirmed total in My Orders before paying.",409);
  await validateLines(row);
  const key=crypto.randomUUID();
  const saved=await commitReview(row,{...unpaidReview(row),$or:unissued.$or,
    paymentAttempt:row.paymentAttempt,cfOrderId:row.cfOrderId,paymentSessionId:row.paymentSessionId,
  },{"review.sessionKey":key,"review.sessionUntil":new Date(Date.now()+120000)});
  return saved;
}

async function reviewNotice(row,event,title,admin=false) {
  const key="review-"+event+"-"+row._id;
  const _id=crypto.createHash("sha256").update(key).digest("hex").slice(0,24);
  try {
    await Notification.create({_id,...(admin?{isGlobalAdmin:true}:{recipientId:row.userId}),
      type:admin?"new_order":"order_status",relatedOrderId:row._id,title,
      message:"Order "+row.orderNumber+" · "+title,
      link:(admin?"/operations-center/orders/":"/my-orders/")+row._id});
  } catch(e) { if(e.code!==11000) console.warn("[orders] review notice unavailable"); return; }
  if (event!=="paid") await sendOrderConfirmationEmail(row,admin?"admin":"customer",{key,title})
    .catch(()=>console.warn("[orders] review email unavailable"));
}

async function submitted(row) {
  await Promise.all([reviewNotice(row,"received","Order received. Awaiting admin confirmation."),
    reviewNotice(row,"new","New unpaid order to review.",true)]);
}

export const createOrder = async (
  userId,
  buyer,
  cartItems,
  shippingAddress,
  options = {},
) => {
  const customerGst = normaliseCustomerGst(options.customerGst);
  const submission=options.forReview ? await newReview(userId,cartItems,shippingAddress,customerGst,options) : null;
  if (submission?.prior) return {...submission.prior,reused:true};
  // Free any expired holds first so their stock is visible to this order.
  await sweepForCheckout().catch(() => {});
  const held = await heldForQuote(userId, options.shippingQuoteId);
  const builtItems = await buildOrderItems(cartItems, held, true);
  const totalPieces = builtItems.reduce((sum, i) => sum + i.pieces, 0);
  const totalSets = builtItems.reduce((sum, i) => sum + i.sets, 0);

  const shipping = {
    addressLine1: shippingAddress.addressLine1,
    addressLine2: shippingAddress.addressLine2 || "",
    city: shippingAddress.city,
    state: shippingAddress.state,
    pincode: String(shippingAddress.pincode),
    country: shippingAddress.country || "India",
    alternatePhone: shippingAddress.alternatePhone || "",
  };

  const ship = await resolveShipping({
    items: builtItems,
    address: shipping,
    userId,
    quoteId: options.shippingQuoteId,
    checkoutId: options.checkoutId, shippingAddressId: options.shippingAddressId,
  });
  if (held && !held._id.equals(ship.orderId)) throw httpError("Shipping quote changed.", 409);
  const shippingDoc = shippingForOrder(ship);

  const { items, tax, totalAmount } = buildTaxSnapshot(
    builtItems,
    shipping,
    new Date(),
    ship.charge,
  );

  if (ship.requiresQuote) throw quoteRequiredError();

  // Reuse a recent identical unpaid order instead of creating a duplicate.
  const since = new Date(Date.now() - DUPLICATE_ORDER_WINDOW_MIN * 60 * 1000);
  const recent = submission ? [] : await Order.find({
    review:{$exists:false},
    userId,
    status: "pending",
    paymentStatus: { $in: ["pending", "failed"] },
    paidAt: null,
    ...(ship.orderId ? { _id: ship.orderId } : { createdAt: { $gte: since } }),
  })
    .sort({ createdAt: -1 })
    .limit(5)
    .lean();
  const signature = itemsSignature(items);
  const matches = (saved, fields) => Object.entries(fields).every(
    ([k, v]) => k === "calculation" ? JSON.stringify(saved?.[k]) === JSON.stringify(v) : String(saved?.[k] ?? "") === String(v ?? ""),
  );
  const same = recent.find((o) =>
    itemsSignature(o.items) === signature && o.totalAmount === totalAmount &&
    matches(o.shipping, shippingDoc) && matches(o.tax, tax) &&
    matches(o.shippingAddress, shipping) && matches(o.customerGst, customerGst) &&
    (!ship.quoteId || String(o._id) === String(ship.orderId)),
  );
  if (same) {
    // Reuse the saved financial and delivery snapshots without rewriting them.
    const eligible = {
      _id: same._id, userId, status: "pending", paidAt: null,
      paymentStatus: { $in: ["pending", "failed"] },
      stockRecoveryId: { $exists: false }, ...noOpenFailure,
    };
    const current = await Order.findOne(eligible).lean();
    if (!current) throw httpError("Order changed. Refresh checkout.", 409);
    await reserveForOrder(current);
    const saved = await Order.findOne(eligible).lean();
    if (!saved) throw httpError("Reservation changed.", 409);
    return { ...saved, reused: true };
  }
  if (ship.orderId) throw httpError("This quote belongs to another checkout. Request a new quote.", 409);

  const orderNumber = await generateOrderNumber();
  const invoiceNumber = await generateInvoiceNumber();

  // Set-based lines are held right now (atomic, all-or-nothing). Legacy piece-based lines are
  // still deducted only in markOrderPaid(), once Cashfree confirms payment.
  const holdsSets = items.some(isSetLine);
  const localHold = holdsSets && localReturnScope();
  const orderId = new mongoose.Types.ObjectId();
  const data = {
      _id: orderId,
      ...(submission?{activeIntent:submission.activeIntent,review:{...submission.initial, estimate:ship.estimateUnavailable?null:ship.charge || 0}}:{}),
      orderNumber,
      invoiceNumber,
      invoiceTermsVersion: 2,
      userId,
      buyerName: buyer.name,
      buyerEmail: (buyer.email || "").toLowerCase().trim(),
      buyerPhone: buyer.phone || "",
      buyerCompany: buyer.company || "",
      shippingAddress: shipping,
      items,
      totalPieces,
      totalSets,
      totalAmount,
      tax,
      customerGst,
      shipping: shippingDoc,
      status: "pending",
      paymentStatus: "pending",
      setStockReserved: holdsSets && !localHold,
      ...(holdsSets && !localHold ? newSetHold() : {}),
  };
  const job=holdsSets && !localHold ? stockPlan(data,"fresh") : null;
  if(job) {
    data.setStockReserved=false;
    data.stockRecoveryId=job.id;
    data.stockWork=job;
  }
  if (ship.quoteId) await markQuoteUsed(ship, userId, orderId);
  try {
    let order;
    if (localHold) {
      const draft = new Order(data);
      await reserveCheckout(draft, true);
      order = await Order.findById(draft._id).select("+review");
      requireReturn(order?.setStockReserved === true);
    } else {

      try {
        order = await Order.create(data);
      } catch (createError) {
        // An acknowledged insert with a lost response still owns its stock.
        const saved = await Order.findById(orderId).select("+review");
        if (!saved || saved.orderNumber!==orderNumber || !saved.userId.equals(userId)) throw createError;
        order=saved;
      }
      if(job) {
        await completeHold(orderId,job.id,{setReservedUntil:data.setReservedUntil,setReservation:data.setReservation});
        order=await Order.findById(orderId).select("+review");
        checkRestore(order?.setStockReserved);
      }
    }
    if (submission) await submitted(order);
    return order.toObject();
  } catch (error) {
    if (submission && error.code===11000) {
      if (ship.quoteId) await releaseUnusedQuote(ship.quoteId,userId,orderId);
      const winner=await Order.findOne({userId,activeIntent:submission.activeIntent,status:"pending",paidAt:null,
        "review.dueAt":{$gt:new Date()},stockRecoveryId:{$exists:false}}).select("+review +cancellation +stockRecoveryId").lean();
      if(winner && String(winner.shipping?.quoteId || "") === String(ship.quoteId || "") &&
          (winner.review.checkoutId!==submission.initial.checkoutId ||
          winner.review.signature===submission.initial.signature)) return {...winner,reused:true};
      throw stale();
    }
    if (ship.quoteId && (error.statusCode === 409 || error.name === "ValidationError"))
      await releaseUnusedQuote(ship.quoteId, userId, orderId);
    throw error;
  }
};

// Financial year label (April-March, IST) such as "26-27".
const financialYearLabel = (date) => {
  const ist = new Date(date.getTime() + 5.5 * 60 * 60 * 1000);
  const start =
    ist.getUTCMonth() >= 3 ? ist.getUTCFullYear() : ist.getUTCFullYear() - 1;
  return `${String(start).slice(-2)}-${String(start + 1).slice(-2)}`;
};

// Sequential GST tax-invoice number (e.g. SW/26-27/00001), assigned once per paid GST order.
// The counter is incremented atomically, so simultaneous requests never share a number.
// The durable ticket and increment are one counter write, even on standalone.
// Finish an interrupted allocation before issuing the next number for that FY.
const allocations=new Map();
const invoiceFields="paymentStatus paidAt status tax.treatment taxInvoiceNumber";
async function postTicket(counter) {
  const {order,number}=counter.ticket;
  const result=await Order.updateOne({_id:order,paymentStatus:"paid",status:{$ne:"cancelled"},
    "tax.treatment":{$exists:true},taxInvoiceNumber:{$in:[null,""]}},
    {$set:{taxInvoiceNumber:number}},durable);
  if (!result.matchedCount && !await Order.exists({_id:order,taxInvoiceNumber:number})) {
    // Cancellation can win before persistence. Keep the void in the order audit.
    const voided=await Order.updateOne({_id:order,status:"cancelled",taxInvoiceNumber:{$in:[null,""]},
      "issueHistory.voidInvoice":{$ne:number}},
      {$push:{issueHistory:{action:"invoice.void",voidInvoice:number,at:new Date()}}},durable);
    if (!voided.matchedCount && !await Order.exists({_id:order,"issueHistory.voidInvoice":number}) &&
        await Counter.exists({_id:counter._id,"ticket.number":number}))
      throw httpError("Invoice allocation requires reconciliation.",503);
  }
  await Counter.updateOne({_id:counter._id,"ticket.order":order,"ticket.number":number},
    {$unset:{ticket:1}},durable);
}
export async function ensureTaxInvoiceNumber(orderId) {
  const original=await Order.findById(orderId).select(invoiceFields).lean();
  if (!original?.tax?.treatment) return "";
  if (original.taxInvoiceNumber) return original.taxInvoiceNumber;
  if (original.paymentStatus!=="paid" || original.status==="cancelled") return "";
  const fy=financialYearLabel(original.paidAt || new Date());
  const key="taxInvoice-"+fy, prefix=getGstConfig().invoicePrefix+"/"+fy+"/";
  const task=(allocations.get(key)||Promise.resolve()).catch(()=>{}).then(async()=>{
    for(let n=0;n<60;n++) {
      const counter=await Counter.findById(key).select("+ticket").lean();
      if (counter?.ticket) { await postTicket(counter); continue; }
      // Read after the counter snapshot. Another allocation changes the CAS.
      const row=await Order.findById(orderId).select(invoiceFields).lean();
      if (row?.taxInvoiceNumber) return row.taxInvoiceNumber;
      if (!row?.tax?.treatment || row.status==="cancelled" || row.paymentStatus!=="paid") return "";
      const seq=(counter?.seq??0)+1;
      if (!Number.isSafeInteger(seq) || seq<=0) throw httpError("Check invoice counter.",503);
      const number=prefix+String(seq).padStart(5,"0");
      const ticket={order:row._id,number,at:new Date()};
      if (!counter) {
        const escaped=RegExp.escape(prefix);
        if(await Order.exists({taxInvoiceNumber:new RegExp("^"+escaped)})) {
          if(await Counter.exists({_id:key})) continue;
          throw httpError("Missing historical invoice counter.",503);
        }
        try { await Counter.collection.insertOne({_id:key,seq,ticket},durable); }
        catch(e){ if(e.code===11000) continue; throw e; }
      } else {
        const won=await Counter.updateOne({_id:key,seq:counter.seq,ticket:{$exists:false}},
          {$inc:{seq:1},$set:{ticket}},durable);
        if(!won.matchedCount) continue;
      }
      await postTicket({_id:key,ticket});
      return (await Order.findById(orderId).select("taxInvoiceNumber").lean())?.taxInvoiceNumber||"";
    }
    throw httpError("Invoice allocation busy. Retry.",503);
  });
  allocations.set(key,task);
  try {return await task;} finally {if(allocations.get(key)===task) allocations.delete(key);}
}

async function saleAlerts(moves) {
  for (const m of moves) {
    try {
      const p = await Product.findById(m.product).select("name sku lowStockSets").lean();
      if (!p) continue;
      if (m.unit === "sets") await notifyColourLowStock(p, m.setId, m.colour, m.before, m.after);
      else await notifyIfLowStock(p, m.before, m.after);
    } catch (error) {
      console.error("Low-stock notification failed:", error.message);
    }
  }
}

async function checkHeldProducts(sets, versions) {
  const products = new Map();
  for (const i of sets) {
    const key = String(i.product);
    if (!products.has(key)) products.set(key, await failureProduct(i.product));
    const p = products.get(key);
    if (!p || Object.hasOwn(p, "stockReceipt") || (versions &&
        (!versions.has(key) || !Number.isSafeInteger(p.stockVersion) || p.stockVersion < versions.get(key))))
      throw Object.assign(httpError("Reserved stock needs review.", 503), {
        code: p && Object.hasOwn(p, "stockReceipt") ? "STOCK_SALE_BUSY" : "STOCK_SALE_REVIEW",
      });
    failureTarget(p, i, null);
  }
}

export async function resumePaidSales(after, limit, currentPass) {
  if (!localReturnScope() || typeof currentPass !== "function" ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > 5 ||
      (after != null && !(after instanceof mongoose.Types.ObjectId)))
    throw new TypeError("Invalid local sale pass.");
  currentPass();
  const rows = await Order.collection.find({
    ...(after == null ? {} : { _id: { $gt: after } }),
    paymentStatus: "paid", paidAt: { $type: "date" }, status: "pending",
    stockRecoveryId: { $type: "objectId" }, stockDeducted: false, stockRestored: false,
    paidReturnKey: { $exists: false }, "setReservation.releaseKey": { $exists: false },
  }, { ...failureRead, projection: { _id: 1 } }).sort({ _id: 1 }).limit(limit).toArray();
  const results = [];
  for (const { _id } of rows) {
    currentPass();
    let status = "retry";
    try {
      const moves = await settlePaidSale(_id, checkHeldProducts, currentPass);
      if (moves) {
        currentPass();
        await saleAlerts(moves);
        currentPass();
        await ensureTaxInvoiceNumber(_id);
        currentPass();
        const saved = await Order.findById(_id).read("primary");
        currentPass();
        if (saved?.stockDeducted && saved.status !== "cancelled" && saved.paymentStatus === "paid")
          await notifyPaidOrder(saved, true);
      }
      status = "done";
    } catch (error) {
      if (["STOCK_SALE_REVIEW", "STOCK_PAYMENT_REVIEW", "FAILURE_RETURN_REVIEW",
        "STOCK_RETURN_UNSAFE"].includes(error.code) || error.message === "FAILURE_RETURN_REVIEW")
        status = "review";
    }
    currentPass();
    results.push({ _id, status });
  }
  return results;
}

// Called only from the payment webhook / verify flow, never from a client request.
// Safe to call more than once for the same order (idempotent).
export const markOrderPaid = async (
  orderId,
  { cfPaymentId, cfOrderId, reconciliation, extraIds = [], currencyDetails } = {},
) => {
  const claimed = await claimVerifiedPayment(orderId, {
    cfPaymentId, cfOrderId, reconciliation, extraIds, currencyDetails,
    notices: extraIds.map(duplicateNotice),
  });
  const justPaid = !!claimed;
  if (justPaid && extraIds.length) {
    if (localReturnScope()) await deliverAdminNotices(orderId).catch(() => {});
    else await Notification.create({
      isGlobalAdmin: true, type: "new_order", title: "Duplicate payment - refund needed",
      message: "Review extra payments on order " + claimed.orderNumber + ".",
      relatedOrderId: claimed._id, link: "/operations-center/orders/" + claimed._id,
    }).catch(() => {});
  }

  // The verified payment and refund flag are already durable together.
  if (justPaid && claimed.status === "cancelled") {
    if (localReturnScope()) await deliverAdminNotices(claimed._id).catch(() => {});
    else await Notification.create({
      isGlobalAdmin: true,
      type: "new_order",
      title: "Refund needed — paid cancelled order",
      message: `Order ${claimed.orderNumber} was paid after cancellation (₹${claimed.totalAmount}). Please refund.`,
      relatedOrderId: claimed._id,
      link: `/operations-center/orders/${claimed._id}`,
    }).catch(() => {});
    return (await Order.findById(orderId)).toObject();
  }

  // A concurrent poll or webhook won the claim. Keep its currency and ID.
  // A legacy payment without an ID cannot safely be classified as a duplicate.
  if (!justPaid && cfPaymentId && reconciliation) {
    const current = await Order.findById(orderId).select("cfPaymentId paymentStatus").lean();
    if (!current?.cfPaymentId || current.paymentStatus !== "paid")
      throw httpError("Payment identity requires review.", 503);
  }
  for (const paymentId of !justPaid && cfPaymentId ? [cfPaymentId, ...extraIds] : []) {
    const dup = await Order.findOneAndUpdate(
      {
        _id: orderId, paymentStatus: "paid",
        ...(reconciliation ? { userId: reconciliation.userId,
          orderNumber: reconciliation.orderNumber, totalAmount: reconciliation.totalAmount,
          $expr: { $eq: [{ $literal: reconciliation.items }, "$items"] } } : {}),
        $and: [
          { cfPaymentId: { $ne: paymentId } },
          { cfPaymentId: { $type: "string", $ne: "" } },
          { duplicatePaymentIds: { $ne: paymentId } },
        ],
      },
      [{
        $set: {
          duplicatePaymentIds:{$setUnion:[{$ifNull:["$duplicatePaymentIds",[]]},{$literal:[paymentId]}]},
          ...(localReturnScope()?{pendingAdminNotices:{$setUnion:[{$ifNull:["$pendingAdminNotices",[]]},{$literal:[duplicateNotice(paymentId)]}]}}:{}),
          refundRequired:true,
          paymentIssue:{$cond:[{$eq:[{$ifNull:["$paymentIssue",""]},""]},
            {$literal:"DUPLICATE PAYMENT received (payment id "+paymentId+"). Refund the extra payment in Cashfree dashboard."},
            {$cond:[{$and:[{$eq:["$status","cancelled"]},{$eq:[{$indexOfBytes:["$paymentIssue","DUPLICATE PAYMENT"]},-1]}]},
              {$concat:["$paymentIssue"," DUPLICATE PAYMENT received. Review the extra payments for refund."]},"$paymentIssue"]}]},
        },
      }],
      { new: true, updatePipeline:true, writeConcern: { w: "majority", j: true } },
    );
    if (dup) {
      if (localReturnScope()) await deliverAdminNotices(dup._id).catch(() => {});
      else await Notification.create({
        isGlobalAdmin: true,
        type: "new_order",
        title: "Duplicate payment — refund needed",
        message: `Order ${dup.orderNumber} was paid more than once. Please refund the extra payment.`,
        relatedOrderId: dup._id,
        link: `/operations-center/orders/${dup._id}`,
      }).catch(() => {});
    }
  }

  let order = claimed || (await Order.findById(orderId).read("primary"));
  if (!order) {
    const err = new Error("Order not found");
    err.statusCode = 404;
    throw err;
  }

  if (order.paymentStatus !== "paid")
    throw httpError("Payment state changed. Please retry.", 503);

  const journalSale = localReturnScope() && !order.stockDeducted && order.status !== "cancelled";
  let settledSale = false;
  if (journalSale) {
    const moves = await settlePaidSale(order._id, checkHeldProducts);
    order = await Order.findById(orderId).read("primary");
    if (!order?.stockDeducted || order.paymentStatus !== "paid")
      throw httpError("Sale confirmation needs a retry.", 503);
    if (moves) {
      settledSale = true;
      await saleAlerts(moves);
    }
  }

  // Payment settlement never advances fulfilment.
  const assignInvoice = () =>
    ensureTaxInvoiceNumber(orderId).catch((err) =>
      console.error("Tax invoice number assignment failed:", err.message),
    );
  if (settledSale || (justPaid && !journalSale && order.stockDeducted)) await assignInvoice();
  if (settledSale) pushOrderToZoho(orderId).catch(() => {});

  if (!order.stockDeducted && order.status !== "cancelled") {
    // Existing unpaid legacy rows may have no stockDeducted field. Only start
    // an unclaimed sale. Never overwrite a restoration or a journal owner.
    if (!justPaid && !localReturnScope()) {
      await Order.updateOne({_id:orderId,paymentStatus:"paid",status:{$ne:"cancelled"},
        stockDeducted:{$ne:true},stockRestored:{$ne:true},stockWork:{$exists:false},
        stockRecoveryId:{$exists:false},...noOpenFailure},
        {$set:{stockWork:stockPlan(order,"sale")}},durable);
    }
    const result=await finishSale(orderId,(item,index)=>isSetLine(item)?shortLineId(item):shortPieceId(item,index));
    order=await Order.findById(orderId).read("primary");
    if (!order?.stockDeducted || order.paymentStatus!=="paid")
      throw httpError("Stock confirmation needs a retry.",503);
    if (result) {
      settledSale=true;
      await saleAlerts(result.moves);
      pushOrderToZoho(orderId).catch(()=>{});
    }
  }
  if (order.status!=="cancelled" && order.stockDeducted && order.tax?.treatment && !order.taxInvoiceNumber) {
    await assignInvoice();
    order=await Order.findById(orderId).read("primary");
  }

  if (!journalSale && order.stockDeducted && order.status!=="cancelled") {
    if (order.tax?.treatment && !order.taxInvoiceNumber)
      throw httpError("Invoice confirmation needs a retry.",503);
  }
  // Approval alone never authorizes fulfillment. Only settled, clean sales advance.
  const advanced=await Order.findOneAndUpdate({_id:orderId,status:"pending",paymentStatus:"paid",
    "review.revision":{$gt:0}, "review.amount":order.totalAmount, confirmedAt:{$type:"date"},
    stockDeducted:true,stockRestored:false,stockShortLines:{$size:0},paymentIssue:{$in:["",null]},
    refundRequired:{$ne:true}, ...reviewGuard(),
  },{$set:{status:"confirmed"}},{new:true});
  if (advanced) {
    order=advanced;
    await reviewNotice(order,"paid","Payment received. Your order is confirmed.");
  }
  if (!journalSale && order.stockDeducted && (settledSale || !justPaid)) {
    await Order.updateOne({_id:orderId,"stockWork.kind":"sale","stockWork.done":true,
      paymentStatus:"paid",stockDeducted:true},{$unset:{stockWork:1}},durable);
  }
  // Repeat call for an already-processed payment: nothing more to do.
  if ((!settledSale && (!justPaid || journalSale)) || order.status === "cancelled") return order.toObject();
  return notifyPaidOrder(order);
};

function duplicateNotice(paymentId) {
  return "duplicate-" + crypto.createHash("sha256").update(String(paymentId)).digest("hex");
}

// Only an explicit, durably queued obligation permits a local admin notice.
// Use the native collection in tests so Web Push cannot run.
async function deliverAdminNotices(_id, current = () => {}) {
  const db = Order.db.db;
  function guard() {
    current();
    requireReturn(localReturnScope() && db === Order.db.db && Notification.db.db === db);
  }
  guard();
  const row = await Order.collection.findOne({ _id, paymentStatus: "paid",
    "pendingAdminNotices.0": { $exists: true } }, failureRead);
  if (!row) return;
  requireReturn(row.paidAt instanceof Date && Array.isArray(row.pendingAdminNotices));
  for (const key of row.pendingAdminNotices) {
    guard();
    let title, message;
    if (key === "paid" && row.stockDeducted === true) {
      title = "New Paid Order";
      message = "Order " + row.orderNumber + " paid by " + (row.buyerCompany || row.buyerName || "customer") +
        " - " + (row.totalPieces ?? 0) + " pieces, \u20b9" + row.totalAmount.toLocaleString("en-IN") + ". Review for confirmation.";
    } else if (key === "refund" && row.status === "cancelled" && row.refundRequired === true) {
      title = "Refund needed \u2014 paid cancelled order";
      message = "Order " + row.orderNumber + " was paid after cancellation (\u20b9" + row.totalAmount + "). Please refund.";
    } else if (row.refundRequired === true && Array.isArray(row.duplicatePaymentIds) &&
        row.duplicatePaymentIds.some(id => duplicateNotice(id) === key)) {
      title = "Duplicate payment \u2014 refund needed";
      message = "Order " + row.orderNumber + " was paid more than once. Please refund the extra payment.";
    } else throw Error("ADMIN_NOTICE_REVIEW");
    const id = new mongoose.Types.ObjectId(crypto.createHash("sha256")
      .update("payment-admin-v1:" + _id + ":" + key).digest().subarray(0, 12));
    const notice = { _id: id, isGlobalAdmin: true, recipientId: null, type: "new_order",
      title, message, relatedOrderId: _id, link: "/operations-center/orders/" + _id };
    const now = new Date();
    try {
      await Notification.collection.insertOne({ ...notice, isRead: false,
        createdAt: now, updatedAt: now }, failureWrite);
    } catch (err) {
      guard();
      if (!await Notification.collection.findOne(notice, failureRead)) throw err;
    }
    guard();
    await Order.collection.updateOne({ _id, paymentStatus: "paid", pendingAdminNotices: key },
      { $pull: { pendingAdminNotices: key } }, failureWrite);
  }
}

export async function resumeAdminNotices(after, limit, current) {
  requireReturn(localReturnScope() && typeof current === "function" &&
    Number.isSafeInteger(limit) && limit > 0 && limit <= 20);
  current();
  const rows = await Order.collection.find({ "pendingAdminNotices.0": { $exists: true },
    ...(after ? { _id: { $gt: after } } : {}) }, { ...failureRead, projection: { _id: 1 } })
    .sort({ _id: 1 }).limit(limit).toArray();
  let deferred = 0;
  for (const { _id } of rows) {
    current();
    try { await deliverAdminNotices(_id, current); }
    catch { current(); deferred++; }
  }
  return { deferred, after: rows.length === limit ? rows.at(-1)._id : undefined };
}

async function notifyPaidOrder(order, localWorker = false) {

  if (localReturnScope()) await deliverAdminNotices(order._id).catch(() => {});
  else await Notification.create({
    isGlobalAdmin: true,
    type: "new_order",
    title: "New Paid Order",
    message: `Order ${order.orderNumber} paid by ${order.buyerCompany || order.buyerName} — ${order.totalPieces} pieces, ₹${order.totalAmount.toLocaleString("en-IN")}. Check fulfillment status.`,
    relatedOrderId: order._id,
    link: `/operations-center/orders/${order._id}`,
  });

  if (localWorker) return order.toObject();
  const snapshot = order.toObject();
  await sendOrderConfirmationEmail(snapshot);
  await sendOrderConfirmationEmail(snapshot, "admin");

  return order.toObject();
};

// Compare the same raw snapshot at both writes. Preserve missing legacy fields.
function failureSnapshot(o) {
  const keys = [
    "setReservation",
    "orderNumber",
    "status",
    "paymentStatus",
    "paidAt",
    "cfOrderId",
    "paymentAttempt",
    "paymentSessionId",
    "setStockReserved",
    "setReservedUntil",
    "stockDeducted",
    "stockRestored",
    "items",
  ];
  return {
    $and: keys.map((k) =>
      Object.hasOwn(o, k)
        ? { $eq: [{ $literal: o[k] }, "$" + k] }
        : { $eq: [{ $type: "$" + k }, "missing"] },
    ),
  };
}

// A retry needs the original pending key, the same hold and complete debit evidence.
const failureRead = {
  readPreference: "primary",
  readConcern: { level: "majority" },
};
const failureWrite = { writeConcern: { w: "majority", j: true } };

function requireReturn(ok) {
  if (!ok) throw httpError("FAILURE_RETURN_REVIEW", 503);
}

function failureSizes(rows, pieces) {
  requireReturn(Array.isArray(rows) && rows.length);
  const seen = new Set();
  let sum = 0;
  const keys = rows.map((r) => {
    requireReturn(
      typeof r?.size === "string" &&
        r.size.trim() &&
        !seen.has(r.size) &&
        Number.isSafeInteger(r.qty) &&
        r.qty > 0,
    );
    seen.add(r.size);
    sum += r.qty;
    return JSON.stringify([r.size, r.qty]);
  });
  requireReturn(sum === pieces);
  return JSON.stringify(keys.sort());
}

// Validate the saved set composition and the full cached piece total.
// A verified receipt describes an existing credit, never a second addition.
function failureTarget(p, i, row, r, reserve = false) {
  const positive = (n) => Number.isSafeInteger(n) && n > 0;
  const old = p.stockVersion;
  requireReturn(
    Array.isArray(p.setConfigs) &&
      (old === undefined ||
        (positive(old) && (r || old < Number.MAX_SAFE_INTEGER))),
  );
  let total = 0,
    path,
    quantity,
    hits = 0;
  for (const [a, s] of p.setConfigs.entries()) {
    requireReturn(
      typeof s?.setId === "string" &&
        positive(s.piecesPerSet) &&
        Array.isArray(s.colours),
    );
    const target = s.setId.trim().toUpperCase() === i.setId.toUpperCase();
    if (target) {
      hits++;
      requireReturn(
        s.setId === i.setId &&
          s.piecesPerSet === i.piecesPerSet &&
          failureSizes(s.sizes, s.piecesPerSet) ===
            failureSizes(i.setSizes, i.piecesPerSet),
      );
    }
    for (const [b, c] of s.colours.entries()) {
      requireReturn(
        Number.isSafeInteger(c?.availableSets) && c.availableSets >= 0,
      );
      total += c.availableSets * s.piecesPerSet;
      if (target && colourKey(c.colour) === colourKey(i.colour)) {
        requireReturn(!path && c.colour === i.colour);
        path = "setConfigs." + a + ".colours." + b + ".availableSets";
        quantity = c.availableSets;
      }
    }
  }
  requireReturn(hits === 1 && path && Number.isSafeInteger(total) &&
    (total === p.stock || (reserve && !r && old === undefined && p.stock == null)));
  const before = r ? r.before : quantity;
  const delta = reserve ? -i.sets : i.sets;
  const after = before + delta;
  const stock = r ? total : total + (reserve ? -i.pieces : i.pieces);
  if (reserve && !r && after < 0) throw httpError("Insufficient stock. Please refresh your cart.", 409);
  requireReturn(Number.isSafeInteger(before) && before >= 0 &&
    (reserve ? Number.isSafeInteger(after) && after >= 0 && Number.isSafeInteger(stock) && stock >= 0
      : positive(after) && positive(stock)) && (!r || (after === r.after && quantity === after)));
  if (row === null) return;
  const move = {
    _id: failureMovementId(row, i, reserve), product: p._id, sku: p.sku || "", productName: p.name || "",
    type: reserve ? "order_reserve" : "order_release", unit: "sets", setId: i.setId, colour: i.colour,
    before, after, change: delta, actor: "system", note: reserve ? "Held for " + row.orderNumber : returnNote(row),
  };
  if (r) return { move };
  return {
    move,
    fields: { stock, stockVersion: (old ?? 0) + 1, [path]: after },
    filter: {
      _id: p._id,
      stock: p.stock,
      setConfigs: p.setConfigs,
      stockReceipt: { $exists: false },
      stockVersion: old === undefined ? { $exists: false } : old,
    },
  };
}

function returnNote(row) {
  const reason = row[releaseReason] ??
    (row.status === "cancelled" ? "Order auto-cancelled" : "Payment failed");
  return reason + " (" + row.orderNumber + ")";
}

function failureMovementId(row, item, reserve = false) {
  const namespace = reserve ? "checkout-reserve-v1" : row[releaseReason] ? "held-return-v1" :
    row.status === "cancelled" ? "unused-return-v1" : "failure-return-v1";
  const identity = JSON.stringify([namespace, row._id,
    row.setReservation.cycleId,
    item.product,
    item.setId,
    item.colour,
  ]);
  return new mongoose.Types.ObjectId(
    crypto.createHash("sha256").update(identity).digest().subarray(0, 12),
  );
}

function checkFailureMove(m, row, i, id) {
  requireReturn(
    id.equals(m?._id) &&
      i.product.equals(m.product) &&
      m.type === "order_release" &&
      m.unit === "sets" &&
      m.actor === "system" &&
      m.note === returnNote(row) &&
      m.setId === i.setId &&
      m.colour === i.colour &&
      Number.isSafeInteger(m.before) &&
      m.before >= 0 &&
      Number.isSafeInteger(m.after) &&
      m.change === i.sets &&
      m.after - m.before === i.sets &&
      m.createdAt instanceof Date &&
      Number.isFinite(+m.createdAt),
  );
}

const failureProduct = (product) =>
  Product.collection.findOne(
    { _id: product },
    {
      ...failureRead,
      projection: {
        stock: 1, stockReceipt: 1, stockVersion: 1, setConfigs: 1, sku: 1, name: 1, isAvailable: 1,
      },
    },
  );

// The product version increases in the same write as the credit and proof.
// A delayed writer cannot match that version again after the proof is cleared.
async function applyFailureItem(row, owner, item, lastDebit, guard, expectedVersion, paid) {
  const id = paid?.id ?? failureMovementId(row, item);
  const cycle = paid?.cycle ?? row.setReservation.cycleId;
  const type = paid?.type ?? "order_release", unit = paid?.unit ?? "sets";
  const quantity = paid?.quantity ?? item.sets;
  const build = paid?.build ?? failureTarget;
  const verify = paid?.verify ?? checkFailureMove;
  const moves = StockMovement.collection;
  const readMove = () => moves.findOne({ _id: id }, failureRead);
  for (let n = 0; n < 6; n++) {
    // Product first, then movement, then recheck order ownership before a write.
    const p = await failureProduct(item.product);
    requireReturn(p);
    let m = await readMove();
    if (m) {
      verify(m, row, item, id);
      const latest = await failureProduct(item.product);
      requireReturn(latest && Number.isSafeInteger(latest.stockVersion) && latest.stockVersion > 0);
      if (!id.equals(latest.stockReceipt?.movementId)) return;
      if (!id.equals(p.stockReceipt?.movementId)) continue;
    }
    const r = p.stockReceipt;

    const own = async () => {
      const current = await Order.collection.findOne(owner, {
        ...failureRead,
        projection: { _id: 1 },
      });
      if (current) {
        const until = await guard?.();
        if (type === "order_reserve") {
          requireReturn(until instanceof Date && localReturnScope());
          return until;
        }
      }
      return current;
    };

    if (!Object.hasOwn(p, "stockReceipt")) {
      const plan = build(p, item, row);
      requireReturn(expectedVersion === undefined || (p.stockVersion ?? 0) === expectedVersion);
      const { before, after } = plan.move;
      const version = plan.fields.stockVersion;
      const allowed = await own();
      requireReturn(allowed);
      const time = { $gt: ["$$NOW", { $literal: lastDebit }] };
      await Product.collection.updateOne({
        ...plan.filter, ...(type === "order_reserve" ? { isAvailable: { $ne: false } } : {}),
        $expr: type === "order_reserve"
          ? { $and: [time, { $lt: ["$$NOW", { $literal: allowed }] }] } : time,
        },
        {
          $set: {
            ...plan.fields,
            "stockReceipt.recoveryId": cycle,
            "stockReceipt.movementId": id,
            "stockReceipt.version": version, "stockReceipt.type": type,
          "stockReceipt.unit": unit, "stockReceipt.before": before,
            "stockReceipt.after": after,
          },
          $currentDate: { updatedAt: true, "stockReceipt.appliedAt": true },
        },
        failureWrite,
      );
      continue;
    }

    // Never consume a journal receipt or a receipt from another cycle.
    requireReturn(cycle.equals(r?.recoveryId) && id.equals(r.movementId) &&
      r.type === type && r.unit === unit &&
      Number.isSafeInteger(r.version) && r.version > 0 && r.version === p.stockVersion &&
      Number.isSafeInteger(r.before) && r.before >= 0 &&
      Number.isSafeInteger(r.after) && r.after - r.before === quantity &&
      r.appliedAt instanceof Date && r.appliedAt > lastDebit);
    const { move } = build(p, item, row, r);
    if (!m) {
      requireReturn(await own());
      try {
        await moves.insertOne(
          { ...move, createdAt: r.appliedAt },
          failureWrite,
        );
      } catch (e) {
        if (e.code !== 11000) throw e;
      }
      m = await readMove();
    }
    verify(m, row, item, id);
    requireReturn(m.before === r.before && m.after === r.after && +m.createdAt === +r.appliedAt);
    requireReturn(await own());
    const cleared = await Product.collection.updateOne({
      _id: p._id, stockVersion: r.version, stockReceipt: r, stock: p.stock, setConfigs: p.setConfigs ?? { $exists: false },
    }, { $unset: { stockReceipt: 1 } }, failureWrite);
    if (cleared.acknowledged && cleared.modifiedCount === 1) return;
  }
  throw httpError("FAILURE_RETURN_BUSY", 503);
}

async function releaseSignedHold(row, { signedFailure, snapshot }) {
  const { signature, rawBody, timestamp } = signedFailure;
  const event = paymentService.identifyCashfreeFailure(
    signature,
    rawBody,
    timestamp,
  );
  requireReturn(event && event.cfOrderId === row.cfOrderId);
  const result = await claimPaymentFailure(snapshot, signedFailure, true);
  if (["done", "stale", "paid"].includes(result)) return;
  requireReturn(result === "claimed" || result === "pending");
  await finishFailure(row._id, row.setReservation.cycleId, event);
}

async function finishFailure(_id, cycleId, event, guard) {
  const { bodyKey, attemptKey } = event;
  const hash = (x) => typeof x === "string" && /^[0-9a-f]{64}$/.test(x);
  requireReturn(
    cycleId instanceof mongoose.Types.ObjectId &&
      hash(bodyKey) &&
      (attemptKey === null || hash(attemptKey)),
  );
  const match = attemptKey === null ? { bodyKey, attemptKey } : { attemptKey };
  const done = () =>
    Order.collection.findOne(
      {
        _id,
        paymentFailureReceipts: {
          $elemMatch: { cycleId, ...match, state: "done" },
        },
      },
      { ...failureRead, projection: { _id: 1 } },
    );
  try {
    await processFailure(_id, cycleId, match, guard);
  } catch (e) {
    // Another worker may have finished, even if this write lost its reply.
    if (!(await done())) throw e;
  }
}

async function processFailure(_id, cycleId, match, guard) {
  const row = await Order.collection.findOne(
    {
      _id,
      status: "pending",
      paymentStatus: { $in: ["pending", "failed"] },
      setStockReserved: true, "setReservation.cycleId": cycleId,
    "setReservation.releaseKey": { $exists: false },
      stockRecoveryId: { $exists: false },
      paidAt: null,
      cfPaymentId: { $in: [null, ""] },
      stockDeducted: false,
      stockRestored: false,
      stockShortLines: [],
      paymentFailureReceipts: {
        $elemMatch: { cycleId, ...match, state: "pending" },
      },
    },
    failureRead,
  );
  requireReturn(row && cycleId instanceof mongoose.Types.ObjectId);
  const history = row.paymentFailureReceipts;
  const index = history.length - 1,
    pending = history[index];
  const previous = history.slice(0, index);
  requireReturn(
    cycleId.equals(pending?.cycleId) &&
      pending.state === "pending" &&
      typeof pending.recoveryKey === "string" &&
      previous.every((r) => r.state === "done") &&
      new Set(history.map((r) => String(r.cycleId))).size === history.length,
  );
  const owner = {
    _id,
    userId: row.userId,
    totalAmount: row.totalAmount,
    stockRecoveryId: { $exists: false },
    cfPaymentId: row.cfPaymentId ?? null,
    stockShortLines: [],
    $expr: failureSnapshot(row),
    paymentFailureReceipts: history,
  };
  const items = row.items.filter(isSetLine);
  const ids = new Set(items.map((i) => String(failureMovementId(row, i))));
  requireReturn(
    items.length &&
      ids.size === items.length &&
      items.every((i) => i.product instanceof mongoose.Types.ObjectId),
  );
  const original = (all) => all.filter((m) => !ids.has(String(m._id)));
  const saved = await failureMovements(row.orderNumber);
  const prior = original(saved);
  requireReturn(
    failureRecoveryKey(row, pending, previous, prior) === pending.recoveryKey,
  );
  const proof = inspectOrderStock(row, prior);
  requireReturn(
    !proof.needsReview &&
      proof.lines.every(
        (l) => l.state === (isSetLine(row.items[l.index]) ? "held" : "no-hold"),
      ),
  );
  const lastDebit = prior.reduce(
    (d, m) => (m.createdAt > d ? m.createdAt : d),
    new Date(0),
  );
  // Preflight all remaining targets before the first write. Recheck in each CAS.
  if (items.length > 1) {
    const existing = new Map(saved.map((m) => [String(m._id), m]));
    const products = new Map();
    for (const item of items) {
      const key = String(item.product),
        id = failureMovementId(row, item);
      if (!products.has(key))
        products.set(key, await failureProduct(item.product));
      const p = products.get(key),
        m = existing.get(String(id));
      requireReturn(p);
      if (m) checkFailureMove(m, row, item, id);
      const r = p.stockReceipt;
      if (Object.hasOwn(p, "stockReceipt")) {
        requireReturn(
          cycleId.equals(r?.recoveryId) &&
            r.version === p.stockVersion &&
            items.some(
              (i) =>
                i.product.equals(p._id) &&
                failureMovementId(row, i).equals(r.movementId),
            ),
        );
      }
      if (!m || id.equals(r?.movementId))
        failureTarget(p, item, row, id.equals(r?.movementId) ? r : undefined);
    }
  }
  for (const item of items)
    await applyFailureItem(row, owner, item, lastDebit, guard);

  const all = await failureMovements(row.orderNumber);
  requireReturn(
    failureRecoveryKey(row, pending, previous, original(all)) ===
      pending.recoveryKey,
  );
  const byId = new Map(all.map((m) => [String(m._id), m]));
  for (const item of items) {
    const id = failureMovementId(row, item);
    checkFailureMove(byId.get(String(id)), row, item, id);
  }
  const released = inspectOrderStock(
    { ...row, setStockReserved: false, setReservedUntil: undefined },
    all,
  );
  requireReturn(
    !released.needsReview &&
      released.lines.every(
        (l) =>
          l.state === (isSetLine(row.items[l.index]) ? "released" : "no-hold"),
      ),
  );
  const remaining = await Product.collection.findOne(
    {
      _id: { $in: items.map((i) => i.product) },
      $or: [
        { "stockReceipt.recoveryId": cycleId },
        {
          "stockReceipt.movementId": {
            $in: items.map((i) => failureMovementId(row, i)),
          },
        },
      ],
    },
    { ...failureRead, projection: { _id: 1 } },
  );
  requireReturn(!remaining);

  await guard?.();
  const closed = await Order.collection.updateOne(
    owner,
    {
      $set: {
        paymentStatus: "failed",
        setStockReserved: false,
        ["paymentFailureReceipts." + index + ".state"]: "done",
      },
      $unset: {
        setReservedUntil: 1,
        ["paymentFailureReceipts." + index + ".recoveryKey"]: 1,
      },
      $currentDate: { updatedAt: true },
    },
    failureWrite,
  );
  requireReturn(closed.acknowledged && closed.modifiedCount === 1);
}

// One bounded pass for a trusted worker. Page past blocked orders by ID.
// Never guess whether a pre-key return already credited its product.
export async function resumePendingFailures({ after, limit = 10, guard } = {}) {
  if (guard !== undefined && typeof guard !== "function")
    throw new TypeError("Invalid failure recovery guard.");
  if (
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 20 ||
    (after != null && !(after instanceof mongoose.Types.ObjectId))
  )
    throw new TypeError("Invalid failure recovery cursor or limit.");
  const signed = { paymentFailureReceipts: { $elemMatch: { state: "pending" } } };
  const checkout = { status: "pending", paymentStatus: { $in: ["pending", "failed"] },
    setStockReserved: false, "setReservation.cycleId": { $type: "objectId" },
    setReservedUntil: { $type: "date" }, stockRecoveryId: { $type: "objectId" } };
  const owned = guard && localReturnScope()
    ? { $or: [signed, checkout, { paidReturnKey: { $exists: true } }, { "setReservation.releaseKey": { $exists: true } }] } : signed;
  const rows = await Order.collection.find({
    ...(after == null ? {} : { _id: { $gt: after } }), ...owned,
  }, { ...failureRead, projection: { stockRecoveryId: 1, paidReturnKey: 1, paymentFailureReceipts: 1, "setReservation.releaseKey": 1 } })
    .sort({ _id: 1 }).limit(limit).toArray();
  const results = [];
  for (const queued of rows) {
    const { _id, paymentFailureReceipts: history, setReservation } = queued;
    await guard?.();
    if (Object.hasOwn(queued, "paidReturnKey")) {
      let status = "review";
      try {
        const key = queued.paidReturnKey;
        if (typeof key === "string" && /^[a-f0-9]{64}$/.test(key)) {
          const row = await Order.collection.findOne({ _id, paidReturnKey: key }, failureRead);
          if (row) await finishPaidStock(row, guard);
          status = row ? "done" : "retry";
        }
      } catch (e) {
        status = e?.message === "FAILURE_RETURN_REVIEW" ||
          ["PAID_RETURN_REVIEW", "STOCK_PAYMENT_REVIEW"].includes(e?.code) ? "review" : "retry";
      }
      await guard();
      results.push({ _id, status });
      continue;
    }
    if (Object.hasOwn(setReservation ?? {}, "releaseKey")) {
      let status;
      try {
        status = await resumeHeldStock(_id, setReservation.releaseKey, guard);
      } catch (e) {
        status = e?.message === "FAILURE_RETURN_REVIEW" ? "review" : "retry";
      }
      await guard?.();
      results.push({ _id, status });
      continue;
    }
    if (guard && localReturnScope() && queued.stockRecoveryId && !history?.some(x => x?.state === "pending")) {
      let status = "retry";
      try {
        const row = await Order.collection.findOne({ _id, ...checkout }, failureRead);
        if (row) {
          await finishCheckout(row, guard);
          status = "done";
        }
      } catch (err) {
        if (err.statusCode === 409 || err.message === "FAILURE_RETURN_REVIEW") status = "review";
      }
      await guard();
      results.push({ _id, status });
      continue;
    }
    const r = history.find(x => x?.state === "pending");

    let status = "review";
    if (typeof r?.recoveryKey === "string") {
      try {
        await finishFailure(_id, r.cycleId, r, guard);
        status = "done";
      } catch (e) {
        status = e?.message === "FAILURE_RETURN_REVIEW" ? "review" : "retry";
      }
    }
    results.push({ _id, status });
  }
  return results;
}

// Existing callers can pass just the ID. Provider callers can additionally
// supply the event's cfOrderId and the order snapshot from before their await.
export const markOrderFailed = async (orderId, expected) => {
  const row = await Order.findById(orderId)
    .select("+setReservation")
    .select("+stockRecoveryId")
    .read("primary")
    .lean();
  if (!row) return null;
  const o = { ...row };
  delete o.stockRecoveryId;
  delete o.setReservation;
  if (o.paymentStatus === "paid") return o;

  if (expected !== undefined) {
    const { cfOrderId, snapshot } = expected ?? {};
    if (
      typeof cfOrderId !== "string" ||
      !cfOrderId.trim() ||
      String(snapshot?._id) !== String(o._id)
    )
      throw httpError("Cannot verify the payment attempt.", 503);

    if (
      String(snapshot.setReservation?.cycleId ?? "") !==
        String(row.setReservation?.cycleId ?? "") ||
      cfOrderId !== o.cfOrderId ||
      cfOrderId !== snapshot.cfOrderId ||
      (snapshot.paymentAttempt ?? 0) !== (o.paymentAttempt ?? 0) ||
      (snapshot.paymentSessionId ?? "") !== (o.paymentSessionId ?? "") ||
      (snapshot.setStockReserved ?? false) !== (o.setStockReserved ?? false) ||
      snapshot.setReservedUntil?.getTime() !== o.setReservedUntil?.getTime()
    )
      return o;
  }

  // A retry number can be reserved before its new provider ID is saved.
  const suffix = o.cfOrderId?.startsWith(o.orderNumber + "-R")
    ? o.cfOrderId.slice(o.orderNumber.length + 2)
    : "";
  const attempt =
    o.cfOrderId === o.orderNumber
      ? 1
      : /^[1-9]\d*$/.test(suffix)
        ? Number(suffix)
        : null;
  if (attempt !== null && o.paymentAttempt > attempt) return o;

  if (Object.hasOwn(row, "stockRecoveryId"))
    throw httpError("Stock recovery requires payment reconciliation.", 503);
  if (o.paidAt != null || o.stockDeducted === true || o.stockRestored === true)
    return o;

  if (
    row.setStockReserved === true &&
    expected &&
    Object.hasOwn(expected, "signedFailure")
  ) {
    await releaseSignedHold(row, expected);
    return Order.findById(row._id).read("primary").lean();
  }
  if (row.setStockReserved === true && localReturnScope()) {
    await returnHeldStock(row._id, "Payment failed", undefined, row);
    return Order.findById(row._id).read("primary").lean();
  }

  const updated = await Order.findOneAndUpdate(
    {
      _id: o._id,
      stockRecoveryId: { $exists: false },
      paymentStatus: { $ne: "paid" },
      ...noOpenFailure,
      $expr: failureSnapshot(row),
    },
    { $set: { paymentStatus: "failed" } },
    { new: true, writeConcern: { w: "majority", j: true } },
  );
  if (updated && o.setStockReserved === true) {
    await releaseHeldReservation(o._id, "Payment failed", undefined, {
      ...row,
      paymentStatus: "failed",
    });
  }

  const current = await Order.findById(o._id)
    .select("+stockRecoveryId")
    .read("primary");
  if (!current) return null;
  const result = current.toObject();
  if (
    result.paymentStatus !== "paid" &&
    Object.hasOwn(result, "stockRecoveryId")
  )
    throw httpError("Stock recovery requires payment reconciliation.", 503);
  delete result.stockRecoveryId;
  return result;
};

// Records a payment problem that needs a human (amount mismatch etc.).
export const recordPaymentIssue = async (orderId, message, expected) => {
  const order = await Order.findOneAndUpdate(
    { _id: orderId, paymentStatus: { $ne: "paid" }, refundRequired: { $ne: true },
      paymentIssue: { $in: ["", null] }, ...(expected ? { $expr: sweepSnapshot(expected) } : {}) },
    { $set: { paymentIssue: String(message).slice(0, 400) } },
    { new: true },
  );
  if (order) {
    await Notification.create({
      isGlobalAdmin: true,
      type: "new_order",
      title: "Payment needs review",
      message: `Order ${order.orderNumber}: ${String(message).slice(0, 200)}`,
      relatedOrderId: order._id,
      link: `/operations-center/orders/${order._id}`,
    }).catch(() => {});
  }
  return order;
};

// Return only the purchase snapshot. Internal stock, reservations, notes, payment
// sessions and provider diagnostics must not travel with a customer response.
const pick = (source, keys) => Object.fromEntries(keys.split(" ")
  .filter(key => source?.[key] !== undefined).map(key => [key, source[key]]));
export function customerOrder(order) {
  if (!order) return null;
  const row = pick(order, "_id orderNumber invoiceNumber taxInvoiceNumber buyerName buyerCompany buyerPhone buyerEmail createdAt updatedAt status totalPieces totalSets totalAmount paymentStatus paidAt cfPaymentId cfPaymentCurrency cfPaymentAmount refundRequired awbNumber courierPartner reused");
  if (order.review) row.review=publicReview(order);
  if (order.cancellation)
    row.cancellation = pick(order.cancellation, "state stage requestedAt decidedAt");
  row.needsPaymentCheck = Boolean(order.cfOrderId || order.paymentAttempt || order.paymentIssue);
  row.items = (order.items || []).map(item => ({
    ...pick(item, "name image sku pricePerPiece listPricePerPiece pieces sets remainderPieces colour setId piecesPerSet subtotal hsnCode gstRate taxableValue shippingShare cgst sgst igst"),
    product: item.product?._id ?? item.product,
    ...(Array.isArray(item.setSizes) ? { setSizes: item.setSizes.map(s => pick(s, "size qty")) } : {}),
  }));
  if (order.shippingAddress) row.shippingAddress = pick(order.shippingAddress, "addressLine1 addressLine2 city state pincode country alternatePhone");
  if (order.tax) row.tax = pick(order.tax, "treatment sellerGstin placeOfSupply placeOfSupplyCode customerCountry customerCountryCode currency taxableAmount shippingAmount cgstAmount sgstAmount igstAmount totalTax roundOff");
  if (order.customerGst) row.customerGst = pick(order.customerGst, "gstin legalName registeredAddress");
  if (order.shipping) row.shipping = pick(order.shipping, "method charge currency estimatedDays totalWeightKg chargeableKg quoteCurrency quoteAmount");
  return row;
}

export function customerOrderError(error, fallback) {
  if (/only \d+ sets? available|Available: \d+ pieces/i.test(error.message))
    return "The requested quantity is no longer available. Refresh your cart and reduce the quantity.";
  return error.statusCode >= 400 && error.statusCode < 500 ? error.message : fallback;
}

export const getUserOrders = async (userId) => {
  return Order.find({ userId, "stockWork.kind":{$ne:"fresh"} }).select("-paymentSessionId -adminNotes +cancellation +review").sort({ createdAt: -1 }).lean();
};

import { activeIssue } from "../utils/refundIssue.js";
export const getOrderById = async (id, viewer) => {
  if (!mongoose.isValidObjectId(id)) throw httpError("Order not found", 404);
  const filter = { _id: id };
  if (viewer?.role === "customer") {
    if (!viewer.id) throw httpError("Order not found", 404);
    filter.userId = viewer.id;
  }
  const order = await Order.findOne({...filter,"stockWork.kind":{$ne:"fresh"}}).select("+setReservation +cancellation +review").lean();
  if (order?.status==="cancelled" && order.refundRequired===false && order.paymentIssue?.includes("REFUND REQUIRED:")) {
    // Old resolutions kept the instruction in paymentIssue. Never expose private history.
    const evidence=await Order.findOne({_id:order._id,updatedAt:order.updatedAt,refundRequired:false})
      .select("refundHistory").lean();
    order.paymentIssue=activeIssue({...order,refundHistory:evidence?.refundHistory});
  }
  if (order?.review && viewer?.role==="staff") order.review=publicReview(order);
  if (order?.review && viewer?.role==="admin") {
    const {history}=order.review;
    order.review={...publicReview(order),history};
  }
  if (order && Object.hasOwn(order, "setReservation"))
    Object.defineProperty(order, "setReservation", { enumerable: false });
  if (!order) {
    const err = new Error("Order not found");
    err.statusCode = 404;
    throw err;
  }
  return order;
};

export const getOrderByOrderNumber = async (orderNumber) => {
  return Order.findOne({ orderNumber });
};

// Cashfree uses the exact stored reference, optionally followed by a retry suffix.
// Match the current cfOrderId first, then the base order number, so a payment made
// on an OLDER attempt is still attributed to the right order.
export const getOrderByCfOrderId = async (cfOrderId) => {
  const id = String(cfOrderId || "");
  const base = id.replace(/-R\d+$/, "");
  if (!isOrderNumber(base)) return null;
  return Order.findOne({ orderNumber: base }).select("+setReservation").read("primary").lean();
};

export const savePaymentSession = async (
  orderId,
  { paymentSessionId, cfOrderId, paymentAttempt },
) => {
  const set = { paymentSessionId, cfOrderId };
  if (typeof paymentAttempt === "number") set.paymentAttempt = paymentAttempt;
  await Order.updateOne(
    { _id: orderId, status: "pending", paymentStatus: { $ne: "paid" }, ...noOpenFailure, stockRecoveryId: { $exists: false } },
    { $set: set },
  );
};

// Atomically reserves the next payment attempt number (1, 2, 3 ...).
export const nextPaymentAttempt = async (orderId) => {
  const o = await Order.findOneAndUpdate(
    { _id: orderId, status: "pending", paymentStatus: { $ne: "paid" }, ...noOpenFailure, stockRecoveryId: { $exists: false } },
    { $inc: { paymentAttempt: 1 } },
    { new: true },
  )
    .select("paymentAttempt")
    .lean();
  if (!o && (await Order.exists({ _id: orderId })))
    throw httpError("Payment attempt unavailable.", 503);
  return o?.paymentAttempt || 1;
};

export const isOrderOwnedByUser = async (id, userId) => {
  if (!mongoose.isValidObjectId(id)) return false;
  const order = await Order.findById(id).select("userId").lean();
  if (!order) return false;
  return String(order.userId) === String(userId);
};

const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const getAllOrdersAdmin = async ({
  page = 1,
  limit = 20,
  status,
  search,
  payment,
}) => {
  const query = {"stockWork.kind":{$ne:"fresh"}};

  if (status === "requests") query["cancellation.state"] = "requested";
  else if (status && status !== "all") query.status = status;
  if (payment && ["paid", "pending", "failed"].includes(payment))
    query.paymentStatus = payment;

  if (search) {
    const safe = escapeRegex(String(search).slice(0, 80));
    query.$or = [
      { buyerName: { $regex: safe, $options: "i" } },
      { orderNumber: { $regex: safe, $options: "i" } },
    ];
  }

  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 20));
  const skip = (pageNum - 1) * limitNum;
  const total = await Order.countDocuments(query);
  const orders = await Order.find(query)
    .select("+cancellation +review")
    .sort({ createdAt: -1 })
    .skip(skip)
    .limit(limitNum)
    .lean();

  for (const row of orders) {
    if (row.review) row.review=publicReview(row);
    if (row.cancellation) row.cancellation = { state: row.cancellation.state };
  }
  return {
    orders,
    pagination: {
      total,
      page: pageNum,
      limit: limitNum,
      pages: Math.ceil(total / limitNum),
    },
  };
};

// Allowed manual status moves. Forward-only; "cancelled" and "delivered" are final.
const STATUS_TRANSITIONS = {
  pending: ["confirmed", "cancelled"],
  confirmed: ["processing", "shipped", "cancelled"],
  processing: ["shipped", "cancelled"],
  shipped: ["delivered"],
  delivered: [],
  cancelled: [],
};

// The ordinary worker reuses the stockReceipt and StockMovement protocol.
const durable = { writeConcern: { w:"majority", j:true } };
const oid = () => new mongoose.Types.ObjectId();
function restorationPlan(order, type, actor, reason) {
  const lines = [];
  for (const [index,item] of order.items.entries()) {
    if (type === "order_release" && !isSetLine(item)) continue;
    if (type === "order_cancel" && order.stockShortLines?.includes(
      isSetLine(item) ? shortLineId(item) : shortPieceId(item,index))) continue;
    lines.push({ index, movementId:oid() });
  }
  return { id:oid(), type, actor, reason, lines, cursor:0, at:new Date() };
}

const checkRestore = value => {
  if (!value) throw httpError("Inventory recovery pending.",503);
};
async function applyRestoreLine(row, job, line, session) {
  const options = session ? {session} : durable;
  const item = row.items[line.index], sets = isSetLine(item);
  const amount = sets ? item.sets : item.pieces;
  checkRestore(item.product && Number.isSafeInteger(amount) && amount > 0);
  const unit = sets ? "sets" : "pieces";
  // Read the product version BEFORE rechecking the intent. An old worker
  // cannot cross a completed receipt and apply the same credit again.
  const p = await Product.findById(item.product).select("name sku stock setConfigs +stockReceipt +stockVersion")
    .session(session).read("primary").lean();
  checkRestore(p);
  const owns = {_id:row._id,"restoreJob.id":job.id,"restoreJob.cursor":job.cursor};
  if (!await Order.exists(owns).session(session)) return;
  const prior = await StockMovement.findById(line.movementId).session(session).lean();
  let receipt = p.stockReceipt;
  if (!prior && !receipt) {
    const before = sets ? p.setConfigs?.find(s=>s.setId===item.setId)?.colours
      ?.find(c=>c.colour===item.colour)?.availableSets : p.stock;
    checkRestore(Number.isSafeInteger(before) && before>=0 && Number.isSafeInteger(before+amount));
    const guard = {stockVersion:p.stockVersion ?? {$exists:false}};
    receipt = {recoveryId:job.id,movementId:line.movementId,version:(p.stockVersion??0)+1,
      type:job.type,unit,before,after:before+amount,appliedAt:new Date()};
    const written = sets
      ? await changeOrderSets(item,1,{guard,receipt,options})
      : await Product.findOneAndUpdate({...pieceFilter(item,true),...guard,stock:before},
          {$inc:{stock:amount,stockVersion:1},$set:{stockReceipt:receipt}},options);
    checkRestore(written);
  }
  if (prior) checkRestore(String(prior.product)===String(item.product) && prior.unit===unit &&
    prior.type===job.type && prior.change===amount);
  if (!prior || String(receipt?.movementId)===String(line.movementId)) {
    checkRestore(receipt && String(receipt.recoveryId)===String(job.id) &&
      String(receipt.movementId)===String(line.movementId) && receipt.unit===unit &&
      receipt.type===job.type && receipt.after-receipt.before===amount &&
      (!p.stockReceipt || p.stockVersion===receipt.version));
    await StockMovement.updateOne({_id:line.movementId},{$setOnInsert:{
      product:p._id,sku:p.sku,productName:p.name,type:job.type,unit,actor:job.actor,
      setId:item.setId||"",colour:item.colour||"",before:receipt.before,after:receipt.after,
      change:amount,
      // Combined Importer validates the precise movement reference on every line.
      note:job.type==="order_release" ? `${job.reason} (${row.orderNumber})` : job.reason.slice(0,300),
    }},{...options,upsert:true});
    await Product.updateOne({_id:p._id,stockVersion:receipt.version,
      "stockReceipt.movementId":line.movementId,"stockReceipt.recoveryId":job.id},
      {$unset:{stockReceipt:1}},options);
    checkRestore(!await Product.exists({_id:p._id,"stockReceipt.movementId":line.movementId}).session(session));
  }
  await Order.updateOne(owns,{$inc:{"restoreJob.cursor":1}},options);
}

export async function finishRestoration(id) {
  const run = async session => {
    while (true) {
      const row = await Order.findById(id).select("+restoreJob").session(session).read("primary").lean();
      const job = row?.restoreJob;
      if (!job) return;
      const cancel = job.type==="order_cancel";
      checkRestore(cancel ? row.status==="cancelled" && row.stockDeducted && !row.stockRestored :
        job.type==="order_release" && row.setStockReserved && !row.stockDeducted && row.paymentStatus!=="paid");
      if (job.cursor === job.lines.length) {
        await Order.updateOne({_id:id,"restoreJob.id":job.id,"restoreJob.cursor":job.cursor},
          {$unset:{restoreJob:1,setReservedUntil:1},
           // A paid sale retains its original debit type for movement reconciliation.
           $set:cancel ? {stockRestored:true} : {setStockReserved:false}},session?{session}:durable);
        return;
      }
      await applyRestoreLine(row,job,job.lines[job.cursor],session);
    }
  };
  const topology = Order.db.getClient().topology?.description?.type;
  if (["ReplicaSetWithPrimary","Sharded"].includes(topology))
    return Order.db.transaction(run,{...durable,readPreference:"primary",readConcern:{level:"snapshot"}});
  return run(null);
}

function cancellationChanges(order, actor, decision) {
  const who = auditIdentity(actor) || "system";
  const paid = order.paymentStatus==="paid";
  const notes = [];
  if (paid) notes.push("REFUND REQUIRED: order was cancelled after payment — refund in Cashfree dashboard.");
  if (order.zohoPushed) notes.push("Zoho adjustment was already pushed — reverse it manually in Zoho.");
  const prior = order.paymentIssue || "";
  const restore = !localReturnScope() && (order.stockDeducted && !order.stockRestored
    ? "order_cancel" : !paid && order.setStockReserved ? "order_release" : null);
  return {
    set:{...(restore ? {restoreJob:restorationPlan(order,restore,who,restore==="order_release" ? "Order cancelled" : "Order "+order.orderNumber+" cancelled")} : {}),
      ...(notes.length ? {paymentIssue:[prior,...notes].filter(Boolean).join(" ").slice(0,400)} : {})},
    history:{at:new Date(),actor:who,reason:decision?.decisionReason || "Order cancelled",prior,notes},
  };
}

async function flushStatus(id) {
  const row = await Order.findById(id).select("+statusOutbox").lean();
  for (const event of row?.statusOutbox || []) {
    try { await Notification.create(event); }
    catch (err) {
      if (err.code!==11000 || !await Notification.exists({_id:event._id,relatedOrderId:row._id})) throw err;
    }
    await Order.updateOne({_id:id},{$pull:{statusOutbox:{_id:event._id}}},durable);
  }
}
async function recoverShortage(id) {
  const movement=await finishShortage(id);
  if(!movement) throw httpError("Insufficient tracked stock. Restock the line and retry.",409);
  await saleAlerts([movement]);
  pushOrderToZoho(id).catch(()=>{});
}
export async function resolveShortage(id,actor,key) {
  if(actor?.role!=="admin" || !auditIdentity(actor)) throw httpError("Access denied.",403);
  if(!mongoose.isObjectIdOrHexString(id)||typeof key!=="string"||!key||key.length>500)
    throw httpError("Choose an outstanding stock line.",400);
  const guard={_id:id,paymentStatus:"paid",paidAt:{$type:"date"},stockDeducted:true,stockRestored:false,
    stockWork:{$exists:false},stockRecoveryId:{$exists:false},...noOpenFailure,...reviewGuard(),
    status:{$in:["pending","confirmed","processing"]},paymentIssue:{$in:[null,""]},
    refundRequired:{$ne:true},stockShortLines:key};
  const row=await Order.collection.findOne({...guard,_id:new mongoose.Types.ObjectId(id)});
  const matches=row?.items.flatMap((i,n)=>(isSetLine(i)?shortLineId(i):shortPieceId(i,n))===key?[n]:[]);
  if(matches?.length!==1 || row.stockShortLines.filter(s=>s===key).length!==1)
    throw httpError("Order changed or line is ambiguous. Refresh and review.",409);
  const stockWork={kind:"shortage",id:oid(),until:new Date(0),actor:auditIdentity(actor),key,
    lines:[{index:matches[0],movementId:oid()}]};
  const claimed=await Order.collection.updateOne({...guard,_id:row._id,updatedAt:row.updatedAt,
    $expr:{$eq:["$items",{$literal:row.items}]}},{$set:{stockWork,updatedAt:new Date()}},durable);
  if(!claimed.modifiedCount) throw httpError("Already processing. Refresh the order.",409);
  await recoverShortage(id);
}
export async function retryOrderEffects() {
  for(const counter of await Counter.find({_id:/^taxInvoice-/,ticket:{$exists:true}}).select("+ticket").lean())
    await postTicket(counter).catch(()=>console.error("[orders] invoice reconciliation pending"));
  const unfinished=await Order.find({"stockWork.until":{$lte:new Date()}})
    .select("_id +stockWork").sort({updatedAt:1}).limit(100).lean();
  for(const pending of unfinished) {
    try {
      const work=pending.stockWork;
      if(work.kind==="sale") await markOrderPaid(pending._id);
      else if(work.kind==="shortage") await recoverShortage(pending._id);
      else {
        const draft=await unwindHold(pending._id,work.id,true);
        if (draft?.stockWork.kind==="fresh" && draft.shipping?.quoteId)
          await releaseUnusedQuote(draft.shipping.quoteId,draft.userId,draft._id);
      }
    } catch { console.error("[orders] stock operation deferred"); }
  }
  const rows = await Order.find({$or:[{restoreJob:{$exists:true}},{"statusOutbox.0":{$exists:true}}]})
    .sort({updatedAt:1}).select("_id").limit(100).lean();
  for (const row of rows) {
    await finishRestoration(row._id).catch(()=>console.error("[orders] inventory recovery deferred"));
    await flushStatus(row._id).catch(()=>console.error("[orders] notification retry deferred"));
  }
}

// Local recovery only. Persist refund intent with cancellation. A pending
// key belongs to this order, even if the worker that claimed it is gone.
// The order key survives a process exit before journal insertion. After link,
// continue that exact journal, including any credited but unrecorded line.
async function paidJournal(row, guard, fresh) {
  const { default: R } = await import("../models/StockRecovery.js");
  const { openStockJournal } = await import("./stockRecoveryJournal.js");
  const { preparePaidJournal, checkPaidJournalIntent } =
    await import("./stockRecoveryReturnPlan.js");
  const { recoverStockReturn } = await import("./stockRecoveryWorker.js");
  const review = () => Object.assign(httpError("Paid cancellation needs stock review.", 503),
    { code: "PAID_RETURN_REVIEW" });
  try {
    await guard();
    checkFailureReceipts(row);
    if (!(row.stockRecoveryId instanceof mongoose.Types.ObjectId)) throw review();
    const journal = await openStockJournal(R);
    if (fresh)
      return await preparePaidJournal(row, R, failureProduct, (p, i) => failureTarget(p, i, null));
    const source = await R.collection.findOne({
      _id: row.stockRecoveryId, orderId: row._id, orderNumber: row.orderNumber,
    }, failureRead);
    if (!source) throw review();
    await guard();
    let ref;
    if (source.type === "order_cancel") {
      checkPaidJournalIntent(row, source);
      ref = source;
    } else {
      ref = await journal.beginReturn(row, "Order cancelled");
    }
    if (!ref || ref.status === "review" || ref.status === "done") throw review();
    await guard();
    const result = await recoverStockReturn(ref._id, R, guard);
    if (result.status === "review") throw review();
    if (result.status !== "done") throw httpError("Stock return pending.", 503);
  } catch (error) {
    if (["STOCK_RETURN_UNSAFE", "STOCK_DEBIT_MISMATCH", "STOCK_ORDER_CHANGED",
      "STOCK_RECOVERY_CONFLICT", "STOCK_PAYMENT_REVIEW"].includes(error.code)) throw review();
    if (error.statusCode === 503) throw error;
    throw httpError("Stock return pending.", 503);
  }
}

async function cancelPaidStock(order, retry = false, decision) {
  const _id = order._id, c = mongoose.connection;
  const db = c.db, client = c.getClient();
  const { reserveImport } = await import("./importGuard.js");
  requireReturn(localReturnScope() && c.db === db && c.getClient() === client);
  const lease = await reserveImport("paid-stock-return");
  const guard = async () => {
    requireReturn(localReturnScope() && c.db === db && c.getClient() === client);
    await lease.guard();
  };
  try {
    await guard();
    const row = await Order.collection.findOne({ _id }, failureRead);
    if (!row || row.status !== order.status || row.paymentStatus !== "paid")
      return false;
    if (retry) {
      if (Object.hasOwn(row, "paidReturnKey")) await finishPaidStock(row, guard);
      return true;
    }
    if (+row.updatedAt !== +order.updatedAt) return false;
    const notes = ["REFUND REQUIRED: order was cancelled after payment - refund in Cashfree dashboard."];
    if (row.zohoPushed) notes.push("Zoho adjustment was already pushed - reverse it manually in Zoho.");
    if (row.paymentIssue) notes.push(row.paymentIssue);
    const changes = { status: "cancelled", refundRequired: true, paymentIssue: notes.join(" "),
      ...(decision ? { cancellation: decision } : {}) };
    const { key } = Object.hasOwn(row, "stockRecoveryId") && !(await hasHeldSale(row))
      ? await paidJournal(row, guard, true)
      : await planPaidReturn({ ...row, ...changes }, true, false, failureProduct, failureTarget);
    await guard();
    const result = await Order.collection.updateOne({
      _id, ...reviewGuard(decision), paidReturnKey: { $exists: false }, $expr: sweepSnapshot(row),
      zohoPushed: Object.hasOwn(row, "zohoPushed") ? row.zohoPushed : { $exists: false },
    }, {
      $set: { ...changes, ...(key === null ? { stockRestored: true } : { paidReturnKey: key }) },
      $currentDate: { updatedAt: true },
    }, failureWrite);
    if (!result.acknowledged || result.modifiedCount !== 1) return false;
    if (key === null) return true; // Every journal line was proven skipped.
    const saved = await Order.collection.findOne({ _id, paidReturnKey: key }, failureRead);
    requireReturn(saved);
    await finishPaidStock(saved, guard);
    return true;
  } finally {
    await lease.release();
  }
}

async function finishPaidStock(row, guard) {
  requireReturn(localReturnScope() && typeof guard === "function");
  await guard();
  if (Object.hasOwn(row, "stockRecoveryId") && !(await hasHeldSale(row)))
    return paidJournal(row, guard, false);
  const { lines, last, key } = await planPaidReturn(row, false, false, failureProduct, failureTarget);
  const owner = { _id: row._id, paidReturnKey: key, $expr: sweepSnapshot(row) };
  for (const { item, version, spec } of lines)
    await applyFailureItem(row, owner, item, last, guard, version, spec);
  await planPaidReturn(row, false, true, failureProduct, failureTarget);
  await guard();
  const fields = { stockRestored: true };
  if (lines.length && row.paymentIssue?.startsWith("REFUND REQUIRED:"))
    fields.paymentIssue = "Stock restored. " + row.paymentIssue;
  try {
    const result = await Order.collection.updateOne(owner, {
      $set: fields, $unset: { paidReturnKey: 1 }, $currentDate: { updatedAt: true },
    }, failureWrite);
    requireReturn(result.acknowledged && result.modifiedCount === 1);
  } catch (error) {
    const closed = await Order.collection.findOne({
      _id: row._id, orderNumber: row.orderNumber, items: row.items, status: "cancelled",
      paymentStatus: "paid", paidAt: row.paidAt, stockDeducted: true, stockRestored: true,
      refundRequired: true, paidReturnKey: { $exists: false },
    }, { ...failureRead, projection: { _id: 1 } });
    if (!closed) throw error;
  }
}

// Requests are single-use. A rejection never changes the order or stock.
const reviewGuard = decision => decision
  ? { "cancellation.state": "requested", "cancellation.requestedAt": decision.requestedAt }
  : { "cancellation.state": { $nin: ["requested", "approved"] } };

export async function reviewCancellation(id, actor, { action, reason, stage, requestTime } = {}) {
  if (!mongoose.isObjectIdOrHexString(id)) throw httpError("Order not found.", 404);
  const own = action === "request";
  if (!auditIdentity(actor) || actor.role !== (own ? "customer" : "admin"))
    throw httpError("Access denied.", 403);
  if (!["request","support","approve","reject"].includes(action) ||
      typeof reason !== "string" || !reason.trim() || reason.length > 500 ||
      /[\u0000-\u001f\u007f]/.test(reason))
    throw httpError("Enter a reason in one line, up to 500 characters.");
  const asking = own || action === "support";
  const row = await Order.findOne({ _id: id, ...(own ? {userId:actor.id} : {}) })
    .select("+cancellation +confirmedAt +confirmedBy +review").read("primary").lean();
  if (!row) throw httpError("Order not found.", 404);
  const conflict = () => httpError("Order or request changed. Refresh and review it again.",409);
  // A later support case never erases or changes the decision on a previous request.
  const repeat = action === "support" && row.cancellation?.state === "rejected";
  if (stage !== row.status ||
      ((repeat || (!asking && row.cancellation?.history?.length) || (!asking && requestTime != null)) &&
        requestTime !== row.cancellation?.requestedAt?.toISOString()) ||
      (asking && ((row.cancellation && !repeat) || row.status === "cancelled")) ||
      (!asking && row.cancellation?.state !== "requested")) throw conflict();
  if (own && (row.status !== "pending" || row.confirmedAt || row.confirmedBy))
    throw httpError("Please contact support after confirmation.",409);
  const { history = [], ...last } = row.cancellation || {};
  const decision = asking ? {
    ...(repeat ? {history:[...history, last]} : {}),
    state:"requested", via:own ? "customer" : "support", stage:row.status,
    requestedAt:new Date(Math.max(Date.now(), Number(last.requestedAt || 0) + 1)), requestedBy:auditIdentity(actor), reason:reason.trim(),
  } : { ...row.cancellation, state:action === "approve" ? "approved" : "rejected",
    decidedAt:new Date(), decidedBy:auditIdentity(actor), decisionReason:reason.trim() };
  const dispatched = ["shipped","delivered"].includes(row.status);
  if (action === "approve" && !dispatched && row.status !== "cancelled") {
    await updateOrderStatus(id, {status:"cancelled"}, actor, { decision, row });
  } else {
    // An approved post-dispatch exception must not put goods back in stock.
    // Keep the shipment record, and flag any paid obligation for manual review.
    const result = await Order.updateOne({
      _id:row._id, userId:row.userId, status:row.status, paymentStatus:row.paymentStatus,
      ...(own ? { confirmedAt:{$exists:false}, confirmedBy:{$exists:false} } : {}),
      ...(repeat ? {"cancellation.state":"rejected", "cancellation.requestedAt":last.requestedAt}
        : asking ? { cancellation:{$exists:false} } : reviewGuard(decision)),
    }, { $set:{ cancellation:decision, ...(action === "approve" && row.paymentStatus === "paid"
        ? { refundRequired:true } : {}) } },
    { runValidators:true, writeConcern:{w:"majority",j:true} });
    if (result.modifiedCount !== 1) throw conflict();
  }
  const subject = dispatched ? "Return " : "Cancellation ";
  // An email or push failure must not invalidate a committed request/decision.
  await Notification.create({
    ...(own ? {isGlobalAdmin:true} : {recipientId:row.userId}),
    type:"order_status", relatedOrderId:row._id, title:subject + decision.state,
    message:"Order " + row.orderNumber + " · " + subject + decision.state + ". Open the order for details.",
    link:(own ? "/operations-center/orders/" : "/my-orders/") + id,
  }).catch(() => console.error("[orders] cancellation notification unavailable"));
  if (row.review && !own) {
    await sendOrderConfirmationEmail(row,"customer",{key:"case-"+id+"-"+Number(decision.requestedAt)+"-"+decision.state,
      title:subject+decision.state+". Check your order for details."}).catch(()=>{});
  }
  return { state:decision.state };
}

export const updateOrderStatus = async (
  id,
  { status, awbNumber, courierPartner, adminNotes },
  actor,
  review,
) => {
  const order = await Order.findById(id).select("+setReservation +cancellation +review +confirmedAt +confirmedBy");
  if (!order) throw httpError("Order not found", 404);

  if (
    status &&
    (typeof status !== "string" || !Object.prototype.hasOwnProperty.call(STATUS_TRANSITIONS, status))
  ) {
    throw httpError("Invalid order status");
  }
  for (const [label, v] of [
    ["AWB number", awbNumber],
    ["Courier partner", courierPartner],
    ["Admin notes", adminNotes],
  ]) {
    if (v !== undefined && (typeof v !== "string" || v.length > 1000)) {
      throw httpError(`${label} is invalid.`);
    }
  }

  const dispatchedReturn=["shipped","delivered"].includes(order.status) &&
    order.cancellation?.state==="approved" && ["shipped","delivered"].includes(order.cancellation.stage) &&
    (!status || status===order.status || status==="delivered");
  const caseGuard=dispatchedReturn?{"cancellation.state":"approved",
    "cancellation.stage":order.cancellation.stage,"cancellation.requestedAt":order.cancellation.requestedAt}:reviewGuard(review?.decision);
  const reviewed=order.review?.revision>0 && order.review.amount===order.totalAmount &&
    order.confirmedAt && order.confirmedBy;
  const decision = review?.decision;
  if ((status === "cancelled" && actor && actor.role !== "admin") || (decision && actor?.role !== "admin"))
    throw httpError("Administrator approval required.",403);
  if (decision) {
    if (decision.state !== "approved" || status !== "cancelled" || order.status !== review.row.status ||
        order.paymentStatus !== review.row.paymentStatus ||
        order.cancellation?.state !== "requested" || +order.cancellation.requestedAt !== +decision.requestedAt)
      throw httpError("Order changed. Refresh before approving.",409);
  } else if (!dispatchedReturn && ["requested","approved"].includes(order.cancellation?.state) &&
      !(status === "cancelled" && order.status === "cancelled" && order.cancellation.state === "approved")) {
    throw httpError("Resolve the cancellation before changing this order.",409);
  }

  if (status && status !== order.status && localReturnScope() &&
      order.paymentStatus === "paid" && !order.stockDeducted)
    throw httpError("Stock confirmation is pending. Please retry.", 503);
  if (status==="cancelled" && order.status==="cancelled" && !localReturnScope())
    await finishRestoration(order._id);
  // A new payment exception or stock recovery can arrive after confirmation.
  // Recheck inside the write, including tracking-only edits before dispatch.
  const cleared = {
    paymentStatus: "paid", stockDeducted: true,
    stockRestored: { $ne: true }, "stockShortLines.0": { $exists: false },
    refundRequired: { $ne: true }, paymentIssue: { $in: ["", null] },
  };
  if(dispatchedReturn) delete cleared.refundRequired;
  const confirming = status === "confirmed";
  if (confirming && (actor?.role !== "admin" || !auditIdentity(actor)))
    throw httpError("Only an administrator can confirm a paid order.", 403);
  if (confirming && order.status !== "pending")
    throw httpError("This order is no longer awaiting confirmation.", 409);
  if (order.status === "pending" && awbNumber?.trim() && awbNumber !== order.awbNumber)
    throw httpError("Confirm the order before adding tracking.", 409);
  const paidCancel = status === "cancelled" && order.paymentStatus === "paid" && localReturnScope();
  if (paidCancel && order.status === "cancelled" &&
      await Order.exists({ _id: order._id, paidReturnKey: { $exists: true } }))
    await cancelPaidStock(order, true);
  if (status && status !== order.status) {
    if (!STATUS_TRANSITIONS[order.status].includes(status)) {
      throw httpError(
        `Cannot change order from "${order.status}" to "${status}".`,
        409,
      );
    }
    // Fulfilment steps need real money received. Only cancelling is allowed unpaid.
    if (status !== "cancelled" && order.paymentStatus !== "paid") {
      throw httpError(
        "This order is not paid yet, so it cannot be moved forward.",
        409,
      );
    }
    // Conditional on the previous status so two admins can't both apply a move.
    const release = status === "cancelled" && order.paymentStatus !== "paid" &&
      order.setStockReserved && localReturnScope();
    const changes = status==="cancelled" ? cancellationChanges(order,actor,decision) : null;
    const push = {
      ...(confirming && reviewed ? {issueHistory:{action:"fulfilment.confirmed",at:new Date(),actor:auditIdentity(actor)}}:{}),
      ...(changes ? {issueHistory:changes.history} : {}),
      ...(order.userId && !decision ? {statusOutbox:{_id:oid(),recipientId:order.userId,
        type:"order_status",title:confirming?"Order confirmed":"Order Status Updated",
        message:"Your order "+order.orderNumber+' is now "'+status+'".',relatedOrderId:order._id,
        link:"/my-orders/"+order._id}} : {}),
    };
    let moved;
    if (paidCancel) {
      if (await cancelPaidStock(order, false, decision)) moved = await Order.findById(order._id).read("primary");
    } else if (release) {
      if (await returnHeldStock(order._id, "Order cancelled", order, undefined, order, decision))
        moved = await Order.findById(order._id).read("primary");
    } else {
      moved = await Order.findOneAndUpdate(
        { _id: id, status: order.status, updatedAt:order.updatedAt, stockWork:{$exists:false}, ...noOpenFailure, ...caseGuard,
          ...(status !== "cancelled" ? cleared : {}),
          ...(confirming ? {
            paymentStatus: "paid", paidAt: { $type: "date" }, stockDeducted: true,
            stockRestored: false, stockShortLines: { $size: 0 }, refundRequired: { $ne: true },
            paymentIssue: { $in: ["", null] },
            ...(reviewed ? {confirmedAt:order.confirmedAt,confirmedBy:order.confirmedBy,
              "review.amount":order.totalAmount,"review.revision":order.review.revision}
              : {confirmedAt:{$exists:false},confirmedBy:{$exists:false},review:{$exists:false}}),
          } : {}),
          ...(status === "cancelled" && !localReturnScope() ? {
            paymentStatus: order.paymentStatus,
            ...(order.status === "pending" && order.paymentStatus === "paid" ?
              { stockDeducted: true, stockShortLines: { $type: "array" } } : {}),
          } : {}),
          ...(status === "cancelled" && localReturnScope() ? {
            $nor: [{ stockRecoveryId: { $exists: true }, setStockReserved: false,
              setReservedUntil: { $type: "date" } }],
            paymentStatus: order.paymentStatus, setStockReserved: order.setStockReserved,
            stockDeducted: order.stockDeducted, updatedAt: order.updatedAt,
          } : {}) },
        { ...(Object.keys(push).length ? {$push:push} : {}), $set: confirming ? {
          status, ...(reviewed?{}:{confirmedAt:new Date(),confirmedBy:auditIdentity(actor)}),
        } : { status, ...changes?.set, ...(decision ? { cancellation:decision } : {}),
          ...(status === "cancelled" && order.paymentStatus === "paid" ? {refundRequired:true} : {}) } },
        { new: true, writeConcern: { w: "majority", j: true } },
      );
    }
    if (!moved)
      throw httpError(
        "Order was changed by someone else. Refresh and try again.",
        409,
      );
    if (changes?.set.restoreJob) await finishRestoration(id);
    if (moved.userId && !decision) {
      await flushStatus(id).catch(()=>console.error("[orders] notification queued for retry"));
      if (await Order.exists({_id:id,"review.checkoutId":{$exists:true}}))
        await sendOrderConfirmationEmail(moved,"customer",{key:"state-"+id+"-"+status,title:"Order "+status+"."}).catch(()=>{});
    }
  }

  const set = {};
  if (awbNumber !== undefined) set.awbNumber = awbNumber;
  if (courierPartner !== undefined) set.courierPartner = courierPartner;
  if (adminNotes !== undefined) set.adminNotes = adminNotes;
  if (Object.keys(set).length)
    {
      const tracking = awbNumber?.trim() || courierPartner?.trim();
      const current = status || order.status;
      const updated = await Order.updateOne({ _id:id, status:current, ...caseGuard,
        ...((dispatchedReturn || tracking && ["confirmed","processing","shipped"].includes(current))
          ? { ...noOpenFailure, ...cleared } : {}) }, { $set:set });
      if (!updated.matchedCount) throw httpError("Order changed. Refresh before updating tracking.",409);
    }

  return (await Order.findById(id)).toObject();
};

// Each scheduler run checks a bounded page. A negative result for one
// order never authorizes a change to another order.
export const reconcilePendingPayments = async ({
  olderThanMinutes = 10,
  limit = 100,
} = {}) => {
  const { paid, unverified } = await runPaymentSweep(
    { ageMs: olderThanMinutes * 60_000, limit }, markOrderPaid, recordPaymentIssue,
  );
  return { paid, unverified };
};

// Use the original order, debit history and starting versions as evidence.
// A missing movement after receipt clearance must never authorize another credit.
// This symbol exists only in memory. The persisted key binds the reason to
// the exact order, hold, debit history and product versions.
const releaseReason = Symbol("unpaid return");
const ordinaryReasons = ["Hold expired", "Hold released", "Payment failed", "Order cancelled"];

function canReturnHeld(row) {
  const hold = row?.setReservation;
  const date = d => d instanceof Date && Number.isFinite(+d);
  return row?._id instanceof mongoose.Types.ObjectId && row.userId instanceof mongoose.Types.ObjectId &&
    hold?.cycleId instanceof mongoose.Types.ObjectId && date(hold.startedAt) &&
    date(row.setReservedUntil) && row.setStockReserved === true &&
    ["pending", "cancelled"].includes(row.status) && ["pending", "failed"].includes(row.paymentStatus) &&
    row.paidAt === null && (row.cfPaymentId === "" || !Object.hasOwn(row, "cfPaymentId")) &&
    (row.paymentIssue === undefined || row.paymentIssue === "") &&
    (row.refundRequired === undefined || row.refundRequired === false) &&
    row.cfPaymentAmount == null && (row.cfPaymentCurrency === undefined || row.cfPaymentCurrency === "") &&
    (row.cfInternational === undefined || row.cfInternational === false) &&
    (row.duplicatePaymentIds === undefined ||
      (Array.isArray(row.duplicatePaymentIds) && row.duplicatePaymentIds.length === 0)) &&
    row.stockDeducted === false && row.stockRestored === false &&
    !Object.hasOwn(row, "stockRecoveryId") && Array.isArray(row.stockShortLines) &&
    !row.stockShortLines.length && Array.isArray(row.items) && row.items.length > 0 &&
    typeof row.orderNumber === "string" && isOrderNumber(row.orderNumber) &&
    Number.isSafeInteger(row.paymentAttempt) && row.paymentAttempt >= 0 &&
    typeof row.paymentSessionId === "string" && typeof row.cfOrderId === "string" &&
    Number.isFinite(row.totalAmount) && row.totalAmount > 0;
}

// A sweep or admin read must lose to a concurrent renewal, attempt or payment.
// A zero-line, incomplete or unmatched hold never reaches the claim.
async function returnHeldStock(id, why, expected, failure, admin, decision) {
  requireReturn(ordinaryReasons.includes(why) && localReturnScope());
  const _id = typeof id === "string" && /^[a-f\d]{24}$/i.test(id)
    ? new mongoose.Types.ObjectId(id) : id;
  requireReturn(_id instanceof mongoose.Types.ObjectId);
  const row = await Order.collection.findOne({
    _id, ...(failure ? { $expr: failureSnapshot(failure) } : {}),
  }, failureRead);
  if (!row || row.setStockReserved !== true || row.paymentStatus === "paid" ||
      Object.hasOwn(row.setReservation ?? {}, "releaseKey")) return false;
  if (expected && (!row.setReservation?.cycleId?.equals(expected.setReservation?.cycleId) ||
      +row.setReservedUntil !== +expected.setReservedUntil)) return false;
  if (why === "Hold expired" && (!expected || !(row.setReservedUntil < new Date()))) return false;
  if ((failure && row.status !== "pending") ||
      (why === "Order cancelled" && !admin && row.status !== "cancelled")) return false;
  if (admin && (row.status !== admin.status || row.paymentStatus !== admin.paymentStatus ||
      +row.updatedAt !== +admin.updatedAt)) return false;
  requireReturn(canReturnHeld(row));
  try {
    checkFailureReceipts(row);
  } catch (error) {
    // A signed failure already owns this release. Leave the hold untouched.
    if (!admin && !failure && error.code === "STOCK_PAYMENT_BUSY") return false;
    throw error;
  }
  const changes = {};
  if (admin) changes.status = "cancelled";
  if (decision) changes.cancellation = decision;
  if (failure) changes.paymentStatus = "failed";
  const client = mongoose.connection.getClient(), db = mongoose.connection.db;
  const { reserveImport } = await import("./importGuard.js");
  const lease = await reserveImport("held-stock-return");
  const guard = async () => {
    requireReturn(localReturnScope() && mongoose.connection.getClient() === client &&
      mongoose.connection.db === db);
    await lease.guard();
  };
  try {
    const target = { ...row, ...changes, [releaseReason]: why };
    const { key } = await unusedPlan(target, true);
    await guard();
    const result = await Order.collection.updateOne({
      _id, ...(admin ? reviewGuard(decision) : {}), "setReservation.releaseKey": { $exists: false }, $expr: sweepSnapshot(row),
    }, {
      $set: { ...changes, "setReservation.releaseKey": key },
      $currentDate: { updatedAt: true },
    }, failureWrite);
    if (!result.acknowledged || result.modifiedCount !== 1) return false;
    const claimed = await Order.collection.findOne({ _id, "setReservation.releaseKey": key }, failureRead);
    requireReturn(claimed);
    return await finishHeldStock({ ...claimed, [releaseReason]: why }, guard);
  } finally {
    await lease.release();
  }
}

// Only the existing worker, under its importer lease, can take over.
// Reconstruct the reason from the key before authorizing any stock write.
async function resumeHeldStock(_id, key, guard) {
  requireReturn(localReturnScope() && typeof guard === "function" &&
    typeof key === "string" && /^[a-f0-9]{64}$/.test(key));
  const row = await Order.collection.findOne({ _id, "setReservation.releaseKey": key }, failureRead);
  if (!row) return "retry";
  if (row.status === "cancelled" && typeof row.paymentIssue === "string" &&
      row.paymentIssue.startsWith("Auto-cancelled: unpaid after ")) {
    await finishHeldStock(row, guard);
    return "done";
  }
  requireReturn(canReturnHeld(row));
  const hold = { ...row.setReservation };
  delete hold.releaseKey;
  checkFailureReceipts({ ...row, setReservation: hold });
  const choices = row.status === "cancelled" ? ["Order cancelled", "Hold expired", "Hold released"]
    : row.paymentStatus === "failed" ? ["Payment failed", "Hold expired", "Hold released"]
    : ["Hold expired", "Hold released"];
  for (const why of choices) {
    const candidate = { ...row, [releaseReason]: why };
    let plan;
    await guard();
    try {
      plan = await unusedPlan(candidate, false);
    } catch (e) {
      if (e.message === "FAILURE_RETURN_REVIEW") continue;
      throw e;
    }
    await finishHeldStock(candidate, guard, plan);
    return "done";
  }
  requireReturn(false);
}

// Verify the complete original ledger before each type of unpaid return.
async function unusedPlan(row, fresh, finishing = false) {
  const hold = row.setReservation;
  const items = row.items.filter(isSetLine);
  requireReturn(items.length && items.length <= 100 &&
    items.every(i => i.product instanceof mongoose.Types.ObjectId) &&
    Object.keys(hold).every(k => ["cycleId", "startedAt", "releaseKey"].includes(k)));
  const ids = items.map(i => failureMovementId(row, i));
  const all = await failureMovements(row.orderNumber);
  const moves = new Map(all.map(m => [String(m._id), m]));
  const keys = new Set(ids.map(String));
  const prior = all.filter(m => !keys.has(String(m._id)));
  const ordinary = Boolean(row[releaseReason]);
  requireReturn(keys.size === items.length && (ordinary || prior.length === items.length) &&
    prior.every(m => (m.type === "order_reserve" || (ordinary && m.type === "order_release")) &&
      m.actor === "system" && m.product instanceof mongoose.Types.ObjectId &&
      m._id instanceof mongoose.Types.ObjectId));
  const proof = inspectOrderStock(row, prior);
  requireReturn(!proof.needsReview && proof.lines.every(l =>
    l.state === (isSetLine(row.items[l.index]) ? "held" : "no-hold")));
  const lastDebit = prior.reduce((d, m) => m.createdAt > d ? m.createdAt : d, new Date(0));
  requireReturn(+lastDebit > 0 && +lastDebit <= Date.now());
  const known = await StockMovement.collection.countDocuments({ _id: { $in: ids } }, failureRead);
  requireReturn(known === all.length - prior.length && (!fresh || known === 0));
  const products = new Map(), versions = [];
  let open = false;
  for (const [n, item] of items.entries()) {
    const key = String(item.product), id = ids[n], m = moves.get(String(id));
    if (!products.has(key)) {
      const p = await failureProduct(item.product);
      requireReturn(p && (!Object.hasOwn(p, "stockVersion") ||
        (Number.isSafeInteger(p.stockVersion) && p.stockVersion > 0)));
      const r = p.stockReceipt;
      if (Object.hasOwn(p, "stockReceipt")) {
        requireReturn(!fresh && !finishing && hold.cycleId.equals(r?.recoveryId) &&
          r.version === p.stockVersion && r.type === "order_release" && r.unit === "sets" &&
          r.appliedAt instanceof Date && r.appliedAt > lastDebit &&
          Number.isSafeInteger(r.before) && r.before >= 0 &&
          items.some((i, j) => i.product.equals(p._id) && ids[j].equals(r.movementId)));
      }
      products.set(key, { p, applied: 0, lines: 0, extra: 0 });
    }
    const group = products.get(key), p = group.p;
    const r = id.equals(p.stockReceipt?.movementId) ? p.stockReceipt : undefined;
    if (m || r) {
      requireReturn(!open);
      group.applied++;
    }
    if (m) {
      checkFailureMove(m, row, item, id);
      requireReturn(m.createdAt > lastDebit);
      if (r) requireReturn(m.before === r.before && m.after === r.after && +m.createdAt === +r.appliedAt);
    }
    if (!m || r) {
      open = true;
      failureTarget(p, item, row, r);
      if (!r) group.extra += item.pieces;
    }
    versions.push(group.lines++);
  }
  const bases = [];
  for (const [key, group] of products) {
    const base = (group.p.stockVersion ?? 0) - group.applied;
    requireReturn(base >= 0 && Number.isSafeInteger(base + group.lines) &&
      Number.isSafeInteger(group.p.stock + group.extra));
    group.base = base;
    bases.push({ product: key, version: base });
  }
  if (finishing) {
    const proof = inspectOrderStock({ ...row, setStockReserved: false, setReservedUntil: undefined }, all);
    requireReturn(!open && !proof.needsReview && proof.lines.every(l =>
      l.state === (isSetLine(row.items[l.index]) ? "released" : "no-hold")));
  }
  const pinned = { ...row, setReservation: { cycleId: hold.cycleId, startedAt: hold.startedAt } };
  delete pinned.updatedAt;
  const hash = crypto.createHash("sha256").update("unused-hold-v1");
  if (ordinary) hash.update("held-release-v1/" + row[releaseReason] + "/");
  const add = doc => hash.update(mongoose.mongo.BSON.serialize(doc));
  add({ _id: row._id, state: sweepSnapshot(pinned), bases });
  for (const m of prior) add(m);
  const key = hash.digest("hex");
  if (!fresh) requireReturn(key === hold.releaseKey);
  return { key, items, lastDebit, versions: versions.map((offset, n) =>
    products.get(String(items[n].product)).base + offset) };
}

// Only in local tests. Preserve the hold and expiry until every credit is proven.
// The pending -> cancelled write also fences the controller's first session save.
async function returnUnusedHold(candidate, hours) {
  const c = mongoose.connection;
  const client = c.getClient(), db = c.db;
  const allowed = () => process.env.NODE_ENV === "test" &&
    process.env.STOCK_RECOVERY_TEST_ENABLED === "1" && c.readyState === 1 &&
    c.getClient() === client && c.db === db && c.host === "127.0.0.1" &&
    (c.name === "test" || /^sanwariyas_recovery_test_[a-f0-9]{24}$/.test(c.name)) &&
    client.options.hosts?.length && client.options.hosts.every(h => h.host === "127.0.0.1");
  if (!allowed()) return false;
  const { reserveImport } = await import("./importGuard.js");
  const lease = await reserveImport("unused-hold-return");
  const guard = async () => {
    requireReturn(allowed());
    await lease.guard();
  };
  try {
    const _id = candidate._id;
    const fresh = candidate.status === "pending";
    let row = candidate;
    if (fresh) {
      const status = "cancelled", paymentIssue = "Auto-cancelled: unpaid after " + hours + "h.";
      const { key } = await unusedPlan({ ...candidate, status, paymentIssue }, true);
      await guard();
      const claim = await Order.collection.updateOne(
        { _id, status: "pending", ...expiryGuard(candidate),
          "setReservation.releaseKey": { $exists: false }, $expr: sweepSnapshot(candidate) },
        { $set: { status, paymentIssue, "setReservation.releaseKey": key },
          $currentDate: { updatedAt: true } }, failureWrite);
      if (!claim.acknowledged || claim.modifiedCount !== 1) return false;
      row = await Order.collection.findOne({ _id, status, "setReservation.releaseKey": key }, failureRead);
      requireReturn(row);
    }
    return await finishHeldStock(row, guard);
  } finally {
    await lease.release();
  }
}

async function finishHeldStock(row, guard, prepared) {
    const { _id } = row;
    const { key, items, lastDebit, versions } = prepared ?? await unusedPlan(row, false);
    const owner = { _id, status: row.status, "setReservation.releaseKey": key,
      $expr: sweepSnapshot(row) };
    for (const [n, item] of items.entries())
      await applyFailureItem(row, owner, item, lastDebit, guard, versions[n]);
    await unusedPlan(row, false, true);
    await guard();
    try {
      const close = await Order.collection.updateOne(owner, {
        $set: { setStockReserved: false },
        $unset: { setReservedUntil: 1, "setReservation.releaseKey": 1 },
        $currentDate: { updatedAt: true },
      }, failureWrite);
      requireReturn(close.acknowledged && close.modifiedCount === 1);
    } catch (error) {
      // A lost acknowledgement is safe only for the same, now closed cycle.
      const closed = await Order.collection.findOne({
        _id, status: row.status, paymentStatus: row.paymentStatus, paymentIssue: row.paymentIssue ?? null,
        "setReservation.cycleId": row.setReservation.cycleId, setStockReserved: false,
        "setReservation.releaseKey": { $exists: false }, setReservedUntil: { $exists: false },
      }, { ...failureRead, projection: { _id: 1 } });
      if (!closed) throw error;
    }
    return true;
}

export const expireStaleUnpaidOrders = async (hours = 48) => {
  if (!Number.isFinite(hours) || hours <= 0) return 0;
  const { cancelled } = await runPaymentSweep(
    { ageMs: hours * 3_600_000, limit: 500, hours }, markOrderPaid, recordPaymentIssue,
    returnUnusedHold, async id => {
      const closed = await Order.findOne({ _id: id, status: "cancelled" });
      if (closed) await reviewNotice(closed, "expired", "The unpaid order expired. Contact support for help.");
    },
  );
  return cancelled;
};
// Revenue / counts only include orders that were really paid and not cancelled.
export const getOrderAnalytics = async () => {
  const realOrders = { paymentStatus: "paid", status: { $ne: "cancelled" } };

  const [totals] = await Order.aggregate([
    { $match: realOrders },
    {
      $group: {
        _id: null,
        totalOrders: { $sum: 1 },
        totalPieces: { $sum: "$totalPieces" },
        totalRevenue: { $sum: "$totalAmount" },
      },
    },
  ]);

  const byStatus = await Order.aggregate([
    { $match: { $or: [{ paymentStatus: "paid" }, { status: "cancelled" }] } },
    { $group: { _id: "$status", count: { $sum: 1 } } },
  ]);

  const [unpaid, refundsNeeded] = await Promise.all([
    Order.countDocuments({
      status: "pending",
      paymentStatus: { $in: ["pending", "failed"] },
    }),
    Order.countDocuments({ refundRequired: true }),
  ]);

  const topProducts = await Order.aggregate([
    { $match: realOrders },
    { $unwind: "$items" },
    {
      $group: {
        _id: "$items.product",
        name: { $first: "$items.name" },
        piecesSold: { $sum: "$items.pieces" },
      },
    },
    { $sort: { piecesSold: -1 } },
    { $limit: 5 },
  ]);

  return {
    totalOrders: totals?.totalOrders || 0,
    totalPieces: totals?.totalPieces || 0,
    totalRevenue: totals?.totalRevenue || 0,
    unpaidPendingOrders: unpaid,
    refundsNeeded,
    byStatus: byStatus.reduce((acc, s) => ({ ...acc, [s._id]: s.count }), {}),
    topProducts,
  };
};
