// FILE: server/services/importGuard.js
import mongoose from "mongoose";
import { acquireLease, collections } from "./combinedImportStore.js";
import { ImportError } from "./combinedImportStage.js";

export async function reserveImport(name) {
  try {
    const connection = mongoose.connection;
    if (connection.readyState !== 1) throw new Error();
    const lease = await acquireLease(collections(connection.db), name);
    return {
      guard: lease.guard,
      async release() {
        await lease.release().catch(() => {
          console.warn(
            "[imports] Unable to release lease. Waiting for expiry.",
          );
        });
      },
    };
  } catch (error) {
    if (error instanceof ImportError) {
      throw Object.assign(new Error("Another import or recovery is running."), {
        statusCode: 409,
      });
    }
    throw Object.assign(
      new Error("Import lock unavailable. Try again later."),
      { statusCode: 503 },
    );
  }
}

// Direct payment callbacks can follow another process through a short sale.
// Never take over a live lease. A worker or importer conflict stays retryable.
export async function reservePaidSale(mayWait) {
  const name = "paid-stock-sale";
  const db = mongoose.connection.db;
  try {
    return await reserveImport(name);
  } catch (busy) {
    if (busy?.statusCode !== 409 || typeof mayWait !== "function") throw busy;
    let owner;
    // At most 860 ms of backoff. Poll read-only until the owner has left.
    for (const delay of [0, 20, 40, 80, 160, 240, 320]) {
      if (delay) await new Promise(resolve => setTimeout(resolve, delay));
      if (mongoose.connection.db !== db || !mayWait()) throw busy;
      const lock = await db.collection("combinedImportLocks").findOne(
        { _id: "catalogue-import" },
        { projection: { jobId: 1, owner: 1 }, readPreference: "primary", maxTimeMS: 250 },
      );
      if (mongoose.connection.db !== db || !mayWait()) throw busy;
      // Acquisition still goes through the original atomic lock and guard.
      if (!lock) return reserveImport(name);
      if (lock.jobId !== name || typeof lock.owner !== "string" || !lock.owner ||
          (owner !== undefined && owner !== lock.owner)) throw busy;
      owner = lock.owner;
    }
    throw busy;
  }
}

// Only for operations that await every write before returning.
export async function guardInventoryImport(write) {
  const lease = await reserveImport("inventory-import");
  try {
    await lease.guard();
    return await write();
  } finally {
    await lease.release();
  }
}

// Additional protection for the existing product image cleanup paths.
// The combined importer's separate orphan cleanup still requires exclusive maintenance.
export async function retainImportImage(url) {
  if (typeof url !== "string" || !url || url.includes("/products/shared/"))
    return true;
  if (mongoose.connection.readyState !== 1) return true;
  try {
    const store = collections(mongoose.connection.db);
    const projection = { _id: 1 };
    const found = (collection, filter) =>
      collection.findOne(filter, { projection });
    const snapshots = [
      "forward.before",
      "forward.after",
      "rollback.before",
      "rollback.after",
    ];
    const fields = ["image", "images", "colourImages.images"];
    const checks = await Promise.all([
      found(mongoose.connection.db.collection("lookbookinquiries"), { "items.image": url }),
      found(mongoose.connection.db.collection("lookbooks"), {
        $or: ["image","full","display","thumb"].map(field => ({ [field]: url })),
      }),
      found(mongoose.connection.db.collection("blogs"), { $or: [
        { featuredImage: url }, { bannerImage: url },
        { content: new RegExp(url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) },
      ] }),
      found(store.products, { $or: fields.map((key) => ({ [key]: url })) }),
      found(store.orders, { "items.image": url }),
      found(store.quotes, { "checkoutItems.image": url }),
      found(store.batches, { "products.colourImagesBefore.images": url }),
      found(store.images, { url }),
      found(store.entries, {
        $or: snapshots.flatMap((prefix) =>
          fields.map((key) => ({ [prefix + "." + key]: url })),
        ),
      }),
      found(store.locks, {
        jobId: /^[a-f0-9]{64}$/,
        $expr: { $gt: ["$until", "$$NOW"] },
      }),
    ]);
    return checks.some(Boolean);
  } catch {
    return true;
  }
}
