// server/services/stockRecoveryApply.js

import mongoose from "mongoose";
import StockRecovery from "../models/StockRecovery.js";
import { colourKey } from "../utils/setRules.js";
import { orderStockNotes } from "./orderStockEvidence.js";
import { finishStockReceipt } from "./stockRecoveryReceipt.js";

const oid = (x) => x instanceof mongoose.Types.ObjectId;

const same = (a, b) => oid(a) && oid(b) && a.equals(b);

const count = (n) => Number.isSafeInteger(n) && n >= 0;

const date = (d) => d instanceof Date && Number.isFinite(+d);

const absent = { $exists: false };

function check(ok, code = "STOCK_EVIDENCE_MISMATCH") {
  if (!ok) throw Object.assign(new Error(code), { code });
}

// Validate set composition against the saved order snapshot.
function sizes(rows, pieces) {
  check(Array.isArray(rows) && rows.length > 0);

  const seen = new Set();

  let total = 0;

  for (const row of rows) {
    check(
      typeof row?.size === "string" &&
        row.size.trim() &&
        !seen.has(row.size) &&
        count(row.qty) &&
        row.qty > 0,
    );

    seen.add(row.size);

    total += row.qty;
  }

  check(total === pieces);

  return JSON.stringify(rows.map((r) => [r.size, r.qty]).sort());
}

// Calculate the adjustment from the exact inventory
// snapshot that will be used by the conditional write.
function adjustment(p, line, item, delta) {
  const sets = p.setConfigs === undefined ? [] : p.setConfigs;

  check(Array.isArray(sets));

  let before;
  let path;
  let total = 0;

  if (line.unit === "pieces") {
    check(!sets.length && !line.setId && !line.colour);

    check(p.stock != null, "STOCK_UNTRACKED");

    check(count(p.stock) && item.pieces === line.quantity);

    before = p.stock;
  } else {
    check(line.unit === "sets" && line.setId && line.colour);

    check(
      item.sets === line.quantity &&
        item.piecesPerSet === line.piecesPerSet &&
        count(item.pieces) &&
        item.pieces === line.quantity * line.piecesPerSet,
    );

    let hits = 0;

    for (const [i, set] of sets.entries()) {
      check(
        count(set?.piecesPerSet) &&
          set.piecesPerSet > 0 &&
          Array.isArray(set.colours),
      );

      check(typeof set.setId === "string" && set.setId.trim());

      const target =
        set.setId.trim().toUpperCase() === line.setId.toUpperCase();

      if (target) {
        hits++;

        check(
          set.setId === line.setId &&
            set.piecesPerSet === line.piecesPerSet &&
            sizes(set.sizes, set.piecesPerSet) ===
              sizes(item.setSizes, set.piecesPerSet),
        );
      }

      for (const [j, c] of set.colours.entries()) {
        check(count(c?.availableSets));

        total += c.availableSets * set.piecesPerSet;

        check(count(total));

        if (target && colourKey(c.colour) === colourKey(line.colour)) {
          check(c.colour === line.colour && !path);

          path = "setConfigs." + i + ".colours." + j + ".availableSets";

          before = c.availableSets;
        }
      }
    }

    // Require a unique set, unique colour and correct
    // existing cached piece total.
    check(hits === 1 && path && total === p.stock);
  }

  const after = before + delta;

  check(after >= 0, "STOCK_SHORT");

  const stock = path ? total + delta * line.piecesPerSet : after;

  check(count(after) && count(stock), "STOCK_OVERFLOW");

  return {
    before,
    after,

    fields: path
      ? {
          stock,
          [path]: after,
        }
      : {
          stock,
        },
  };
}

// Require an exact, still-outstanding original deduction
// before allowing any stock return.
async function evidence(R, job, line, p, credit) {
  const M = R.db.model("StockMovement");

  const n = job.orderNumber;

  const notes = orderStockNotes(n);

  const held = "Held for " + n;

  const sold = "Order " + n;

  const release = (text) =>
    notes.includes(text) && text.endsWith("(" + n + ")");

  check(
    job.type === "order_reserve"
      ? job.note === held
      : job.type === "order_sale"
        ? job.note === sold
        : job.type === "order_release"
          ? release(job.note)
          : job.type === "order_cancel" && job.note === sold + " cancelled",
  );

  // An existing movement without its expected receipt
  // requires investigation before another inventory write.
  check(
    !(await M.exists({
      _id: line.movementId,
    }).read("primary")),
    "STOCK_MOVEMENT_WITHOUT_RECEIPT",
  );

  const history = await M.find({
    product: line.product,
    note: {
      $in: notes,
    },
  })
    .sort({ createdAt: 1 })
    .read("primary")
    .lean();

  let open = null;
  let last = -Infinity;

  for (const m of history) {
    if ((m.setId ?? "") !== line.setId || (m.colour ?? "") !== line.colour)
      continue;

    check(
      date(m.createdAt) &&
        +m.createdAt > last &&
        m.unit === line.unit &&
        count(m.before) &&
        count(m.after) &&
        m.change === m.after - m.before,
    );

    last = +m.createdAt;

    if (m.type === "order_release") {
      check(
        open?.type === "order_reserve" &&
          release(m.note) &&
          m.change === line.quantity,
      );

      open = null;
    } else {
      check(
        !open &&
          m.change === -line.quantity &&
          ((m.type === "order_reserve" &&
            line.unit === "sets" &&
            m.note === held) ||
            (m.type === "order_sale" && m.note === sold)),
      );

      open = m;
    }
  }

  if (!credit) {
    check(!open && line.sourceMovementId === undefined);

    return null;
  }

  check(
    same(open?._id, line.sourceMovementId) &&
      open.setId === line.setId &&
      open.colour === line.colour,
  );

  // An automatic credit also requires proof that the
  // original journal-backed deduction completed.
  const source = await R.findOne({
    orderId: job.orderId,
    orderNumber: n,
    type: open.type,
    status: "done",

    "lines.movementId": open._id,
  })
    .read("primary")
    .lean();

  const prior = source?.lines.find((l) => same(l.movementId, open._id));

  check(
    date(source?.completedAt) &&
      prior?.phase === "done" &&
      same(prior.product, line.product) &&
      prior.unit === line.unit &&
      prior.quantity === line.quantity &&
      prior.setId === line.setId &&
      prior.colour === line.colour &&
      prior.piecesPerSet === line.piecesPerSet &&
      count(prior.appliedVersion) &&
      prior.appliedVersion > 0 &&
      prior.appliedVersion <= p.stockVersion,
    "STOCK_SOURCE_REVIEW",
  );

  // A reservation release must belong to the same
  // reservation cycle as the original hold.
  if (job.type === "order_release")
    check(open.type === "order_reserve" && same(source.cycleId, job.cycleId));

  return open.type;
}

// Verify the persisted order and the exact order item.
// Never trust quantities supplied by a caller.
async function linkedItem(R, job, line, source) {
  const order = await R.db.model("Order").collection.findOne(
    {
      _id: job.orderId,
      orderNumber: job.orderNumber,
      stockRecoveryId: job._id,
    },
    {
      readPreference: "primary",

      projection: {
        items: 1,
        status: 1,
        paymentStatus: 1,
        paidAt: 1,

        stockDeducted: 1,
        stockRestored: 1,

        setStockReserved: 1,
        setReservedUntil: 1,

        stockShortLines: 1,
      },
    },
  );

  check(
    order &&
      order.stockRestored === false &&
      Array.isArray(order.items) &&
      Array.isArray(order.stockShortLines),
    "STOCK_ORDER_CHANGED",
  );

  const items = order.items.filter(
    (i) =>
      same(i.product, line.product) &&
      (i.setId ?? "") === line.setId &&
      (i.colour ?? "") === line.colour,
  );

  check(items.length === 1);

  const sets = line.unit === "sets";

  if (sets) {
    const key = [line.product, line.setId, line.colour.toLowerCase()].join("|");

    check(!order.stockShortLines.includes(key), "STOCK_SHORT_LINE");
  }

  const paid = order.paymentStatus === "paid" && date(order.paidAt);

  const unpaid =
    ["pending", "failed"].includes(order.paymentStatus) &&
    order.paidAt == null &&
    order.stockDeducted === false;

  const held = order.setStockReserved;

  const cancelled = order.status === "cancelled";

  let allowed = false;

  if (job.type === "order_cancel") {
    allowed =
      cancelled &&
      paid &&
      order.stockDeducted === true &&
      (!sets || held === (source === "order_reserve"));
  } else if (job.type === "order_sale") {
    allowed =
      paid &&
      ["pending", "confirmed", "processing", "shipped", "delivered"].includes(
        order.status,
      ) &&
      order.stockDeducted === false &&
      (!sets || held === false);
  } else if (job.type === "order_reserve") {
    allowed = sets && unpaid && order.status === "pending" && held === false;
  } else if (job.type === "order_release") {
    allowed =
      sets &&
      unpaid &&
      held === true &&
      (cancelled || order.status === "pending");

    if (job.note.startsWith("Payment failed ("))
      allowed &&= order.paymentStatus === "failed";

    if (/^Order (auto-)?cancelled /.test(job.note)) allowed &&= cancelled;

    if (job.expectedExpiry != null || job.note.startsWith("Hold expired ("))
      allowed &&=
        date(job.expectedExpiry) &&
        date(order.setReservedUntil) &&
        +job.expectedExpiry === +order.setReservedUntil;
  }

  check(allowed, "STOCK_ORDER_CHANGED");

  return items[0];
}

// Check all released targets before the first debit. An interrupted line may
// own its receipt. Only finishStockReceipt can reconcile that write.
export async function preflightReleasedSale(row, plan, versions, R) {
  const docs = await R.db.model("Product").collection.find({
    _id: { $in: plan.lines.map(l => l.product) },
  }, { readPreference: "primary", readConcern: { level: "majority" },
    projection: { stock: 1, stockVersion: 1, stockReceipt: 1, setConfigs: 1 } }).toArray();
  const products = new Map(docs.map(p => [String(p._id), p]));
  for (const [n, line] of plan.lines.entries()) {
    const key = String(line.product), p = products.get(key);
    if (!p) continue; // The normal missing-product path records a shortage.
    if (Object.hasOwn(p, "stockReceipt")) {
      const r = p.stockReceipt;
      check(same(r?.recoveryId, plan._id) && plan.lines.some(l =>
        same(l.product, p._id) && same(l.movementId, r.movementId)), "STOCK_RECEIPT_BUSY");
    }
    if (line.unit === "sets")
      check(count(p.stockVersion) && p.stockVersion >= versions.get(key));
    else if (p.stock == null && (p.setConfigs === undefined ||
        (Array.isArray(p.setConfigs) && !p.setConfigs.length))) continue;
    adjustment(p, line, row.items[n], 0);
  }
}

// Apply a single journal-backed inventory operation.
// The quantity, version and receipt are written together.
export async function applyStockLine(claim, movementId, R = StockRecovery, versionFloor) {
  check(
    oid(claim?._id) &&
      oid(claim.leaseToken) &&
      count(claim.__v) &&
      claim.__v < Number.MAX_SAFE_INTEGER - 1,
    "STOCK_LEASE_LOST",
  );

  const owner = {
    _id: claim._id,

    leaseToken: claim.leaseToken,

    __v: claim.__v,

    status: "pending",

    completedAt: null,

    nextAttemptAt: {
      $type: "date",
    },

    $expr: {
      $gt: ["$nextAttemptAt", "$$NOW"],
    },
  };

  const job = await R.findOne(owner).read("primary").lean();

  check(job, "STOCK_LEASE_LOST");

  const line = job.lines.find((l) => same(l.movementId, movementId));

  check(line, "STOCK_LINE_MISSING");

  if (line.phase === "done" || line.phase === "skipped") return job;

  const finish = () => finishStockReceipt(job, line.movementId, R);

  // A recorded line already has an applied inventory effect.
  if (line.phase === "recorded") return finish();

  check(
    line.phase === "pending" &&
      oid(line.product) &&
      count(line.quantity) &&
      line.quantity > 0,
  );

  const products = R.db.model("Product").collection;

  const p = await products.findOne(
    {
      _id: line.product,
    },
    {
      readPreference: "primary",

      projection: {
        stock: 1,
        setConfigs: 1,
        stockVersion: 1,
        stockReceipt: 1,
      },
    },
  );

  check(p, "STOCK_PRODUCT_MISSING");
  if (versionFloor !== undefined)
    check(count(versionFloor) && count(p.stockVersion) && p.stockVersion >= versionFloor,
      "STOCK_RETURN_UNSAFE");

  // A previous attempt may already have applied this line.
  // Resume reconciliation without changing stock again.
  if (p.stockReceipt !== undefined) {
    check(
      same(p.stockReceipt?.recoveryId, job._id) &&
        same(p.stockReceipt.movementId, line.movementId),
      "STOCK_RECEIPT_BUSY",
    );

    return finish();
  }

  const old = p.stockVersion;

  check(
    old === undefined ||
      (count(old) && old > 0 && old < Number.MAX_SAFE_INTEGER),
    "STOCK_VERSION_INVALID",
  );

  // Existing products without a version start at 1.
  const version = old === undefined ? 1 : old + 1;

  const credit = job.type === "order_release" || job.type === "order_cancel";

  const source = await evidence(R, job, line, p, credit);

  const item = await linkedItem(R, job, line, source);

  const { before, after, fields } = adjustment(
    p,
    line,
    item,
    credit ? line.quantity : -line.quantity,
  );

  // Recheck worker ownership AFTER the product snapshot
  // and eligibility checks.
  check(await R.exists(owner).read("primary"), "STOCK_LEASE_LOST");

  const time = [
    {
      $lt: [
        "$$NOW",
        {
          $literal: job.nextAttemptAt,
        },
      ],
    },
  ];

  // An expiry-triggered release cannot run early.
  if (job.note.startsWith("Hold expired ("))
    time.push({
      $lt: [
        {
          $literal: job.expectedExpiry,
        },
        "$$NOW",
      ],
    });

  // One atomic Product write.
  // Compare the exact prior inventory and persistent version.
  const result = await products.updateOne(
    {
      _id: p._id,

      stock: p.stock,

      stockReceipt: absent,

      stockVersion: old === undefined ? absent : old,

      setConfigs: p.setConfigs === undefined ? absent : p.setConfigs,

      $expr: {
        $and: time,
      },
    },
    {
      $set: {
        ...fields,

        stockVersion: version,

        "stockReceipt.recoveryId": job._id,

        "stockReceipt.movementId": line.movementId,

        "stockReceipt.version": version,

        "stockReceipt.type": job.type,

        "stockReceipt.unit": line.unit,

        "stockReceipt.before": before,

        "stockReceipt.after": after,
      },

      $currentDate: {
        updatedAt: true,
        "stockReceipt.appliedAt": true,
      },
    },
    {
      writeConcern: {
        w: "majority",
        j: true,
      },
    },
  );

  check(result.modifiedCount === 1, "STOCK_WRITE_CONFLICT");

  // File 8 verifies or creates the movement,
  // acknowledges progress and clears the matching receipt.
  return finish();
}
