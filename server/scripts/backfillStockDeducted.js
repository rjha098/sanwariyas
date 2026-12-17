//File: server/scripts/backfillStockDeducted.js 

import "dotenv/config";
import mongoose from "mongoose";
import Order from "../models/Order.js";

const apply = process.argv.includes("--apply");
await mongoose.connect(process.env.MONGODB_URI);
console.log("DB:", mongoose.connection.name);

const filter = { paymentStatus: "paid", stockDeducted: { $exists: false } };
const count = await Order.collection.countDocuments(filter);
console.log(`Paid orders without stockDeducted: ${count}`);

if (apply && count) {
  const r = await Order.collection.updateMany(filter, { $set: { stockDeducted: true } });
  console.log("Updated:", r.modifiedCount);
} else if (!apply) {
  console.log("Dry run. Re-run with --apply to write.");
}
await mongoose.disconnect();

