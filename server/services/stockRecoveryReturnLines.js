// server/services/stockRecoveryReturnLines.js
import mongoose from "mongoose";
import StockRecovery from "../models/StockRecovery.js";
import { orderStockNotes } from "./orderStockEvidence.js";
import { openStockJournal } from "./stockRecoveryJournal.js";
import { linkStockRecovery } from "./stockRecoveryLink.js";
import { applyStockLine } from "./stockRecoveryApply.js";
import { finishStockReceipt } from "./stockRecoveryReceipt.js";

const read = { readPreference: "primary", readConcern: { level: "majority" } };
const oid = (v) => v instanceof mongoose.Types.ObjectId;
const same = (a, b) => oid(a) && oid(b) && a.equals(b);
const positive = (v) => Number.isSafeInteger(v) && v > 0;

function check(ok, code = "STOCK_RETURN_UNSAFE") {
  if (!ok) throw Object.assign(new Error(code), { code });
}

// A replay must not treat a missing movement as permission to credit again.
async function verifyDone(job, R) {
  const done = job.lines.filter((l) => l.phase === "done");
  if (!done.length) return;

  const rows = await R.db
    .model("StockMovement")
    .collection.find({ _id: { $in: done.map((l) => l.movementId) } }, read)
    .toArray();

  const byId = new Map(rows.map((m) => [String(m._id), m]));

  for (const l of done) {
    const m = byId.get(String(l.movementId));

    check(
      m &&
        same(m.product, l.product) &&
        m.type === job.type &&
        m.note === job.note &&
        m.actor === job.actor &&
        m.unit === l.unit &&
        m.setId === l.setId &&
        m.colour === l.colour &&
        Number.isSafeInteger(m.before) &&
        m.before >= 0 &&
        positive(m.after) &&
        m.after - m.before === l.quantity &&
        m.change === l.quantity &&
        m.createdAt instanceof Date &&
        Number.isFinite(+m.createdAt),
      "STOCK_RETURN_MOVEMENT_MISMATCH",
    );
  }
}

// Process one claimed return. Leave order flags and journal closure to the caller.
export async function applyStockReturnLines(claim, R = StockRecovery, guard) {
  const { _id, leaseToken, __v } = claim ?? {};

  check(oid(_id) && oid(leaseToken) && positive(__v), "STOCK_LEASE_LOST");

  const journal = await openStockJournal(R);

  let job = await R.collection.findOne(
    {
      _id,
      leaseToken,
      __v,
      status: "pending",
      completedAt: null,
      nextAttemptAt: { $type: "date" },
      $expr: { $gt: ["$nextAttemptAt", "$$NOW"] },
    },
    read,
  );

  check(job, "STOCK_LEASE_LOST");

  check(job.type === "order_cancel" || job.type === "order_release");

  check(oid(job.orderId) && oid(job.previousId) && oid(job.cycleId));

  const notes = orderStockNotes(job.orderNumber);

  check(
    job.type === "order_cancel"
      ? job.note === "Order " + job.orderNumber + " cancelled"
      : notes.includes(job.note) &&
          job.note.endsWith("(" + job.orderNumber + ")"),
  );

  check(
    Array.isArray(job.lines) && job.lines.length && job.lines.length <= 100,
  );

  check(
    __v <= Number.MAX_SAFE_INTEGER - 2 - 3 * job.lines.length,
    "STOCK_VERSION_INVALID",
  );

  const ids = job.lines.flatMap((l) => [l?.movementId, l?.sourceMovementId]);

  check(ids.every(oid) && new Set(ids.map(String)).size === ids.length);

  check(
    job.lines.every(
      (l) =>
        oid(l.product) &&
        positive(l.quantity) &&
        l.skipReason === undefined &&
        (l.phase === "pending"
          ? l.appliedVersion === undefined
          : ["recorded", "done"].includes(l.phase) &&
            positive(l.appliedVersion)),
    ),
  );

  // Take exclusive use of this claim version before doing any work.
  job = await journal.renew(job);

  await verifyDone(job, R);

  const products = await R.db
    .model("Product")
    .collection.find(
      { _id: { $in: job.lines.map((l) => l.product) } },
      { ...read, projection: { stockVersion: 1, stockReceipt: 1 } },
    )
    .toArray();

  const byId = new Map(products.map((p) => [String(p._id), p]));

  for (const l of job.lines) {
    const p = byId.get(String(l.product));

    check(p, "STOCK_PRODUCT_MISSING");

    check(
      positive(p.stockVersion) && p.stockVersion >= (l.appliedVersion ?? 1),
      "STOCK_VERSION_INVALID",
    );
  }

  const pendingReceipts = new Set();

  for (const p of products) {
    const r = p.stockReceipt;

    if (!same(r?.recoveryId, _id)) continue;

    const l = job.lines.find((x) => same(x.movementId, r.movementId));

    check(
      l && same(l.product, p._id) && l.phase !== "done",
      "STOCK_RECEIPT_CONFLICT",
    );

    pendingReceipts.add(String(l.movementId));
  }

  // Finish durable effects first, even if a later payment blocks new credits.
  // Two colours may share the same product and its single receipt slot.
  const resume = job.lines.filter(
    (l) => l.phase === "recorded" || pendingReceipts.has(String(l.movementId)),
  );

  if (resume.length) {
    check(
      await R.db.model("Order").collection.findOne(
        {
          _id: job.orderId,
          orderNumber: job.orderNumber,
          stockRecoveryId: _id,
        },
        { ...read, projection: { _id: 1 } },
      ),
      "STOCK_ORDER_CHANGED",
    );

    for (const l of resume) {
      job = await journal.renew(job);

      await guard?.();
      job = await finishStockReceipt(job, l.movementId, R);
    }
  }

  try {
    // Each line advances __v. Always pass the latest returned journal forward.
    for (const l of job.lines) {
      if (l.phase === "done") continue;

      check(l.phase === "pending");

      job = await journal.renew(job);

      await guard?.();
      job = await linkStockRecovery(job, R);

      await guard?.();
      job = await applyStockLine(job, l.movementId, R);
    }

    check(
      job.lines.every((l) => l.phase === "done" && positive(l.appliedVersion)),
    );

    await verifyDone(job, R);

    await guard?.();
    return await linkStockRecovery(job, R);
  } catch (error) {
    // Never guess a compensating deduction after an order changes mid-return.
    if (
      (error.code === "STOCK_LINK_UNSAFE" ||
        error.code === "STOCK_ORDER_CHANGED") &&
      job.lines.some((l) => l.phase === "done")
    ) {
      await journal.review(job, "STOCK_RETURN_ORDER_CHANGED");
    }

    throw error;
  }
}
