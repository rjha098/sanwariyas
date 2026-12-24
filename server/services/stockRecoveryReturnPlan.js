import { isOrderNumber } from "../utils/validators.js";
// server/services/stockRecoveryReturnPlan.js
import { isDeepStrictEqual } from "node:util";
import mongoose from "mongoose";
import { createHash } from "node:crypto";
import { inspectOrderStock, orderStockNotes } from "./orderStockEvidence.js";
import { colourKey, normaliseSetId } from "../utils/setRules.js";

const read = { readPreference: "primary", readConcern: { level: "majority" } };
const oid = (v) => v instanceof mongoose.Types.ObjectId;
const date = (v) => v instanceof Date && Number.isFinite(+v);
const positive = (v) => Number.isSafeInteger(v) && v > 0;

function check(ok, code = "STOCK_RETURN_UNSAFE") {
  if (!ok) throw Object.assign(new Error(code), { code });
}

function key(row) {
  check(oid(row?.product));
  const { setId = "", colour = "" } = row;
  check(typeof setId === "string" && typeof colour === "string");
  const set = normaliseSetId(setId);
  const shade = colourKey(colour);
  check(!!set === !!shade && !!set === !!setId && !!shade === !!colour);
  return JSON.stringify([String(row.product), set, shade]);
}

const fields = [
  "orderNumber",
  "stockRecoveryId",
  "items",
  "stockShortLines",
  "status",
  "stockRestored",
  "stockDeducted",
  "setStockReserved",
  "setReservedUntil",
  "paymentStatus",
  "paidAt",
  "paymentAttempt",
  "cfOrderId",
  "updatedAt",
];

// Bind the original debit, payment and quantities across the pointer change.
// Exclude mutable retry notes, timestamps and the new journal's generated IDs.
export const paidJournalFields = Object.freeze([
  "userId", "totalAmount", "cfPaymentId", "paymentSessionId", "cfPaymentCurrency",
  "cfPaymentAmount", "cfInternational", "setReservation", "paymentFailureReceipts",
  "refundRequired", "paidReturnKey",
]);

function journalKey(row, j) {
  const keys = [...fields, ...paidJournalFields].filter(k =>
    !["stockRecoveryId", "updatedAt", "paidReturnKey"].includes(k));
  const state = keys.map(k => Object.hasOwn(row, k) ? [k, row[k]] : [k]);
  const lines = j.lines.map(l => [l.product, l.sourceMovementId, l.unit,
    l.quantity, l.setId ?? "", l.colour ?? "", l.piecesPerSet ?? null]);
  return createHash("sha256").update("paid-journal-return-v1")
    .update(mongoose.mongo.BSON.serialize({
      orderId: j.orderId, number: j.orderNumber, debit: j.previousId,
      cycle: j.cycleId, type: j.type, actor: j.actor, note: j.note, state, lines,
    })).digest("hex");
}

export function checkPaidJournalIntent(row, j) {
  check(j?.type === "order_cancel" && j.actor === "admin" && oid(j.orderId) &&
    j.orderId.equals(row._id) && j.orderNumber === row.orderNumber &&
    oid(j.previousId) && oid(row.stockRecoveryId) &&
    (row.stockRecoveryId.equals(j.previousId) || row.stockRecoveryId.equals(j._id)) &&
    row.status === "cancelled" && row.paymentStatus === "paid" &&
    row.stockDeducted === true && row.stockRestored === false &&
    row.refundRequired === true && Array.isArray(j.lines) && j.lines.length &&
    row.paidReturnKey === journalKey(row, j));
}

// Read only. A fresh checkout cannot call beginReturn until its cancellation
// and refund flag have been committed together.
export async function preparePaidJournal(snapshot, R, readProduct, validateSet) {
  check(oid(snapshot?.userId) && isOrderNumber(snapshot.orderNumber) &&
    ["pending", "confirmed", "processing"].includes(snapshot.status) &&
    snapshot.paymentStatus === "paid" && Array.isArray(snapshot.stockShortLines) &&
    !Object.hasOwn(snapshot, "paidReturnKey") &&
    !await R.collection.findOne({ orderId: snapshot._id,
      $or: [{ completedAt: null }, { type: "order_cancel" }] }, read));
  const plan = await buildPlan(snapshot, "Order cancelled", R, { readProduct, validateSet });
  if (!plan) return { key: null };
  const row = { ...snapshot, status: "cancelled", refundRequired: true };
  return { key: journalKey(row, plan) };
}

// The live set debit must be the one named by this completed reservation.
// A matching quantity from a previous hold is not enough.
export function verifyReservationDebit(row, job, history) {
  const cycle = row.setReservation?.cycleId;
  check(oid(cycle) && oid(job?._id) && oid(job.orderId) && job.orderId.equals(row._id) &&
    job.orderNumber === row.orderNumber && job.type === "order_reserve" &&
    job.actor === "system" && job.note === "Held for " + row.orderNumber &&
    job.status === "done" && date(job.completedAt) && job.leaseToken == null &&
    oid(job.cycleId) && cycle.equals(job.cycleId) && date(job.expectedExpiry) && date(row.setReservedUntil) &&
    +job.expectedExpiry === +row.setReservedUntil && Array.isArray(row.items) &&
    Array.isArray(job.lines) && job.lines.length > 0 && job.lines.length <= 100);
  const sets = row.items.filter(i => i?.setId);
  const targets = new Map(sets.map(i => [key(i), i]));
  check(targets.size === sets.length && targets.size === job.lines.length);
  const last = new Map();
  for (const m of history) {
    if (m.type !== "order_reserve" && m.type !== "order_release") continue;
    const k = key(m), prev = last.get(k);
    check(date(m.createdAt) && (!prev || +m.createdAt !== +prev.createdAt));
    if (!prev || m.createdAt > prev.createdAt) last.set(k, m);
  }
  const versions = new Map(), seen = new Set();
  for (const l of job.lines) {
    const k = key(l), i = targets.get(k), m = last.get(k);
    check(i && oid(l.movementId) && oid(m?._id) && l.movementId.equals(m._id) &&
      l.phase === "done" && l.sourceMovementId === undefined && l.skipReason === undefined &&
      l.unit === "sets" && l.setId === i.setId && l.colour === i.colour &&
      positive(l.quantity) && l.quantity === i.sets && positive(l.piecesPerSet) &&
      l.piecesPerSet === i.piecesPerSet && i.pieces === l.quantity * l.piecesPerSet &&
      positive(l.appliedVersion) && m.type === job.type && m.actor === job.actor &&
      m.note === job.note && m.unit === "sets" && m.setId === l.setId && m.colour === l.colour &&
      positive(m.before) && Number.isSafeInteger(m.after) && m.after >= 0 &&
      m.before - m.after === l.quantity && m.change === -l.quantity);
    targets.delete(k);
    const product = String(l.product), applied = product + "/" + l.appliedVersion;
    check(!seen.has(applied));
    seen.add(applied);
    versions.set(product, Math.max(versions.get(product) ?? 0, l.appliedVersion));
  }
  return versions;
}

// Validate a completed hold and its matching release before buying the stock
// again. Only the pre-sale history belongs in the payment identity.
export async function releasedSaleProof(row, prior, R) {
  const hold = row.setReservation, cycleId = hold?.cycleId;
  check(row.setStockReserved === false && row.setReservedUntil == null &&
    oid(cycleId) && date(hold.startedAt) &&
    Object.keys(hold).every(k => ["cycleId", "startedAt"].includes(k)) &&
    Array.isArray(row.items) && row.items.length > 0 && row.items.length <= 100 &&
    prior.every(m => oid(m._id) && oid(m.product) && m.actor === "system" &&
      m.unit === "sets" && ["order_reserve", "order_release"].includes(m.type)));
  const jobs = await R.collection.find({
    orderId: row._id, cycleId, type: { $in: ["order_reserve", "order_release"] },
  }, read).limit(3).toArray();
  const reserve = jobs.find(j => j.type === "order_reserve");
  const release = jobs.find(j => j.type === "order_release");
  check(jobs.length === 2 && oid(reserve?._id) && oid(release?._id) &&
    oid(release.orderId) && release.orderId.equals(row._id) &&
    oid(release.cycleId) && release.cycleId.equals(cycleId) &&
    oid(release.previousId) && release.previousId.equals(reserve._id) &&
    release.orderNumber === row.orderNumber && release.actor === "system" &&
    ["Hold expired", "Hold released", "Payment failed"].some(reason =>
      release.note === reason + " (" + row.orderNumber + ")") &&
    release.status === "done" && release.leaseToken == null && date(release.completedAt) &&
    date(reserve.completedAt) && release.completedAt >= reserve.completedAt &&
    date(release.expectedExpiry) && release.expectedExpiry > hold.startedAt &&
    Array.isArray(release.lines) && Array.isArray(reserve.lines) &&
    release.lines.length === reserve.lines.length && release.lines.length <= 100);
  // Inspect the order immediately before payment, without rewriting its state.
  const proof = inspectOrderStock({ ...row, status: "pending", paymentStatus: "pending",
    paidAt: null, stockDeducted: false, stockRestored: false, stockShortLines: [] }, prior);
  check(!proof.needsReview && proof.lines.every(l =>
    l.state === (row.items[l.index].setId ? "released" : "no-hold")));
  const credits = new Set(release.lines.map(l => String(l?.movementId)));
  const debits = prior.filter(m => !credits.has(String(m._id)));
  const floors = verifyReservationDebit({ ...row, setReservedUntil: release.expectedExpiry }, reserve, debits);
  const originals = new Map(reserve.lines.map(l => [key(l), l]));
  const latest = new Map();
  for (const m of prior) {
    const k = key(m);
    if (!latest.has(k) || latest.get(k).createdAt < m.createdAt) latest.set(k, m);
  }
  const versions = new Map(), seen = new Set();
  for (const line of release.lines) {
    const k = key(line), from = originals.get(k), m = latest.get(k);
    const product = String(line.product), version = line.appliedVersion;
    const tag = product + "/" + version;
    check(from && oid(line.sourceMovementId) && line.sourceMovementId.equals(from.movementId) &&
      line.unit === "sets" && line.phase === "done" && line.skipReason === undefined &&
      line.quantity === from.quantity && line.piecesPerSet === from.piecesPerSet &&
      line.setId === from.setId && line.colour === from.colour && oid(line.movementId) &&
      m?.type === "order_release" && m.note === release.note && line.movementId.equals(m._id) &&
      line.setId === m.setId && line.colour === m.colour && m.change === line.quantity &&
      positive(version) && version > floors.get(product) && !seen.has(tag));
    seen.add(tag);
    originals.delete(k);
    versions.set(product, Math.max(version, versions.get(product) ?? 0));
  }
  check(!originals.size);
  const hash = createHash("sha256").update("paid-after-release-v1");
  const add = doc => hash.update(mongoose.mongo.BSON.serialize(doc));
  const { _id, userId, orderNumber, totalAmount, items, paidAt, paymentAttempt,
    paymentSessionId, paymentFailureReceipts } = row;
  add({ _id, userId, orderNumber, totalAmount, items, paidAt, paymentAttempt,
    paymentSessionId, paymentFailureReceipts, hold,
    cfOrderId: String(row.cfOrderId ?? ""), cfPaymentId: String(row.cfPaymentId ?? "") });
  add(reserve);
  add(release);
  for (const m of [...prior].sort((a, b) => Buffer.compare(a._id.id, b._id.id))) add(m);
  const pin = new mongoose.Types.ObjectId(hash.digest().subarray(0, 12));
  return { pin, release, versions };
}

export async function planStockReturn(snapshot, reason, R = mongoose.model("StockRecovery")) {
  const plan = await buildPlan(snapshot, reason, R);
  if (Object.hasOwn(snapshot, "paidReturnKey")) checkPaidJournalIntent(snapshot, plan);
  return plan;
}

async function buildPlan(snapshot, reason, R, preview) {
  const strict = preview || Object.hasOwn(snapshot, "paidReturnKey");
  const compare = strict ? [...fields, ...paidJournalFields] : [...fields, "paidReturnKey"];
  const projection = Object.fromEntries(compare.map(k => [k, 1]));
  check(oid(snapshot?._id) && oid(snapshot.stockRecoveryId));

  const orders = R.db.model("Order").collection;
  const filter = {
    _id: snapshot._id,
    stockRecoveryId: snapshot.stockRecoveryId,
  };

  async function readOrder(expected) {
    const row = await orders.findOne(filter, { ...read, projection });

    check(row && compare.every((k) => isDeepStrictEqual(row[k], expected[k])),
      "STOCK_ORDER_CHANGED",
    );

    return row;
  }

  const o = await readOrder(snapshot);

  check(
    typeof o.orderNumber === "string" &&
      o.orderNumber.trim() &&
      Array.isArray(o.items) &&
      o.items.length,
  );

  check(o.stockRestored === false && typeof o.setStockReserved === "boolean");

  const paid = o.paymentStatus === "paid";
  const held = o.setStockReserved;
  const cancelled = o.status === "cancelled";

  if (paid) {
    check((preview || cancelled) && reason === "Order cancelled" && date(o.paidAt) &&
        o.stockDeducted === true,
    );
  } else {
    check(
      held &&
        date(o.setReservedUntil) &&
        o.stockDeducted === false &&
        ["pending", "failed"].includes(o.paymentStatus) &&
        o.paidAt == null &&
        (cancelled || o.status === "pending"),
    );

    check(
      reason === "Hold expired" ||
        reason === "Hold released" ||
        (reason === "Payment failed" && o.paymentStatus === "failed") ||
        (cancelled &&
          ["Order cancelled", "Order auto-cancelled"].includes(reason)),
    );
  }

  const targets = new Map(o.items.map((i) => [key(i), i]));

  check(targets.size === o.items.length);

  const sets = o.items.filter((i) => i.setId);

  check(!held || sets.length > 0);

  const short = o.stockShortLines ?? [];

  check(Array.isArray(short));

  const shortages = new Set(short);

  check(shortages.size === short.length);

  async function debit(id, type) {
    check(oid(id));

    const j = await R.collection.findOne(
      {
        _id: id,
        orderId: o._id,
        orderNumber: o.orderNumber,
        type,
        status: "done",
      },
      read,
    );

    check(
      j &&
        j.type === type &&
        j.status === "done" &&
        j.orderNumber === o.orderNumber &&
        oid(j.orderId) &&
        j.orderId.equals(o._id) &&
        date(j.completedAt) &&
        j.leaseToken == null &&
        oid(j.cycleId) &&
        typeof j.note === "string" &&
        j.note &&
        typeof j.actor === "string" &&
        j.actor &&
        Array.isArray(j.lines) &&
        j.lines.length &&
        j.lines.length <= 100,
    );

    return j;
  }

  // A mixed paid order can have a sale for pieces and a prior hold for sets.
  const sale =
    paid && (!held || sets.length < o.items.length)
      ? await debit(o.stockRecoveryId, "order_sale")
      : null;

  const hold = held
    ? await debit(sale ? sale.previousId : o.stockRecoveryId, "order_reserve")
    : null;

  const latest = sale ?? hold;
  const jobs = [sale, hold].filter(Boolean);

  const ids = jobs.flatMap((j) => j.lines.map((l) => l?.movementId));

  check(ids.every(oid) && new Set(ids.map(String)).size === ids.length);

  const movements = await R.db
    .model("StockMovement")
    .collection.find({ _id: { $in: ids } }, read)
    .toArray();

  const history = new Map(movements.map((m) => [String(m._id), m]));
  const lines = [];
  const products = new Map();

  for (const j of jobs) {
    for (const l of j.lines) {
      const k = key(l);
      const item = targets.get(k);

      check(
        item &&
          positive(l.quantity) &&
          positive(item.pieces) &&
          l.sourceMovementId === undefined,
      );

      targets.delete(k);

      const set = !!item.setId;

      check(j === (set && held ? hold : sale));

      if (set) {
        check(
          l.unit === "sets" &&
            l.quantity === item.sets &&
            positive(l.piecesPerSet) &&
            l.piecesPerSet === item.piecesPerSet &&
            l.quantity * l.piecesPerSet === item.pieces,
        );

        const tag = `${item.product}|${item.setId}|${item.colour.toLowerCase()}`;

        check(shortages.delete(tag) === (l.phase === "skipped"));
      } else {
        check(
          l.unit === "pieces" &&
            l.quantity === item.pieces &&
            l.piecesPerSet === undefined,
        );
      }

      const m = history.get(String(l.movementId));

      if (l.phase === "skipped") {
        check(
          j === sale &&
            !m &&
            l.appliedVersion === undefined &&
            (["missing", "short"].includes(l.skipReason) ||
              (!set && l.skipReason === "untracked")),
        );

        continue;
      }

      check(
        l.phase === "done" &&
          positive(l.appliedVersion) &&
          l.skipReason === undefined,
      );

      check(
        m &&
          m.type === j.type &&
          m.unit === l.unit &&
          key(m) === k &&
          m.note === j.note &&
          m.actor === j.actor &&
          positive(m.before) &&
          Number.isSafeInteger(m.after) &&
          m.after >= 0 &&
          m.before - m.after === l.quantity &&
          m.change === -l.quantity,
        "STOCK_DEBIT_MISMATCH",
      );

      if (strict) {
        check(date(m.createdAt) && m.actor === "system" &&
          m.note === (j === sale ? "Order " : "Held for ") + o.orderNumber &&
          m.setId === (item.setId ?? "") && m.colour === (item.colour ?? "") &&
          l.setId === m.setId && l.colour === m.colour);
      }
      if (preview) {
        const id = String(item.product);
        if (!products.has(id)) {
          const p = await preview.readProduct(item.product);
          check(p && !Object.hasOwn(p, "stockReceipt") &&
            positive(p.stockVersion) && Number.isSafeInteger(p.stock) && p.stock >= 0);
          products.set(id, { p, version: p.stockVersion, total: p.stock });
        }
        const group = products.get(id);
        group.version++;
        group.total += item.pieces;
        check(group.p.stockVersion >= l.appliedVersion && positive(group.version) && positive(group.total));
        if (set) preview.validateSet(group.p, item);
        else check(!Object.hasOwn(group.p, "setConfigs") ||
          (Array.isArray(group.p.setConfigs) && !group.p.setConfigs.length));
      }
      lines.push({
        product: l.product, sourceMovementId: l.movementId,
        unit: l.unit,
        quantity: l.quantity,
        ...(set
          ? {
              setId: l.setId,
              colour: l.colour,
              piecesPerSet: l.piecesPerSet,
            }
          : {}),
      });
    }
  }

  check(
    lines.length <= 100 &&
      !shortages.size &&
      [...targets.values()].every((i) => !paid && !i.setId),
  );

  // Check the snapshot again after reading the evidence. Use database time.
  if (reason === "Hold expired")
    filter.$expr = { $lt: ["$setReservedUntil", "$$NOW"] };

  if (strict) {
    const outstanding = new Map(), last = new Map();
    const history = await R.db.model("StockMovement").collection.find(
      { note: { $in: orderStockNotes(o.orderNumber) } }, read
    ).sort({ createdAt: 1 }).toArray();
    if (paid && hold) verifyReservationDebit(o, hold, history);
    if (sale && !held && (sale.previousId != null || sale.cycleId.equals(o.setReservation?.cycleId))) {
      const prior = history.filter(m => m.type !== "order_sale");
      const proof = await releasedSaleProof(o, prior, R);
      check(sale._id.equals(proof.pin) && proof.release._id.equals(sale.previousId) &&
        proof.release.cycleId.equals(sale.cycleId));
      for (const l of sale.lines) if (l.unit === "sets" && l.phase === "done")
        check(l.appliedVersion > proof.versions.get(String(l.product)));
    }
    for (const m of history) {
      const k = key(m), prior = outstanding.get(k);
      check(date(m.createdAt) && +m.createdAt > (last.get(k) ?? -Infinity) &&
        m.actor === "system" && Number.isSafeInteger(m.before) && m.before >= 0 &&
        Number.isSafeInteger(m.after) && m.after >= 0 && m.after - m.before === m.change);
      last.set(k, +m.createdAt);
      if (m.type === "order_release") {
        check(prior?.type === "order_reserve" && m.change === -prior.change &&
          m.unit === "sets" && prior.unit === "sets" &&
          m.note.endsWith("(" + o.orderNumber + ")"));
        outstanding.delete(k);
      } else {
        check(!prior && m.change < 0 && ((m.type === "order_reserve" &&
          m.note === "Held for " + o.orderNumber) || (m.type === "order_sale" &&
          m.note === "Order " + o.orderNumber)));
        outstanding.set(k, m);
      }
    }
    check(outstanding.size === lines.length &&
      lines.every(l => l.sourceMovementId.equals(outstanding.get(key(l))?._id)));
  }
  await readOrder(o);

  if (!lines.length) return null;

  return {
    orderId: o._id,
    orderNumber: o.orderNumber,
    previousId: latest._id,
    cycleId: latest.cycleId,
    type: paid ? "order_cancel" : "order_release",
    actor: paid ? "admin" : "system",
    note: paid
      ? `Order ${o.orderNumber} cancelled`
      : `${reason} (${o.orderNumber})`,
    ...(!paid ? { expectedExpiry: o.setReservedUntil } : {}),
    lines,
  };
}
