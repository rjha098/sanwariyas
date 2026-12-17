// server/services/stockRecoveryJournal.js

import mongoose from "mongoose";
import StockRecovery from "../models/StockRecovery.js";
import { planStockReturn } from "./stockRecoveryReturnPlan.js";

const { ObjectId } = mongoose.Types;

const LEASE_MS = 30_000;

function id(value) {
  if (value instanceof ObjectId) return value;

  if (typeof value === "string" && /^[a-f\d]{24}$/i.test(value))
    return new ObjectId(value);

  throw new TypeError("Invalid recovery identity.");
}

function failure(code) {
  return Object.assign(new Error(code), { code });
}

// Compare immutable intent, ignoring generated movement IDs,
// line order and recovery progress.
function intent(job) {
  const lines = job.lines
    .map((l) =>
      JSON.stringify([
        l.product,
        l.unit,
        l.quantity,
        l.setId,
        l.colour,
        l.piecesPerSet,
        l.sourceMovementId,
      ]),
    )
    .sort();

  return JSON.stringify([
    job.orderId,
    job.orderNumber,
    job.type,
    job.cycleId,
    job.previousId,
    job.expectedExpiry,
    job.note,
    job.actor,
    lines,
  ]);
}

// Only accept the fields needed to create a new recovery line.
// Progress and movement identities are controlled internally.
function planLine(line) {
  if (
    !Number.isSafeInteger(line.quantity) ||
    line.quantity <= 0 ||
    (line.unit === "sets" && !Number.isSafeInteger(line.piecesPerSet))
  )
    throw new TypeError("Invalid recovery quantity.");

  return {
    product: id(line.product),
    movementId: new ObjectId(),

    sourceMovementId:
      line.sourceMovementId === undefined
        ? undefined
        : id(line.sourceMovementId),

    unit: line.unit,
    quantity: line.quantity,
    setId: line.setId,
    colour: line.colour,
    piecesPerSet: line.piecesPerSet,
  };
}

export async function openStockJournal(Recovery = StockRecovery) {
  // Read-only check. Never build or drop indexes here.
  const { toCreate } = await Recovery.diffIndexes();

  if (toCreate.length) throw failure("STOCK_JOURNAL_INDEXES_MISSING");

  // A replay must never reveal another worker's lease.
  const reference = (job) => ({
    _id: job._id,
    status: job.status,
  });

  // Persist the complete intent before any inventory effect.
  async function begin(input) {
    return persist(input);
  }

  // Queue a verified return. No eligible deductions means no journal entry.
  async function beginReturn(snapshot, reason) {
    const plan = await planStockReturn(snapshot, reason, Recovery);

    if (plan === null) return null;

    return persist(plan, snapshot);
  }

  async function persist(input, snapshot) {
    if (
      !Array.isArray(input.lines) ||
      !input.lines.length ||
      input.lines.length > 100
    )
      throw new TypeError("Expected 1 to 100 recovery lines.");

    const job = new Recovery({
      orderId: id(input.orderId),
      orderNumber: input.orderNumber,

      previousId: input.previousId == null ? null : id(input.previousId),

      cycleId: id(input.cycleId),
      type: input.type,
      note: input.note,
      actor: input.actor,
      expectedExpiry: input.expectedExpiry,
      lines: input.lines.map(planLine),

      // Immediately eligible for its first claim.
      nextAttemptAt: new Date(0),
    });

    try {
      await job.save();

      return reference(job);
    } catch (error) {
      if (error.code !== 11000) throw error;

      // An existing operation may be a legitimate retry.
      const saved = await Recovery.findOne({
        orderId: job.orderId,
        type: job.type,
        cycleId: job.cycleId,
      })
        .read("primary")
        .readConcern("majority")
        .lean();

      if (!saved) throw failure("STOCK_RECOVERY_CONFLICT");

      if (intent(saved) === intent(job)) return reference(saved);

      // Only verified releases can share a job across different triggers.
      // The original note, lease, progress and movement IDs stay untouched.
      if (
        !snapshot ||
        job.type !== "order_release" ||
        saved.note === job.note ||
        intent(saved) !== intent({ ...job.toObject(), note: saved.note })
      )
        throw failure("STOCK_RECOVERY_CONFLICT");

      const firstReason = [
        "Payment failed",
        "Hold expired",
        "Order cancelled",
        "Order auto-cancelled",
        "Hold released",
      ].find((why) => saved.note === `${why} (${job.orderNumber})`);

      if (!firstReason) throw failure("STOCK_RECOVERY_CONFLICT");

      // A matching quantity alone cannot authorise the original trigger.
      const verified = await planStockReturn(snapshot, firstReason, Recovery);

      if (!verified || intent(verified) !== intent(saved))
        throw failure("STOCK_RECOVERY_CONFLICT");

      return reference(saved);
    }
  }

  // Use MongoDB time for both the condition and the deadline.
  // Every successful transition advances the journal version.
  function change(filter, fields) {
    return Recovery.findOneAndUpdate(
      {
        status: "pending",
        completedAt: null,

        nextAttemptAt: {
          $type: "date",
        },

        ...filter,
      },
      [
        {
          $set: {
            ...fields,

            __v: {
              $add: ["$__v", 1],
            },

            updatedAt: "$$NOW",
          },
        },
      ],
      {
        new: true,
        updatePipeline: true,
        timestamps: false,

        sort: {
          nextAttemptAt: 1,
          _id: 1,
        },

        writeConcern: {
          w: "majority",
          j: true,
        },
      },
    ).lean();
  }

  // Claim an eligible operation or take over an expired lease.
  function take(filter) {
    return change(
      {
        ...filter,

        __v: {
          $gte: 0,
          $lt: Number.MAX_SAFE_INTEGER,
          $mod: [1, 0],
        },

        $expr: {
          $lte: ["$nextAttemptAt", "$$NOW"],
        },
      },
      {
        leaseToken: new ObjectId(),

        nextAttemptAt: {
          $add: ["$$NOW", LEASE_MS],
        },
      },
    );
  }

  // Only the current worker, holding the current journal
  // version and an unexpired lease, may change its operation.
  async function owned(job, fields) {
    if (
      !Number.isSafeInteger(job.__v) ||
      job.__v < 1 ||
      job.__v >= Number.MAX_SAFE_INTEGER ||
      !job.leaseToken
    )
      throw failure("STOCK_LEASE_LOST");

    const saved = await change(
      {
        _id: id(job._id),
        leaseToken: id(job.leaseToken),
        __v: job.__v,

        $expr: {
          $gt: ["$nextAttemptAt", "$$NOW"],
        },
      },
      fields,
    );

    if (!saved) throw failure("STOCK_LEASE_LOST");

    return saved;
  }

  // Store a short error code without recording sensitive
  // exception messages, credentials or request contents.
  function park(job, code, fields) {
    if (typeof code !== "string" || !/^[A-Z][A-Z0-9_]{0,63}$/.test(code))
      throw new TypeError("Expected a short recovery error code.");

    return owned(job, {
      ...fields,
      leaseToken: "$$REMOVE",
      lastError: code,
    });
  }

  // Release the worker lease and schedule another attempt.
  function retry(job, code, delayMs) {
    if (!Number.isSafeInteger(delayMs) || delayMs < 1 || delayMs > 86_400_000)
      throw new RangeError("Invalid retry delay in milliseconds.");

    return park(job, code, {
      nextAttemptAt: {
        $add: ["$$NOW", delayMs],
      },
    });
  }

  return {
    begin,
    beginReturn,

    claim: (jobId) =>
      take({
        _id: id(jobId),
      }),

    claimNext: () => take({}),

    renew: (job) =>
      owned(job, {
        nextAttemptAt: {
          $add: ["$$NOW", LEASE_MS],
        },
      }),

    retry,

    review: (job, code) =>
      park(job, code, {
        status: "review",
      }),
  };
}
