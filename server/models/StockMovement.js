// FILE: server/models/StockMovement.js
// Append-only history of every stock change (who, when, why, before → after).

import mongoose from "mongoose";

export const MOVEMENT_TYPES = [
  "import", // created / updated through CSV product import
  "order_cancel", // stock put back because an order was cancelled
  "manual_set", // admin typed an exact quantity
  "manual_adjust", // admin added / removed a quantity
  "csv_set", // CSV stock update (exact quantity)
  "csv_adjust", // CSV stock update (+/- quantity)
  "order_sale", // paid order deducted stock
  "zoho_sync", // stock copied from Zoho Inventory
  "colour_set", // admin typed an exact number of sets for one colour
  "colour_adjust", // admin added / removed sets for one colour
  "set_import", // Excel set + colour stock import
  "order_reserve", // sets held for an unpaid order
  "order_release", // held sets returned (payment failed / order cancelled / hold expired)
  "set_import_rollback", // an Excel import was rolled back
];

const stockMovementSchema = new mongoose.Schema(
  {
    product: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Product",
      required: true,
      index: true,
    },
    sku: { type: String, default: "", index: true },
    productName: { type: String, default: "" },
    type: { type: String, enum: MOVEMENT_TYPES, required: true },
    before: { type: Number, default: null },
    after: { type: Number, default: null },
    change: { type: Number, default: 0 },
    colour: { type: String, default: "" },
    setId: { type: String, default: "" },
    unit: { type: String, enum: ["pieces", "sets"], default: "pieces" },
    note: { type: String, default: "", maxlength: 300 },
    actor: { type: String, default: "system" },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

stockMovementSchema.index({ createdAt: -1 });

export default mongoose.model("StockMovement", stockMovementSchema);
