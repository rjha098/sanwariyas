// FILE: server/scripts/purgeProducts.js
//
// DANGEROUS. Deletes the whole product catalogue.
//   node scripts/purgeProducts.js                         -> DRY RUN
//   node scripts/purgeProducts.js --confirm --db=<name>   -> really deletes
//
// Safety: needs --db=<exact database name>; refuses when NODE_ENV=production
// unless --allow-production; stock history kept unless --include-history;
// images used by ORDERS or other products are never deleted.
import "../config/env.js";
import fs from "fs/promises";
import path from "path";
import mongoose from "mongoose";
import Product from "../models/Product.js";
import Order from "../models/Order.js";
import StockMovement from "../models/StockMovement.js";
import { deleteByUrls, isR2Configured } from "../services/r2Service.js";

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const arg = (n) => (args.find((a) => a.startsWith(`${n}=`)) || "").split("=")[1] || "";

const confirm = flag("--confirm");
const allowProd = flag("--allow-production");
const includeHistory = flag("--include-history");
const typedDb = arg("--db");

const uri = process.env.MONGODB_URI || "mongodb://localhost:27017/clothing_business";
await mongoose.connect(uri);
const dbName = mongoose.connection.name;
const host = mongoose.connection.host;

console.log(`Connected to database   : ${dbName}  (host: ${host})`);
console.log(`NODE_ENV                : ${process.env.NODE_ENV || "(not set)"}`);

const products = await Product.find({}).select("name image images").lean();
const imageUrls = products.flatMap((p) => [p.image, ...(p.images || [])]).filter(Boolean);
const orderImages = new Set((await Order.distinct("items.image")).filter(Boolean));
const orderCount = await Order.countDocuments({});

const deletable = [...new Set(imageUrls)].filter((u) => !orderImages.has(u));
const keptForOrders = [...new Set(imageUrls)].length - deletable.length;
const localImages = deletable.filter((u) => u.startsWith("/uploads/"));
const remoteImages = deletable.filter((u) => /^https?:\/\//.test(u));

console.log(`Products found          : ${products.length}`);
console.log(`Orders in DB (kept)     : ${orderCount}`);
console.log(`Local images to delete  : ${localImages.length}`);
console.log(`Remote urls to consider : ${remoteImages.length} (only your own R2 files are deleted)`);
console.log(`Images kept (in orders) : ${keptForOrders}`);
console.log(`Stock history           : ${includeHistory ? "WILL BE DELETED (--include-history)" : "kept"}`);
console.log(`R2 configured           : ${isR2Configured() ? "yes" : "no"}`);

const stop = async (msg) => {
  console.log(`\n${msg}`);
  await mongoose.disconnect();
  process.exit(0);
};

if (!confirm) await stop(`DRY RUN — nothing deleted.\nTo delete: node scripts/purgeProducts.js --confirm --db=${dbName}`);
if (process.env.NODE_ENV === "production" && !allowProd) await stop("REFUSED: NODE_ENV=production. Add --allow-production only if you are absolutely sure.");
if (typedDb !== dbName) await stop(`REFUSED: type the database name to confirm:  --db=${dbName}`);

const uploadsRoot = path.resolve(process.cwd(), "uploads");
let removedFiles = 0;
for (const url of localImages) {
  try {
    const filePath = path.resolve(process.cwd(), url.replace(/^\/+/, ""));
    if (!filePath.startsWith(uploadsRoot + path.sep)) continue; // never leave /uploads
    await fs.unlink(filePath);
    removedFiles++;
  } catch {}
}
const r2Removed = await deleteByUrls(remoteImages);
const movements = includeHistory ? await StockMovement.deleteMany({}) : { deletedCount: 0 };
const result = await Product.deleteMany({});

console.log(`\nDeleted products        : ${result.deletedCount}`);
console.log(`Deleted stock history   : ${movements.deletedCount}`);
console.log(`Deleted local images    : ${removedFiles}`);
console.log(`Deleted R2 images       : ${r2Removed}`);
await mongoose.disconnect();