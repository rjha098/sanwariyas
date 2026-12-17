// server/services/paymentFailureReplay.js
import mongoose from "mongoose";
import Order, {
  PAYMENT_FAILURE_RECEIPT_LIMIT as limit,
} from "../models/Order.js";
import { amountsMatch, identifyCashfreeFailure } from "./paymentService.js";
import { createHash } from "node:crypto";
import StockMovement from "../models/StockMovement.js";
import { inspectOrderStock, orderStockNotes } from "./orderStockEvidence.js";

const oid = (value) => value instanceof mongoose.Types.ObjectId;
const date = (value) => value instanceof Date && Number.isFinite(+value);
const hash = (value) =>
  typeof value === "string" && /^[0-9a-f]{64}$/.test(value);

function stop(code = "FAILURE_REVIEW") {
  throw Object.assign(new Error(code), { code, statusCode: 503 });
}

// Read raw BSON. Defaults must not repair incomplete evidence.
function history(row, event) {
  const list = Object.hasOwn(row, "paymentFailureReceipts")
    ? row.paymentFailureReceipts
    : [];
  if (!Array.isArray(list) || list.length > limit) stop();
  const bodies = new Set(),
    attempts = new Set();
  let match, pending;
  for (const r of list) {
    if (
      !oid(r?.cycleId) ||
      !hash(r.bodyKey) ||
      bodies.has(r.bodyKey) ||
      !["pending", "done"].includes(r.state)
    )
      stop();
    bodies.add(r.bodyKey);
    if (r.attemptKey !== null) {
      if (!hash(r.attemptKey) || attempts.has(r.attemptKey)) stop();
      attempts.add(r.attemptKey);
    }
    if (r.state === "pending") {
      if (pending) stop();
      pending = r;
    }
    const body = r.bodyKey === event.bodyKey;
    if (body && r.attemptKey !== event.attemptKey) stop();
    if (body || (r.attemptKey !== null && r.attemptKey === event.attemptKey))
      match = r;
  }
  if (match?.state === "done") return "done";
  if (pending) {
    if (
      !oid(row.setReservation?.cycleId) ||
      !pending.cycleId.equals(row.setReservation.cycleId)
    )
      stop();
    if (pending !== match) stop("FAILURE_BUSY");
    return "pending";
  }
  return null;
}

// Time can veto a stale failure. It cannot prove authority to return stock.
function signedTime(value) {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)
  )
    stop();
  const t = Date.parse(value);
  if (
    Number(value.slice(11, 13)) > 23 ||
    !Number.isFinite(t) ||
    new Date(value.slice(0, 10)).toISOString().slice(0, 10) !==
      value.slice(0, 10)
  )
    stop();
  return t;
}

function checkOrder(row, seen, event, payload) {
  if (!row) stop("FAILURE_CHANGED");
  if (row.paymentStatus === "paid") return "paid";
  if (event.cfOrderId !== row.cfOrderId || event.cfOrderId !== seen.cfOrderId)
    return "stale";
  if (Object.hasOwn(row.setReservation ?? {}, "releaseKey")) stop("FAILURE_BUSY");

  const { order, payment, customer_details: customer } = payload.data;
  if (
    typeof row.orderNumber !== "string" ||
    !row.orderNumber ||
    !oid(row.userId) ||
    !row.userId.equals(seen.userId) ||
    row.orderNumber !== seen.orderNumber ||
    row.totalAmount !== seen.totalAmount ||
    !Number.isFinite(row.totalAmount) ||
    (customer?.customer_id != null &&
      customer.customer_id !== String(row.userId)) ||
    (order.order_amount !== undefined &&
      !amountsMatch(order.order_amount, row.totalAmount)) ||
    (order.order_currency !== undefined &&
      (typeof order.order_currency !== "string" ||
        order.order_currency.toUpperCase() !== "INR"))
  )
    stop();

  const prior = history(row, event);
  if (prior) return prior;
  if (
    Object.hasOwn(row, "stockRecoveryId") ||
    row.paidAt != null ||
    (row.cfPaymentId != null && row.cfPaymentId !== "") ||
    row.stockDeducted !== false ||
    row.stockRestored !== false ||
    !["pending", "failed"].includes(row.paymentStatus)
  )
    stop();
  if (row.status !== "pending" || row.setStockReserved === false)
    return "inactive";

  const hold = row.setReservation;
  if (
    row.setStockReserved !== true ||
    !oid(hold?.cycleId) ||
    !date(hold.startedAt) ||
    !date(row.setReservedUntil) ||
    row.setReservedUntil <= hold.startedAt ||
    !Array.isArray(row.items) ||
    !row.items.some((i) => i?.setId && i.colour)
  )
    stop();
  const suffix = row.cfOrderId.slice(row.orderNumber.length);
  const attempt = suffix === "" ? 1 : Number(suffix.slice(2));
  if (
    !row.cfOrderId.startsWith(row.orderNumber) ||
    (suffix && !/^-R[1-9]\d*$/.test(suffix)) ||
    !Number.isSafeInteger(attempt) ||
    !Number.isSafeInteger(row.paymentAttempt) ||
    row.paymentAttempt < 0
  )
    stop();

  if (
    row.paymentAttempt > attempt ||
    row.paymentAttempt !== seen.paymentAttempt ||
    (row.paymentSessionId ?? "") !== (seen.paymentSessionId ?? "") ||
    row.paymentStatus !== seen.paymentStatus ||
    seen.status !== row.status ||
    seen.setStockReserved !== true ||
    !hold.cycleId.equals(seen.setReservation?.cycleId) ||
    +hold.startedAt !== +seen.setReservation?.startedAt ||
    +row.setReservedUntil !== +seen.setReservedUntil
  )
    return "stale";

  const times = [payload.event_time, payment?.payment_time].filter(
    (t) => t != null,
  );
  if (!times.length) stop();
  if (times.map(signedTime).some((t) => t < +hold.startedAt)) return "stale";
  if (row.paymentFailureReceipts?.some((r) => r.cycleId.equals(hold.cycleId)))
    stop();
  if (row.paymentFailureReceipts?.length === limit) stop("FAILURE_LIMIT");
  return null;
}

// Compare the complete checked history, including absence, in the same write
// as the append. A concurrent edit cannot add a second owner or bypass the cap.
const guarded = [
  "orderNumber",
  "userId",
  "totalAmount",
  "status",
  "paymentStatus",
  "paidAt",
  "cfOrderId",
  "cfPaymentId",
  "paymentAttempt",
  "paymentSessionId",
  "setReservation",
  "setStockReserved",
  "setReservedUntil",
  "items",
  "stockRecoveryId",
  "stockDeducted",
  "stockRestored",
  "stockShortLines",
  "paymentFailureReceipts",
];

// Only the signed order-service path requests a resumable receipt.
// Hash raw stock/payment inputs and the complete pre-return movement history.
// A legacy pending receipt cannot acquire a key after an ambiguous write.
export function failureRecoveryKey(row, receipt, previous, prior) {
  // Check both new claims and old keyed receipts resumed by the worker.
  // Keep the existing signed-return-v1 digest unchanged for eligible work.
  if (receipt.attemptKey === null) requireFirstHold(row, previous, prior);
  const fields = {};
  for (const k of guarded)
    if (k !== "paymentFailureReceipts" && Object.hasOwn(row, k))
      fields[k] = row[k];
  const { cycleId, bodyKey, attemptKey } = receipt;
  const hash = createHash("sha256").update("signed-return-v1");
  const add = (doc) => hash.update(mongoose.mongo.BSON.serialize(doc));
  add({ _id: row._id, fields, cycleId, bodyKey, attemptKey, previous });
  for (const m of prior) add(m);
  return hash.digest("hex");
}

// A new body hash or later timestamp cannot identify a replacement hold.
function requireFirstHold(row, previous, prior) {
  if (previous.length || !prior.length || prior.some(m => m.type !== "order_reserve"))
    stop("FAILURE_RETURN_REVIEW");
  const proof = inspectOrderStock(row, prior);
  if (proof.needsReview || !proof.lines.some(l => l.state === "held") ||
      proof.lines.some(l => l.state !== "held" && l.state !== "no-hold"))
    stop("FAILURE_RETURN_REVIEW");
}

export function failureMovements(number) {
  return StockMovement.collection
    .find(
      { note: { $in: orderStockNotes(number) } },
      { readPreference: "primary", readConcern: { level: "majority" } },
    )
    .sort({ _id: 1 })
    .toArray();
}

// Only "claimed" means this call inserted a receipt. No result authorises// a credit, clears a hold, marks payment failed or completes a receipt.

export async function claimPaymentFailure(
  snapshot,
  { signature, rawBody, timestamp },
  recoverable = false,
) {
  const event = identifyCashfreeFailure(signature, rawBody, timestamp);
  if (!event) return "invalid";
  const payload = JSON.parse(rawBody.toString());
  if (!oid(snapshot?._id)) stop();
  const _id = snapshot._id;
  const read = () =>
    Order.collection.findOne(
      { _id },
      {
        readPreference: "primary",
        readConcern: { level: "majority" },
      },
    );
  const row = await read();
  const result = checkOrder(row, snapshot, event, payload);
  if (result) return result;

  const { bodyKey, attemptKey } = event;

  const receipt = {
    cycleId: row.setReservation.cycleId,
    bodyKey,
    attemptKey,
    state: "pending",
  };
  if (recoverable === true) {
    receipt.recoveryKey = failureRecoveryKey(row, receipt,
      row.paymentFailureReceipts ?? [], await failureMovements(row.orderNumber));
  } else if (attemptKey === null) {
    requireFirstHold(row, row.paymentFailureReceipts ?? [],
      await failureMovements(row.orderNumber));
  }

  const saved = await Order.collection.updateOne(
    {
      _id,
      $expr: {
        $and: guarded.map((k) =>
          Object.hasOwn(row, k)
            ? { $eq: ["$" + k, { $literal: row[k] }] }
            : { $eq: [{ $type: "$" + k }, "missing"] },
        ),
      },
    },
    {
      $push: { paymentFailureReceipts: receipt },
      $currentDate: { updatedAt: true },
    },
    { writeConcern: { w: "majority", j: true } },
  );
  if (saved.acknowledged && saved.modifiedCount === 1) return "claimed";

  // Reclassify a racing delivery once. Never retarget the write to a new hold.
  return (
    checkOrder(await read(), snapshot, event, payload) ??
    stop("FAILURE_CHANGED")
  );
}
