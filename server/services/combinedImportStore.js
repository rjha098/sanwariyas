// FILE: server/services/combinedImportStore.js
// ACTION: NEW
import { skuKey, cleanText } from "../utils/combinedImportRules.js";
import { normaliseSetId } from "../utils/setRules.js";
import { blockedProducts } from "./combinedImportHolds.js";
import {
  ImportError,
  randomId,
  requireImport,
  sha,
} from "./combinedImportStage.js";

export const digest = (value) => sha(JSON.stringify(value ?? null));
export const durable = { writeConcern: { w: "majority", j: true } };
export const entryRange = (id) => ({ _id: { $gte: id + ":", $lt: id + ";" } });
export const entryId = (id, i) => id + ":" + String(i).padStart(5, "0");

export function collections(db) {
  return {
    db,
    products: db.collection("products"),
    orders: db.collection("orders"),
    quotes: db.collection("shippingquotes"),
    batches: db.collection("setimportbatches"),
    moves: db.collection("stockmovements"),
    audits: db.collection("auditlogs"),
    jobs: db.collection("combinedImportJobs"),
    entries: db.collection("combinedImportEntries"),
    locks: db.collection("combinedImportLocks"),
    images: db.collection("combinedImportImages"),
    ids: db.collection("combinedImportSetIds"),
  };
}

export async function verifyDatabase(connection) {
  requireImport(connection.readyState === 1, "Database unavailable.");
  const db = connection.db;
  await db.command({ ping: 1 }, { timeoutMS: 5000 });
  const hello = await db.command({ hello: 1 }, { timeoutMS: 5000 });
  requireImport(
    hello.isWritablePrimary && !hello.setName && hello.msg !== "isdbgrid",
    "Confirm a writable standalone MongoDB database before importing.",
  );
  const indexes = await db.collection("products").indexes();
  for (const key of ["sku", "slug"]) {
    requireImport(
      indexes.some(
        (i) =>
          i.unique &&
          !i.partialFilterExpression &&
          Object.keys(i.key).length === 1 &&
          i.key[key] === 1,
      ),
      `Missing unique Product ${key} index.`,
    );
  }
  return collections(db);
}

const lockId = "catalogue-import";
const leaseMs = 90000;
export async function acquireLease(store, jobId) {
  const owner = randomId();
  const { locks } = store;
  const busy = "Another import or recovery is running.";
  const renewal = [
    { $set: { owner, jobId, until: { $add: ["$$NOW", leaseMs] } } },
  ];
  const insert = () => locks.insertOne(
    { _id: lockId, owner, jobId, until: new Date(Date.now() + leaseMs) },
    durable,
  );
  const replaceExpired = () => locks.updateOne(
    { _id: lockId, $expr: { $lte: ["$until", "$$NOW"] } },
    renewal,
    { ...durable, upsert: false },
  );
  try {
    if (jobId === "review-pieces") {
      // An idle review can claim the unique lock in one majority write.
      // Only an actual duplicate allows an atomic, server-timed expiry check.
      try {
        await insert();
      } catch (error) {
        if (error.code !== 11000) throw error;
        if (!(await replaceExpired()).matchedCount) throw new ImportError(busy);
      }
    } else if (!(await replaceExpired()).matchedCount) {
      await insert();
    }
  } catch (error) {
    if (error.code === 11000) throw new ImportError(busy);
    throw error;
  }
  let lost = false;
  const filter = { _id: lockId, owner, $expr: { $gt: ["$until", "$$NOW"] } };
  const expired = "Import lock expired. Resume the interrupted job.";
  async function guard() {
    requireImport(!lost, expired);
    const lock = await locks.findOne(filter);
    requireImport(lock && !lost, expired);
    return lock.until;
  }
  const timer = setInterval(async () => {
    try {
      if (!(await locks.updateOne(filter, renewal, durable)).matchedCount)
        lost = true;
    } catch {
      lost = true;
    }
  }, leaseMs / 3).unref();
  return {
    owner,
    guard,
    async release() {
      clearInterval(timer);
      lost = true;
      await locks.deleteOne({ _id: lockId, owner }, durable);
    },
  };
}

export async function stillRunning(store, job) {
  return Boolean(
    await store.locks.findOne({
      _id: lockId,
      owner: job.owner,
      jobId: job._id,
      $expr: { $gt: ["$until", "$$NOW"] },
    }),
  );
}

export async function reserveIds(store, sku, product, setIds, jobId) {
  for (const setId of new Set(setIds.map(normaliseSetId))) {
    const _id = sku + ":" + setId;
    await store.ids.updateOne(
      { _id },
      {
        $setOnInsert: { sku, setId, product, jobId, createdAt: new Date() },
      },
      { ...durable, upsert: true },
    );
  }
}

export function imageUrls(p) {
  return [
    p.image,
    ...(p.images ?? []),
    ...(p.colourImages ?? []).flatMap((c) => c.images ?? []),
  ].filter((url) => typeof url === "string" && url);
}

// One narrow scan also catches non-canonical legacy spellings and slug-only owners.
// Fetch the full documents only for matching SKUs, in bounded chunks.
export async function catalogue(store, skus, includeUrls = false) {
  const products = [],
    targets = [],
    urls = new Set();
  const projection = { sku: 1, slug: 1 };
  if (includeUrls)
    Object.assign(projection, { image: 1, images: 1, colourImages: 1 });
  for await (const p of store.products.find({}, { projection })) {
    if (includeUrls) for (const url of imageUrls(p)) urls.add(url);
    if (p.sku && skus.has(skuKey(p.sku))) targets.push(p._id);
    else if (p.slug) products.push({ slug: cleanText(p.slug) });
  }
  const byId = new Map(),
    current = new Map();
  for (let i = 0; i < targets.length; i += 250) {
    const query = { _id: { $in: targets.slice(i, i + 250) } };
    for await (const p of store.products.find(query)) {
      const sku = skuKey(p.sku);
      byId.set(String(p._id), sku);
      current.set(sku, current.has(sku) ? null : p);
      products.push(p);
    }
  }

  const held = new Set(),
    reserved = new Map();
  function remember(sku, id) {
    if (!skus.has(sku) || !id) return;
    if (!reserved.has(sku)) reserved.set(sku, new Set());
    reserved.get(sku).add(normaliseSetId(id));
  }
  function historical(row, id = row.setId) {
    remember(byId.get(String(row.product)), id);
    if (row.sku) remember(skuKey(row.sku), id);
  }
  for await (const r of store.ids.find(
    {},
    { projection: { sku: 1, setId: 1, product: 1 } },
  ))
    historical(r);
  for await (const r of store.moves.find(
    { setId: { $gt: "" } },
    { projection: { sku: 1, product: 1, setId: 1 } },
  ))
    historical(r);
  for await (const batch of store.batches.find(
    {},
    { projection: { changes: 1, products: 1 } },
  )) {
    for (const row of batch.changes ?? []) historical(row);
    for (const p of batch.products ?? []) {
      for (const id of p.createdSets ?? []) historical(p, id);
      for (const c of [...(p.createdColours ?? []), ...(p.sizesBefore ?? [])])
        historical(p, c.setId);
    }
  }
  if (targets.length) {
    const blocked = await blockedProducts(store, targets, (item) => {
      remember(byId.get(String(item.product)), item.setId);
    });
    for (const id of blocked) held.add(byId.get(id));

    for await (const quote of store.quotes.find(
      {},
      { projection: { checkoutItems: 1 } },
    )) {
      for (const item of quote.checkoutItems ?? [])
        remember(byId.get(String(item.productId)), item.setId);
    }
  }
  return {
    products,
    current,
    urls,
    activeReservations: held,
    reservedIdsBySku: reserved,
  };
}
