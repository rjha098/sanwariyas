import { isOrderNumber } from "../utils/validators.js";
// FILE: server/services/stockRecoveryLink.js

import mongoose from "mongoose";
import { colourKey, normaliseSetId } from "../utils/setRules.js";
import { openStockJournal } from "./stockRecoveryJournal.js";
import { checkPaidJournalIntent, paidJournalFields } from "./stockRecoveryReturnPlan.js";
const read = {
  readPreference: "primary",
  readConcern: { level: "majority" },
};

const oid = (v) => v instanceof mongoose.Types.ObjectId;

const same = (a, b) => oid(a) && oid(b) && a.equals(b);

const date = (v) => v instanceof Date && Number.isFinite(v.getTime());

const positive = (n) => Number.isSafeInteger(n) && n > 0;

function check(ok, code = "STOCK_LINK_UNSAFE") {
  if (!ok) {
    throw Object.assign(new Error(code), { code });
  }
}

const fields = [
  "orderNumber",
  "stockRecoveryId",
  "status",
  "paymentStatus",
  "paidAt",
  "paymentAttempt",
  "cfOrderId",
  "stockDeducted",
  "stockRestored",
  "setStockReserved",
  "setReservedUntil",
  "stockShortLines",
  "items",
  "updatedAt",
  ...paidJournalFields,
];

const projection = Object.fromEntries(fields.map((k) => [k, 1]));

function key(line) {
  const set = normaliseSetId(line.setId);
  const colour = colourKey(line.colour);

  check(
    oid(line.product) &&
      Boolean(set) === Boolean(colour) &&
      Boolean(set) === Boolean(line.setId) &&
      Boolean(colour) === Boolean(line.colour),
  );

  return JSON.stringify([String(line.product), set, colour]);
}

// Compare each required item exactly once.
// Validate units, quantities and pieces per set.

function matchLines(items, job, sources = null) {
  const remaining = new Map(items.map((i) => [key(i), i]));

  check(remaining.size === items.length && job.lines.length === items.length);

  for (const line of job.lines) {
    const k = key(line);
    const item = remaining.get(k);

    check(item && positive(item.pieces));

    if (item.setId) {
      check(
        line.unit === "sets" &&
          positive(item.sets) &&
          line.quantity === item.sets &&
          positive(item.piecesPerSet) &&
          line.piecesPerSet === item.piecesPerSet &&
          item.pieces === item.sets * item.piecesPerSet,
      );
    } else {
      check(line.unit === "pieces" && line.quantity === item.pieces);
    }

    if (sources) {
      check(same(line.sourceMovementId, sources.get(k)));
    } else {
      check(line.sourceMovementId == null);
    }

    remaining.delete(k);
  }
}

// Validate a new link before modifying the order.

const isReturn = (j) => j.type === "order_release" || j.type === "order_cancel";

function validLinkLine(o, j, line) {
  if (!oid(line?.movementId)) return false;
  if (!isReturn(j)) return line.phase === "pending";
  if (!oid(line.sourceMovementId) || line.skipReason !== undefined)
    return false;
  if (line.phase === "pending") return line.appliedVersion === undefined;

  return (
    same(o.stockRecoveryId, j._id) &&
    (line.phase === "recorded" || line.phase === "done") &&
    positive(line.appliedVersion)
  );
}

async function validateLink(o, j, jobs) {
  if (Object.hasOwn(o, "paidReturnKey")) checkPaidJournalIntent(o, j);
  const held = o.setStockReserved === true;

  const paid = o.paymentStatus === "paid" && date(o.paidAt);

  const unpaid =
    ["pending", "failed"].includes(o.paymentStatus) && o.paidAt == null;

  const cancelled = o.status === "cancelled";

  check(oid(j.cycleId) && Array.isArray(o.stockShortLines ?? []));

  check(o.stockRestored === false && typeof o.setStockReserved === "boolean");

  check(
    Array.isArray(o.items) &&
      o.items.length &&
      Array.isArray(j.lines) &&
      j.lines.length &&
      j.lines.every((l) => validLinkLine(o, j, l)),
  );

  check(new Set(o.items.map(key)).size === o.items.length);

  const sets = o.items.filter((i) => i.setId);
  const pieces = o.items.filter((i) => !i.setId);

  check(!held || sets.length > 0);

  // Historical recovery evidence must belong to this order
  // and must have completed successfully.

  async function prior(id) {
    check(oid(id) && !same(id, j._id));

    const p = await jobs.findOne(
      {
        _id: id,
        orderId: j.orderId,
        orderNumber: j.orderNumber,
        status: "done",
        completedAt: { $type: "date" },
      },
      read,
    );

    check(
      p &&
        Array.isArray(p.lines) &&
        p.lines.length &&
        p.lines.every((l) => l.phase === "done" || l.phase === "skipped"),
    );

    return p;
  }

  const prev = j.previousId == null ? null : await prior(j.previousId);

  // MongoDB evaluates these conditions using server time
  // during the actual conditional order update.

  const times = [
    {
      $lt: ["$$NOW", { $literal: j.nextAttemptAt }],
    },
  ];

  if (j.type !== "order_cancel") {
    check(o.stockDeducted === false);
  }

  // ───────────── Reserve sets ─────────────

  if (j.type === "order_reserve") {
    check(
      unpaid && o.status === "pending" && !held && o.setReservedUntil == null,
    );

    check(
      date(j.expectedExpiry) &&
        (!prev ||
          (prev.type === "order_release" && !same(prev.cycleId, j.cycleId))),
    );

    times.push({
      $lt: ["$$NOW", { $literal: j.expectedExpiry }],
    });

    matchLines(sets, j);
  }

  // ───────────── Paid order deduction ─────────────
  else if (j.type === "order_sale") {
    check(
      paid &&
        ["pending", "confirmed", "processing", "shipped", "delivered"].includes(
          o.status,
        ),
    );

    if (held) {
      check(
        prev?.type === "order_reserve" &&
          prev.lines.every((l) => l.phase === "done"),
      );

      matchLines(sets, prev);
    } else {
      check(!prev || prev.type === "order_release");
    }

    // Previously reserved sets have already been deducted.

    matchLines(held ? pieces : o.items, j);
  }

  // ───────────── Release or cancellation ─────────────
  else {
    const release = j.type === "order_release";

    if (release) {
      check(
        unpaid &&
          (o.status === "pending" || cancelled) &&
          held &&
          prev?.type === "order_reserve" &&
          same(prev.cycleId, j.cycleId) &&
          date(o.setReservedUntil),
      );

      const target = j.expectedExpiry ?? prev.expectedExpiry;

      check(date(target) && +target === +o.setReservedUntil);

      const why = j.note;

      if (why === `Hold expired (${o.orderNumber})`) {
        check(date(j.expectedExpiry));

        times.push({
          $lt: ["$setReservedUntil", "$$NOW"],
        });
      } else if (why === `Payment failed (${o.orderNumber})`) {
        check(o.paymentStatus === "failed");
      } else if (
        [
          `Order cancelled (${o.orderNumber})`,
          `Order auto-cancelled (${o.orderNumber})`,
        ].includes(why)
      ) {
        check(cancelled);
      } else {
        check(why === `Hold released (${o.orderNumber})`);
      }
    } else {
      check(
        j.type === "order_cancel" &&
          cancelled &&
          paid &&
          o.stockDeducted === true,
      );
    }

    // A mixed order may have separate completed journals
    // for held sets and paid piece-based products.

    const sources = new Map();

    if (!release && held && !pieces.length) {
      check(prev?.type === "order_reserve");
    }

    if (!release && (!held || pieces.length)) {
      check(prev?.type === "order_sale");

      matchLines(held ? pieces : o.items, prev);

      for (const l of prev.lines) {
        if (l.phase === "done") {
          sources.set(key(l), l.movementId);
        }
      }
    }

    if (held) {
      const hold =
        prev?.type === "order_sale" ? await prior(prev.previousId) : prev;

      check(
        hold?.type === "order_reserve" &&
          hold.lines.every((l) => l.phase === "done"),
      );

      matchLines(sets, hold);

      for (const l of hold.lines) {
        sources.set(key(l), l.movementId);
      }
    }

    // Each credit must have its own original deduction.

    check(new Set([...sources.values()].map(String)).size === sources.size);

    const credits = o.items.filter((i) => sources.has(key(i)));

    // Preserve the original insufficient-stock records.

    for (const i of sets) {
      const short = `${i.product}|${i.setId}|${i.colour.toLowerCase()}`;

      check((o.stockShortLines ?? []).includes(short) === !sources.has(key(i)));
    }

    matchLines(credits, j, sources);
  }

  return { $and: times };
}

// The caller must already have claimed this recovery job
// through the journal on the same database connection.

export async function linkStockRecovery(
  claim,
  R = mongoose.model("StockRecovery"),
) {
  const jobs = R.collection;
  const orders = R.db.model("Order").collection;

  const { _id, leaseToken, __v } = claim ?? {};

  check(oid(_id) && oid(leaseToken) && positive(__v), "STOCK_LEASE_LOST");

  // Always reload the authoritative journal.
  // Never trust caller-supplied quantities or order details.

  async function owned() {
    const j = await jobs.findOne(
      {
        _id,
        leaseToken,
        __v,
        status: "pending",
        completedAt: null,
        nextAttemptAt: { $type: "date" },

        $expr: {
          $gt: ["$nextAttemptAt", "$$NOW"],
        },
      },
      read,
    );

    check(
      j &&
        same(j.leaseToken, leaseToken) &&
        j.__v === __v &&
        j.status === "pending" &&
        date(j.nextAttemptAt),
      "STOCK_LEASE_LOST",
    );

    return j;
  }

  const j = await owned();

  check(oid(j.orderId) && typeof j.orderNumber === "string" && j.orderNumber);

  const identity = {
    _id: j.orderId,
    orderNumber: j.orderNumber,
  };

  const o = await orders.findOne(identity, {
    ...read,
    projection,
  });

  check(o?.orderNumber === j.orderNumber, "STOCK_ORDER_CHANGED");

  const linked = same(o.stockRecoveryId, _id);
  if (linked && !isReturn(j)) return owned();

  if (isReturn(j)) {
    check(
      Array.isArray(j.lines) && j.lines.length > 0 && j.lines.length <= 100,
    );
    const ids = j.lines.flatMap((l) => [l?.movementId, l?.sourceMovementId]);
    check(ids.every(oid) && new Set(ids.map(String)).size === ids.length);
  }

  if (linked) {
    // Only a fully applied return can resume after its final order flags changed.
    const finalFlags =
      j.type === "order_cancel"
        ? o.stockRestored === true
        : o.setStockReserved === false && o.setReservedUntil == null;

    if (finalFlags) {
      check(
        j.lines.every((l) => l?.phase === "done" && validLinkLine(o, j, l)),
      );
      return owned();
    }
  } else {
    check(
      j.previousId == null
        ? !Object.hasOwn(o, "stockRecoveryId")
        : same(o.stockRecoveryId, j.previousId),
      "STOCK_ORDER_CHANGED",
    );
  }

  const timeGuard = await validateLink(o, j, jobs);

  // Compare all relevant order fields against the exact
  // snapshot used during validation.
  // Missing fields remain distinct from explicit nulls.

  const snapshot = fields.map((k) =>
    Object.hasOwn(o, k)
      ? {
          $eq: ["$" + k, { $literal: o[k] }],
        }
      : {
          $eq: [{ $type: "$" + k }, "missing"],
        },
  );

  // Recheck ownership immediately before writing.

  await owned();

  // A resumed return must pass the same guard without rewriting the order.
  const result = linked
    ? null
    : await orders.updateOne(
        {
          ...identity,

          $expr: {
            $and: [timeGuard, ...snapshot],
          },
        },
        {
          $set: {
            stockRecoveryId: _id,
          },

          $currentDate: {
            updatedAt: true,
          },
        },
        {
          writeConcern: {
            w: "majority",
            j: true,
          },
        },
      );

  // Another invocation may have established the same link.
  // Accept that outcome only when the recovery ID matches.

  if (isReturn(j)) {
    // On first link only, the write changed the pointer and timestamp.
    const guards = linked
      ? snapshot
      : snapshot.filter(
          (_, i) =>
            fields[i] !== "stockRecoveryId" && fields[i] !== "updatedAt",
        );
    const current = await orders.findOne(
      {
        ...identity,
        stockRecoveryId: _id,
        $expr: { $and: [timeGuard, ...guards] },
      },
      { ...read, projection: { _id: 1 } },
    );
    check(current, "STOCK_ORDER_CHANGED");
  } else if (result?.matchedCount !== 1) {
    const winner = await orders.findOne(identity, {
      ...read,

      projection: {
        stockRecoveryId: 1,
      },
    });

    check(same(winner?.stockRecoveryId, _id), "STOCK_ORDER_CHANGED");
  }

  // A worker that lost ownership must stop here.

  return owned();
}

// Close a linked return only after applyStockReturnLines has finished.
// On restart, pass a fresh claim for this same operation.
export async function closeStockReturn(
  claim,
  R = mongoose.model("StockRecovery"),
) {
  const { _id, leaseToken, __v } = claim ?? {};
  const lost = "STOCK_LEASE_LOST";
  const changed = "STOCK_ORDER_CHANGED";
  const wc = { writeConcern: { w: "majority", j: true } };
  check(oid(_id) && oid(leaseToken) && positive(__v), lost);
  check(__v < Number.MAX_SAFE_INTEGER - 1, "STOCK_VERSION_INVALID");

  const owner = {
    _id,
    leaseToken,
    status: "pending",
    completedAt: null,
    nextAttemptAt: { $type: "date" },
    $expr: { $gt: ["$nextAttemptAt", "$$NOW"] },
  };
  const jobs = R.collection;
  const row = await jobs.findOne({ ...owner, __v }, read);
  check(row, lost);
  function ready(job) {
    check(
      isReturn(job) &&
        Array.isArray(job.lines) &&
        job.lines.length > 0 &&
        job.lines.length <= 100 &&
        job.lines.every(
          (l) =>
            l?.phase === "done" &&
            positive(l.appliedVersion) &&
            positive(l.quantity) &&
            oid(l.product) &&
            l.skipReason === undefined,
        ),
      "STOCK_RETURN_INCOMPLETE",
    );
  }
  ready(row);

  // Consume this version so two callers cannot both use the same claim.
  const journal = await openStockJournal(R);
  const j = await journal.renew(row);
  ready(j);
  const release = j.type === "order_release";
  const n = j.orderNumber;
  check(
    oid(j.orderId) &&
      oid(j.previousId) &&
      oid(j.cycleId) &&
      typeof n === "string" &&
      isOrderNumber(n),
  );
  check(
    release
      ? j.actor === "system" && date(j.expectedExpiry)
      : j.actor === "admin" && j.note === `Order ${n} cancelled`,
  );

  const orders = R.db.model("Order").collection;
  const identity = { _id: j.orderId, orderNumber: n, stockRecoveryId: _id };
  const o = await orders.findOne(identity, { ...read, projection });
  check(o && same(o.stockRecoveryId, _id), changed);

  // Reconstruct the pre-close flags in memory only. This also rechecks
  // the original debit links and skipped lines after an interrupted close.
  const finished = release
    ? o.setStockReserved === false
    : o.stockRestored === true;
  check(!finished || !Object.hasOwn(o, "paidReturnKey"), changed);
  const before = { ...o };
  if (finished && release) {
    check(!Object.hasOwn(o, "setReservedUntil"), changed);
    before.setStockReserved = true;
    before.setReservedUntil = j.expectedExpiry;
  } else if (finished) {
    before.stockRestored = false;
  }
  await validateLink(before, j, jobs);
  check(
    await jobs.findOne(
      {
        _id: j.previousId,
        orderId: j.orderId,
        orderNumber: n,
        cycleId: j.cycleId,
        status: "done",
        leaseToken: { $exists: false },
      },
      { ...read, projection: { _id: 1 } },
    ),
    "STOCK_SOURCE_REVIEW",
  );

  const ids = j.lines.flatMap((l) => [l.sourceMovementId, l.movementId]);
  check(ids.every(oid) && new Set(ids.map(String)).size === ids.length);
  const moves = await R.db
    .model("StockMovement")
    .collection.find({ _id: { $in: ids } }, read)
    .toArray();
  const products = await R.db
    .model("Product")
    .collection.find(
      { _id: { $in: j.lines.map((l) => l.product) } },
      { ...read, projection: { stockVersion: 1, stockReceipt: 1 } },
    )
    .toArray();

  for (const l of j.lines) {
    const p = products.find((p) => same(p._id, l.product));
    check(
      positive(p?.stockVersion) &&
        p.stockVersion >= l.appliedVersion &&
        !same(p.stockReceipt?.recoveryId, _id) &&
        !same(p.stockReceipt?.movementId, l.movementId),
      "STOCK_RECEIPT_CONFLICT",
    );

    const held = l.unit === "sets" && before.setStockReserved;
    for (const credit of [false, true]) {
      const m = moves.find((m) =>
        same(m._id, credit ? l.movementId : l.sourceMovementId),
      );
      const type = credit ? j.type : held ? "order_reserve" : "order_sale";
      const note = credit ? j.note : (held ? "Held for " : "Order ") + n;
      check(
        m &&
          m.type === type &&
          m.note === note &&
          date(m.createdAt) &&
          m.actor === (credit ? j.actor : "system") &&
          same(m.product, l.product) &&
          m.unit === l.unit &&
          m.setId === l.setId &&
          m.colour === l.colour &&
          Number.isSafeInteger(m.before) &&
          m.before >= 0 &&
          Number.isSafeInteger(m.after) &&
          m.after >= 0 &&
          m.change === m.after - m.before &&
          m.change === (credit ? l.quantity : -l.quantity),
        "STOCK_RETURN_MOVEMENT_MISMATCH",
      );
    }
  }

  // Missing fields and explicit nulls are different in older orders.
  function exact(snapshot) {
    const guards = fields.map((k) =>
      Object.hasOwn(snapshot, k)
        ? { $eq: ["$" + k, { $literal: snapshot[k] }] }
        : { $eq: [{ $type: "$" + k }, "missing"] },
    );
    guards.push({ $lt: ["$$NOW", j.nextAttemptAt] });
    if (j.note === `Hold expired (${n})`)
      guards.push({ $lt: [j.expectedExpiry, "$$NOW"] });
    return { ...identity, $expr: { $and: guards } };
  }

  let final = o;
  if (!finished) {
    const update = release
      ? { $set: { setStockReserved: false }, $unset: { setReservedUntil: 1 } }
      : { $set: { stockRestored: true },
          ...(Object.hasOwn(o, "paidReturnKey") ? { $unset: { paidReturnKey: 1 } } : {}) };
    final = await orders.findOneAndUpdate(
      exact(o),
      { ...update, $currentDate: { updatedAt: true } },
      {
        ...wc,
        projection,
        returnDocument: "after",
        includeResultMetadata: false,
      },
    );
    check(final, changed);
  }
  check(
    await orders.findOne(exact(final), { ...read, projection: { _id: 1 } }),
    changed,
  );

  const result = await jobs.updateOne(
    {
      ...owner,
      __v: j.__v,
      orderId: j.orderId,
      orderNumber: n,
      type: j.type,
      previousId: j.previousId,
      cycleId: j.cycleId,
      lines: j.lines,
      actor: j.actor,
      note: j.note,
      nextAttemptAt: j.nextAttemptAt,
      expectedExpiry: j.expectedExpiry ?? { $exists: false },
    },
    {
      $set: { status: "done" },
      $currentDate: { completedAt: true, updatedAt: true },
      $unset: { leaseToken: 1, lastError: 1 },
      $inc: { __v: 1 },
    },
    wc,
  );
  check(result.modifiedCount === 1, lost);
  return { _id, status: "done" };
}
