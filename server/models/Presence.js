import mongoose from "mongoose";

// Each row is one visible tab or a short-lived leave marker. Mongo TTL deletion
// can lag, so reads also check expiresAt. No names, addresses or raw IDs.
const schema = new mongoose.Schema({
  _id: String,
  viewer: String,
  kind: String,
  slug: String,
  sequence: Number,
  active: Boolean,
  expiresAt: { type: Date, required: true, expires: 0 },
}, { versionKey: false });

export default mongoose.model("Presence", schema);
