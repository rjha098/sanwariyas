// FILE: server/models/OrderAccessToken.js
// Secure "view my order" links sent by email. Only a SHA-256 hash of the token is stored, so a
// database leak does not expose working links. Expired rows are removed automatically.

import mongoose from "mongoose";

const orderAccessTokenSchema = new mongoose.Schema(
  {
    tokenHash: { type: String, required: true, unique: true },
    order: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Order",
      required: true,
      index: true,
    },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
orderAccessTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export default mongoose.model("OrderAccessToken", orderAccessTokenSchema);
