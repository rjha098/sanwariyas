// FILE: server/models/ShippingRate.js
import mongoose from "mongoose";

// One row per Indian state/UT (scope "india", key = lower-case name) or per country
// (scope "international", key = lower-case country). Seeded demo values are NOT live:
// a rate only charges when it is active AND mode is "rate"; anything else is a manual quote.
const shippingRateSchema = new mongoose.Schema(
  {
    scope: { type: String, enum: ["india", "international"], required: true },
    key: { type: String, required: true, lowercase: true, trim: true },
    name: { type: String, required: true, trim: true },
    mode: { type: String, enum: ["rate", "quote"], default: "quote" },
    active: { type: Boolean, default: false },
    isDemo: { type: Boolean, default: false },

    currency: { type: String, match: /^[A-Z]{3}$/ },
    incrementKg: { type: Number, min: 0.001 },
    volumetricDivisor: { type: Number, min: 1 },
    perPieceCharge: { type: Number, min: 0 },
    baseCharge: { type: Number, default: 0, min: 0 },

    baseWeightKg: { type: Number, default: 1, min: 0.1 },
    perKgCharge: { type: Number, default: 0, min: 0 },
    estimatedDays: { type: String, default: "", trim: true, maxlength: 60 },
    updatedBy: { type: String, default: "" },
  },
  { timestamps: true },
);
shippingRateSchema.index({ scope: 1, key: 1 }, { unique: true });

export default mongoose.model("ShippingRate", shippingRateSchema);
