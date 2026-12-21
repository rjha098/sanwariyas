// FILE: server/models/ShippingQuote.js
import mongoose from "mongoose";

const shippingQuoteSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    status: {
      type: String,
      enum: ["requested", "quoted", "approved", "rejected", "expired", "used"],
      default: "requested",
      index: true,
    },
    // Fingerprint of the cart lines + destination. A quote is only valid for this exact cart.
    checkoutId: String,
    calculation: { type: mongoose.Schema.Types.Mixed, default: undefined },
    noticePending: { type: Boolean, select: false },
    signature: { type: String, required: true, index: true },
    destination: {
      country: { type: String, required: true },
      state: { type: String, default: "" },
      city: { type: String, default: "" },
      pincode: { type: String, default: "" },
    },
    lines: [
      {
        name: String,
        colour: String,
        sets: Number,
        pieces: Number,
        _id: false,
      },
    ],

    checkoutItems: {
      type: [mongoose.Schema.Types.Mixed],
      default: undefined,
    },
    shippingAddressId: {
      type: mongoose.Schema.Types.ObjectId,
    },
    totalPieces: { type: Number, default: 0 },

    totalWeightKg: { type: Number, default: 0 },
    customerNote: { type: String, default: "", maxlength: 500 },

    // Filled in by an admin.
    amount: { type: Number, min: 0 },
    currency: { type: String, default: "INR" },
    amountInr: { type: Number, min: 0 }, // what the customer is actually charged (Cashfree charges INR)
    estimatedDays: { type: String, default: "", maxlength: 60 },
    adminNote: { type: String, default: "", maxlength: 500 },
    quotedBy: { type: String, default: "" },
    quotedAt: { type: Date },
    validUntil: { type: Date },
    approvedAt: { type: Date },
    orderId: { type: mongoose.Schema.Types.ObjectId, ref: "Order" },
  },
  { timestamps: true },
);

shippingQuoteSchema.index({ userId: 1, checkoutId: 1 }, {
  unique: true, partialFilterExpression: { checkoutId: { $type: "string" } },
});
shippingQuoteSchema.index({ userId: 1, noticePending: 1 }, {
  partialFilterExpression: { noticePending: true },
});

export default mongoose.model("ShippingQuote", shippingQuoteSchema);
