// FILE: server/services/bulkImportService.js
// CSV + ZIP bulk product import:
//   validate rows → decode (HEIC) → Sharp/WebP → upload to R2 → save urls in MongoDB
// Runs as a background job (progress is polled by the admin panel) because a
// big batch takes far longer than a normal HTTP request is allowed to.

import fs from "fs/promises";
import crypto from "crypto";
import { parse } from "csv-parse/sync";
import unzipper from "unzipper";
import Product from "../models/Product.js";
import { reserveImport } from "./importGuard.js";
import Order from "../models/Order.js";
import { optimizeImage } from "./imageService.js";
import {
  uploadBuffer,
  publicUrlForKey,
  deleteByUrls,
  isR2Configured,
  getMissingR2Env,
} from "./r2Service.js";
import { logMovement } from "./inventoryService.js";
import { bulkStockConflict, guardBulkStockSave } from "./bulkImportStock.js";
import { isStockMasterZoho } from "./zohoService.js";
import { syncStockFromZoho } from "./zohoSyncService.js";
import {
  MAX_ROWS,
  canonicalHeader,
  validateRow,
  normalizeImageName,
} from "../utils/bulkImportRules.js";
import { crc32 } from "node:zlib";
import { parseProductWorkbook } from "../utils/combinedImportWorkbook.js";
const MAX_ZIP_ENTRIES = MAX_ROWS * 5 + 100; // 1 main + 4 extra images per row
const MAX_IMAGE_BYTES = 30 * 1024 * 1024; // one source photo

const JOB_TTL_MS = 60 * 60 * 1000;

const jobs = new Map();
let runningJobId = null;

const publicJob = (job) => ({
  id: job.id,
  status: job.status,
  dryRun: job.dryRun,
  createdAt: job.createdAt,
  finishedAt: job.finishedAt || null,
  progress: job.progress,
  summary: job.summary || null,
  error: job.error || null,
  rows: job.rows,
});

export const getJob = (id) => {
  const job = jobs.get(id);
  return job ? publicJob(job) : null;
};

const pruneJobs = () => {
  const now = Date.now();
  for (const [id, job] of jobs) {
    if (job.finishedAt && now - job.finishedAt > JOB_TTL_MS) jobs.delete(id);
  }
};

const safeRemove = async (filePath) => {
  try {
    if (filePath) await fs.unlink(filePath);
  } catch {}
};

// ── ZIP index: lower-case file name → entry (folders inside the zip are fine) ──
const indexZip = async (zipPath) => {
  const directory = await unzipper.Open.file(zipPath);
  const files = directory.files.filter((f) => f.type === "File");
  if (files.length > MAX_ZIP_ENTRIES)
    throw new Error(`ZIP has more than ${MAX_ZIP_ENTRIES} files.`);

  const index = new Map();
  const duplicates = new Set();
  for (const entry of files) {
    const normalized = entry.path.replace(/\\/g, "/");
    if (normalized.startsWith("__MACOSX/") || normalized.includes("/__MACOSX/"))
      continue;
    const name = normalized.split("/").pop();
    if (!name || name.startsWith(".")) continue; // .DS_Store, ._file
    const key = name.toLowerCase();
    if (index.has(key)) duplicates.add(key);
    else index.set(key, entry);
  }
  return { index, duplicates };
};

const readEntry = async (entry) => {
  if (entry.uncompressedSize > MAX_IMAGE_BYTES)
    throw new Error(
      `"${entry.path}" is larger than ${MAX_IMAGE_BYTES / 1024 / 1024} MB.`,
    );
  const chunks = [];
  let length = 0, checksum = 0;
  for await (const chunk of entry.stream()) {
    length += chunk.length;
    if (length > MAX_IMAGE_BYTES || length > entry.uncompressedSize)
      throw new Error("Image exceeds its ZIP entry size or upload limit.");
    checksum = crc32(chunk, checksum);
    chunks.push(chunk);
  }
  if (length !== entry.uncompressedSize || checksum !== entry.crc32)
    throw new Error("Corrupt image in ZIP. Recreate the ZIP and retry.");
  return Buffer.concat(chunks, length);
};

const REQUIRED_COLUMNS = ["sku", "name", "description", "price", "category", "image"];

const detectDelimiter = (text) => {
  const first =
    text.replace(/^\uFEFF/, "").split(/\r?\n/).find((l) => l.trim()) || "";
  const counts = [",", ";", "\t"]
    .map((d) => [d, first.split(d).length - 1])
    .sort((a, b) => b[1] - a[1]);
  return counts[0][1] > 0 ? counts[0][0] : ",";
};

const parseProducts = async (csvPath) => {
  const raw = await fs.readFile(csvPath);
  let rows;
  if (/\.xlsx$/i.test(csvPath)) {
    rows = await parseProductWorkbook(raw);
  } else {
    try {
      rows = parse(raw, {
        columns: (header) => {
          const seen = new Set();
          return header.map((label) => {
            const field = canonicalHeader(label);
            if (typeof field !== "string") return false;
            if (seen.has(field)) throw new Error(`Duplicate column "${field}".`);
            seen.add(field);
            return field;
          });
        },
        delimiter: detectDelimiter(raw.toString("utf8")),
        skip_empty_lines: true,
        trim: true,
        bom: true,
        relax_column_count: true,
        to: MAX_ROWS + 1,
      }).map((fields, i) => ({ fields, index: i + 2 }));
    } catch (error) {
      throw new Error(`CSV could not be read: ${error.message}`);
    }
  }
  if (!rows.length) throw new Error("Product sheet has no data rows.");
  if (rows.length > MAX_ROWS)
    throw new Error(`Product sheet has more than ${MAX_ROWS} rows — split it into smaller files.`);
  for (const required of REQUIRED_COLUMNS) {
    if (!Object.hasOwn(rows[0].fields, required))
      throw new Error(`The "${required}" column is missing. Download the template to see all columns.`);
  }
  return rows;
};

// ── process one validated row: images → R2 → Product document ──────────────
const deleteUnreferenced = async (urls) => {
  for (const url of [...new Set(urls)]) {
    try                 {
      const [byProduct, byOrder] = await Promise.all([
        Product.exists({ $or: [{ image: url }, { images: url }] }),
        Order.exists({ "items.image": url }),
      ]);
      if (!byProduct && !byOrder) await deleteByUrls([url]);
    } catch (e) {
      console.warn("[import] image cleanup skipped:", e?.message);
    }
  }
};
const processRow = async ({ data, existing, zipIndex, mode, actor, guard }) => {
  const urls = [];
  const stats = { before: 0, after: 0, overTarget: 0 };
  // Existing product + blank image columns = update price/text only, keep photos.
  const keepImages = Boolean(existing) && !data.imageNames.length;

  try {
    const fields = { ...data };
    delete fields.imageNames;
    if (isStockMasterZoho()) {
      // null is untracked stock. A new linked SKU must wait for the first confirmed pull.
      if (existing) delete fields.stock;
      else fields.stock = 0;
    }

    const conflict = bulkStockConflict(existing, fields.stock);
    if (conflict) throw new Error(conflict);

    for (const name of data.imageNames) {
      const buffer = await readEntry(zipIndex.index.get(name));
      const result = await optimizeImage(buffer);
      const key = `products/${data.slug}/${result.hash}.webp`;
      urls.push(publicUrlForKey(key));
      await uploadBuffer(key, result.buffer, "image/webp", { verifySize:true });
      stats.before += result.originalBytes;
      stats.after += result.bytes;
      if (result.overTarget) stats.overTarget += 1;
    }

    if (!keepImages) {
      fields.image = urls[0];
      fields.images = urls.slice(1);
    }

    if (existing) {
      const oldUrls = [existing.image, ...(existing.images || [])].filter(Boolean);
      const stockBefore = typeof existing.stock === "number" ? existing.stock : null;
      await guard();
      const previousWhere = existing.$where;
      try {
        guardBulkStockSave(existing, fields);
        Object.assign(existing, fields);
        await existing.save();
      } catch (error) {
        if (
          Object.hasOwn(fields, "stock") &&
          (error?.name === "DocumentNotFoundError" || error?.name === "VersionError")
        ) {
          throw new Error(
            "Product or stock changed during import. Review the latest inventory and retry this row.",
            { cause: error },
          );
        }
        throw error;
      } finally {
        existing.$where = previousWhere;
      }
      if (!keepImages) {
        const stale = oldUrls.filter((u) => !urls.includes(u));
        if (stale.length) await deleteUnreferenced(stale);
      }
      if (typeof fields.stock === "number" && fields.stock !== stockBefore) {
        await logMovement({
          product: existing,
          type: "import",
          before: stockBefore,
          after: fields.stock,
          note: "CSV product import",
          actor,
        });
      }
      return { status: "updated", stats, productId: existing._id };
    }

    await guard();
    if (fields.stock != null) fields.stockVersion = 1;
    const created = await Product.create(fields);
    if (typeof fields.stock === "number") {
      await logMovement({
        product: created,
        type: "import",
        before: null,
        after: fields.stock,
        note: "CSV product import",
        actor,
      });
    }
    return { status: "created", stats, productId: created._id };
  } catch (error) {
    await deleteUnreferenced(urls); // no orphan R2 files after a failed save
    throw error;
  }
};
const runJob = async (job, { csvPath, zipPath, mode, lease }) => {
  try {
    job.status = "running";
    const rows = await parseProducts(csvPath);
    const zipIndex = await indexZip(zipPath);

    // 1. validate every row (no uploads yet)
    const seenSku = new Map();
    const seenSlug = new Map();
    const plan = [];
    rows.forEach(({ fields: raw, index: rowNumber }) => {
      const { errors, data } = validateRow(raw);

      if (data.sku) {
        if (seenSku.has(data.sku))
          errors.push(`duplicate sku (also on row ${seenSku.get(data.sku)})`);
        else seenSku.set(data.sku, rowNumber);
      }
      if (data.slug) {
        if (seenSlug.has(data.slug))
          errors.push(
            `duplicate slug (also on row ${seenSlug.get(data.slug)})`,
          );
        else seenSlug.set(data.slug, rowNumber);
      }
      for (const name of data.imageNames || []) {
        const key = normalizeImageName(name);
        if (zipIndex.duplicates.has(key))
          errors.push(`"${name}" exists more than once inside the ZIP`);
        else if (!zipIndex.index.has(key))
          errors.push(`image "${name}" was not found in the ZIP`);
      }
      plan.push({ rowNumber, errors, data });
    });

    // 2. compare with the database
    const skus = plan.map((p) => p.data.sku).filter(Boolean);
    const slugs = plan.map((p) => p.data.slug).filter(Boolean);
    const [bySku, bySlug] = await Promise.all([
      Product.find({ sku: { $in: skus } }).select("+stockVersion +stockReceipt"),
      Product.find({ slug: { $in: slugs } })
        .select("_id slug sku")
        .lean(),
    ]);
    const skuMap = new Map(bySku.map((p) => [p.sku, p]));
    const slugOwner = new Map(bySlug.map((p) => [p.slug, p]));

    for (const item of plan) {
      const existing = skuMap.get(item.data.sku) || null;
      item.existing = existing;
      if (existing && !item.data.imageNames?.length) {
        // price/text-only update: image not required for existing SKUs
        item.errors = item.errors.filter(
          (e) => !e.startsWith("image (main image file name) is required"),
        );
      }
      if (existing && mode === "create")
                item.errors.push("sku already exists (import mode is 'create only')");
      if (existing && mode !== "create" && !isStockMasterZoho()) {
        const conflict = bulkStockConflict(existing, item.data.stock);
        if (conflict) item.errors.push(conflict);
      }
      const owner = slugOwner.get(item.data.slug);
      if (owner && (!existing || String(owner._id) !== String(existing._id)))
        item.errors.push(
          `slug "${item.data.slug}" is already used by another product`,
        );
    }

    job.progress = { total: plan.length, done: 0 };
    job.rows = plan.map((p) => ({
      row: p.rowNumber,
      sku: p.data.sku || "",
      name: p.data.name || "",
      status: p.errors.length
        ? "invalid"
        : p.existing
          ? "will-update"
          : "will-create",
      message: p.errors.join("; "),
    }));

    // 3. dry run stops here
    if (job.dryRun) {
      const invalid = job.rows.filter((r) => r.status === "invalid").length;
      job.summary = {
        total: plan.length,
        valid: plan.length - invalid,
        invalid,
        willCreate: job.rows.filter((r) => r.status === "will-create").length,
        willUpdate: job.rows.filter((r) => r.status === "will-update").length,
      };
      return;
    }

    if (!isR2Configured())
      throw new Error(
        `Cloudflare R2 is not configured. Missing: ${getMissingR2Env().join(", ")}`,
      );

    // 4. real import — one bad row never stops the others
    const totals = {
      created: 0,
      updated: 0,
      failed: 0,
      bytesBefore: 0,
      bytesAfter: 0,
      overTarget: 0,
    };
    for (let i = 0; i < plan.length; i++) {
      await lease.guard();
      const item = plan[i];
      const row = job.rows[i];
      if (item.errors.length) {
        row.status = "failed";
        totals.failed++;
      } else {
        try {
          const out = await processRow({
            data: item.data,
            existing: item.existing,
            zipIndex,
            mode,
            actor: job.actor,
            guard: lease.guard,
          });
          row.status = out.status;
          totals[out.status]++;
          totals.bytesBefore += out.stats.before;
          totals.bytesAfter += out.stats.after;
          totals.overTarget += out.stats.overTarget;
        } catch (error) {
          row.status = "failed";
          row.message = error.message;
          totals.failed++;
        }
      }
      job.progress.done = i + 1;
      await new Promise((r) => setImmediate(r)); // keep the API responsive 
         }
    job.summary = { total: plan.length, ...totals };

    // New products: pull their stock + link zohoItemId right away (best effort).
    if (isStockMasterZoho() && totals.created + totals.updated > 0) {
      try {
        await syncStockFromZoho({ trigger: "after-import", actor: job.actor });
      } catch (syncError) {
        job.summary.zohoSyncError = syncError.message;
      }
    }
  } catch (error) {
    job.error = error.message || "Product import failed.";
  } finally {
    await lease?.release();
    await safeRemove(csvPath);
    await safeRemove(zipPath);
    runningJobId = null;
    job.finishedAt = Date.now();
    job.status = job.error ? "failed" : "done";
  }
};

export const startImportJob = async ({
  csvPath,
  zipPath,
  mode = "upsert",
  dryRun = true,
  actor = "admin",
}) => {
  pruneJobs();
  if (runningJobId) {
    await safeRemove(csvPath);
    await safeRemove(zipPath);
    const error = new Error(
      "Another import is still running. Wait for it to finish.",
    );
    error.statusCode = 409;
    throw error;
  }
  const job = {
    id: crypto.randomUUID(),
    status: "queued",
    dryRun,
    actor: String(actor),
    createdAt: Date.now(),
    progress: { total: 0, done: 0 },
    rows: [],
  };
  runningJobId = job.id;
  let lease;
  try {
    if (!dryRun) lease = await reserveImport("csv-" + job.id);
  } catch (error) {
    runningJobId = null;
    await safeRemove(csvPath);
    await safeRemove(zipPath);
    throw error;
  }
  jobs.set(job.id, job);
  // The background worker owns the lease until its final database write.
  runJob(job, {
    lease,
    csvPath,
    zipPath,
    mode: mode === "create" ? "create" : "upsert",
  });
  return job.id;
};
