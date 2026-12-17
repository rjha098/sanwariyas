// FILE: server/services/combinedImportJournal.js
// ACTION: NEW
import mongoose from "mongoose";
import { isDeepStrictEqual } from "node:util";
import { combinedStockReady } from "../utils/combinedImportPlan.js";
import { digest, durable, reserveIds } from "./combinedImportStore.js";
import {
  hasHold,
  safeCombinedWrite,
  prepareProduct,
  prepareRollback,
} from "./combinedImportProducts.js";
import { requireImport } from "./combinedImportStage.js";

const same = (a, b) => digest(a) === digest(b);
const eventId = (parts) =>
  new mongoose.Types.ObjectId(digest(parts).slice(0, 24));
const conflict =
  "Product, stock or set IDs changed after preview. Check this SKU again.";

async function append(collection, doc) {
  try {
    await collection.insertOne(doc, durable);
  } catch (error) {
    if (
      error.code !== 11000 ||
      !same(await collection.findOne({ _id: doc._id }), doc)
    )
      throw error;
  }
}

async function history(store, job, op, undo) {
  const p = op.after ?? op.before;
  const action = undo ? "set_import_rollback" : "set_import";
  const key = [job._id, p.sku, action];
  for (const m of op.movements) {
    await append(store.moves, {
      _id: eventId([...key, m.setId, m.colour]),
      product: p._id,
      sku: p.sku,
      productName: p.name,
      type: action,
      unit: "sets",
      ...m,
      change: (m.after ?? 0) - (m.before ?? 0),
      note: (undo ? "Combined rollback " : "Combined import ") + job._id,
      actor: job.actor,
      createdAt: op.time,
    });
  }
  await append(store.audits, {
    _id: eventId(key),
    actor: job.actor,
    actorRole: "admin",
    action,
    entityType: "Product",
    entityId: String(p._id),
    entityLabel: p.sku,
    before: { stock: op.before?.stock ?? null, digest: digest(op.before) },
    after: { stock: op.after?.stock ?? null, digest: digest(op.after) },
    meta: { jobId: job._id, changes: op.movements, conflicts: op.conflicts },
    createdAt: op.time,
  });
}

// Compare the complete saved BSON document, including nested stock, in the write.
// The lease deadline is checked by MongoDB at execution time on existing rows.
async function apply(store, op, guard) {
  const { before, after } = op;
  const until = await guard();
  if (!before) {
    await store.products.insertOne(after, durable);
    return true;
  }
  const filter = {
    _id: before._id,
    stockReceipt: { $exists: false },
    stockVersion: before.stockVersion ?? { $exists: false },
    $expr: {
      $and: [
        { $lt: ["$$NOW", until] },
        { $eq: ["$$ROOT", { $literal: before }] },
      ],
    },
  };
  if (!after)
    return (await store.products.deleteOne(filter, durable)).deletedCount === 1;
  return (
    (await store.products.replaceOne(filter, after, durable)).matchedCount === 1
  );
}

async function prepare(ctx, group, index) {
  const { stage, store, job, upload, catalogue } = ctx;
  const { sku, changes } = group;
  const before = catalogue.current.get(sku) ?? null;
  const reserved = catalogue.reservedIdsBySku.get(sku);
  if (
    !combinedStockReady(before) ||
    digest(before) !== stage.fingerprints[index] ||
    changes.newSets.some((s) => reserved?.has(s.setId))
  )
    return { skip: true, conflicts: [conflict] };
  if (
    changes.stockChanges.some((m) => m.action === "update") &&
    catalogue.activeReservations.has(sku)
  ) {
    return {
      skip: true,
      conflicts: ["Active order reservation. Stock overwrite skipped."],
    };
  }
  const slug = changes.fields.slug;
  if (
    slug &&
    (await store.products.findOne({ slug, _id: { $ne: before?._id ?? null } }))
  ) {
    return { skip: true, conflicts: ["Another product now owns this slug."] };
  }
  let photos;
  try {
    photos = await upload(changes);
  } catch {
    return { failed: "Image processing or upload failed. Product unchanged." };
  }
  let op;
  try {
    op = prepareProduct(before, changes, photos);
  } catch {
    return { failed: "Product validation failed. Product unchanged." };
  }
  if (Buffer.byteLength(JSON.stringify(op)) > 6500000) {
    return { failed: "This SKU is too large for a safe rollback journal." };
  }
  return op;
}

export async function processEntry(ctx, entry, group, index) {
  const { store, job, guard } = ctx;
  const undo = job.direction === "rollback";
  const field = undo ? "reverse" : "state";
  const operation = undo ? "rollback" : "forward";
  const message = undo ? "rollbackIssues" : "issues";
  let state = entry[field] ?? "pending";
  if (!["pending", "prepared", "applied"].includes(state)) return;
  if (undo && entry.state !== "completed") return;
  async function save(next, data = {}) {
    await guard();
    const filter = {
      _id: entry._id,
      [field]: entry[field] ?? { $exists: false },
    };
    const patch = { [field]: next, ...data };
    const result = await store.entries.updateOne(
      filter,
      { $set: patch },
      durable,
    );
    requireImport(
      result.matchedCount === 1,
      "Journal changed. Resume required.",
    );
    Object.assign(entry, patch);
    state = next;
  }
  const skip = (issues) => save("skipped", { [message]: issues });
  const fresh = state === "pending";
  if (fresh) {
    const op = undo
      ? await prepareRollback(store, entry.forward, job._id)
      : await prepare(ctx, group, index);
    if (op.skip) return skip(op.conflicts);
    if (op.failed) return save("failed", { [message]: [op.failed] });
    await save("prepared", { [operation]: op });
  }
  const op = entry[operation];
  if (state === "prepared") {
    const p = op.after ?? op.before;
    let applied = false;
    if (!fresh) {
      const current = await store.products.findOne({ _id: p._id });
      if (op.after && isDeepStrictEqual(current, op.after)) applied = true;
      else if (!isDeepStrictEqual(current, op.before)) {
        return save("review", {
          [message]: [
            "Uncertain write followed by activity. Manual review required.",
          ],
        });
      }
    }
    if (!applied) {
      if (!safeCombinedWrite(op.before, op.after, undo, entry.forward))
        return save("review", {
          [message]: ["Prepared stock version or receipt needs manual review."],
        });
      if (undo) {
        const check = await prepareRollback(store, entry.forward, job._id);
        if (
          check.skip ||
          !isDeepStrictEqual(check.before, op.before) ||
          !same(check.movements, op.movements)
        ) {
          return skip(["New activity detected before rollback."]);
        }
      } else {
        await guard();
        await reserveIds(
          store,
          entry.sku,
          p._id,
          p.setConfigs.map((s) => s.setId),
          job._id,
        );
      }
      const stockWrite = op.before && (!op.after || op.movements.length ||
        op.before.stockVersion !== op.after.stockVersion);
      if (stockWrite && (await hasHold(store, p._id))) {
        return skip(["Active order reservation. Stock write skipped."]);
      }
      try {
        if (!(await apply(store, op, guard))) return skip([conflict]);
      } catch (error) {
        if (error.code === 11000) return skip(["SKU or slug conflict."]);
        if (error.code === 121)
          return save("failed", {
            [message]: ["Database rejected this product."],
          });
        // Unknown write outcome: retain the prepared entry for reconciliation.
        throw error;
      }
    }
    await save("applied");
  }
  // Never publish a success before every deterministic event is durable.
  await history(store, job, op, undo);
  await save("completed", { [message]: op.conflicts });
}
