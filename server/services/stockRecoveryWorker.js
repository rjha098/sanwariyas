import { isOrderNumber } from "../utils/validators.js";
// server/services/stockRecoveryWorker.js
import mongoose from "mongoose";
import StockRecovery from "../models/StockRecovery.js";
import "../models/Order.js";
import "../models/Product.js";
import "../models/StockMovement.js";
import { openStockJournal } from "./stockRecoveryJournal.js";
import { applyStockReturnLines } from "./stockRecoveryReturnLines.js";
import { closeStockReturn } from "./stockRecoveryLink.js";
import { checkPaidJournalIntent } from "./stockRecoveryReturnPlan.js";

const types = ["order_release", "order_cancel"];
const read = { readPreference: "primary", readConcern: { level: "majority" } };
const retryable = new Set([
  "STOCK_WRITE_CONFLICT",
  "STOCK_RECEIPT_BUSY",
  "STOCK_RECEIPT_CHANGED",
]);

const needsReview = new Set([
  "STOCK_EVIDENCE_MISMATCH",
  "STOCK_LINE_MISSING",
  "STOCK_LINK_UNSAFE",
  "STOCK_MOVEMENT_WITHOUT_RECEIPT",
  "STOCK_ORDER_CHANGED",
  "STOCK_OVERFLOW",
  "STOCK_PRODUCT_MISSING",
  "STOCK_RECEIPT_CONFLICT",
  "STOCK_RECEIPT_MISSING",
  "STOCK_RETURN_INCOMPLETE",
  "STOCK_RETURN_MOVEMENT_MISMATCH",
  "STOCK_RETURN_ORDER_CHANGED",
  "STOCK_RETURN_UNSAFE",
  "STOCK_SHORT",
  "STOCK_SHORT_LINE",
  "STOCK_SOURCE_REVIEW",
  "STOCK_UNTRACKED",
  "STOCK_VERSION_INVALID",
  "STOCK_VERSION_MISSING",
]);

// Only a successful claim can start work. Never expose a lease to the caller.
async function processReturn(_id, journal, R, guard) {
  await guard?.();
  // A keyed paid cancellation must use the same isolated, lease-guarded
  // path even if the generic return queue is first to encounter the job.
  const ref = await R.collection.findOne({ _id, type: "order_cancel" }, read);
  if (ref) {
    const c = R.db;
    const order = await c.model("Order").collection.findOne(
      { _id: ref.orderId, paidReturnKey: { $exists: true } }, read);
    if (order) {
      const hosts = c.getClient().options.hosts;
      if (!guard || c !== mongoose.connection || process.env.NODE_ENV !== "test" ||
          process.env.STOCK_RECOVERY_TEST_ENABLED !== "1" || c.host !== "127.0.0.1" ||
          !(c.name === "test" || /^sanwariyas_recovery_test_[a-f0-9]{24}$/.test(c.name)) ||
          !hosts?.length || !hosts.every(h => h.host === "127.0.0.1"))
        return { _id, status: "unclaimed" };
      const outer = guard;
      guard = async () => {
        await outer();
        const current = await c.model("Order").collection.findOne({ _id: order._id }, read);
        if (!current || current.paidReturnKey !== order.paidReturnKey)
          throw Object.assign(Error("STOCK_ORDER_CHANGED"), { code: "STOCK_ORDER_CHANGED" });
        checkPaidJournalIntent(current, ref);
      };
      await outer();
    }
  }
  const claim = await journal.claim(_id);
  const unclaimed = { _id, status: "unclaimed" };
  if (!claim) return unclaimed;
  if (!types.includes(claim.type)) throw new Error("Unexpected recovery type.");

  try {
    if (
      typeof claim.orderNumber !== "string" ||
      !isOrderNumber(claim.orderNumber)
    ) {
      await journal.review(claim, "STOCK_RETURN_UNSAFE");
      return { _id, status: "review" };
    }
    await guard?.();
    const ready = await applyStockReturnLines(claim, R, guard);
    await guard?.();
    return await closeStockReturn(ready, R);
  } catch (error) {
    const code = error?.code;
    if (code === "STOCK_LEASE_LOST") return unclaimed;

    // Unknown write outcome. Propagate the failure and let the lease expire.
    // Never compensate, start a new job or store exception text.
    if (!retryable.has(code) && !needsReview.has(code)) throw error;

    // Line progress and closure advance __v. Only this worker's original
    // token may acquire the latest version for retry or review.
    const current = await R.collection.findOne(
      {
        _id,
        orderId: claim.orderId,
        cycleId: claim.cycleId,
        type: claim.type,
        completedAt: null,
        status: "pending",
        leaseToken: claim.leaseToken,
        __v: { $gte: claim.__v },
        nextAttemptAt: { $type: "date" },
        $expr: { $gt: ["$nextAttemptAt", "$$NOW"] },
      },
      { ...read, projection: { leaseToken: 1, __v: 1 } },
    );

    if (!current) {
      // The line processor can already have parked a partial return.
      const review = await R.collection.findOne(
        {
          _id,
          status: "review",
          completedAt: null,
          leaseToken: { $exists: false },
        },
        { ...read, projection: { _id: 1 } },
      );
      return review ? { _id, status: "review" } : unclaimed;
    }

    try {
      const saved = retryable.has(code)
        ? await journal.retry(current, code, 5000)
        : await journal.review(current, code);
      return { _id, status: saved.status };
    } catch (e) {
      if (e?.code === "STOCK_LEASE_LOST") return unclaimed;
      throw e;
    }
  }
}

// Target a journal ID, never an order ID or a caller-supplied line list.
export async function recoverStockReturn(jobId, R = StockRecovery, guard) {
  if (guard !== undefined && typeof guard !== "function")
    throw new TypeError("Invalid return recovery guard.");
  if (typeof jobId === "string" && /^[a-f\d]{24}$/i.test(jobId))
    jobId = new mongoose.Types.ObjectId(jobId);
  if (!(jobId instanceof mongoose.Types.ObjectId))
    throw new TypeError("Invalid return journal ID.");

  const row = await R.collection.findOne(
    { _id: jobId, type: { $in: types } },
    { ...read, projection: { _id: 1 } },
  );
  if (!row) throw new Error("Return journal not found.");
  return processReturn(row._id, await openStockJournal(R), R, guard);
}

// One bounded pass. Leave sales, reservations and review entries alone.
export async function resumeStockReturns(limit = 10, R = StockRecovery, guard) {
  if (guard !== undefined && typeof guard !== "function")
    throw new TypeError("Invalid return recovery guard.");
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 20)
    throw new RangeError("Expected a batch size from 1 to 20.");

  const journal = await openStockJournal(R);
  const due = await R.collection
    .find(
      {
        status: "pending",
        completedAt: null,
        type: { $in: types },
        __v: { $gte: 0, $lt: Number.MAX_SAFE_INTEGER, $mod: [1, 0] },
        nextAttemptAt: { $type: "date" },
        $expr: { $lte: ["$nextAttemptAt", "$$NOW"] },
      },
      { ...read, projection: { _id: 1 } },
    )
    .sort({ nextAttemptAt: 1, _id: 1 })
    .limit(limit)
    .toArray();

  const results = [];
  for (const row of due)
    results.push(await processReturn(row._id, journal, R, guard));
  return results;
}

// The application may opt in only for an isolated test database.
// No credentials, order identifiers or receipts leave the worker.
let maintenance;

export function startStockRecoveryMaintenance() {
  const c = mongoose.connection;
  const allowed = () => {
    if (
      process.env.NODE_ENV !== "test" ||
      process.env.STOCK_RECOVERY_TEST_ENABLED !== "1" ||
      c.readyState !== 1 ||
      c.host !== "127.0.0.1" ||
      !/^sanwariyas_recovery_test_[a-f0-9]{24}$/.test(c.name)
    )
      return false;
    const seeds = c.getClient().options.hosts;
    return seeds?.length > 0 && seeds.every((s) => s.host === "127.0.0.1");
  };
  if (!allowed()) return null;
  if (maintenance) return maintenance;

  const db = c.db,
    client = c.getClient();
  const limit = 5;
  let after, saleAfter, noticeAfter, timer, active, stopped = false, generation = 0;
  const current = () =>
    !stopped && allowed() && c.db === db && c.getClient() === client;
  const disconnected = () => {
    generation++;
  };
  const connected = () => {
    if (current() && !active) schedule(0);
  };

  // The maintenance pass may only finish a pinned, already-paid sale.
  // It never starts payment verification or claims an unpaid order.
  async function finishSales(stats, currentPass) {
    const { resumePaidSales, resumeAdminNotices } = await import("./orderService.js");
    currentPass();
    const results = await resumePaidSales(saleAfter, limit, currentPass);
    saleAfter = results.length === limit ? results.at(-1)._id : undefined;
    const notices = await resumeAdminNotices(noticeAfter, limit, currentPass);
    noticeAfter = notices.after;
    stats.deferred += notices.deferred;
    if (notices.deferred) stats.state = "retry";
    for (const { status } of results) {
      if (status === "done") stats.done++;
      else if (status === "review") stats.review++;
      else stats.deferred++;
    }
    return stats;
  }

  async function pass() {
    if (!current()) return { state: "paused" };
    const epoch = generation;
    const { reserveImport } = await import("./importGuard.js");
    const { resumePendingFailures } = await import("./orderService.js");
    if (!current() || epoch !== generation) return { state: "paused" };

    let lease;
    try {
      lease = await reserveImport("stock-recovery");
    } catch (err) {
      if (err?.statusCode === 409) return { state: "busy" };
      throw err;
    }
    let lost = false;
    async function guard() {
      try {
        if (lost || !current() || epoch !== generation) throw Error();
        const until = await lease.guard();
        if (!current() || epoch !== generation) throw Error();
        return until;
      } catch {
        lost = true;
        throw Error("Recovery paused.");
      }
    }

    const stats = { state: "ok", done: 0, review: 0, deferred: 0 };
    try {
      function count(rows) {
        for (const { status } of rows) {
          if (status === "done") stats.done++;
          else if (status === "review") stats.review++;
          else stats.deferred++;
        }
      }
      // Failure of one queue must not starve the other. Lost ownership
      // always ends this pass. Retry only from durable evidence.
      await guard();
      try {
        const rows = await resumePendingFailures({ after, limit, guard });
        after = rows.length === limit ? rows.at(-1)._id : undefined;
        count(rows);
      } catch {
        stats.state = "retry";
      }
      await guard();
      try {
        count(await resumeStockReturns(limit, StockRecovery, guard));
      } catch {
        stats.state = "retry";
      }
      await guard();
    } finally {
      await lease.release();
    }
    // Each sale takes the existing importer lock afresh. Never nest leases.
    return finishSales(stats, () => {
      if (lost || !current() || epoch !== generation) throw Error("Recovery paused.");
    });
  }

  function schedule(delay) {
    clearTimeout(timer);
    if (!stopped) timer = setTimeout(run, delay).unref();
  }
  function run() {
    if (stopped) return Promise.resolve({ state: "stopped" });
    if (active) return active;
    clearTimeout(timer);
    active = pass()
      .catch(() => ({ state: "retry" }))
      .then((result) => {
        if (
          !stopped &&
          (result.state === "retry" || result.review || result.deferred)
        )
          console.warn("[stock] Recovery needs retry or review.");
        return result;
      })
      .finally(() => {
        active = undefined;
        schedule(30000);
      });
    return active;
  }
  async function stop() {
    stopped = true;
    clearTimeout(timer);
    c.off("disconnected", disconnected);
    c.off("connected", connected);
    c.off("close", stop);
    await active;
    if (maintenance === handle) maintenance = undefined;
  }
  const handle = Object.freeze({ run, stop });
  maintenance = handle;
  c.on("disconnected", disconnected);
  c.on("connected", connected);
  c.once("close", stop);
  schedule(0);
  return handle;
}
