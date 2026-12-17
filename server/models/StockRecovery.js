// server/models/StockRecovery.js
import mongoose from "mongoose";
import { colourKey } from "../utils/setRules.js";

const { Schema } = mongoose;
const oid = Schema.Types.ObjectId;

const positive = (n) => Number.isSafeInteger(n) && n > 0;

const fixedId = () => ({
  type: oid,
  required: true,
  immutable: true,
});

const types = ["order_reserve", "order_release", "order_sale", "order_cancel"];

const lineSchema = new Schema(
  {
    product: {
      ...fixedId(),
      ref: "Product",
    },

    movementId: fixedId(),

    sourceMovementId: {
      type: oid,
      immutable: true,
    },

    unit: {
      type: String,
      required: true,
      enum: ["pieces", "sets"],
      immutable: true,
    },

    quantity: {
      type: Number,
      required: true,
      validate: positive,
      immutable: true,
    },

    setId: {
      type: String,
      default: "",
      immutable: true,
    },

    colour: {
      type: String,
      default: "",
      immutable: true,
    },

    piecesPerSet: {
      type: Number,
      validate: positive,
      immutable: true,
    },

    // recorded = movement verified.
    // done = receipt also cleared.
    phase: {
      type: String,
      required: true,
      default: "pending",
      enum: ["pending", "recorded", "done", "skipped"],
    },

    appliedVersion: {
      type: Number,
      validate: positive,
    },

    skipReason: {
      type: String,
      enum: ["untracked", "missing", "short", "aborted"],
    },
  },
  {
    _id: false,
    id: false,
    strict: "throw",
  },
);

const schema = new Schema(
  {
    orderId: {
      ...fixedId(),
      ref: "Order",
    },

    orderNumber: {
      type: String,
      required: true,
      immutable: true,
    },

    previousId: {
      type: oid,
      default: null,
      immutable: true,
    },

    cycleId: fixedId(),

    type: {
      type: String,
      required: true,
      enum: types,
      immutable: true,
    },

    note: {
      type: String,
      required: true,
      maxlength: 300,
      immutable: true,
    },

    actor: {
      type: String,
      required: true,
      immutable: true,
    },

    expectedExpiry: {
      type: Date,
      immutable: true,
    },

    lines: {
      type: [lineSchema],
      required: true,
      default: undefined,
    },

    status: {
      type: String,
      required: true,
      default: "pending",
      enum: ["pending", "review", "done"],
    },

    // While leased, the next eligible time is the lease deadline.
    nextAttemptAt: {
      type: Date,
      required: true,
      default: Date.now,
    },

    leaseToken: {
      type: oid,
    },

    lastError: {
      type: String,
      maxlength: 500,
    },

    completedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
    strict: "throw",
    optimisticConcurrency: true,
    writeConcern: {
      w: "majority",
      j: true,
    },
  },
);

schema.pre("validate", function () {
  const fail = (why) => {
    this.invalidate("lines", why);
  };

  if (!this.lines?.length || this.lines.length > 100)
    return fail("Expected 1 to 100 merged stock lines.");

  if (this.previousId && String(this.previousId) === String(this._id))
    this.invalidate("previousId", "An operation cannot follow itself.");

  const credit = this.type === "order_release" || this.type === "order_cancel";

  const hold = this.type === "order_reserve" || this.type === "order_release";

  const ids = new Set();
  const targets = new Set();

  for (const line of this.lines) {
    if (!line || !line.product || !line.movementId)
      return fail("Missing line identity.");

    if (!positive(line.quantity)) return fail("Invalid stock quantity.");

    if (credit ? !line.sourceMovementId : line.sourceMovementId !== undefined)
      return fail(
        "Supply a source movement only for a release or cancellation.",
      );

    for (const id of [line.movementId, line.sourceMovementId]) {
      if (!id) continue;

      if (ids.has(String(id))) return fail("Repeated movement ID.");

      ids.add(String(id));
    }

    const sets = line.unit === "sets";

    if (hold && !sets) return fail("Holds and releases require sets.");

    if (sets) {
      if (
        !line.setId?.trim() ||
        !line.colour?.trim() ||
        line.setId !== line.setId.trim() ||
        line.colour !== line.colour.trim() ||
        !positive(line.piecesPerSet) ||
        !positive(line.quantity * line.piecesPerSet)
      )
        return fail("Invalid set details or piece total.");
    } else if (
      line.setId !== "" ||
      line.colour !== "" ||
      line.piecesPerSet !== undefined
    ) {
      return fail("Piece lines cannot carry set details.");
    }

    const key = JSON.stringify([
      String(line.product),
      line.setId.toUpperCase(),
      colourKey(line.colour),
    ]);

    if (targets.has(key)) return fail("Repeated stock target.");

    targets.add(key);

    const applied = line.phase === "recorded" || line.phase === "done";

    if (
      applied
        ? !positive(line.appliedVersion)
        : line.appliedVersion !== undefined
    )
      return fail("Applied version does not match line progress.");

    if (
      line.phase === "skipped"
        ? credit || !line.skipReason
        : line.skipReason !== undefined
    )
      return fail("Only undeducted lines may be skipped, with a reason.");

    if (this.isNew && line.phase !== "pending")
      return fail("New lines must start pending.");

    if (this.status === "done" && !["done", "skipped"].includes(line.phase))
      return fail("Unfinished recovery line.");
  }

  if ((this.status === "done") !== (this.completedAt != null))
    this.invalidate(
      "completedAt",
      "Only completed operations need a completion time.",
    );

  if (this.status !== "pending" && this.leaseToken != null)
    this.invalidate(
      "leaseToken",
      "Release the lease before review or completion.",
    );
});

// Reuse the same cycle for retries, regardless of the release reason.
schema.index({ orderId: 1, type: 1, cycleId: 1 }, { unique: true });

// Permit only one unfinished recovery operation per order.
schema.index(
  { orderId: 1 },
  {
    unique: true,
    partialFilterExpression: {
      completedAt: null,
    },
  },
);

// Each planned stock movement has a stable identity.
schema.index({ "lines.movementId": 1 }, { unique: true });

// Prevent separate recovery operations from returning
// the same original deduction twice.
schema.index(
  { "lines.sourceMovementId": 1 },
  {
    unique: true,
    partialFilterExpression: {
      "lines.sourceMovementId": {
        $type: "objectId",
      },
    },
  },
);

// Find pending operations eligible for recovery.
schema.index({
  status: 1,
  nextAttemptAt: 1,
  _id: 1,
});

// Find unfinished operations affecting a product.
schema.index(
  { "lines.product": 1 },
  {
    partialFilterExpression: {
      completedAt: null,
    },
  },
);

// Cleanup candidates only.
// Age alone cannot prove it is safe to forget a return.
schema.index(
  { status: 1, completedAt: 1, _id: 1 },
  {
    partialFilterExpression: {
      status: "done",
    },
  },
);

export default mongoose.model("StockRecovery", schema);
