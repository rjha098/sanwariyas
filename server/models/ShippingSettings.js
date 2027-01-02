// FILE: server/models/ShippingSettings.js
import mongoose from "mongoose";

// Keep the existing enabled flag for India. The export payment gate is separate.
const shippingSettingsSchema = new mongoose.Schema(
  {
    _id: { type: String, default: "default" },
    enabled: { type: Boolean, default: false },
    internationalEnabled: { type: Boolean, default: false },
    updatedBy: { type: String, default: "" },
  },
  { timestamps: true },
);

export default mongoose.model("ShippingSettings", shippingSettingsSchema);
