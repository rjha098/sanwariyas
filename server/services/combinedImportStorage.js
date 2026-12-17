// FILE: server/services/combinedImportStorage.js
// ACTION: NEW
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  fileHash,
  randomId,
  requireImport,
  sha,
  validId,
} from "./combinedImportStage.js";
import { durable } from "./combinedImportStore.js";

const keyFor = (hash) => `products/shared/${hash}.webp`;
const maxOutput = 30 * 1024 ** 2;
export async function checkStorage(r2) {
  requireImport(
    r2.isR2Configured() && !r2.getMissingR2Env().length,
    "R2 configuration is incomplete.",
  );
  const key = keyFor("0".repeat(64));
  const url = new URL(r2.publicUrlForKey(key));
  requireImport(
    url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      r2.keyFromPublicUrl(url.href) === key,
    "Invalid R2 public URL.",
  );
  await r2.r2ObjectExists(key);
}

async function matches(r2, dir, key, hash) {
  const path = join(dir, "verify-" + randomId());
  try {
    await r2.downloadR2File(key, path);
    return (await fileHash(path, maxOutput)) === hash;
  } finally {
    await rm(path, { force: true });
  }
}

export function uploadSession(store, job, stage, urls, r2, config, guard) {
  const candidates = new Map(),
    cache = new Map();
  const images = new Map(stage.images.map((i) => [i.name, i]));
  for (const url of urls) {
    const key = r2.keyFromPublicUrl(url);
    const match = key?.match(
      /^(?:[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*\/)+([a-f0-9]{12}|[a-f0-9]{64})\.webp$/,
    );
    if (!match || r2.publicUrlForKey(key) !== url) continue;
    if (!candidates.has(match[1])) candidates.set(match[1], new Set());
    candidates.get(match[1]).add(key);
  }

  async function resolve({ hash, legacy }) {
    requireImport(validId(hash), "Invalid image digest.");
    const { dir } = stage;
    for (const suffix of [hash, legacy]) {
      for (const key of candidates.get(suffix) ?? []) {
        if (
          (await r2.r2ObjectExists(key)) &&
          (await matches(r2, dir, key, hash))
        ) {
          return r2.publicUrlForKey(key);
        }
      }
    }
    const key = keyFor(hash);
    const url = r2.publicUrlForKey(key);
    if (await r2.r2ObjectExists(key)) {
      requireImport(
        await matches(r2, dir, key, hash),
        "Stored image content differs.",
      );
      return url;
    }
    const data = await readFile(join(dir, hash));
    requireImport(
      data.length <= maxOutput && sha(data) === hash,
      "Staged image changed.",
    );
    const _id = job._id + ":" + hash;
    await guard();
    await store.images.updateOne(
      { _id },
      {
        $setOnInsert: {
          jobId: job._id,
          key,
          hash,
          url,
          createdAt: new Date(),
          state: "pending",
        },
      },
      { ...durable, upsert: true },
    );
    await guard();
    requireImport(
      (await r2.uploadBuffer(key, data, "image/webp")) === url,
      "Image upload failed.",
    );
    await store.images.updateOne(
      { _id, state: "pending" },
      { $set: { state: "uploaded", uploadedAt: new Date() } },
      durable,
    );
    return url;
  }

  async function photo(name) {
    const image = images.get(name);
    requireImport(image, "Missing processed image.");
    if (!cache.has(image.hash)) {
      cache.set(
        image.hash,
        resolve(image).catch((error) => {
          cache.delete(image.hash);
          throw error;
        }),
      );
    }
    return cache.get(image.hash);
  }

  return async (changes) => {
    const names = new Set();
    for (const line of changes.imageChanges) {
      if (line.action !== "preserve")
        for (const name of line.imageNames) names.add(name);
    }
    const base = changes.productImages;
    if (base) for (const name of [base.main, ...base.gallery]) names.add(name);
    const list = [...names],
      result = new Map();
    for (let i = 0; i < list.length; i += config.uploads) {
      const batch = list.slice(i, i + config.uploads);
      const results = await Promise.allSettled(batch.map(photo));
      for (const [index, item] of results.entries()) {
        if (item.status === "rejected") throw item.reason;
        result.set(batch[index], item.value);
      }
    }
    return result;
  };
}

// Require exclusive maintenance across ALL reference writers before deletion.
// Never infer ownership from a filename, a failed PUT or an empty Product query.
export async function cleanOrphans(store, r2, guard, exclusive, root) {
  requireImport(
    typeof exclusive === "function",
    "Image cleanup requires exclusive maintenance.",
  );
  return exclusive(async (assertExclusive) => {
    await assertExclusive();
    const cutoff = new Date(Date.now() - 48 * 3600000);
    const candidates = new Map();
    const query = { state: "uploaded", uploadedAt: { $lt: cutoff } };
    for await (const row of store.images.find(query).limit(500)) {
      if (
        !validId(row.hash) ||
        row.key !== keyFor(row.hash) ||
        r2.publicUrlForKey(row.key) !== row.url
      )
        continue;
      const job = await store.jobs.findOne({ _id: row.jobId, finished: true });
      if (job) candidates.set(row.hash, row);
    }
    if (!candidates.size) return 0;
    // Include snapshots, histories, galleries, rich text and future collections.
    const names = await store.db
      .listCollections({}, { nameOnly: true })
      .toArray();
    for (const { name } of names) {
      if (name === store.images.collectionName || name.startsWith("system."))
        continue;
      for await (const doc of store.db
        .collection(name)
        .find({})
        .batchSize(25)) {
        for (const hash of JSON.stringify(doc).match(/[a-f0-9]{64}/gi) ?? []) {
          candidates.delete(hash.toLowerCase());
        }
        if (!candidates.size) return 0;
      }
    }
    let removed = 0;
    for (const row of candidates.values()) {
      if (await store.images.findOne({ key: row.key, _id: { $ne: row._id } }))
        continue;
      if (
        !(await r2.r2ObjectExists(row.key)) ||
        !(await matches(r2, root, row.key, row.hash))
      )
        continue;
      await guard();
      await assertExclusive();
      if ((await r2.deleteR2Keys([row.key])) !== 1) continue;
      await store.images.updateOne(
        { _id: row._id },
        { $set: { state: "removed" } },
        durable,
      );
      removed++;
    }
    return removed;
  });
}
