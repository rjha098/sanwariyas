// FILE: server/models/ShippingSettings.js
import mongoose from "mongoose";

// Single document (_id "default"). `enabled` is the master switch: while false the store behaves
// exactly as before (no shipping charge, no quote needed) so nothing changes until an admin
// has reviewed the rates and switched shipping on.
const shippingSettingsSchema = new mongoose.Schema(
  {
    _id: { type: String, default: "default" },
    enabled: { type: Boolean, default: false },
    defaultPieceWeightGrams: { type: Number, default: 300, min: 1 },
    slabKg: { type: Number, default: 0.5, min: 0.1 },
    quoteValidityDays: { type: Number, default: 7, min: 1, max: 90 },
    updatedBy: { type: String, default: "" },
  },
  { timestamps: true },
);

export default mongoose.model("ShippingSettings", shippingSettingsSchema);
