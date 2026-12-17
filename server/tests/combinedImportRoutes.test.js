// FILE: server/tests/combinedImportRoutes.test.js
// ACTION: NEW
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";
import { request } from "node:http";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { crc32 } from "node:zlib";
import express from "express";
import ExcelJS from "exceljs";
import sharp from "sharp";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { createAccessToken } from "../utils/authUtils.js";
import { parseCombinedWorkbook } from "../utils/combinedImportWorkbook.js";
import { combinedImportService } from "../services/combinedImportService.js";
import { tokenParts } from "../services/combinedImportStage.js";
import { startImportJob } from "../services/bulkImportService.js";
import { retainImportImage } from "../services/importGuard.js";
import { sweepOldBulkUploads } from "../services/combinedImportMaintenance.js";
import { acquireLease, collections } from "../services/combinedImportStore.js";
import { createCombinedImportRouter } from "../routes/combinedImportRoutes.js";
import productRoutes from "../routes/productRoutes.js";
import inventoryRoutes from "../routes/inventoryRoutes.js";

let db, server, base, parent, root, store, admin, other, staff, workbook, zip;
const objects = new Map();
const prefix = "https://pictures.example.test/";
const r2 = {
  isR2Configured: () => true,
  getMissingR2Env: () => [],
  publicUrlForKey: (key) => prefix + key,
  keyFromPublicUrl: (url) => url.slice(prefix.length),
  r2ObjectExists: async (key) => objects.has(key),
  downloadR2File: (key, path) =>
    writeFile(path, objects.get(key), { flag: "wx" }),
  uploadBuffer: vi.fn(async (key, data) => {
    objects.set(key, data);
    return prefix + key;
  }),
  deleteR2Keys: vi.fn(),
};

function archive(data) {
  const name = Buffer.from("red.jpg");
  const h = Buffer.alloc(30),
    c = Buffer.alloc(46),
    end = Buffer.alloc(22);
  h.writeUInt32LE(0x04034b50);
  h.writeUInt16LE(20, 4);
  h.writeUInt32LE(crc32(data), 14);
  h.writeUInt32LE(data.length, 18);
  h.writeUInt32LE(data.length, 22);
  h.writeUInt16LE(name.length, 26);
  c.writeUInt32LE(0x02014b50);
  h.copy(c, 6, 4);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(c.length + name.length, 12);
  end.writeUInt32LE(h.length + name.length + data.length, 16);
  return Buffer.concat([h, name, data, c, name, end]);
}

beforeAll(async () => {
  vi.stubEnv("ADMIN_JWT_SECRET", randomBytes(32).toString("hex"));
  vi.stubEnv("R2_ACCOUNT_ID", "");
  vi.stubEnv("ZOHO_ENABLED", "false");
  vi.stubEnv("COMBINED_IMPORT_MAX_XLSX_MB", "1");
  vi.stubEnv("COMBINED_IMPORT_MAX_ZIP_MB", "2");
  vi.stubEnv("COMBINED_IMPORT_FREE_SPACE_MB", "1");
  vi.stubEnv("ADMIN_EMAIL", "other@example.test");
  const firstId = "661000000000000000000001";
  const staffId = "661000000000000000000002";
  admin = createAccessToken({ role: "admin", id: firstId, sessionId: "admin" });
  other = createAccessToken({ role: "admin", email: "other@example.test", sessionId: "other" });
  staff = createAccessToken({ role: "staff", id: staffId, sessionId: "staff" });
  parent = await mkdtemp(join(tmpdir(), "combined-http-"));
  root = join(parent, "staging");
  db = await MongoMemoryServer.create({ instance: { ip: "127.0.0.1" } });
  await mongoose.connect(db.getUri("combined_http"), {
    autoIndex: false,
    autoCreate: false,
  });
  const { setAdminSession } = await import("../utils/authUtils.js");
  await setAdminSession("other@example.test", "other");
  for (const [id, role] of [[firstId, "admin"], [staffId, "staff"]])
    await mongoose.connection.db.collection("users").insertOne({
      _id: new mongoose.Types.ObjectId(id), role, currentSessionId: role, isActive: true,
      email: role + "@example.test", phone: id,
    });
  store = collections(mongoose.connection.db);
  await store.products.createIndex({ sku: 1 }, { unique: true, sparse: true });
  await store.products.createIndex({ slug: 1 }, { unique: true });
  const book = new ExcelJS.Workbook();
  book.addWorksheet("Import").addRows([
    [
      "SKU",
      "Product Name",
      "Description",
      "Price",
      "Category",
      "Colour",
      "Set Pattern",
      "Sets",
      "Image File",
    ],
    [
      "HTTP-1",
      "Red suit",
      "Cotton suit",
      749,
      "Suits",
      "Red",
      "M1-L1-XL1-XXL1",
      3,
      "red.jpg",
    ],
  ]);
  workbook = await book.xlsx.writeBuffer();
  zip = archive(
    await sharp({
      create: { width: 60, height: 90, channels: 3, background: "red" },
    })
      .jpeg()
      .toBuffer(),
  );
  const service = combinedImportService({ root, r2 });
  const app = express();
  app.use(express.json());
  app.use("/api/products", productRoutes);
  app.use("/api/inventory", inventoryRoutes);
  app.use("/check", createCombinedImportRouter({ root, service }));
  app.use(
    "/unavailable",
    createCombinedImportRouter({
      root,
      service: {
        status: async () => {
          throw new Error("Internal failure at " + parent);
        },
      },
    }),
  );
  await new Promise((resolve) => {
    server = app.listen(0, "127.0.0.1", resolve);
  });
  base = "http://127.0.0.1:" + server.address().port;
});

afterAll(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (db) {
    await mongoose.disconnect();
    await db.stop();
  }
  if (parent) await rm(parent, { recursive: true, force: true, maxRetries: 3 });
  vi.unstubAllEnvs();
});

function call(url, token = admin, body) {
  const headers = token ? { Authorization: "Bearer " + token } : {};
  const method = body === undefined ? "GET" : "POST";
  if (method === "POST" && !(body instanceof FormData)) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(body);
  }
  return fetch(base + url, {
    method,
    headers,
    body,
    signal: AbortSignal.timeout(30000),
  });
}

function upload(bytes = workbook, name = "items.xlsx") {
  const form = new FormData();
  form.append("xlsx", new Blob([bytes]), name);
  return form;
}

async function empty() {
  await vi.waitFor(
    async () => {
      const list = await readdir(root).catch((e) => {
        if (e.code === "ENOENT") return [];
        throw e;
      });
      expect(list).toEqual([]);
    },
    { timeout: 5000 },
  );
}

const endpoint = "/api/products/combined-import";
const job = "/jobs/" + "a".repeat(64);
it.each([
  ["POST", ""],
  ["POST", "/commit"],
  ["GET", job],
  ["POST", job + "/resume"],
  ["POST", job + "/rollback"],
  ["GET", "/template"],
  ["POST", "/cleanup"],
])("protects %s %s on the actual product router", async (method, path) => {
  const body = method === "POST" ? (path === "" ? upload() : {}) : undefined;
  const anonymous = createAccessToken({ role: "admin" });
  for (const [token, code] of [
    [null, 401],
    [staff, 403],
    [anonymous, 401],
  ]) {
    const res = await call(endpoint + path, token, body);
    expect(res.status).toBe(code);
    expect(await res.json()).toHaveProperty("success", false);
  }
});

it("returns the approved workbook to the configured email-only administrator", async () => {
  const res = await call(endpoint + "/template", other);
  expect(res.status).toBe(200);
  expect(res.headers.get("cache-control")).toContain("no-store");
  expect(res.headers.get("content-disposition")).toContain(".xlsx");
  const sheet = await parseCombinedWorkbook(
    Buffer.from(await res.arrayBuffer()),
  );
  expect(sheet.rows).toHaveLength(13);
});

it.each([
  ["wrong extension", () => upload(workbook, "items.csv"), 400],
  ["wrong signature", () => upload("invalid workbook"), 400],
  ["missing workbook", () => new FormData(), 400],
  [
    "oversized workbook",
    () => upload(Buffer.concat([workbook, Buffer.alloc(1024 ** 2)])),
    413,
  ],
  [
    "duplicate workbook",
    () => {
      const form = upload();
      form.append("xlsx", new Blob([workbook]), "second.xlsx");
      return form;
    },
    400,
  ],
  [
    "oversized ZIP",
    () => {
      const form = upload();
      form.append(
        "zip",
        new Blob([zip, Buffer.alloc(2 * 1024 ** 2)]),
        "photos.zip",
      );
      return form;
    },
    413,
  ],
])("rejects %s and cleans up", async (label, make, code) => {
  const res = await call("/check", admin, make());
  expect(res.status).toBe(code);
  expect(await res.text()).not.toContain(parent);
  await empty();
});

it.each([
  ["actor", "fake"],
  ["dryRun", "false"],
  ["overwriteStock", "yes"],
  ["mode", "upsert"],
])("rejects invalid multipart field %s", async (key, value) => {
  const form = upload();
  form.append(key, value);
  expect((await call("/check", admin, form)).status).toBe(400);
  await empty();
});

it("cleans an interrupted upload and rejects competing requests while it is active", async () => {
  const req = request(base + "/check", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + admin,
      "Content-Type": "multipart/form-data; boundary=abc",
    },
  });
  req.on("error", () => {});
  try {
    req.write(
      '--abc\r\nContent-Disposition: form-data; name="xlsx"; filename="book.xlsx"\r\n\r\n',
    );
    req.write(workbook);
    await vi.waitFor(
      async () => {
        const [child] = await readdir(root);
        expect((await readdir(join(root, child))).length).toBe(1);
      },
      { timeout: 10000 },
    );
    expect((await call("/check", admin, upload())).status).toBe(409);
  } finally {
    req.destroy();
  }
  await empty();
});

it("does not allow an administrative cleanup to delete images", async () => {
  expect(
    (await call("/check/cleanup", admin, { removeOrphans: true })).status,
  ).toBe(400);
  expect((await call("/check/cleanup", admin, {})).status).toBe(200);
  expect(r2.deleteR2Keys).not.toHaveBeenCalled();
});

it("allows a workbook-only check and rejects a repeated checkbox field", async () => {
  const repeated = upload();
  repeated.append("overwriteStock", "true");
  repeated.append("overwriteStock", "false");
  expect((await call("/check", admin, repeated)).status).toBe(400);
  await empty();
  const response = await call("/check", other, upload());
  const result = await response.json();
  expect(response.status).toBe(200);
  expect(result.hashes.zip).toBeNull();
  expect(result.plan.options).toEqual({
    mode: "create",
    overwriteStock: false,
    replaceImages: false,
  });
  expect(result.plan.groups[0].status).toBe("rejected-SKU-group");
  expect(await store.jobs.countDocuments()).toBe(0);
  expect(r2.uploadBuffer).not.toHaveBeenCalled();
  const { id } = tokenParts(result.previewToken);
  expect((await call("/check/cleanup", other, {})).status).toBe(200);
  expect(await readdir(root)).toContain(id);
  await rm(join(root, id), { recursive: true, force: true });
  await empty();
});

it("prevents overlapping inventory commits and preserves read-only access", async () => {
  const lease = await acquireLease(store, "held");
  try {
    const csv = new FormData();
    csv.append("csv", new Blob(["SKU,Stock\nHTTP-1,10"]), "stock.csv");
    expect((await call("/api/inventory/bulk", admin, csv)).status).toBe(409);
    const commit = { previewId: "example" };
    expect(
      (await call("/api/inventory/sets/import/commit", admin, commit)).status,
    ).toBe(409);
    expect(
      (await call("/api/inventory/sets/imports/example/rollback", admin, {}))
        .status,
    ).toBe(409);
    expect((await call("/api/inventory/sets/imports")).status).toBe(200);
  } finally {
    await lease.release();
  }
});

it("cleans the pending CSV upload if another worker owns the catalogue", async () => {
  const lease = await acquireLease(store, "owner");
  const csvPath = join(parent, "items.csv"),
    zipPath = join(parent, "items.zip");
  try {
    await writeFile(csvPath, "sku,name");
    await writeFile(zipPath, zip);
    await expect(
      startImportJob({ csvPath, zipPath, dryRun: false }),
    ).rejects.toMatchObject({ statusCode: 409 });
    const entries = await readdir(parent);
    expect(entries).not.toContain("items.csv");
    expect(entries).not.toContain("items.zip");
  } finally {
    await lease.release();
  }
});

it("hides unexpected errors and rejects invalid IDs and query flags", async () => {
  const res = await call("/unavailable" + job);
  expect(res.status).toBe(500);
  expect(await res.json()).toEqual({
    success: false,
    message: "Unable to process this import.",
  });
  expect((await call("/check/jobs/unknown")).status).toBe(404);
  expect((await call("/check" + job + "?details=yes")).status).toBe(400);
});

it("retains shared photos, colour references, quote images and rollback snapshots", async () => {
  const urls = ["colour", "quote", "before", "history"].map(
    (s) => prefix + s + ".webp",
  );
  await store.products.insertOne({
    sku: "GUARD",
    slug: "guard",
    colourImages: [{ images: [urls[0]] }],
  });
  await store.quotes.insertOne({ checkoutItems: [{ image: urls[1] }] });
  await store.entries.insertOne({
    _id: "guard",
    forward: { before: { images: [urls[2]] } },
  });
  await store.batches.insertOne({
    products: [{ colourImagesBefore: [{ images: [urls[3]] }] }],
  });
  try {
    for (const url of [...urls, prefix + "products/shared/test.webp"]) {
      expect(await retainImportImage(url)).toBe(true);
    }
    expect(await retainImportImage(prefix + "unused.webp")).toBe(false);
  } finally {
    await store.products.deleteOne({ sku: "GUARD" });
    await store.quotes.deleteMany({});
    await store.entries.deleteOne({ _id: "guard" });
    await store.batches.deleteMany({});
  }
});

it("sweeps only recognized old uploads from a previous process", async () => {
  const dir = join(parent, "legacy");
  await mkdir(dir);
  const now = Date.now();
  const old = now + "-1.csv",
    live = now + 50000 + "-2.zip";
  for (const name of [old, live, "instructions.csv"])
    await writeFile(join(dir, name), "data");
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(now + 48 * 3600000);
    await sweepOldBulkUploads(dir, now + 30000);
    expect((await readdir(dir)).sort()).toEqual([live, "instructions.csv"]);
  } finally {
    vi.useRealTimers();
  }
});

async function finished(jobId, expected) {
  let result;
  for (let i = 0; i < 200; i++) {
    const res = await call("/check/jobs/" + jobId + "?details=true");
    expect(res.status).toBe(200);
    result = (await res.json()).job;
    if (result.status !== "running") break;
    await pause(50);
  }
  expect(result.status).toBe(expected);
  return result;
}

it("binds the real HTTP preview, commit, status, retry and rollback to the owner", async () => {
  const form = upload();
  form.append("zip", new Blob([zip]), "images.zip");
  form.append("dryRun", "true");
  form.append("mode", "create");
  form.append("overwriteStock", "false");
  form.append("replaceImages", "true");
  const res = await call("/check", admin, form);
  const preview = await res.json();
  expect(res.status, JSON.stringify(preview)).toBe(200);
  expect(preview.plan.options).toEqual({
    mode: "create",
    overwriteStock: false,
    replaceImages: true,
  });
  expect(preview.hashes.zip).toMatch(/^[a-f0-9]{64}$/);
  expect(objects.size).toBe(0);
  expect(await store.jobs.countDocuments()).toBe(0);
  expect(await store.products.countDocuments()).toBe(0);
  const payload = { previewToken: preview.previewToken, replaceImages: true };
  const commit = (token, data) => call("/check/commit", token, data);
  expect((await commit(other, payload)).status).toBe(403);
  expect(
    (await commit(admin, { ...payload, overwriteStock: true })).status,
  ).toBe(403);
  expect(
    (await commit(admin, { ...payload, replaceImages: "false" })).status,
  ).toBe(400);
  expect((await commit(admin, { ...payload, actor: "other" })).status).toBe(
    400,
  );
  const start = await commit(admin, payload);
  expect(start.status).toBe(202);
  const { jobId } = await start.json();
  const result = await finished(jobId, "completed");
  expect(result.results[0].sku).toBe("HTTP-1");
  expect(result.counts.completed).toBe(1);
  expect((await store.products.findOne({ sku: "HTTP-1" })).stock).toBe(12);
  expect((await (await commit(admin, payload)).json()).jobId).toBe(jobId);
  expect(r2.uploadBuffer).toHaveBeenCalledTimes(1);
  const url = "/check/jobs/" + jobId;
  expect((await call(url, other)).status).toBe(404);
  for (const command of ["resume", "rollback"]) {
    expect((await call(url + "/" + command, other, {})).status).toBe(404);
  }
  expect((await call(url + "/resume", admin, {})).status).toBe(409);
  expect((await call(url + "/rollback", admin, {})).status).toBe(202);
  await finished(jobId, "rolled-back");
  expect(await store.products.countDocuments()).toBe(0);
  expect(await store.audits.countDocuments({ actor: "id:661000000000000000000001" })).toBe(2);
  await empty();
});

it("finishes after the HTTP client disconnects and protects a later order deduction", async () => {
  const { deductSetLine } = await import("../services/setInventoryService.js");
  const book = await new ExcelJS.Workbook().xlsx.load(workbook);
  const sheet = book.getWorksheet("Import");
  sheet.getCell("A2").value = "DROP-1";
  const form = upload(await book.xlsx.writeBuffer());
  const jpeg = await sharp({ create: { width: 70, height: 90, channels: 3, background: "green" } })
    .jpeg().toBuffer();
  form.append("zip", new Blob([archive(jpeg)]), "images.zip");
  const preview = await call("/check", admin, form);
  expect(preview.status).toBe(200);
  const { previewToken } = await preview.json();
  const { id } = tokenParts(previewToken);
  let release, started = false;
  const gate = new Promise(resolve => { release = resolve; });
  const uploadImage = r2.uploadBuffer.getMockImplementation();
  r2.uploadBuffer.mockImplementationOnce(async (...args) => {
    started = true;
    await gate;
    return uploadImage(...args);
  });
  try {
    const status = await new Promise((resolve, reject) => {
      const req = request(base + "/check/commit", {
        method: "POST", agent: false, signal: AbortSignal.timeout(15000),
        headers: { Authorization: "Bearer " + admin, "Content-Type": "application/json" },
      }, response => {
        response.once("close", () => resolve(response.statusCode));
        response.destroy();
      });
      req.on("error", reject);
      req.end(JSON.stringify({ previewToken }));
    });
    expect(status).toBe(202);
    await vi.waitFor(() => expect(started).toBe(true), { timeout: 10000 });
    expect(await store.products.countDocuments({ sku: "DROP-1" })).toBe(0);
    expect((await store.jobs.findOne({ _id: id })).status).toBe("running");
  } finally {
    release();
  }
  const job = await finished(id, "completed");
  expect(job.counts.completed).toBe(1);
  const product = await store.products.findOne({ sku: "DROP-1" });
  expect(product.stock).toBe(12);
  const item = { product: product._id, colour: "Red", setId: "A", sets: 2 };
  expect(await deductSetLine(item)).toBeTruthy();
  await store.orders.insertOne({ items: [item] });
  expect((await call("/check/jobs/" + id + "/rollback", admin, {})).status).toBe(202);
  const back = await finished(id, "partially-rolled-back");
  expect(back.results[0].issues.length).toBeGreaterThan(0);
  const saved = await store.products.findOne({ _id: product._id });
  expect(saved.stock).toBe(4);
  expect(saved.setConfigs[0].colours[0].availableSets).toBe(1);
  expect(await store.moves.findOne({ product: product._id, type: "order_sale" }))
    .toMatchObject({ change: -2, before: 3, after: 1 });
  expect(await store.moves.countDocuments({ product: product._id, type: "set_import" })).toBe(1);
  expect(await store.orders.countDocuments({ "items.product": product._id })).toBe(1);
});

it("treats formula-like and HTML text as data through import and Excel export", async () => {
  const { buildInventoryWorkbook } = await import("../services/inventoryExportService.js");
  const book = await new ExcelJS.Workbook().xlsx.load(workbook);
  const sheet = book.getWorksheet("Import");
  const text = "</script><b>Sample</b>";
  const name = "=2+2 Linen suit";
  sheet.getCell("A2").value = "TEXT-1";
  sheet.getCell("B2").value = name;
  sheet.getCell("C2").value = text;
  const form = upload(await book.xlsx.writeBuffer());
  form.append("zip", new Blob([zip]), "images.zip");
  const preview = await call("/check", admin, form);
  expect(preview.status).toBe(200);
  const { previewToken } = await preview.json();
  const response = await call("/check/commit", admin, { previewToken });
  expect(response.status).toBe(202);
  const { jobId } = await response.json();
  await finished(jobId, "completed");
  const product = await store.products.findOne({ sku: "TEXT-1" });
  expect(product).toMatchObject({ name, description: text });
  const report = await buildInventoryWorkbook();
  const exported = await new ExcelJS.Workbook().xlsx.load(await report.xlsx.writeBuffer());
  const rows = exported.getWorksheet("Colour Stock");
  let cell;
  rows.eachRow(row => {
    if (row.getCell(1).value === "TEXT-1") cell = row.getCell(6);
  });
  expect(cell?.type).toBe(ExcelJS.ValueType.String);
  expect(cell.value).toBe(name);
  expect(cell.formula).toBeUndefined();
  expect((await call("/check/jobs/" + jobId + "/rollback", admin, {})).status).toBe(202);
  await finished(jobId, "rolled-back");
});
