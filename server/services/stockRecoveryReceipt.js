// server/services/stockRecoveryReceipt.js

import mongoose from "mongoose";
import StockRecovery from "../models/StockRecovery.js";
import { orderStockNotes } from "./orderStockEvidence.js";

const wc = {
  w: "majority",
  j: true,
};

const oid = (x) => x instanceof mongoose.Types.ObjectId;

const same = (a, b) => oid(a) && oid(b) && a.equals(b);

const count = (n) => Number.isSafeInteger(n) && n >= 0;

const date = (d) => d instanceof Date && Number.isFinite(+d);

function check(ok, code = "STOCK_EVIDENCE_MISMATCH") {
  if (!ok) throw Object.assign(new Error(code), { code });
}

// Every journal transition must belong to the current
// worker and the current journal version.
function owner(job) {
  check(
    oid(job?._id) &&
      oid(job.leaseToken) &&
      count(job.__v) &&
      job.__v < Number.MAX_SAFE_INTEGER,
    "STOCK_LEASE_LOST",
  );

  return {
    _id: job._id,
    leaseToken: job.leaseToken,
    __v: job.__v,
    status: "pending",
    completedAt: null,

    nextAttemptAt: {
      $type: "date",
    },

    $expr: {
      $gt: ["$nextAttemptAt", "$$NOW"],
    },
  };
}

// Verify the exact colour count and cached total in pieces.
function verifyBalance(p, line, after) {
  const sets = p.setConfigs === undefined ? [] : p.setConfigs;

  check(Array.isArray(sets));

  if (line.unit === "pieces") {
    check(!sets.length && p.stock === after);
    return;
  }

  let total = 0;
  let matches = 0;

  for (const set of sets) {
    check(
      count(set?.piecesPerSet) &&
        set.piecesPerSet > 0 &&
        Array.isArray(set.colours),
    );

    for (const c of set.colours) {
      check(count(c?.availableSets));

      total += c.availableSets * set.piecesPerSet;

      check(count(total));
    }

    if (set.setId !== line.setId) continue;

    const rows = set.colours.filter((c) => c.colour === line.colour);

    check(
      set.piecesPerSet === line.piecesPerSet &&
        rows.length === 1 &&
        rows[0].availableSets === after,
    );

    matches++;
  }

  check(matches === 1 && total === p.stock);
}

// Verify that a movement belongs to the correct product,
// stock unit, set, colour and exact quantity.
function verifyMove(m, line, delta) {
  check(
    same(m?.product, line.product) &&
      m.unit === line.unit &&
      m.setId === line.setId &&
      m.colour === line.colour &&
      count(m.before) &&
      count(m.after) &&
      date(m.createdAt) &&
      m.after - m.before === delta &&
      m.change === delta,
  );
}

// Advance one journal line using conditional ownership
// and version protection.
async function advance(R, job, i, phase, version) {
  const path = "lines." + i;

  const next = await R.findOneAndUpdate(
    {
      ...owner(job),

      [path + ".movementId"]: job.lines[i].movementId,

      [path + ".phase"]: phase === "recorded" ? "pending" : "recorded",
    },
    {
      $set: {
        [path + ".phase"]: phase,
        [path + ".appliedVersion"]: version,
      },

      $inc: {
        __v: 1,
      },
    },
    {
      new: true,
      runValidators: true,
      writeConcern: wc,
    },
  ).lean();

  check(next, "STOCK_LEASE_LOST");

  return next;
}

// Reconcile an already-applied stock line.
// Never add or subtract inventory quantities here.
export async function finishStockReceipt(claim, movementId, R = StockRecovery) {
  const Product = R.db.model("Product");

  const Movement = R.db.model("StockMovement");

  const readMove = (id) => Movement.findById(id).read("primary").lean();

  // Always load the authoritative journal operation.
  let job = await R.findOne(owner(claim)).read("primary").lean();

  check(job, "STOCK_LEASE_LOST");

  const i = job.lines.findIndex((l) => same(l.movementId, movementId));

  const line = job.lines[i];

  check(line, "STOCK_LINE_MISSING");

  // A completed line is already reconciled.
  if (line.phase === "done") return job;

  const pending = line.phase === "pending";

  const reserve = job.type === "order_reserve";

  const release = job.type === "order_release";

  const credit = release || job.type === "order_cancel";

  check(pending || line.phase === "recorded");

  check(credit || reserve || job.type === "order_sale");

  check(count(line.quantity) && line.quantity > 0 && oid(line.product));

  check(
    line.unit === "sets" || (line.unit === "pieces" && !reserve && !release),
  );

  const delta = credit ? line.quantity : -line.quantity;

  const number = job.orderNumber;

  const notes = orderStockNotes(number);

  const held = "Held for " + number;

  const sold = "Order " + number;

  // Preserve the existing order movement naming rules.
  check(
    release
      ? notes.includes(job.note) && job.note.endsWith("(" + number + ")")
      : job.note === (reserve ? held : credit ? sold + " cancelled" : sold),
  );

  // A return must refer to an actual matching deduction.
  if (credit) {
    check(oid(line.sourceMovementId));

    const src = await readMove(line.sourceMovementId);

    verifyMove(src, line, -line.quantity);

    check(
      (src.type === "order_reserve" &&
        src.note === held &&
        line.unit === "sets") ||
        (!release && src.type === "order_sale" && src.note === sold),
    );
  }

  // Read the raw persisted values, including internal
  // receipt fields hidden by the Product schema.
  const p = await Product.collection.findOne(
    {
      _id: line.product,
    },
    {
      projection: {
        stock: 1,
        setConfigs: 1,
        stockReceipt: 1,
        stockVersion: 1,
        sku: 1,
        name: 1,
      },

      readPreference: "primary",
    },
  );

  check(count(p?.stockVersion) && p.stockVersion > 0, "STOCK_VERSION_MISSING");

  const version = pending ? p.stockVersion : line.appliedVersion;

  check(count(version) && version > 0 && p.stockVersion >= version);

  // A newer version may belong to another operation.
  // Never clear its receipt.
  const r = p.stockVersion === version ? p.stockReceipt : undefined;

  if (p.stockVersion > version)
    check(!same(p.stockReceipt?.movementId, movementId));

  if (r !== undefined) {
    check(
      same(r?.recoveryId, job._id) && same(r.movementId, movementId),
      "STOCK_RECEIPT_CONFLICT",
    );

    check(
      r.version === version &&
        r.type === job.type &&
        r.unit === line.unit &&
        count(r.before) &&
        count(r.after) &&
        date(r.appliedAt) &&
        r.after - r.before === delta,
    );

    verifyBalance(p, line, r.after);
  } else {
    // A pending line cannot be acknowledged without
    // durable evidence of its applied inventory effect.
    check(!pending, "STOCK_RECEIPT_MISSING");
  }

  let m = await readMove(movementId);

  // Recover a missing movement using its original,
  // preallocated identity.
  if (!m && pending) {
    try {
      await new Movement({
        _id: movementId,

        product: line.product,

        sku: p.sku || "",
        productName: p.name || "",

        type: job.type,
        unit: line.unit,

        setId: line.setId,
        colour: line.colour,

        before: r.before,
        after: r.after,

        change: delta,

        actor: job.actor,
        note: job.note,

        createdAt: r.appliedAt,
      }).save({
        w: "majority",
        j: true,
      });
    } catch (error) {
      // Another worker may have inserted the movement.
      // Verify the persisted document below.
      if (error.code !== 11000) throw error;
    }

    m = await readMove(movementId);
  }

  // A duplicate ID by itself is insufficient evidence.
  verifyMove(m, line, delta);

  check(m.type === job.type && m.note === job.note && m.actor === job.actor);

  if (r) {
    check(
      m.before === r.before &&
        m.after === r.after &&
        +m.createdAt === +r.appliedAt,
    );
  } else if (p.stockVersion === version) {
    verifyBalance(p, line, m.after);
  }

  // Persist movement acknowledgement before clearing
  // the product receipt.
  if (pending) job = await advance(R, job, i, "recorded", version);

  if (r) {
    // Remove only the exact receipt we verified.
    // Preserve the stock version and all stock quantities.
    const result = await Product.collection.updateOne(
      {
        _id: p._id,

        stockVersion: version,
        stockReceipt: r,

        stock: p.stock,

        setConfigs:
          p.setConfigs === undefined ? { $exists: false } : p.setConfigs,

        $expr: {
          $lt: [
            "$$NOW",
            {
              $literal: job.nextAttemptAt,
            },
          ],
        },
      },
      {
        $unset: {
          stockReceipt: 1,
        },
      },
      {
        writeConcern: wc,
      },
    );

    check(result.modifiedCount === 1, "STOCK_RECEIPT_CHANGED");
  }

  return advance(R, job, i, "done", version);
}
