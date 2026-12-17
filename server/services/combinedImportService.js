// FILE: server/services/combinedImportService.js
// ACTION: NEW
import mongoose from "mongoose";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFile, rm } from "node:fs/promises";
import * as storage from "./r2Service.js";
import { parseCombinedWorkbook } from "../utils/combinedImportWorkbook.js";
import { buildCombinedPlan } from "../utils/combinedImportPlan.js";
import { skuKey } from "../utils/combinedImportRules.js";
import { ZipError } from "./combinedImportZip.js";
import { stageImages } from "./combinedImportImages.js";
import {
  checkSpace,
  createStage,
  ImportError,
  readStage,
  requireImport,
  settings,
  sweepStages,
  tokenParts,
  validId,
} from "./combinedImportStage.js";
import {
  acquireLease,
  catalogue,
  collections,
  digest,
  durable,
  entryId,
  entryRange,
  stillRunning,
  verifyDatabase,
} from "./combinedImportStore.js";
import {
  checkStorage,
  cleanOrphans,
  uploadSession,
} from "./combinedImportStorage.js";
import { processEntry } from "./combinedImportJournal.js";

const actionable = (group) =>
  ["will-create", "will-update"].includes(group.status);
const running = new Set();
const publicMethod =
  (fn) =>
  async (...args) => {
    try {
      return await fn(...args);
    } catch (error) {
      if (error instanceof ImportError || error instanceof ZipError)
        throw new ImportError(error.message);
      if (error.code === "ENOSPC")
        throw new ImportError("Insufficient temporary disk space.");
      throw new ImportError(
        "Import unavailable. Check staging, database and storage readiness.",
      );
    }
  };

function options({
  mode = "create",
  overwriteStock = false,
  replaceImages = false,
} = {}) {
  requireImport(
    ["create", "update"].includes(mode) &&
      typeof overwriteStock === "boolean" &&
      typeof replaceImages === "boolean",
    "Invalid import options.",
  );
  return { mode, overwriteStock, replaceImages };
}

function identity(actor) {
  requireImport(
    typeof actor === "string" && actor.trim() && actor.length <= 256,
    "Authenticated administrator required.",
  );
}

async function ownJob(store, id, actor) {
  identity(actor);
  requireImport(validId(id), "Job unavailable.");
  const job = await store.jobs.findOne({ _id: id, actor });
  requireImport(job, "Job unavailable.");
  return job;
}

async function initialize(store, job, groups, guard) {
  for (let i = 0; i < groups.length; i += 250) {
    await guard();
    const operations = groups.slice(i, i + 250).map((group, j) => {
      const { sku, rowNumbers, status, conflicts } = group;
      const data = {
        sku,
        rowNumbers,
        status,
        state: actionable(group) ? "pending" : "skipped",
        issues: [
          ...conflicts,
          ...group.rows.flatMap((r) =>
            r.errors.map((e) => `Row ${r.row}: ${e}`),
          ),
        ],
      };
      return {
        updateOne: {
          filter: { _id: entryId(job._id, i + j) },
          update: { $setOnInsert: data },
          upsert: true,
        },
      };
    });
    await store.entries.bulkWrite(operations, durable);
  }
}

async function progress(store, job, details) {
  const undo = job.direction === "rollback";
  const counts = {
    completed: 0,
    failed: 0,
    skipped: 0,
    remaining: job.total,
    conflicts: 0,
    review: 0,
  };
  const results = [];
  const projection = {
    sku: 1,
    state: 1,
    reverse: 1,
    issues: 1,
    rollbackIssues: 1,
    rowNumbers: 1,
    status: 1,
  };
  for await (const row of store.entries
    .find(entryRange(job._id), { projection })
    .sort({ _id: 1 })) {
    if (undo && row.state !== "completed") continue;
    const state = (undo ? row.reverse : row.state) ?? "pending";
    const issues = (undo ? row.rollbackIssues : row.issues) ?? [];
    if (["completed", "failed", "skipped", "review"].includes(state)) {
      counts.remaining--;
      counts[state === "review" ? "failed" : state]++;
      if (state === "review") counts.review++;
      if (issues.length || (state === "skipped" && row.status !== "unchanged"))
        counts.conflicts++;
    }
    if (details)
      results.push({
        sku: row.sku,
        rows: row.rowNumbers,
        status: row.status,
        state,
        issues,
      });
  }
  const uploaded = await store.images.countDocuments({
    ...entryRange(job._id),
    uploadedAt: { $exists: true },
  });
  return {
    counts,
    uploaded,
    processed: job.processed,
    ...(details ? { results } : {}),
  };
}

// actor is the authenticated admin identifier supplied by the controller, never a form field.
export function combinedImportService({
  connection = mongoose.connection,
  root = join(tmpdir(), "sanwariyas-combined"),
  env = process.env,
  r2 = storage,
  exclusiveMaintenance,
} = {}) {
  const storeForRead = () => {
    requireImport(connection.readyState === 1, "Database unavailable.");
    return collections(connection.db);
  };

  async function preview(actor, paths, input) {
    identity(actor);
    const flags = options(input),
      config = settings(env);
    requireImport(!running.has(root), "Another file check is running.");
    running.add(root);
    try {
      const store = await verifyDatabase(connection);
      const warnings = [];
      try {
        await checkStorage(r2);
      } catch {
        warnings.push(
          "R2 unavailable or not configured. Import is blocked until storage is ready.",
        );
      }
      return await createStage(root, paths, config, async (dir) => {
        const sheet = await parseCombinedWorkbook(
          await readFile(join(dir, "input.xlsx")),
          { maxBytes: config.workbook },
        ).catch((e) => {
          throw new ImportError(e.message);
        });
        sheet.warnings.push(...warnings);
        const data = paths.zip
          ? await stageImages(sheet, dir, config, env)
          : { entries: [], images: [], processed: 0 };
        const skus = new Set(sheet.rows.map((r) => skuKey(r.values.sku)));
        const snapshot = await catalogue(store, skus);
        const plan = buildCombinedPlan(sheet, {
          ...flags,
          ...snapshot,
          entries: data.entries,
        });
        const fingerprints = plan.groups.map((g) =>
          digest(snapshot.current.get(g.sku)),
        );
        return {
          actor,
          plan,
          fingerprints,
          images: data.images,
          processed: data.processed,
        };
      });
    } finally {
      running.delete(root);
    }
  }

  async function preflight() {
    const config = settings(env);
    const store = await verifyDatabase(connection);
    try {
      await checkStorage(r2);
    } catch {
      throw new ImportError("R2 is unavailable or not configured.");
    }
    await checkSpace(root, config.reserve);
    return { store, config };
  }

  async function run(store, job, lease, stage, config) {
    const { guard } = lease;
    const undo = job.direction === "rollback";
    const id = job._id;
    const write = async (data) => {
      await guard();
      const result = await store.jobs.updateOne(
        { _id: id, owner: lease.owner },
        { $set: { ...data, updatedAt: new Date() } },
        durable,
      );
      requireImport(result.matchedCount === 1, "Job ownership changed.");
    };
    try {
      const groups = stage?.plan.groups;
      const ctx = { store, job, stage, guard };
      if (!undo) {
        await initialize(store, job, groups, guard);
        const skus = new Set(groups.filter(actionable).map((g) => g.sku));
        ctx.catalogue = await catalogue(store, skus, true);
        ctx.upload = uploadSession(
          store,
          job,
          stage,
          ctx.catalogue.urls,
          r2,
          config,
          guard,
        );
      }
      for (let i = 0; i < job.groupCount; i++) {
        const row = await store.entries.findOne({ _id: entryId(id, i) });
        requireImport(row, "Missing SKU journal.");
        if (
          undo
            ? row.state !== "completed" ||
              (row.reverse && !["prepared", "applied"].includes(row.reverse))
            : !["pending", "prepared", "applied"].includes(row.state)
        )
          continue;
        await write({ currentSku: row.sku });
        await processEntry(ctx, row, groups?.[i], i);
      }
      const { counts } = await progress(store, job, false);
      requireImport(counts.remaining === 0, "Incomplete journal.");
      const partial = counts.failed || counts.conflicts;
      const status = undo
        ? partial
          ? "partially-rolled-back"
          : "rolled-back"
        : partial
          ? "completed-with-failures"
          : "completed";
      await write({ status, currentSku: null, finished: true, counts });
      if (stage)
        await rm(stage.dir, { recursive: true, force: true }).catch(() => {});
    } catch {
      await write({ status: "interrupted", currentSku: null }).catch(() => {});
    } finally {
      await lease.release().catch(() => {});
    }
  }

  function launch(store, job, lease, stage, config) {
    setImmediate(() => {
      void run(store, job, lease, stage, config);
    });
    return { jobId: job._id };
  }

  // Coalesce simultaneous requests from the same authenticated administrator.
  // MongoDB's lease and unique job ID remain authoritative across processes.
  const claims = new Map();
  function commit(actor, token, input) {
    identity(actor);
    const flags = options(input);
    const { id, seal } = tokenParts(token);
    const key = digest([actor, id, seal, flags]);
    if (!claims.has(key)) {
      claims.set(
        key,
        claim(actor, token, flags).finally(() => claims.delete(key)),
      );
    }
    return claims.get(key);
  }

  async function claim(actor, token, input) {
    identity(actor);
    const flags = options(input);
    const { id, seal } = tokenParts(token);
    const store = storeForRead();
    async function existing() {
      const job = await store.jobs.findOne({ _id: id });
      if (!job) return null;
      requireImport(
        job.actor === actor &&
          seal === job.seal &&
          digest(flags) === digest(job.options),
        "Preview owner or settings do not match.",
      );
      return { jobId: id };
    }
    const previous = await existing();
    if (previous) return previous;
    const { config } = await preflight();
    let stage;
    try {
      stage = await readStage(root, id, seal, actor, flags, config);
    } catch (error) {
      const retry = await existing();
      if (retry) return retry;
      throw error;
    }
    requireImport(
      stage.plan.groups.some(actionable),
      "No eligible SKU changes.",
    );
    let lease;
    try {
      lease = await acquireLease(store, id);
      const retry = await existing();
      if (retry) {
        await lease.release();
        return retry;
      }
      requireImport(stage.expiresAt > Date.now(), "Preview expired.");
      await lease.guard();
      const total = stage.plan.groups.length;
      const job = {
        _id: id,
        actor,
        seal,
        options: flags,
        hashes: stage.hashes,
        owner: lease.owner,
        total,
        groupCount: total,
        processed: stage.processed,
        direction: "import",
        status: "running",
        finished: false,
        createdAt: new Date(),
      };
      await store.jobs.insertOne(job, durable);
      return launch(store, job, lease, stage, config);
    } catch (error) {
      if (lease) await lease.release().catch(() => {});
      for (let i = 0; i < 10; i++) {
        const retry = await existing();
        if (retry) return retry;
        const other = await store.locks.findOne({ jobId: id });
        if (!other) break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw error;
    }
  }

  async function status(actor, id, details = false) {
    const store = storeForRead();
    let job = await ownJob(store, id, actor);
    const active = await stillRunning(store, job);
    if (!active && !job.finished) job = await ownJob(store, id, actor);
    const lost = !active && !job.finished && !(await stillRunning(store, job));
    return {
      jobId: id,
      status: active ? "running" : lost ? "interrupted" : job.status,
      direction: job.direction,
      currentSku: lost ? null : job.currentSku,
      total: job.total,
      ...(await progress(store, job, details)),
    };
  }

  async function restart(actor, id, rollback) {
    const store = storeForRead();
    const job = await ownJob(store, id, actor);
    if (rollback && job.direction === "rollback") return { jobId: id };
    if (rollback)
      requireImport(
        job.finished && job.counts.completed && !job.counts.review,
        "This job cannot be rolled back.",
      );
    else
      requireImport(
        !job.finished && !(await stillRunning(store, job)),
        "Job is not interrupted.",
      );
    const undo = rollback || job.direction === "rollback";
    const config = undo ? settings(env) : (await preflight()).config;
    if (undo) await verifyDatabase(connection);
    const stage = undo
      ? null
      : await readStage(root, id, job.seal, actor, job.options, config, true);
    const lease = await acquireLease(store, id);
    try {
      const patch = {
        direction: undo ? "rollback" : "import",
        owner: lease.owner,
        status: "running",
        total: rollback ? job.counts.completed : job.total,
        finished: false,
        currentSku: null,
      };
      const result = await store.jobs.updateOne(
        { _id: id, owner: job.owner, finished: job.finished },
        { $set: patch },
        durable,
      );
      requireImport(result.matchedCount === 1, "Job status changed.");
      return launch(store, { ...job, ...patch }, lease, stage, config);
    } catch (error) {
      await lease.release();
      throw error;
    }
  }

  async function cleanup(actor, removeOrphans = false) {
    identity(actor);
    const store = await verifyDatabase(connection);
    const lease = await acquireLease(store, "maintenance");
    try {
      const stages = await sweepStages(root, store.jobs, lease.guard);
      if (!removeOrphans) return { stages, images: 0 };
      await checkStorage(r2);
      const images = await cleanOrphans(
        store,
        r2,
        lease.guard,
        exclusiveMaintenance,
        root,
      );
      return { stages, images };
    } finally {
      await lease.release();
    }
  }

  return {
    preview: publicMethod(preview),
    commit: publicMethod(commit),
    status: publicMethod(status),
    resume: publicMethod((actor, id) => restart(actor, id, false)),
    rollback: publicMethod((actor, id) => restart(actor, id, true)),
    cleanup: publicMethod(cleanup),
  };
}
