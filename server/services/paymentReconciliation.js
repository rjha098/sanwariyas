import { isOrderNumber } from "../utils/validators.js";
// server/services/paymentReconciliation.js
import mongoose from "mongoose";
import Order from "../models/Order.js";
import { checkFailureReceipts } from "./stockRecoveryPayment.js";
import { failureMovements } from "./paymentFailureReplay.js";
import { inspectOrderStock } from "./orderStockEvidence.js";
import { attemptNumber, issuedAttempt, matchesBuyer, matchesOrder,
  paymentEvidence, fetchCashfreeOrder } from "./paymentService.js";

const fields = [
  "orderNumber", "userId", "status", "paymentStatus", "createdAt", "updatedAt",
  "cfOrderId", "paymentAttempt", "paymentSessionId", "cfPaymentId", "paidAt",
  "totalAmount", "items", "paymentIssue", "refundRequired", "duplicatePaymentIds",
  "cfPaymentAmount", "cfPaymentCurrency", "cfInternational", "stockDeducted",
  "stockRestored", "stockShortLines", "setStockReserved", "setReservedUntil",
  "setReservation", "stockRecoveryId", "paymentFailureReceipts",
];
const projection = Object.fromEntries(fields.map(k => [k, 1]));
const primary = { readPreference: "primary", readConcern: { level: "majority" } };
const ObjectId = mongoose.Types.ObjectId;
const date = v => v instanceof Date && Number.isFinite(+v);
const empty = v => v == null || v === "";
const noEntries = v => v === undefined || (Array.isArray(v) && !v.length);

// Compare raw BSON including absent fields. Do not let defaults turn missing
// evidence into permission to cancel, or interpret stored values as expressions.
export function sweepSnapshot(row) {
  return { $and: fields.map(k => Object.hasOwn(row, k)
    ? { $eq: [{ $literal: row[k] }, "$" + k] }
    : { $eq: [{ $type: "$" + k }, "missing"] }) };
}

// The age limit applies only to legacy orders. Recheck review and handoff
// ownership in the write itself, including changes without an updatedAt bump.
// Keep these filters separate from the durable stock journal snapshot.
function availableForExpiry(now) {
  return {
    "cancellation.state": { $nin: ["requested", "approved"] },
    $or: [
      { "review.sessionKey": { $exists: false }, "review.sessionUntil": { $exists: false } },
      { "review.sessionUntil": { $lte: now } },
    ],
  };
}

export function expiryGuard(row) {
  return {
    ...availableForExpiry(new Date()),
    ...(row.review ? { "review.dueAt": row.review.dueAt } : { review: { $exists: false } }),
  };
}

// A process-local position is only a fairness hint. Decisions are never cached.
// A restart may repeat a page and every action still requires fresh evidence.
const positions = new WeakMap();
async function candidates(cutoff, limit, expiry) {
  const client = Order.db.getClient();
  if (!positions.has(client)) positions.set(client, {});
  const pages = positions.get(client);
  const name = expiry ? "expiry" : "poll";
  const base = {
    paymentStatus: { $in: ["pending", "failed"] },
    ...(expiry ? {
      $and: [
        { $or: [{ status:"pending" },{ status:"cancelled","setReservation.releaseKey":{$exists:true}}] },
        availableForExpiry(new Date()),
        { $or: [
          { review: { $exists: false }, createdAt: { $type: "date", $lt: cutoff } },
          { "review.dueAt": { $lte: new Date() } },
        ] },
      ],
    } : {status:"pending",createdAt: { $type: "date", $lt: cutoff }}),
    ...(expiry ? {} : { cfOrderId: { $type: "string", $ne: "" } }),
  };
  const page = after => Order.collection.find(after ? {
    ...base, $or: [
      { createdAt: { $gt: after.createdAt } },
      { createdAt: after.createdAt, _id: { $gt: after._id } },
    ],
  } : base, { ...primary, projection: {...projection,"review.dueAt":1} })
    .sort({ createdAt: 1, _id: 1 }).limit(limit).toArray();

  const after = pages[name];
  let list = await page(after);
  if (!list.length && after) list = await page();
  const last = list.at(-1);
  pages[name] = list.length === limit && date(last?.createdAt) && last._id instanceof ObjectId
    ? { createdAt: last.createdAt, _id: last._id } : undefined;
  return list;
}

function validOrder(row, cutoff, resume = false) {
  return row._id instanceof ObjectId && row.userId instanceof ObjectId &&
    typeof row.orderNumber === "string" && isOrderNumber(row.orderNumber) &&
    row.status === (resume ? "cancelled" : "pending") && ["pending", "failed"].includes(row.paymentStatus) &&
    date(row.createdAt) && (row.createdAt < cutoff || (date(row.review?.dueAt) && row.review.dueAt<=new Date())) && row.totalAmount >= 0.01 &&
    Number.isFinite(row.totalAmount) && Number.isSafeInteger(Math.round(row.totalAmount * 100)) &&
    Array.isArray(row.items) && row.items.length > 0;
}

function cleanUnpaid(row) {
  if (row.paidAt != null || !empty(row.cfPaymentId) || row.cfPaymentAmount != null ||
      !empty(row.cfPaymentCurrency) || (row.cfInternational !== undefined && row.cfInternational !== false) ||
      (row.refundRequired !== undefined && row.refundRequired !== false) ||
      !noEntries(row.duplicatePaymentIds) || row.stockDeducted !== false ||
      row.stockRestored !== false || !noEntries(row.stockShortLines) ||
      Object.hasOwn(row, "stockRecoveryId")) return false;
  return true;
}

async function canCancel(row) {
  if (!cleanUnpaid(row) || !empty(row.paymentIssue) ||
      row.setStockReserved !== false || row.setReservedUntil != null) return false;
  try {
    checkFailureReceipts(row);
  } catch (e) {
    if (["STOCK_PAYMENT_BUSY", "STOCK_PAYMENT_REVIEW"].includes(e.code)) return false;
    throw e;
  }
  // A crash can clear the legacy hold flag before the product is credited.
  // Never infer a completed return from that flag alone.
  const sets = row.items.some(i => i?.setId || i?.colour);
  if (!sets && (row.setReservation !== undefined || !noEntries(row.paymentFailureReceipts)))
    return false;
  const proof = inspectOrderStock(row, sets ? await failureMovements(row.orderNumber) : []);
  return !proof.needsReview && proof.lines.every(l =>
    l.state === (row.items[l.index].setId ? "released" : "no-hold"));
}

// The session controller and both scheduled jobs use the same attempt rules.

function unused(row) {
  return row.cfOrderId === "" && row.paymentAttempt === 0 && row.paymentSessionId === "" &&
    row.paymentStatus === "pending" && noEntries(row.paymentFailureReceipts);
}

async function verify(row, markPaid, report) {
  if (unused(row)) return "unused";
  const attempt = attemptNumber(row);
  if (!attempt || !issuedAttempt(row, row.cfOrderId)) return "unknown";
  const cf = await fetchCashfreeOrder(row.cfOrderId);
  if (cf?.order_id !== row.cfOrderId || !matchesBuyer(cf, row, true)) return "unknown";
  const paid = cf.order_status === "PAID";
  if (!matchesOrder(cf, row)) {
    if (paid && empty(row.paymentIssue)) {
      await report(row._id,
        "Paid amount/currency does not match the order (Cashfree order " + row.cfOrderId + ").",
        row);
    }
    return "unknown";
  }

  if (paid) {
    const evidence = await paymentEvidence(row, cf);
    if (!evidence) return "unknown";
    const result = await markPaid(row._id, { cfOrderId: row.cfOrderId, reconciliation: row, ...evidence });
    return result?.paymentStatus === "paid" ? "paid" : "unknown";
  }
  // A higher reserved counter may represent a create whose reply was lost.
  if (row.paymentAttempt !== attempt || typeof row.paymentSessionId !== "string" ||
      !row.paymentSessionId.trim()) return "unknown";
  if (!["EXPIRED", "TERMINATED"].includes(cf.order_status)) return "unknown";
  return (await paymentEvidence(row, cf))?.clear ? "terminal" : "unknown";
}

export async function runPaymentSweep({ ageMs, limit, hours }, markPaid, report, returnUnused, onExpired) {
  async function notifyExpiry(row) {
    if (!row.review || !onExpired) return;
    try { await onExpired(row._id); }
    catch { console.warn("[orders] expiry notice unavailable"); }
  }
  const expiry = hours !== undefined;
  const cutoff = new Date(Date.now() - ageMs);
  if (!Number.isFinite(ageMs) || ageMs < 0 || !date(cutoff) ||
      !Number.isSafeInteger(limit) || limit < 1)
    throw new RangeError("Invalid payment sweep bounds.");
  const list = await candidates(cutoff, Math.min(limit, 500), expiry);
  const result = { paid: 0, unverified: [], cancelled: 0 };
  let errors = 0;
  for (const row of list) {
    // Cancelled rows are only here to resume their original return.
    // Never poll a provider or start a second cancellation for those rows.
    const resume = row.status === "cancelled";
    if (resume || (expiry && row.setStockReserved === true && unused(row))) {
      const h = row.setReservation;
      const ready = expiry && returnUnused && unused(row) && cleanUnpaid(row) &&
        validOrder(row, cutoff, resume) &&
        row.setStockReserved === true && row.cfPaymentId === "" && row.paidAt === null &&
        h?.cycleId instanceof ObjectId && date(h.startedAt) && h.startedAt <= new Date() &&
        date(row.setReservedUntil) && row.setReservedUntil > h.startedAt &&
        (resume ? typeof h.releaseKey === "string" && /^[a-f0-9]{64}$/.test(h.releaseKey) &&
          typeof row.paymentIssue === "string" && row.paymentIssue.startsWith("Auto-cancelled: unpaid after ")
          : !Object.hasOwn(h, "releaseKey") && empty(row.paymentIssue));
      try {
        if (ready && await returnUnused(row, hours)) {
          if (!resume) { result.cancelled++; await notifyExpiry(row); }
        } else result.unverified.push(row._id);
      } catch {
        errors++;
        result.unverified.push(row._id);
      }
      continue;
    }
    let state = "unknown";
    if (validOrder(row, cutoff)) {
      try {
        state = await verify(row, markPaid, report);
      } catch {
        // A provider error, conflicting payment or uncertain write cannot
        // authorize cancellation. Never include SDK responses in scheduler logs.
        errors++;
        state = "unknown";
      }
    }
    if (state === "paid") result.paid++;
    else if (state === "unknown") result.unverified.push(row._id);
    else if (expiry && (state === "terminal" || state === "unused") && await canCancel(row)) {
      const saved = await Order.collection.updateOne(
        { _id: row._id, status: "pending", ...expiryGuard(row),
          ...(!row.review ? { createdAt: { $lt: cutoff } } : {}),
          $expr: sweepSnapshot(row) },
        { $set: { status: "cancelled",
          paymentIssue: row.review ? "Auto-cancelled: review or payment deadline passed." : "Auto-cancelled: unpaid after " + hours + "h." },
          $currentDate: { updatedAt: true } },
        { writeConcern: { w: "majority", j: true } },
      );
      if (saved.modifiedCount === 1) { result.cancelled++; await notifyExpiry(row); }
      else result.unverified.push(row._id);
    }
  }
  if (errors) console.warn("[orders] payment checks deferred:", errors);
  return result;
}
