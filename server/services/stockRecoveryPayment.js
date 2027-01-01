import { isOrderNumber } from "../utils/validators.js";
// server/services/stockRecoveryPayment.js
import { stockPlan } from "./orderStockWork.js";
import mongoose from "mongoose";
import { createHash } from "node:crypto";
import { openStockJournal } from "./stockRecoveryJournal.js";
import { verifyReservationDebit, releasedSaleProof } from "./stockRecoveryReturnPlan.js";
import { applyStockLine, preflightReleasedSale } from "./stockRecoveryApply.js";
import { inspectOrderStock, orderStockNotes } from "./orderStockEvidence.js";
import { isDeepStrictEqual } from "node:util";
import StockRecovery from "../models/StockRecovery.js";
import { PAYMENT_FAILURE_RECEIPT_LIMIT } from "../models/Order.js";

const { ObjectId } = mongoose.Types;

const read = {
  readPreference: "primary",
  readConcern: { level: "majority" },
};

const date = (d) => d instanceof Date && Number.isFinite(+d);

function stop(code, statusCode = 503) {
  throw Object.assign(new Error(code), { code, statusCode });
}

// A linked return owns the order until both its lines
// and its journal settle.
// An expired worker lease never releases this protection.

async function checkRecovery(o, R) {
  if (!Object.hasOwn(o, "stockRecoveryId")) return;

  const ref = o.stockRecoveryId;

  if (!(ref instanceof ObjectId)) {
    stop("STOCK_PAYMENT_REVIEW");
  }

  const j = await R.collection.findOne(
    { _id: ref },
    {
      ...read,

      projection: {
        orderId: 1,
        orderNumber: 1,
        status: 1,
        type: 1,
        completedAt: 1,
        leaseToken: 1,
        "lines.phase": 1,
        "lines.appliedVersion": 1,
      },
    },
  );

  if (
    !(j?.orderId instanceof ObjectId) ||
    !j.orderId.equals(o._id) ||
    !o.orderNumber ||
    j.orderNumber !== o.orderNumber
  ) {
    stop("STOCK_PAYMENT_REVIEW");
  }

  if (j.status === "pending") {
    stop("STOCK_PAYMENT_BUSY");
  }

  if (
    j.status !== "done" ||
    !date(j.completedAt) ||
    j.leaseToken != null ||
    !Array.isArray(j.lines) ||
    !j.lines.length ||
    j.lines.length > 100 ||
    !j.lines.every(
      (l) =>
        l?.phase === "done" &&
        Number.isSafeInteger(l.appliedVersion) &&
        l.appliedVersion > 0,
    )
  ) {
    stop("STOCK_PAYMENT_REVIEW");
  }

  const held =
    j.type === "order_reserve" &&
    o.setStockReserved === true &&
    date(o.setReservedUntil);

  const released =
    j.type === "order_release" &&
    o.setStockReserved === false &&
    o.setReservedUntil == null;

  if (
    (!held && !released) ||
    !["pending", "failed"].includes(o.paymentStatus) ||
    !["pending", "cancelled"].includes(o.status) ||
    o.stockDeducted !== false ||
    o.stockRestored !== false ||
    o.paidAt != null
  ) {
    stop("STOCK_PAYMENT_REVIEW");
  }
}
// Read the stored evidence without applying Order defaults. A verified
// success may be retried while a failure owns this hold. Never clear it here.
export function checkFailureReceipts(o) {
  const review = () => stop("STOCK_PAYMENT_REVIEW");
  if (Object.hasOwn(o, "paidReturnKey") &&
      (o.paymentStatus !== "paid" || o.status !== "cancelled" ||
        o.stockDeducted !== true || o.stockRestored !== false ||
        typeof o.paidReturnKey !== "string" || !/^[a-f0-9]{64}$/.test(o.paidReturnKey))) review();
  const hold = o.setReservation;
  if (
    Object.hasOwn(o, "setReservation") &&
    (!(hold?.cycleId instanceof ObjectId) || !date(hold.startedAt))) review();
  if (hold && Object.hasOwn(hold, "releaseKey")) {
    if (typeof hold.releaseKey !== "string" || !/^[0-9a-f]{64}$/.test(hold.releaseKey) ||
        !["pending", "cancelled"].includes(o.status) || o.setStockReserved !== true ||
        !["pending", "failed"].includes(o.paymentStatus) || o.paidAt != null) review();
    stop("STOCK_PAYMENT_BUSY");
  }

  if (!Object.hasOwn(o, "paymentFailureReceipts")) return;
  const rows = o.paymentFailureReceipts;
  if (!Array.isArray(rows) || rows.length > PAYMENT_FAILURE_RECEIPT_LIMIT)
    review();

  const hash = (v) => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
  const bodies = new Set(),
    attempts = new Set(),
    cycles = new Set();
  let busy = false;
  for (const r of rows) {
    if (
      !(r?.cycleId instanceof ObjectId) ||
      cycles.has(String(r.cycleId)) ||
      !hash(r.bodyKey) ||
      bodies.has(r.bodyKey)
    )
      review();
    cycles.add(String(r.cycleId));
    bodies.add(r.bodyKey);
    if (r.attemptKey !== null) {
      if (!hash(r.attemptKey) || attempts.has(r.attemptKey)) review();
      attempts.add(r.attemptKey);
    }

    const current = r.cycleId.equals(hold?.cycleId);
    if (r.state === "pending") {
      if (busy || !current || o.paymentStatus === "paid" || o.paidAt != null)
        review();
      busy = true;
    } else if (
      r.state !== "done" ||
      (o.setStockReserved === true && (!hold || current))
    ) {
      review();
    }
  }
  if (busy) stop("STOCK_PAYMENT_BUSY");
}

// Only call after payment verification. A null result means already paid.
//
// This function never initiates a charge, changes stock
// or acknowledges a webhook.

export async function claimVerifiedPayment(
  orderId, { cfPaymentId, cfOrderId, reconciliation,
    currencyDetails, extraIds = [], notices = [] } = {}, R = StockRecovery,
) {
  if (typeof orderId === "string" && /^[a-f\d]{24}$/i.test(orderId)) {
    orderId = new ObjectId(orderId);
  }

  if (!(orderId instanceof ObjectId)) {
    stop("ORDER_NOT_FOUND", 404);
  }

  const O = R.db.model("Order");

  const projection = {
    restoreJob: 1,
    userId: 1,
    paymentSessionId: 1,
    setReservation: 1,
    paymentFailureReceipts: 1,
    orderNumber: 1,
    paymentStatus: 1,
    paidAt: 1,
    status: 1,
    stockRecoveryId: 1,
    stockDeducted: 1,
    stockRestored: 1,
    setStockReserved: 1,
    setReservedUntil: 1,
    cfOrderId: 1,
    cfPaymentId: 1,
    paymentAttempt: 1,
    totalAmount: 1,
    items: 1, stockShortLines: 1, paidReturnKey: 1, updatedAt: 1,
    refundRequired: 1, paymentIssue: 1, duplicatePaymentIds: 1,
    cfPaymentAmount: 1, cfPaymentCurrency: 1, cfInternational: 1,
  };

  const o = await O.collection.findOne(
    { _id: orderId },
    { ...read, projection },
  );

  if (!o) stop("ORDER_NOT_FOUND", 404);
  if (o.restoreJob) stop("STOCK_PAYMENT_REVIEW", 503);
  // The scheduled provider read must still belong to this buyer and cart.
  // A verified earlier attempt can still pay the same unchanged order.
  if (reconciliation && (
    !o._id.equals(reconciliation._id) || reconciliation.cfOrderId !== cfOrderId ||
    o.orderNumber !== reconciliation.orderNumber ||
    !(o.userId instanceof ObjectId) || !o.userId.equals(reconciliation.userId) ||
    o.totalAmount !== reconciliation.totalAmount ||
    !isDeepStrictEqual(o.items, reconciliation.items)
  )) stop("STOCK_PAYMENT_CHANGED");
  checkFailureReceipts(o);
  if (o.paymentStatus === "paid") return null;

  await checkRecovery(o, R);

  // Bind the payment write to the exact state we checked,
  // including a missing link on legacy orders.
  // The linker also compares the payment state.
  //
  // Put the literal first so Mongoose won't cast old
  // items and add defaults.

  const guards = Object.keys(projection).map((k) =>
    Object.hasOwn(o, k)
      ? {
          $eq: [{ $literal: o[k] }, "$" + k],
        }
      : {
          $eq: [{ $type: "$" + k }, "missing"],
        },
  );

  const paid = { paymentStatus: "paid", paidAt: new Date() };
  // A crash after the paid write must never hide a refund obligation.
  if (o.status === "cancelled") {
    paid.refundRequired = true;
    paid.paymentIssue =
      "Payment received AFTER the order was cancelled. Refund required in Cashfree dashboard.";
  }

  if (cfPaymentId) paid.cfPaymentId = cfPaymentId;

  if (cfOrderId && (!reconciliation || !o.cfOrderId)) paid.cfOrderId = cfOrderId;
  if (reconciliation && (o.cfPaymentId || o.cfPaymentCurrency ||
      o.cfPaymentAmount != null || o.refundRequired || o.duplicatePaymentIds?.length))
    stop("STOCK_PAYMENT_CHANGED");
  if (currencyDetails) {
    paid.cfPaymentCurrency = currencyDetails.cfPaymentCurrency;
    paid.cfPaymentAmount = currencyDetails.cfPaymentAmount;
    paid.cfInternational = currencyDetails.cfInternational;
  }
  if (extraIds.length) {
    paid.refundRequired = true;
    paid.paymentIssue = ((paid.paymentIssue || o.paymentIssue || "") +
      " DUPLICATE PAYMENT received. Review the extra payments for refund.").trim();
  }
  if (localReturnScope() && o.status === "pending" && o.stockDeducted === false &&
      o.stockRestored === false && !Object.hasOwn(o, "stockRecoveryId")) {
    const row = { ...o, ...paid };
    if (setsOnly(row)) {
      const client = R.db.getClient();
      const history = await heldHistory(row);
      requireSale(localReturnScope() && R.db === StockRecovery.db && R.db.getClient() === client);
      paid.stockRecoveryId = heldOnlyId(row, history);
    } else if (o.setStockReserved === false || (o.setStockReserved === true &&
        Array.isArray(o.items) && o.items.some(i => !i.setId))) {
      paid.stockRecoveryId = saleId(row);
    }
  }

  if (localReturnScope() && o.status === "pending" && o.setStockReserved === true &&
      o.stockRecoveryId instanceof ObjectId) {
    const client = R.db.getClient();
    const source = await reservationSource(o);
    if (source && o.stockRecoveryId.equals(source._id)) {
      const history = await heldHistory(o);
      try {
        verifyReservationDebit(o, source, history);
        paid.stockRecoveryId = linkedSaleId({ ...o, ...paid }, source, history);
      } catch (error) {
        // Keep a verified payment and the old link for review on bad evidence.
        if (error.code !== "STOCK_RETURN_UNSAFE") throw error;
      }
    }
    requireSale(localReturnScope() && R.db === StockRecovery.db && R.db.getClient() === client);
  }

  if (localReturnScope() && o.status === "pending" && o.setStockReserved === false &&
      o.stockRecoveryId instanceof ObjectId) {
    const client = R.db.getClient();
    try {
      const proof = await releasedSaleProof({ ...o, ...paid }, await heldHistory(o), R);
      if (proof.release._id.equals(o.stockRecoveryId)) paid.stockRecoveryId = proof.pin;
    } catch (error) {
      // Preserve the verified success with the original link for manual review.
      if (error.code !== "STOCK_RETURN_UNSAFE") throw error;
    }
    requireSale(localReturnScope() && R.db === StockRecovery.db && R.db.getClient() === client);
  }

  // A worker can resume even if the response to this payment write is lost.
  if (!localReturnScope() && !o.stockDeducted && !o.stockRestored &&
      o.status !== "cancelled" && !Object.hasOwn(o,"stockRecoveryId"))
    paid.stockWork=stockPlan(o,"sale");
  const queue = localReturnScope()
    ? [...(o.status === "cancelled" ? ["refund"] : []), ...notices] : [];
  const claimed = await O.findOneAndUpdate(
    {
      _id: orderId,

      paymentStatus: {
        $ne: "paid",
      },

      $expr: {
        $and: guards,
      },
    },
    // A worker can exit after provider acceptance, before its finally block.
    // Retire only the handoff fields in the same verified paid transition.
    { $set: paid, $unset: { "review.sessionKey": 1, "review.sessionUntil": 1 },
      ...(queue.length || extraIds.length ? { $addToSet: {
      ...(queue.length ? { pendingAdminNotices: { $each: queue } } : {}),
      ...(extraIds.length ? { duplicatePaymentIds: { $each: extraIds } } : {}),
    } } : {}) },
    {
      new: true,

      writeConcern: {
        w: "majority",
        j: true,
      },
    },
  );

  if (claimed) return claimed;

  const latest = await O.collection.findOne(
    { _id: orderId },
    {
      ...read,

      projection,
    },
  );

  if (!latest) stop("ORDER_NOT_FOUND", 404);

  checkFailureReceipts(latest);
  if (latest.paymentStatus === "paid") return null;

  stop("STOCK_PAYMENT_CHANGED");
}

export function localReturnScope() {
  const c = mongoose.connection;
  if (process.env.NODE_ENV !== "test" || process.env.STOCK_RECOVERY_TEST_ENABLED !== "1" ||
      c.readyState !== 1 || c.host !== "127.0.0.1" ||
      !(c.name === "test" || /^sanwariyas_recovery_test_[a-f0-9]{24}$/.test(c.name))) return false;
  const hosts = c.getClient().options.hosts;
  return Boolean(hosts?.length && hosts.every(h => h.host === "127.0.0.1"));
}

// Pin the payment and raw cart in the same order write as the verified success.
// Reconstruct a missing initial journal only for this exact reserved ID.
function saleId(row) {
  const { _id, userId, orderNumber, totalAmount, items, paidAt,
    cfOrderId, cfPaymentId, paymentAttempt } = row;
  const bytes = mongoose.mongo.BSON.serialize({
    _id, userId, orderNumber, totalAmount, items, paidAt,
    cfOrderId: String(cfOrderId ?? ""), cfPaymentId: String(cfPaymentId ?? ""), paymentAttempt,
    ...(row.setStockReserved === true ? { hold: row.setReservation, expiry: row.setReservedUntil,
      held: true } : {}),
  });
  return new ObjectId(createHash("sha256").update("paid-sale-v1").update(bytes).digest().subarray(0, 12));
}

function requireSale(ok) {
  if (!ok) stop("STOCK_SALE_REVIEW");
}

// A held set is already deducted. Pin the actual reserve and release history
// with the payment, without fabricating a sale movement or a reservation job.
function setsOnly(row) {
  return row.setStockReserved === true && Array.isArray(row.items) &&
    row.items.length > 0 && row.items.every(i => i?.setId && i.colour);
}

function heldHistory(row) {
  return StockRecovery.db.model("StockMovement").collection.find({
    note: { $in: orderStockNotes(row.orderNumber) },
  }, read).sort({ _id: 1 }).toArray();
}

function heldOnlyId(row, history) {
  const hash = createHash("sha256").update("paid-held-sets-v1");
  const add = doc => hash.update(mongoose.mongo.BSON.serialize(doc));
  add({ sale: saleId(row), session: row.paymentSessionId, receipts: row.paymentFailureReceipts });
  for (const movement of history) add(movement);
  return new ObjectId(hash.digest().subarray(0, 12));
}

export async function hasHeldSale(row, prior) {
  if (row.setStockReserved !== true || !(row.stockRecoveryId instanceof ObjectId)) return false;
  if (!setsOnly(row)) return row.stockRecoveryId.equals(saleId(row));
  // A cancellation can add its own verified credits after the original sale.
  const history = prior ?? (await heldHistory(row)).filter(m => m.type !== "order_cancel");
  return row.stockRecoveryId.equals(heldOnlyId(row, history));
}

// A payment can interrupt the handoff from an existing reserve journal.
// Bind the completed job and the actual debits to the verified cart.
function linkedSaleId(row, source, prior) {
  const hash = createHash("sha256").update("paid-linked-reservation-v1");
  hash.update(mongoose.mongo.BSON.serialize({ sale: heldOnlyId(row, prior), source }));
  return new ObjectId(hash.digest().subarray(0, 12));
}

async function reservationSource(row) {
  const cycleId = row.setReservation?.cycleId;
  if (!row.setStockReserved || !(cycleId instanceof ObjectId)) return null;
  const found = await StockRecovery.collection.find({
    orderId: row._id, type: "order_reserve", cycleId,
  }, read).limit(2).toArray();
  requireSale(found.length <= 1);
  return found[0] ?? null;
}

async function checkLinkedSale(row, source, prior) {
  requireSale(row.stockRecoveryId instanceof ObjectId &&
    row.stockRecoveryId.equals(linkedSaleId(row, source, prior)));
  const versions = verifyReservationDebit(row, source, prior);
  const expectedSale = setsOnly(row) ? [] : [row.stockRecoveryId];
  requireSale(!await StockRecovery.collection.findOne({
    orderId: row._id, _id: { $nin: expectedSale }, $or: [
      { completedAt: null }, { type: { $in: ["order_sale", "order_cancel"] } },
      { type: "order_release", cycleId: source.cycleId },
    ],
  }, { ...read, projection: { _id: 1 } }));
  return versions;
}

async function heldEvidence(row, checkProducts, cancelling = false, source = null) {
  const hold = row.setReservation;
  requireSale(row.setStockReserved === true && hold?.cycleId instanceof ObjectId &&
    date(hold.startedAt) && date(row.setReservedUntil) &&
    Object.keys(hold).every(k => ["cycleId", "startedAt"].includes(k)) &&
    row.setReservedUntil > hold.startedAt && row.paymentStatus === "paid" && date(row.paidAt) &&
    row.stockRestored === false && Array.isArray(row.stockShortLines) && !row.stockShortLines.length &&
    Array.isArray(row.items) && row.items.length && row.items.length <= 100);
  const sets = row.items.filter(i => i.setId);
  const pieces = new Set(row.items.filter(i => !i.setId).map(i => String(i.product)));
  requireSale(sets.length && pieces.size + sets.length === row.items.length &&
    row.items.every(i => i.product instanceof ObjectId &&
    Boolean(i.colour) === Boolean(i.setId)) && sets.every(i => !pieces.has(String(i.product))));
  const history = await heldHistory(row);
  const prior = [];
  for (const m of history) {
    if (m.type === "order_cancel" && cancelling) continue;
    if (m.type === "order_sale" && pieces.has(String(m.product)) &&
        m.note === "Order " + row.orderNumber && m.unit === "pieces") continue;
    requireSale(m._id instanceof ObjectId && m.product instanceof ObjectId &&
      m.actor === "system" && m.unit === "sets" && date(m.createdAt) &&
      ["order_reserve", "order_release"].includes(m.type));
    prior.push(m);
  }
  // Validate just the reserved targets against the intended final paid state.
  // The actual stockDeducted flag stays false until the conditional close.
  const proof = inspectOrderStock({ ...row, items: sets, stockDeducted: true }, prior);
  requireSale(!proof.needsReview && proof.lines.length === sets.length &&
    proof.lines.every(l => l.state === "held"));
  if (source) {
    const versions = await checkLinkedSale(row, source, prior);
    await checkProducts(sets, versions);
    return row.stockRecoveryId;
  }
  if (!cancelling) await checkProducts(sets);
  if (!pieces.size) return heldOnlyId(row, prior);
  const hash = createHash("sha256").update("held-evidence-v1");
  hash.update(mongoose.mongo.BSON.serialize({ hold, expiry: row.setReservedUntil }));
  for (const m of prior) hash.update(mongoose.mongo.BSON.serialize(m));
  return new ObjectId(hash.digest().subarray(0, 12));
}

// Run under the same importer lease as piece sales. The worker requires
// a matching pin even if the order changed since it selected this page.
async function confirmHeldOnly(row, checkProducts, guard, snapshot, automatic) {
  const orderId = row._id;
  const orders = StockRecovery.db.model("Order").collection;
  const pinned = Object.hasOwn(row, "stockRecoveryId");
  requireSale(row.status === "pending" && row.stockDeducted === false &&
    row.userId instanceof ObjectId && (!automatic || pinned));
  checkFailureReceipts(row);
  const source = pinned ? await reservationSource(row) : null;
  const expected = await heldEvidence(row, checkProducts, false, source);
  requireSale(!pinned || (row.stockRecoveryId instanceof ObjectId &&
    expected.equals(row.stockRecoveryId)));
  if (!source) await checkUnlinkedHold(row);
  const until = await guard();
  requireSale(date(until));
  const result = await orders.updateOne({
    _id: orderId, paidReturnKey: { $exists: false },
    $expr: { $and: [snapshot(row), { $lt: ["$$NOW", { $literal: until }] }] },
  }, { $addToSet: { pendingAdminNotices: "paid" },
    $set: { stockDeducted: true,
      ...(source ? { stockRecoveryId: source._id } : {}) },
    $currentDate: { updatedAt: true } }, saleWrite);
  if (result.modifiedCount === 1) return [];
  if (await orders.findOne({ _id: orderId, paymentStatus: "paid", stockDeducted: true }, read))
    return null;
  stop("STOCK_SALE_BUSY");
}

// An older or conflicting journal needs its own reconciliation path.
async function checkUnlinkedHold(row) {
  const refs = [{ orderId: row._id }];
  if (row.stockRecoveryId instanceof ObjectId) refs.push({ _id: row.stockRecoveryId });
  requireSale(!await StockRecovery.collection.findOne({ $or: refs }, { ...read, projection: { _id: 1 } }));
}

// A held sale has no synthetic set lines. Only its completed piece decisions
// can exempt a piece from a later cancellation credit.
export async function heldSaleSkips(row, prior) {
  requireSale(localReturnScope() && row.stockDeducted === true &&
    row.status === "cancelled" && row.paymentStatus === "paid" && await hasHeldSale(row, prior));
  if (setsOnly(row)) {
    await checkUnlinkedHold(row);
    return new Set();
  }
  const plan = salePlan(row, true);
  plan.cycleId = await heldEvidence(row, null, true);
  const job = await StockRecovery.collection.findOne({ _id: plan._id }, read);
  verifySale(job, plan);
  requireSale(job.status === "done" && date(job.completedAt) && job.leaseToken == null);
  await saleEvidence(job);
  return new Set(job.lines.filter(l => l.phase === "skipped").map(l => String(l.product)));
}

// The paid order must still identify this exact release. Only this sale's
// deterministic movements may be added between retries.
async function checkReleasedSale(row, plan) {
  const history = await heldHistory(row);
  const prior = history.filter(m => m.type !== "order_sale");
  const proof = await releasedSaleProof(row, prior, StockRecovery);
  requireSale(plan._id.equals(proof.pin) && plan.previousId.equals(proof.release._id) &&
    plan.cycleId.equals(proof.release.cycleId));
  const lines = new Map(plan.lines.map(l => [String(l.movementId), l]));
  for (const m of history) {
    if (m.type !== "order_sale") continue;
    const l = lines.get(String(m._id));
    requireSale(l && l.product.equals(m.product) && m.actor === plan.actor &&
      m.note === plan.note && m.unit === l.unit && m.setId === l.setId && m.colour === l.colour &&
      date(m.createdAt) && Number.isSafeInteger(m.before) && Number.isSafeInteger(m.after) &&
      m.after >= 0 && m.before - m.after === l.quantity && m.change === -l.quantity);
  }
  requireSale(!await StockRecovery.collection.findOne({
    orderId: row._id, _id: { $ne: plan._id }, $or: [
      { completedAt: null }, { type: { $in: ["order_sale", "order_cancel"] } },
    ],
  }, { ...read, projection: { _id: 1 } }));
  return proof.versions;
}

function salePlan(row, cancelling = false, source = null, released = null) {
  const ref = row.stockRecoveryId;
  const held = row.setStockReserved === true;
  requireSale(ref instanceof ObjectId && date(row.paidAt) && row.userId instanceof ObjectId &&
    row.status === (cancelling ? "cancelled" : "pending") && row.paymentStatus === "paid" &&
    isOrderNumber(row.orderNumber) && row.stockDeducted === cancelling &&
    row.stockRestored === false && (held || (row.setStockReserved === false && row.setReservedUntil == null)) &&
    Array.isArray(row.stockShortLines) && !row.stockShortLines.length &&
    Array.isArray(row.items) && row.items.length && row.items.length <= 100 &&
    (released ? !held && !cancelling && ref.equals(released.pin) :
      source ? held && !cancelling && source._id instanceof ObjectId : ref.equals(saleId(row))));
  checkFailureReceipts(row);
  const targets = held ? row.items.filter(i => !i.setId) : row.items;
  requireSale(targets.length > 0);
  const lines = targets.map((i, index) => {
    const set = Boolean(i.setId);
    requireSale(i.product instanceof ObjectId && Number.isSafeInteger(i.pieces) && i.pieces > 0 &&
      set === Boolean(i.colour) && (!set || (Number.isSafeInteger(i.sets) && i.sets > 0 &&
        Number.isSafeInteger(i.piecesPerSet) && i.piecesPerSet * i.sets === i.pieces)));
    const digest = createHash("sha256").update("paid-line-v1:" + ref + ":" + index).digest();
    return { product: i.product, movementId: new ObjectId(digest.subarray(0, 12)),
      unit: set ? "sets" : "pieces", setId: i.setId ?? "", colour: i.colour ?? "",
      quantity: set ? i.sets : i.pieces, ...(set ? { piecesPerSet: i.piecesPerSet } : {}) };
  });
  return { _id: ref, orderId: row._id, orderNumber: row.orderNumber, cycleId: ref,
    type: "order_sale", actor: "system", note: "Order " + row.orderNumber, lines };
}

function verifySale(job, plan) {
  requireSale(job && isDeepStrictEqual(job.previousId, plan.previousId ?? null) &&
    ["_id", "orderId", "orderNumber", "cycleId", "type", "actor", "note"].every(k =>
      isDeepStrictEqual(job[k], plan[k])) && Array.isArray(job.lines) &&
    job.lines.length === plan.lines.length && job.lines.every((line, i) =>
      line.sourceMovementId === undefined && line.piecesPerSet === plan.lines[i].piecesPerSet &&
      Object.entries(plan.lines[i]).every(([k, v]) => isDeepStrictEqual(line[k], v))));
}

const saleWrite = { writeConcern: { w: "majority", j: true } };
const saleOwner = j => ({
  _id: j._id, __v: j.__v, leaseToken: j.leaseToken, status: "pending",
  completedAt: null, lines: j.lines, $expr: { $gt: ["$nextAttemptAt", "$$NOW"] },
});

// Only a stock decision made before a write can skip a line. Unknown write
// outcomes retain the same receipt, movement ID and lease for retry.
async function skipSaleLine(j, index, code) {
  const reason = { STOCK_SHORT: "short", STOCK_UNTRACKED: "untracked",
    STOCK_PRODUCT_MISSING: "missing" }[code];
  const l = j.lines[index];
  requireSale(typeof reason === "string" && l.phase === "pending" &&
    !l.appliedVersion && !l.skipReason && (reason !== "untracked" || l.unit === "pieces"));
  const db = StockRecovery.db;
  const movement = await db.model("StockMovement").collection.findOne({
    $or: [{ _id: l.movementId }, { product: l.product, note: j.note,
      setId: l.setId, colour: l.colour }],
  }, read);
  requireSale(!movement);
  const path = "lines." + index;
  const result = await StockRecovery.collection.updateOne(saleOwner(j), {
    $set: { [path + ".phase"]: "skipped", [path + ".skipReason"]: reason },
    $inc: { __v: 1 }, $currentDate: { updatedAt: true },
  }, saleWrite);
  requireSale(result.modifiedCount === 1);
}

async function saleEvidence(job) {
  const db = StockRecovery.db;
  const ids = job.lines.map(l => l.movementId);
  const moves = await db.model("StockMovement").collection.find({
    $or: [{ _id: { $in: ids } }, { type: "order_sale", note: job.note }],
  }, read).toArray();
  const remaining = new Map(moves.map(m => [String(m._id), m]));
  const products = await db.model("Product").collection.find({
    _id: { $in: job.lines.map(l => l.product) },
  }, { ...read, projection: { stockVersion: 1, stockReceipt: 1 } }).toArray();
  const versions = new Map(products.map(p => [String(p._id), p.stockVersion]));
  requireSale(!products.some(p => job._id.equals(p.stockReceipt?.recoveryId)));
  for (const l of job.lines) {
    const m = remaining.get(String(l.movementId));
    if (l.phase === "skipped") {
      requireSale(!m && l.appliedVersion === undefined && (["short", "missing"].includes(l.skipReason) ||
        (l.unit === "pieces" && l.skipReason === "untracked")));
      continue;
    }
    const latest = versions.get(String(l.product));
    requireSale(l.phase === "done" && l.skipReason === undefined &&
      Number.isSafeInteger(latest) && latest >= l.appliedVersion &&
      Number.isSafeInteger(l.appliedVersion) && l.appliedVersion > 0 &&
      m && l.product.equals(m.product) && m.note === job.note && m.type === job.type &&
      m.actor === "system" && date(m.createdAt) && m.unit === l.unit &&
      m.setId === l.setId && m.colour === l.colour && m.change === -l.quantity &&
      Number.isSafeInteger(m.before) && Number.isSafeInteger(m.after) &&
      m.after >= 0 && m.before - m.after === l.quantity);
    remaining.delete(String(l.movementId));
  }
  requireSale(!remaining.size);
  return moves;
}

// Webhooks and verification requests can arrive together. Only the owner
// receives the movements. Waiters reread the paid order in markOrderPaid.
const activeSales = new WeakMap();
export async function settlePaidSale(orderId, checkProducts, currentPass) {
  if (!localReturnScope()) stop("STOCK_SALE_DISABLED");
  // A maintenance pass always keeps its own generation and lease checks.
  if (currentPass !== undefined) return runPaidSale(orderId, checkProducts, currentPass);
  const db = StockRecovery.db.db;
  if (!activeSales.has(db)) activeSales.set(db, new Map());
  const group = activeSales.get(db);
  const key = String(orderId);
  const pending = group.get(key);
  if (pending) {
    await pending;
    requireSale(localReturnScope() && StockRecovery.db.db === db);
    return null;
  }
  const task = runPaidSale(orderId, checkProducts);
  group.set(key, task);
  try { return await task; }
  finally { group.delete(key); }
}

async function runPaidSale(orderId, checkProducts, currentPass) {
  if (!localReturnScope()) stop("STOCK_SALE_DISABLED");
  const db = StockRecovery.db, client = db.getClient();
  const orders = db.model("Order").collection;
  const jobs = StockRecovery.collection;
  const { reservePaidSale } = await import("./importGuard.js");
  const { sweepSnapshot: snapshot } = await import("./paymentReconciliation.js");
  const current = () => localReturnScope() && db.getClient() === client;
  const lease = await reservePaidSale(currentPass === undefined ? current : undefined)
    .catch(() => stop("STOCK_SALE_BUSY"));
  async function guard() {
    currentPass?.();
    requireSale(localReturnScope() && db.getClient() === client);
    const until = await lease.guard();
    currentPass?.();
    return until;
  }
  try {
    await guard();
    const row = await orders.findOne({ _id: orderId }, read);
    if (row?.stockDeducted === true && row.paymentStatus === "paid") return null;
    requireSale(row);
    if (setsOnly(row))
      return await confirmHeldOnly(row, checkProducts, guard, snapshot, currentPass !== undefined);
    const held = row.setStockReserved === true;
    const source = held ? await reservationSource(row) : null;
    let released = null;
    if (!held && row.stockRecoveryId instanceof ObjectId && !row.stockRecoveryId.equals(saleId(row))) {
      const prior = (await heldHistory(row)).filter(m => m.type !== "order_sale");
      released = await releasedSaleProof(row, prior, StockRecovery);
    }
    const plan = salePlan(row, false, source, released);
    if (released) {
      plan.previousId = released.release._id;
      plan.cycleId = released.release.cycleId;
      try {
        await preflightReleasedSale(row, plan, released.versions, StockRecovery);
      } catch (error) {
        if (error.code === "STOCK_RECEIPT_BUSY") stop("STOCK_SALE_BUSY");
        if (error.code === "STOCK_EVIDENCE_MISMATCH") stop("STOCK_SALE_REVIEW");
        throw error;
      }
    }
    if (held) {
      const proof = await heldEvidence(row, checkProducts, false, source);
      plan.cycleId = source?.cycleId ?? proof;
      if (source) plan.previousId = source._id;
    }
    const _id = plan._id;
    const journal = await openStockJournal();
    const load = () => jobs.findOne({ _id }, read);
    let j = await load();
    if (!j) {
      requireSale(!await jobs.findOne({ orderId, $or: [{ completedAt: null }, { type: "order_sale" }] }, read));
      requireSale(!await db.model("StockMovement").collection.findOne({ note: plan.note }, read));
      requireSale(!await db.model("Product").collection.findOne({
        _id: { $in: plan.lines.map(l => l.product) }, "stockReceipt.recoveryId": _id,
      }, read));
      await guard();
      await new StockRecovery({ ...plan, nextAttemptAt: new Date(0) }).save(saleWrite);
      j = await load();
    }
    verifySale(j, plan);
    if (j.status === "pending") {
      await guard();
      j = await journal.claim(_id);
      if (!j) stop("STOCK_SALE_BUSY");
      const lineOwner = j.leaseToken;
      for (let n = 0; n < plan.lines.length; n++) {
        verifySale(j, plan);
        const line = j.lines[n];
        if (line.phase === "done" || line.phase === "skipped") continue;
        await guard();
        requireSale(await orders.findOne({ _id: orderId, $expr: snapshot(row) },
          { ...read, projection: { _id: 1 } }));
        j = await journal.renew(j);
        verifySale(j, plan);
        try {
          if (source) requireSale(isDeepStrictEqual(source, await reservationSource(row)));
          const floors = released ? await checkReleasedSale(row, plan) : null;
          await guard();
          j = await applyStockLine(j, line.movementId, StockRecovery, floors?.get(String(line.product)));
        } catch (error) {
          if (["STOCK_RECEIPT_BUSY", "STOCK_WRITE_CONFLICT"].includes(error.code)) {
            await journal.retry(j, error.code, 1000);
            stop("STOCK_SALE_BUSY");
          }
          if (!["STOCK_SHORT", "STOCK_UNTRACKED", "STOCK_PRODUCT_MISSING"].includes(error.code))
            throw error;
          await guard();
          await skipSaleLine(j, n, error.code);
          j = await load();
          requireSale(j?.leaseToken?.equals(lineOwner) && j.status === "pending");
        }
      }
      verifySale(j, plan);
      await saleEvidence(j);
      await guard();
      const closed = await jobs.updateOne(saleOwner(j), {
        $set: { status: "done" }, $inc: { __v: 1 }, $unset: { leaseToken: 1, lastError: 1 },
        $currentDate: { completedAt: true, updatedAt: true },
      }, saleWrite);
      requireSale(closed.modifiedCount === 1);
      j = await load();
    }
    verifySale(j, plan);
    requireSale(j.status === "done" && date(j.completedAt) && j.leaseToken == null);
    const moves = await saleEvidence(j);
    if (released) {
      const floors = await checkReleasedSale(row, plan);
      for (const l of j.lines) if (l.unit === "sets" && l.phase === "done")
        requireSale(l.appliedVersion > floors.get(String(l.product)));
    }
    if (source) {
      const fresh = await reservationSource(row);
      requireSale(fresh && source._id.equals(fresh._id));
      await heldEvidence(row, checkProducts, false, fresh);
    } else if (held) requireSale(plan.cycleId.equals(await heldEvidence(row, checkProducts)));
    const targets = held ? row.items.filter(i => !i.setId) : row.items;
    const alerts = [], stockShortLines = [];
    j.lines.forEach((l, n) => {
      if (l.phase !== "skipped" || l.skipReason === "untracked") return;
      const name = targets[n].name || String(l.product);
      const target = l.unit === "sets" ? " (" + l.colour + ", set " + l.setId + ")" : "";
      if (target) stockShortLines.push(l.product + "|" + l.setId + "|" + l.colour.toLowerCase());
      alerts.push(l.skipReason === "missing" ? 'product for "' + name + '" no longer exists' :
        'insufficient stock for "' + name + '"' + target + " at payment time");
    });
    const fields = { stockDeducted: true, stockShortLines };
    // Piece skips live in the journal, separate from set shortage IDs.
    // Keep the review hold even if someone edits the free-text admin notes.
    if (alerts.length > stockShortLines.length && !row.paymentIssue)
      fields.paymentIssue = "Stock review required for missing or short pieces.";
    if (alerts.length) fields.adminNotes = (row.adminNotes ? row.adminNotes + " | " : "") +
      "STOCK ALERT: " + alerts.join("; ") + " - please review.";
    const until = await guard();
    requireSale(date(until));
    const result = await orders.updateOne({
      _id: orderId, $expr: { $and: [snapshot(row), { $lt: ["$$NOW", { $literal: until }] },
        Object.hasOwn(row, "adminNotes") ? { $eq: ["$adminNotes", { $literal: row.adminNotes }] } :
          { $eq: [{ $type: "$adminNotes" }, "missing"] }] },
    }, { $set: fields, $addToSet: { pendingAdminNotices: "paid" },
      $currentDate: { updatedAt: true } }, saleWrite);
    requireSale(result.modifiedCount === 1);
    return moves;
  } catch (error) {
    if (error.code === "STOCK_RETURN_UNSAFE") stop("STOCK_SALE_REVIEW");
    if (error.statusCode === 503) throw error;
    stop("STOCK_SALE_PENDING");
  } finally { await lease.release(); }
}
