import { isOrderNumber } from "../utils/validators.js";
// server/services/paidStockReturn.js
// Paid cancellation with unjournaled holds, including a verified piece sale.
import { createHash } from "node:crypto";
import mongoose from "mongoose";
import StockMovement from "../models/StockMovement.js";
import { inspectOrderStock } from "./orderStockEvidence.js";
import { failureMovements } from "./paymentFailureReplay.js";
import { checkFailureReceipts, heldSaleSkips } from "./stockRecoveryPayment.js";
import StockRecovery from "../models/StockRecovery.js";
import { sweepSnapshot } from "./paymentReconciliation.js";

const oid = x => x instanceof mongoose.Types.ObjectId;
const count = n => Number.isSafeInteger(n) && n >= 0;
const date = d => d instanceof Date && Number.isFinite(+d);
const digestId = parts => new mongoose.Types.ObjectId(createHash("sha256")
  .update(JSON.stringify(parts)).digest().subarray(0, 12));

function check(ok) {
  if (!ok) throw Object.assign(new Error("Paid cancellation needs stock review."), {
    code: "PAID_RETURN_REVIEW", statusCode: 503,
  });
}

function lineFor(row, item, cycle, setTarget) {
  const set = Boolean(item.setId);
  const unit = set ? "sets" : "pieces";
  const quantity = set ? item.sets : item.pieces;
  const id = digestId([cycle, item.product, item.setId || "", item.colour || ""]);
  const note = "Order " + row.orderNumber + " cancelled";
  const spec = { id, cycle, unit, quantity, type: "order_cancel" };
  spec.verify = m => {
    check(id.equals(m?._id) && item.product.equals(m.product) &&
      m.type === spec.type && m.actor === "admin" && m.unit === unit && m.note === note &&
      m.colour === (item.colour || "") && m.setId === (item.setId || "") &&
      count(m.before) && count(m.after) && m.change === quantity &&
      m.after - m.before === quantity && date(m.createdAt));
  };
  spec.build = (p, i, o, receipt) => {
    let plan;
    if (set) {
      plan = setTarget(p, i, o, receipt);
    } else {
      check((!Object.hasOwn(p, "setConfigs") ||
        (Array.isArray(p.setConfigs) && !p.setConfigs.length)) && count(p.stock));
      const before = receipt ? receipt.before : p.stock, after = before + quantity;
      check(count(before) && count(after) && (!receipt || p.stock === after));
      plan = {
        move: { _id: id, product: p._id, sku: p.sku || "", productName: p.name || "",
          unit, setId: "", colour: "", before, after, change: quantity },
        fields: { stock: after, stockVersion: (p.stockVersion ?? 0) + 1 },
        filter: { _id: p._id, stock: p.stock, stockReceipt: { $exists: false },
          setConfigs: p.setConfigs ?? { $exists: false },
          stockVersion: p.stockVersion ?? { $exists: false } },
      };
    }
    Object.assign(plan.move, { _id: id, type: spec.type, actor: "admin", note });
    if (spec.before !== undefined)
      check(plan.move.before === spec.before && p.stock === spec.stock + (receipt ? i.pieces : 0));
    return plan;
  };
  return spec;
}

// Recover the original versions and balances by subtracting only a verified
// prefix of this cancellation. A missing movement cannot authorize a repeat.
export async function planPaidReturn(row, fresh, closing, readProduct, setTarget) {
  check(oid(row?._id) && oid(row.userId) && isOrderNumber(row.orderNumber) &&
    row.status === "cancelled" && row.paymentStatus === "paid" && date(row.paidAt) &&
    row.stockDeducted === true && row.stockRestored === false && row.refundRequired === true &&
    Array.isArray(row.items) &&
    row.items.length > 0 && row.items.length <= 100 && row.items.every(i => oid(i?.product)) &&
    (fresh ? !Object.hasOwn(row, "paidReturnKey") :
      typeof row.paidReturnKey === "string" && /^[a-f0-9]{64}$/.test(row.paidReturnKey)));
  checkFailureReceipts(row);
  const all = await failureMovements(row.orderNumber);
  const prior = all.filter(m => m.type !== "order_cancel");
  let skipped = new Set();
  if (Object.hasOwn(row, "stockRecoveryId")) {
    skipped = await heldSaleSkips(row, prior);
  } else {
    check(!await StockRecovery.collection.findOne({ orderId: row._id, type: "order_sale" },
      { readPreference: "primary", readConcern: { level: "majority" } }));
  }
  const items = row.items.filter(i => i.setId || !skipped.has(String(i.product)));
  const proof = inspectOrderStock({ ...row, items }, prior);
  check(!proof.needsReview && proof.lines.every(l => ["held", "sold", "short"].includes(l.state)) &&
    prior.every(m => m.actor === "system" && oid(m._id) && oid(m.product) && date(m.createdAt)));
  const last = prior.reduce((d, m) => m.createdAt > d ? m.createdAt : d, new Date(0));
  check(+last <= Date.now());
  const cycle = digestId(["paid-return-v1", row._id, row.orderNumber]);
  const lines = proof.lines.filter(l => l.state !== "short").map(l => {
    const item = items[l.index];
    return { item, spec: lineFor(row, item, cycle, setTarget) };
  });
  const ids = lines.map(l => l.spec.id);
  const credits = new Map(all.filter(m => m.type === "order_cancel").map(m => [String(m._id), m]));
  check(new Set(ids.map(String)).size === lines.length && (!fresh || !credits.size) &&
    (await StockMovement.collection.countDocuments({ _id: { $in: ids } },
      { readPreference: "primary", readConcern: { level: "majority" } })) === credits.size);

  const groups = new Map();
  let open = false;
  for (const line of lines) {
    const { spec, item } = line, key = String(item.product);
    if (!groups.has(key)) {
      const p = await readProduct(item.product);
      check(p && count(p.stock) && (!Object.hasOwn(p, "stockVersion") ||
        (count(p.stockVersion) && p.stockVersion > 0)));
      if (Object.hasOwn(p, "stockReceipt")) {
        const r = p.stockReceipt;
        check(!fresh && !closing && cycle.equals(r?.recoveryId) &&
          r.type === "order_cancel" && r.version === p.stockVersion && r.version > 0 &&
          date(r.appliedAt) && r.appliedAt > last && lines.some(l =>
            l.item.product.equals(p._id) && l.spec.id.equals(r.movementId)));
      }
      groups.set(key, { p, version: p.stockVersion ?? 0, stock: p.stock, entries: [] });
    }
    const g = groups.get(key), p = g.p;
    const m = credits.get(String(spec.id));
    const r = spec.id.equals(p.stockReceipt?.movementId) ? p.stockReceipt : undefined;
    if (m || r) {
      check(!open);
      g.version--;
      g.stock -= item.pieces;
    }
    if (m) {
      spec.verify(m);
      check(m.createdAt > last);
      credits.delete(String(spec.id));
    }
    if (r) check(r.unit === spec.unit && count(r.before) && count(r.after) &&
      r.after - r.before === spec.quantity && (!m ||
        (m.before === r.before && m.after === r.after && +m.createdAt === +r.appliedAt)));
    if (!m || r) open = true;
    spec.before = spec.build(p, item, row, r || m).move.before;
    g.entries.push(line);
  }
  check(!credits.size && (!closing || !open));
  const bases = [];
  for (const [product, g] of groups) {
    check(count(g.version) && count(g.stock));
    bases.push({ product, version: g.version, stock: g.stock });
    for (const line of g.entries) {
      line.version = g.version++;
      line.spec.stock = g.stock;
      g.stock += line.item.pieces;
    }
    check(count(g.stock) && count(g.version));
  }

  // Admin notes, duplicate-payment alerts and timestamps can change on retry.
  // Each write still compares the complete current payment snapshot.
  const pin = { ...row };
  delete pin.updatedAt;
  delete pin.duplicatePaymentIds;
  delete pin.paymentIssue;
  const hash = createHash("sha256").update("paid-cancel-v1");
  const add = doc => hash.update(mongoose.mongo.BSON.serialize(doc));
  add({ _id: row._id, order: sweepSnapshot(pin), bases, before: lines.map(l => l.spec.before) });
  for (const m of prior) add(m);
  const key = hash.digest("hex");
  if (!fresh) check(key === row.paidReturnKey);
  return { lines, last, key };
}
