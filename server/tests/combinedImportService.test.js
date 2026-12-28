// FILE: server/tests/combinedImportService.test.js
// ACTION: NEW
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { crc32, deflateRawSync } from "node:zlib";
import ExcelJS from "exceljs";
import sharp from "sharp";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { combinedImportService } from "../services/combinedImportService.js";
import { acquireLease, collections } from "../services/combinedImportStore.js";
import { scanImageZip } from "../services/combinedImportZip.js";
import { sha, tokenParts } from "../services/combinedImportStage.js";

const actor = "admin-1", flags = { mode: "update", overwriteStock: true };
const pattern = "M1-L1-XL1-XXL1";
const row = (sku, colour = "Red", sets = 5, photo = "red.jpg", composition = pattern) =>
  [sku, "Suit", "Cotton suit", 749, "Suits", colour, composition, sets, photo];
let mongo, connection, root, store, service, objects, r2, red, blue, env, paths;
const prefix = "https://images.example.test/";

function archive(files, mutate = () => {}) {
  let offset = 0;
  const parts = [], headers = [];
  for (const [name, data] of files) {
    const path = Buffer.from(name), packed = deflateRawSync(data);
    const h = Buffer.alloc(30), c = Buffer.alloc(46);
    h.writeUInt32LE(0x04034b50);
    h.writeUInt16LE(20, 4);
    h.writeUInt16LE(8, 8);
    h.writeUInt32LE(crc32(data), 14);
    h.writeUInt32LE(packed.length, 18);
    h.writeUInt32LE(data.length, 22);
    h.writeUInt16LE(path.length, 26);
    c.writeUInt32LE(0x02014b50);
    h.copy(c, 6, 4);
    c.writeUInt32LE(offset, 42);
    mutate(h, c);
    parts.push(h, path, packed);
    headers.push(c, path);
    offset += 30 + path.length + packed.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(Buffer.concat(headers).length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, ...headers, end]);
}

async function files(rows, images = [["red.jpg", red]]) {
  const book = new ExcelJS.Workbook();
  book.addWorksheet("Import").addRows([
    ["SKU", "Product Name", "Description", "Price", "Category", "Colour", "Set Pattern", "Sets", "Image File"],
    ...rows,
  ]);
  await book.xlsx.writeFile(paths.xlsx);
  await writeFile(paths.zip, archive(images));
  return paths;
}

async function done({ jobId }, expected = "completed") {
  let job;
  for (let i = 0; i < 400; i++) {
    job = await service.status(actor, jobId, true);
    if (job.status !== "running") break;
    await pause(25);
  }
  expect(job.status, JSON.stringify(job)).toBe(expected);
  return job;
}

async function run(rows, options = {}, expected = "completed", images) {
  const preview = await service.preview(actor, await files(rows, images), options);
  return done(await service.commit(actor, preview.previewToken, options), expected);
}

beforeAll(async () => {
  mongo = await MongoMemoryServer.create({ instance: { ip: "127.0.0.1" } });
  connection = await mongoose.createConnection(mongo.getUri("combined_test")).asPromise();
  const jpeg = background => sharp({ create: { width: 60, height: 90, channels: 3, background } }).jpeg().toBuffer();
  red = await jpeg("red");
  blue = await jpeg("blue");
});

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "combined-test-"));

  if (process.platform === "win32") {
    // Protect only this new, empty test directory before writing any fixtures.
    const { spawnSync } = await import("node:child_process");
    const system = process.env.SystemRoot || process.env.SYSTEMROOT;

    if (!system) {
      throw new Error("Windows SystemRoot is unavailable.");
    }

    function run(tool, args, step) {
      const result = spawnSync(join(system, "System32", tool), args, {
        encoding: "utf8",
        windowsHide: true,
        timeout: 10000,
      });

      if (result.error || result.status !== 0) {
        throw new Error(
          `Test directory setup failed during ${step} (${result.error?.code ?? result.status}).`
        );
      }

      return result.stdout;
    }

    const account = run(
      "whoami.exe",
      ["/user", "/fo", "csv", "/nh"],
      "user lookup"
    );

    const sid = account.match(/"(S-1-\d+(?:-\d+)+)"\s*$/)?.[1];

    if (!sid) {
      throw new Error("Cannot identify the Windows test user.");
    }

    // Grant access explicitly before removing inherited permissions.
    run(
      "icacls.exe",
      [root, "/grant:r", `*${sid}:(OI)(CI)F`, "/L"],
      "user grant"
    );

    run(
      "icacls.exe",
      [root, "/inheritance:r", "/L"],
      "inheritance removal"
    );
  }
  paths = { xlsx: join(root, "input.xlsx"), zip: join(root, "input.zip") };
  store = collections(connection.db);
  await store.products.createIndex({ sku: 1 }, { unique: true, sparse: true });
  await store.products.createIndex({ slug: 1 }, { unique: true });
  env = {};
  objects = new Map();
  r2 = {
    isR2Configured: () => true, getMissingR2Env: () => [],
    publicUrlForKey: key => prefix + key,
    keyFromPublicUrl: url => url.startsWith(prefix) ? url.slice(prefix.length) : null,
    r2ObjectExists: async key => objects.has(key),
    downloadR2File: (key, path) => writeFile(path, objects.get(key), { flag: "wx" }),
    uploadVerifiedFile: vi.fn(async (key,data) => {
      objects.set(key,data);
      return {key,url:prefix+key,size:data.length};
    }),
    deleteByUrls: vi.fn(async urls => urls.forEach(url => objects.delete(url.slice(prefix.length)))),
    uploadBuffer: vi.fn(async (key, data) => { objects.set(key, data); return prefix + key; }),
    deleteR2Keys: vi.fn(async ([key]) => Number(objects.delete(key))),
  };
  service = combinedImportService({ connection, root, env, r2, exclusiveMaintenance: fn => fn(async () => {}) });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await connection.db.dropDatabase();
  await rm(root, { force: true, recursive: true });
});
afterAll(async () => { await connection?.close(); await mongo?.stop(); });

it("sends the same detailed original through manual and colour ZIP uploads", async () => {
  const raw = await sharp({create:{width:2400,height:1200,channels:3,background:"#981929"}})
    .withMetadata({orientation:6}).jpeg({quality:95}).toBuffer();
  const file = {path:join(root,"manual.tmp")};
  await writeFile(file.path,raw);
  vi.doMock("../services/r2Service.js",()=>r2);
  try {
    const {processProductImages}=await import("../middlewares/productImageUpload.js");
    const ok=vi.fn();
    await processProductImages({files:{image:[file]}},{status:()=>({json:e=>{throw Error(e.message)}})},ok);
    expect(ok).toHaveBeenCalledOnce();
  } finally { vi.doUnmock("../services/r2Service.js"); }
  const output=objects.get(file.publicUrl.slice(prefix.length));
  expect(await sharp(output).metadata()).toMatchObject({format:"webp",width:1100,height:2200});
  const {data}=await sharp(output).resize(1,1).raw().toBuffer({resolveWithObject:true});
  [152,25,41].forEach((v,i)=>expect(Math.abs(v-data[i])).toBeLessThan(6));
  await run([row("DETAIL")],{},"completed",[["red.jpg",raw]]);
  const product=await store.products.findOne({sku:"DETAIL"});
  expect(objects.get(product.colourImages[0].images[0].slice(prefix.length))).toEqual(output);
  expect(objects.get(file.publicUrl.slice(prefix.length))).toEqual(output);
});

it("retains small dimensions and does not crush dense texture to 300 KiB", async()=>{
  const {optimizeImage}=await import("../services/imageService.js");
  expect(await optimizeImage(red)).toMatchObject({width:60,height:90});
  const dense=await sharp({create:{width:2000,height:1700,channels:3,noise:{type:"gaussian",mean:120,sigma:45}}}).jpeg().toBuffer();
  const result=await optimizeImage(dense);
  expect(result.width).toBeGreaterThanOrEqual(1920);
  expect(result.bytes).toBeGreaterThan(300*1024);
  expect(result.height/result.width).toBeCloseTo(.85,2);
});

it("imports the generated sample, serves the right galleries and leaves a repeat unchanged", async () => {
  const { generateCombinedImportTemplate } = await import("../scripts/generateCombinedImportTemplate.js");
  const { parseCombinedWorkbook } = await import("../utils/combinedImportWorkbook.js");
  const { imagesForColour } = await import("../../client/src/lib/setRules.js");
  const bytes = await generateCombinedImportTemplate();
  await writeFile(paths.xlsx, bytes);
  const data = await parseCombinedWorkbook(bytes);
  const names = data.rows.flatMap(r => r.values.imageFile.split("|"));
  const supplied = process.env.COMBINED_IMPORT_TEST_IMAGES_ZIP;
  if (supplied) {
    await writeFile(paths.zip, await readFile(supplied));
  } else {
    const photos = await Promise.all(names.map(async (name, i) => {
      const background = { r: i * 10, g: 50, b: 120 };
      const jpg = await sharp({ create: { width: 60, height: 90, channels: 3, background } })
        .jpeg().toBuffer();
      return [name, jpg];
    }));
    await writeFile(paths.zip, archive(photos));
  }
  const entries = await scanImageZip(paths.zip, new Set(), async () => {});
  expect(entries.map(e => e.path).sort()).toEqual([...names].sort());
  expect(names).toHaveLength(23);
  const p = await service.preview(actor, paths);
  expect(p.plan.groups.map(g => g.status)).toEqual(Array(5).fill("will-create"));
  expect(p.plan.imageIssues).toEqual([]);
  expect(p.plan.totals).toEqual({ products: 5, colourRows: 13, newConfigurations: 6,
    sets: 150, pieces: 689, imageReferences: 23 });
  expect(await store.products.countDocuments()).toBe(0);
  expect(objects.size).toBe(0);
  const job = await done(await service.commit(actor, p.previewToken));
  expect(job.counts.completed).toBe(5);
  const products = await store.products.find().sort({ sku: 1 }).toArray();
  expect(products.map(p => p.stock)).toEqual([225, 142, 72, 80, 170]);
  for (const product of products) {
    const rows = data.rows.filter(r => r.values.sku === product.sku);
    for (const { values } of rows) {
      const gallery = imagesForColour(product, " " + values.colour.toLowerCase() + " ");
      expect(gallery).toHaveLength(values.imageFile.split("|").length);
      for (const url of gallery) expect(objects.has(r2.keyFromPublicUrl(url))).toBe(true);
    }
    expect(product.image).toBe(imagesForColour(product, rows[0].values.colour)[0]);
  }
  const mixed = products[1];
  expect(mixed.setConfigs.map(s => [s.setId, s.piecesPerSet])).toEqual([["A", 4], ["B", 5]]);
  expect(imagesForColour(mixed, "Maroon")).not.toEqual(imagesForColour(mixed, "Navy Blue"));
  const again = await service.preview(actor, paths, { mode: "update" });
  expect(again.plan.groups.map(g => g.status)).toEqual(Array(5).fill("unchanged"));
  expect(await store.moves.countDocuments()).toBe(13);
  await done(await service.rollback(actor, job.jobId), "rolled-back");
  expect(await store.products.countDocuments()).toBe(0);
  expect(await store.moves.countDocuments({ type: "set_import_rollback" })).toBe(13);
});

it("commits the revised three-SKU example with 75 sets and 340 pieces", async () => {
  const input = await files([
    ...["Red", "Green", "Blue", "Pink"].map(c => row("SW-001", c, 10, "red.jpg", pattern + "-XXXL1")),
    row("SW-002", "Maroon", 15), row("SW-002", "Black", 8),
    row("SW-003", "Yellow", 12, "red.jpg", "M1-L1-XXL1-XXXL1"),
  ]);
  const p = await service.preview(actor, input);
  expect(p.plan.totals).toMatchObject({ products: 3, colourRows: 7, sets: 75, pieces: 340 });
  expect(p.plan.groups.map(g => g.status)).toEqual(Array(3).fill("will-create"));
  await done(await service.commit(actor, p.previewToken));
  const saved = await store.products.find().sort({ sku: 1 }).toArray();
  expect(saved.map(p => p.stock)).toEqual([200, 92, 48]);
  expect(saved[0].setConfigs[0].colours).toHaveLength(4);
  expect(r2.uploadBuffer).toHaveBeenCalledTimes(1);
});

it.each([[false, false], [true, false], [false, true], [true, true]])(
  "updates two of five colours independently with stock=%s and images=%s",
  async (overwriteStock, replaceImages) => {
    const colours = ["Red", "Blue", "Green", "Pink", "Black"];
    await run(colours.map(c => row("A", c, 10)));
    const before = await store.products.findOne({ sku: "A" });
    const options = { mode: "update", overwriteStock, replaceImages };
    const rows = [row("A", " red ", 3, "new.jpg"), row("A", "BLUE", 0, "new.jpg")];
    for (const r of rows) r[1] = "Updated suit";
    const p = await service.preview(actor, await files(rows, [["new.jpg", blue]]), options);
    const changes = p.plan.groups[0].changes;
    expect(changes.omitted).toBe(3);
    expect(changes.stockChanges.map(s => s.action)).toEqual(Array(2).fill(overwriteStock ? "update" : "preserve"));
    expect(changes.imageChanges.map(s => s.action)).toEqual(Array(2).fill(replaceImages ? "replace" : "preserve"));
    await done(await service.commit(actor, p.previewToken, options));
    const after = await store.products.findOne({ sku: "A" });
    expect(after.name).toBe("Updated suit");
    expect(after.stock).toBe(overwriteStock ? 132 : 200);
    expect(after.setConfigs[0].colours.map(c => c.availableSets))
      .toEqual(overwriteStock ? [3, 0, 10, 10, 10] : [10, 10, 10, 10, 10]);
    expect(after.image).toBe(before.image);
    expect(after.images).toEqual(before.images);
    expect(after.colourImages).toHaveLength(5);
    for (const [i, colour] of colours.entries()) {
      const lookup = p => p.colourImages.find(c => c.colour === colour).images;
      if (i < 2 && replaceImages) expect(lookup(after)).not.toEqual(lookup(before));
      else expect(lookup(after)).toEqual(lookup(before));
    }
  },
);

it("adds Red B without changing Red A and preserves a subsequent manual edit on rollback", async () => {
  await run([row("A", "Red", 10)]);
  await run([row("A", "Red", 5, "", pattern + "-XXXL1")], { mode: "update" });
  const p = await store.products.findOne({ sku: "A" });
  expect(p.setConfigs.map(s => [s.setId, s.colours[0].availableSets])).toEqual([["A", 10], ["B", 5]]);
  expect(p.stock).toBe(65);
  const job = await run([row("A", "Red", 12), row("A", "Blue", 7)], flags);
  await store.products.updateOne({ sku: "A" }, {
    $set: { "setConfigs.0.colours.0.availableSets": 11, stock: 97 },
  });
  const back = await done(await service.rollback(actor, job.jobId), "partially-rolled-back");
  expect(back.results[0].issues.join()).toMatch(/Red/);
  const saved = await store.products.findOne({ sku: "A" });
  expect(saved.setConfigs[0].colours.map(c => [c.colour, c.availableSets])).toEqual([["Red", 11]]);
  expect(saved.setConfigs[1].colours[0].availableSets).toBe(5);
  expect(saved.stock).toBe(69);
  expect(await store.moves.countDocuments({ type: "set_import_rollback", colour: "Blue" })).toBe(1);
});

it("records only successful changes after the second upload fails on standalone MongoDB", async () => {
  expect((await connection.db.command({ hello: 1 })).setName).toBeUndefined();
  env.COMBINED_IMPORT_UPLOAD_CONCURRENCY = "1";
  const save = r2.uploadBuffer.getMockImplementation();
  r2.uploadBuffer.mockImplementationOnce(save).mockRejectedValueOnce(new Error("Second upload failed"));
  const job = await run([row("A", "Red", 1, "red.jpg|blue.jpg"), row("B")],
    {}, "completed-with-failures", [["red.jpg", red], ["blue.jpg", blue]]);
  expect(job.counts).toMatchObject({ completed: 1, failed: 1, remaining: 0 });
  expect(await store.products.findOne({ sku: "A" })).toBeNull();
  expect((await store.products.findOne({ sku: "B" })).stock).toBe(20);
  expect(r2.uploadBuffer).toHaveBeenCalledTimes(2);
  expect(objects.size).toBe(1);
  expect(await store.moves.find().toArray()).toMatchObject([
    { sku: "B", actor, type: "set_import", unit: "sets", change: 5, colour: "Red", setId: "A" },
  ]);
  expect(await store.audits.find().toArray()).toMatchObject([
    { entityLabel: "B", actor, action: "set_import", after: { stock: 20 } },
  ]);
  await store.images.updateMany({}, { $set: { uploadedAt: new Date(0) } });
  expect((await service.cleanup(actor, true)).images).toBe(0);
  expect(objects.size).toBe(1);
  await done(await service.rollback(actor, job.jobId), "rolled-back");
  expect(await store.products.countDocuments()).toBe(0);
  expect(await store.moves.findOne({ type: "set_import_rollback" }))
    .toMatchObject({ sku: "B", actor, change: -5, colour: "Red" });
  expect(await store.audits.findOne({ action: "set_import_rollback" }))
    .toMatchObject({ entityLabel: "B", actor, before: { stock: 20 }, after: { stock: null } });
  expect(await store.moves.countDocuments()).toBe(2);
  expect(await store.audits.countDocuments()).toBe(2);
});

it("retains one shared image after rolling back only its second product", async () => {
  await run([row("A"), row("A", "Blue")]);
  const second = await run([row("B")]);
  expect(r2.uploadBuffer).toHaveBeenCalledTimes(1);
  const a = await store.products.findOne({ sku: "A" });
  expect((await store.products.findOne({ sku: "B" })).image).toBe(a.image);
  await done(await service.rollback(actor, second.jobId), "rolled-back");
  await store.images.updateMany({}, { $set: { uploadedAt: new Date(0) } });
  await service.cleanup(actor, true);
  expect(r2.deleteR2Keys).not.toHaveBeenCalled();
  expect(objects.has(r2.keyFromPublicUrl(a.image))).toBe(true);
  expect((await store.products.findOne({ sku: "A" })).stock).toBe(40);
});

it("rejects entire invalid groups with Excel row numbers and still commits the valid SKU", async () => {
  const input = await files([
    row("BAD"), row("GOOD"), row(" bad ", "Blue", 1, "red.jpg", "M1-L1-XL2-XXL1"),
    row("DUP", "Red"), row("MISSING", "Blue", 2, "absent.jpg"), row("dup", " red "),
    row("SIX", "Blue", 5, "red.jpg", "S1-M1-L1-XL1-XXL1-XXXL1"),
  ]);
  const p = await service.preview(actor, input);
  for (const [sku, rows, error] of [
    ["BAD", [2, 4], /exactly one piece/], ["DUP", [5, 7], /Duplicate colour/],
    ["MISSING", [6], /not found/], ["SIX", [8], /4|5|four|five/i],
  ]) {
    const group = p.plan.groups.find(g => g.sku === sku);
    expect(group).toMatchObject({ status: "rejected-SKU-group", rowNumbers: rows });
    expect(group.rows.flatMap(r => r.errors).join()).toMatch(error);
  }
  expect(await store.products.countDocuments()).toBe(0);
  expect(objects.size).toBe(0);
  const job = await done(await service.commit(actor, p.previewToken), "completed-with-failures");
  expect(job.counts).toMatchObject({ completed: 1, skipped: 4, remaining: 0 });
  expect(job.results.find(r => r.sku === "BAD")).toMatchObject({ rows: [2, 4], state: "skipped" });
  expect(await store.products.distinct("sku")).toEqual(["GOOD"]);
  expect(await store.moves.distinct("sku")).toEqual(["GOOD"]);
});

it("rejects truncated, fake and oversized photos per SKU without blocking other products", async () => {
  env.COMBINED_IMPORT_MAX_DIMENSION = "100";
  const wide = await sharp({ create: { width: 101, height: 32, channels: 3, background: "red" } })
    .jpeg().toBuffer();
  const pictures = [["cut.jpg", red.subarray(0, 40)], ["fake.jpg", Buffer.from("bad")],
    ["wide.jpg", wide], ["good.jpg", blue]];
  const input = await files(pictures.map(([name], i) => row("PIC-" + i, "Red", 1, name)), pictures);
  const p = await service.preview(actor, input);
  expect(p.plan.groups.slice(0, 3).map(g => g.status)).toEqual(Array(3).fill("rejected-SKU-group"));
  const job = await done(await service.commit(actor, p.previewToken), "completed-with-failures");
  expect(job.counts).toMatchObject({ completed: 1, skipped: 3 });
  expect(await store.products.distinct("sku")).toEqual(["PIC-3"]);
  expect(objects.size).toBe(1);
});

it("bounds total expanded ZIP bytes across individually permitted files", async () => {
  const { randomBytes } = await import("node:crypto");
  const zip = archive([["a.jpg", randomBytes(600000)], ["b.jpg", randomBytes(600000)]]);
  await writeFile(paths.zip, zip);
  const visit = vi.fn();
  await expect(scanImageZip(paths.zip, new Set(["a.jpg"]), visit,
    { COMBINED_IMPORT_MAX_UNCOMPRESSED_MB: "1" })).rejects.toThrow(/size or compression/i);
  expect(visit).not.toHaveBeenCalled();
});

it("stages privately without DB writes or uploads and commits one time across retries", async () => {
  const input = await files([row("SW-1"), row("SW-2"), row("SW-1", "Blue", 2, "x.jpg")],
    [["red.jpg", red], ["x.jpg", red]]);
  const p = await service.preview(actor, input);
  expect(p.plan.totals.pieces).toBe(48);
  expect((await connection.db.listCollections().toArray()).map(c => c.name)).toEqual(["products"]);
  expect(objects.size).toBe(0);
  await expect(service.commit("other", p.previewToken)).rejects.toThrow(/owner/);
  await expect(service.commit(actor, p.previewToken, flags)).rejects.toThrow(/settings/);
  const [first, concurrent] = await Promise.all([
    service.commit(actor, p.previewToken), service.commit(actor, p.previewToken),
  ]);
  expect(concurrent).toEqual(first);
  expect(await service.commit(actor, p.previewToken)).toEqual(first);
  const job = await done(first);
  expect(job.counts.completed).toBe(2);
  expect(job.processed).toBe(1);
  expect(job.uploaded).toBe(1);
  expect(await store.moves.countDocuments()).toBe(3);
  expect(await store.audits.countDocuments()).toBe(2);
  expect((await store.products.findOne({ sku: "SW-1" })).stock).toBe(28);
  expect(await service.commit(actor, p.previewToken)).toEqual(first);
  await expect(service.status("other", first.jobId)).rejects.toThrow(/unavailable/);
  await expect(service.rollback("other", first.jobId)).rejects.toThrow(/unavailable/);
  await done(await service.rollback(actor, first.jobId), "rolled-back");
  expect(await store.products.countDocuments()).toBe(0);
  expect(await store.moves.countDocuments()).toBe(6);
  expect(await store.audits.countDocuments()).toBe(4);
  const next = await service.preview(actor, input);
  expect(next.plan.groups[0].changes.newSets[0].setId).toBe("B");
});

it("leaves no partial product when a second image fails and continues with the next SKU", async () => {
  r2.uploadBuffer.mockRejectedValueOnce(new Error("No storage"));
  const job = await run([row("A", "Red", 1, "red.jpg|blue.jpg"), row("B")],
    {}, "completed-with-failures", [["red.jpg", red], ["blue.jpg", blue]]);
  expect(job.counts).toMatchObject({ completed: 1, failed: 1, remaining: 0 });
  expect(await store.products.findOne({ sku: "A" })).toBeNull();
  expect(await store.moves.countDocuments()).toBe(1);
  expect(await store.audits.countDocuments()).toBe(1);
});

it("skips stale writes and active reservations, including a stock-only concurrent change", async () => {
  await run([row("A"), row("B"), row("C")]);
  const p = await service.preview(actor, await files(["A", "B", "C"].map(s => row(s, "Red", 12))), flags);
  await store.products.updateOne({ sku: "A" }, { $set: { "setConfigs.0.colours.0.availableSets": 2, stock: 8 } });
  const b = await store.products.findOne({ sku: "B" });
  await store.orders.insertOne({ setStockReserved: true, items: [{ product: b._id }] });
  const job = await done(await service.commit(actor, p.previewToken, flags), "completed-with-failures");
  expect(job.counts).toMatchObject({ completed: 1, skipped: 2 });
  expect((await store.products.findOne({ sku: "A" })).stock).toBe(8);
  expect((await store.products.findOne({ sku: "B" })).stock).toBe(20);
  expect((await store.products.findOne({ sku: "C" })).stock).toBe(48);
});

it("restores safe colours, retains order deductions, keeps original galleries and logs history", async () => {
  await run([row("A"), row("A", "Blue"), row("A", "Pink")]);
  const job = await run([row("A", "Red", 12), row("A", "Blue", 7)], flags);
  const p = await store.products.findOne({ sku: "A" });
  expect(p.stock).toBe(96);
  await store.products.updateOne({ sku: "A" }, { $set: { "setConfigs.0.colours.0.availableSets": 11, stock: 92 } });
  await store.orders.insertOne({ items: [{ product: p._id, colour: "Red", setId: "A" }] });
  const back = await done(await service.rollback(actor, job.jobId), "partially-rolled-back");
  expect(back.results[0].issues[0]).toMatch(/Red/);
  const q = await store.products.findOne({ sku: "A" });
  expect(q.stock).toBe(84);
  expect(q.colourImages).toEqual(p.colourImages);
  expect(await store.moves.countDocuments({ type: "set_import_rollback" })).toBe(1);
});

it("recovers an interrupted history insert without repeating stock or image writes", async () => {
  const prototype = Object.getPrototypeOf(store.moves);
  const original = prototype.insertOne;
  let fail = true;
  vi.spyOn(prototype, "insertOne").mockImplementation(async function (doc, opts) {
    const result = await original.call(this, doc, opts);
    if (this.collectionName === "stockmovements" && fail) {
      fail = false;
      throw new Error("Lost acknowledgement");
    }
    return result;
  });
  const job = await run([row("A"), row("B")], {}, "interrupted");
  service = combinedImportService({ connection, root, env, r2 });
  await done(await service.resume(actor, job.jobId));
  expect(await store.moves.countDocuments()).toBe(2);
  expect(await store.audits.countDocuments()).toBe(2);
  expect(await store.products.countDocuments()).toBe(2);
  expect(r2.uploadBuffer).toHaveBeenCalledTimes(1);
});

it.each([
  ["traversal", "../a.jpg"], ["backslash", "x\\a.jpg"], ["absolute", "/a.jpg"],
  ["drive", "C:/a.jpg"], ["nested", "a.zip"],
  ["symlink", "a.jpg", (_, c) => c.writeUInt32LE(0xa0000000, 38)],
  ["encrypted", "a.jpg", (_, c) => c.writeUInt16LE(1, 8)],
  ["forged length", "a.jpg", (h, c) => { h.writeUInt32LE(1, 22); c.writeUInt32LE(1, 24); }],
  ["bad CRC", "a.jpg", (h, c) => { h.writeUInt32LE(0, 14); c.writeUInt32LE(0, 16); }],
  ["local mismatch", "a.jpg", h => h.writeUInt16LE(0, 8)],
])("rejects ZIP %s without exposing private paths", async (_, name, mutate) => {
  await writeFile(paths.zip, archive([[name, red]], mutate));
  await expect(scanImageZip(paths.zip, new Set(), vi.fn())).rejects.toThrow(/^(?!.*combined-test-).+/);
});

it("rejects a bomb, truncated data, an excessive entry count and a disguised ZIP", async () => {
  const sample = archive([["a.jpg", red]]);
  env.COMBINED_IMPORT_MAX_ZIP_ENTRIES = 1;
  for (const bytes of [archive([["x.jpg", Buffer.alloc(1500000)]]), sample.subarray(0, -2),
    archive([["a.jpg", red], ["b.jpg", red]]), archive([["x.jpg", sample]])]) {
    await writeFile(paths.zip, bytes);
    await expect(scanImageZip(paths.zip, new Set(), vi.fn(), env)).rejects.toThrow();
  }
});

it("rejects ambiguous names and bad content per SKU and checks pixel limits", async () => {
  const input = await files([row("A"), row("B", "Red", 1, "fake.jpg"), row("C", "Red", 1, "ok.jpg")],
    [["a/RED.jpg", red], ["b/red.jpg", blue], ["fake.jpg", Buffer.from("fake")], ["ok.jpg", red]]);
  const p = await service.preview(actor, input);
  expect(p.plan.imageIssues[0]).toMatchObject({ rows: [2], paths: ["a/RED.jpg", "b/red.jpg"] });
  expect(p.plan.groups.map(g => g.status)).toEqual(["rejected-SKU-group", "rejected-SKU-group", "will-create"]);
  const job = await done(await service.commit(actor, p.previewToken), "completed-with-failures");
  expect(job.counts).toMatchObject({ completed: 1, skipped: 2 });
  env.COMBINED_IMPORT_MAX_PIXELS = 100;
  const small = await service.preview(actor, await files([row("X")]));
  expect(small.plan.groups[0].rows[0].errors.join()).toMatch(/oversized/);
});

it("binds both files, validates limits, warns in preview and blocks a commit before writes", async () => {
  const input = await files([row("A")]);
  r2.isR2Configured = () => false;
  const p = await service.preview(actor, input);
  expect(p.plan.warnings.join()).toMatch(/R2/);
  await expect(service.commit(actor, p.previewToken)).rejects.toThrow(/R2/);
  r2.isR2Configured = () => true;
  env.COMBINED_IMPORT_SHARP_CONCURRENCY = "0";
  await expect(service.commit(actor, p.previewToken)).rejects.toThrow(/Invalid/);
  env.COMBINED_IMPORT_SHARP_CONCURRENCY = "1";
  const dir = join(root, tokenParts(p.previewToken).id);
  for (const file of ["images.zip", "input.xlsx"]) {
    const path = join(dir, file);
    const data = await readFile(path);
    await writeFile(path, "different content");
    await expect(service.commit(actor, p.previewToken)).rejects.toThrow(/changed/);
    await writeFile(path, data);
  }
  expect(await store.jobs.countDocuments()).toBe(0);
  expect(await store.locks.countDocuments()).toBe(0);
  expect(objects.size).toBe(0);
});

it("prevents concurrent workers and fences an expired lock owner", async () => {
  const lease = await acquireLease(store, "one");
  await expect(acquireLease(store, "two")).rejects.toThrow(/running/);
  await store.locks.updateOne({}, { $set: { until: new Date(0) } });
  const replacement = await acquireLease(store, "two");
  await expect(lease.guard()).rejects.toThrow(/expired/);
  await lease.release();
  expect(await replacement.guard()).toBeInstanceOf(Date);
  await replacement.release();
});

it("protects active previews and interrupted jobs and removes abandoned staging", async () => {
  const p = await service.preview(actor, await files([row("A")]));
  const { id } = tokenParts(p.previewToken);
  expect((await service.cleanup(actor)).stages).toBe(0);
  const dir = join(root, id);
  const json = join(dir, "preview.json");
  const old = new Date(0);
  await utimes(dir, old, old);
  expect((await service.cleanup(actor)).stages).toBe(0);
  await writeFile(join(dir, "expires"), "0");
  await store.jobs.insertOne({ _id: id, finished: false, status: "interrupted" });
  expect((await service.cleanup(actor)).stages).toBe(0);
  await store.jobs.deleteOne({ _id: id });
  expect((await service.cleanup(actor)).stages).toBe(1);
  await expect(readFile(json)).rejects.toThrow();
});

it("preserves gallery references and removes only proven old unpublished orphans", async () => {
  const job = await run([row("A")]);
  const upload = await store.images.findOne({});
  await store.products.updateOne({}, { $set: { image: "old", images: [] } });
  await store.images.updateOne({}, { $set: { uploadedAt: new Date(0) } });
  const hash = sha(red), key = "products/shared/" + hash + ".webp";
  objects.set(key, red);
  await store.images.insertOne({ _id: job.jobId + ":" + hash, jobId: job.jobId, hash, key,
    url: prefix + key, state: "uploaded", uploadedAt: new Date(0) });
  expect((await service.cleanup(actor, true)).images).toBe(1);
  expect(objects.has(upload.key)).toBe(true);
  expect(objects.has(key)).toBe(false);
});

it("keeps independent overwrite settings, adds a second set, and reuses existing verified content", async () => {
  await run([row("A")]);
  const initial = await store.products.findOne({ sku: "A" });
  const legacy = "products/old/" + initial.image.split("/").pop();
  objects.set(legacy, [...objects.values()][0]);
  await store.products.updateOne({}, { $set: { image: prefix + legacy } });
  await run([row("B")]);
  expect((await store.products.findOne({ sku: "B" })).image).toBe(prefix + legacy);
  await run([row("A", "Red", 2)], { mode: "update", replaceImages: true }, "completed", [["red.jpg", blue]]);
  const updated = await store.products.findOne({ sku: "A" });
  expect(updated.stock).toBe(20);
  expect(updated.image).toBe(prefix + legacy);
  expect(updated.colourImages).not.toEqual(initial.colourImages);
  await run([row("A", "Red", 3, "", pattern + "-XXXL1")], { mode: "update" });
  const p = await store.products.findOne({ sku: "A" });
  expect(p.setConfigs.map(s => s.setId)).toEqual(["A", "B"]);
  expect(p.stock).toBe(35);
  expect(p.colourImages).toEqual(updated.colourImages);
  expect(r2.uploadBuffer).toHaveBeenCalledTimes(2);
});

it("recovers a lost product acknowledgement from the prepared snapshot", async () => {
  const prototype = Object.getPrototypeOf(store.products);
  const original = prototype.insertOne;
  let once = true;
  vi.spyOn(prototype, "insertOne").mockImplementation(async function (doc, opts) {
    const result = await original.call(this, doc, opts);
    if (this.collectionName === "products" && once) {
      once = false;
      throw new Error("Lost product acknowledgement");
    }
    return result;
  });
  const job = await run([row("A")], {}, "interrupted");
  expect(await store.moves.countDocuments()).toBe(0);
  await done(await service.resume(actor, job.jobId));
  expect(await store.products.countDocuments()).toBe(1);
  expect(await store.moves.countDocuments()).toBe(1);
  expect(r2.uploadBuffer).toHaveBeenCalledTimes(1);
});

it("loses a final compare-and-write race without overwriting a later sale", async () => {
  await run([row("A")]);
  const prototype = Object.getPrototypeOf(store.products);
  const replace = prototype.replaceOne;
  vi.spyOn(prototype, "replaceOne").mockImplementation(async function (...args) {
    if (this.collectionName === "products") {
      await this.updateOne({ sku: "A" }, { $set: { "setConfigs.0.colours.0.availableSets": 1, stock: 4 } });
    }
    return replace.apply(this, args);
  });
  const job = await run([row("A", "Red", 11)], flags, "completed-with-failures");
  expect(job.counts.skipped).toBe(1);
  expect((await store.products.findOne({ sku: "A" })).stock).toBe(4);
  expect(await store.moves.countDocuments()).toBe(1);
});

it("detects a crashed worker by its expired lease and safely resumes pending work", async () => {
  const p = await service.preview(actor, await files([row("A")]));
  const { id, seal } = tokenParts(p.previewToken);
  await store.jobs.insertOne({ _id: id, seal, actor, status: "running", direction: "import",
    finished: false, total: 1, groupCount: 1, processed: 1, options: p.plan.options, owner: "old" });
  await store.locks.insertOne({ _id: "catalogue-import", jobId: id, owner: "old", until: new Date(0) });
  expect((await service.status(actor, id)).status).toBe("interrupted");
  const result = await done(await service.resume(actor, id));
  expect(result.counts).toMatchObject({ completed: 1, remaining: 0 });
});

it("fails closed on an unhealthy database or insufficient disk space", async () => {
  const offline = combinedImportService({ connection: { readyState: 0 }, root, r2 });
  await expect(offline.preview(actor, paths)).rejects.toThrow(/Database/);
  const { checkSpace } = await import("../services/combinedImportStage.js");
  await expect(checkSpace(root, Number.MAX_SAFE_INTEGER)).rejects.toThrow(/disk space/);
  expect(await store.jobs.countDocuments()).toBe(0);
});

it("refuses rollback of a newly created product with order activity", async () => {
  const job = await run([row("A")]);
  const product = await store.products.findOne({});
  await store.orders.insertOne({ items: [{ product: product._id, colour: "Red", setId: "A" }] });
  await done(await service.rollback(actor, job.jobId), "partially-rolled-back");
  expect(await store.products.countDocuments()).toBe(1);
  expect(await store.moves.countDocuments()).toBe(1);
});

it("preserves a newly added set emptied manually before rollback", async () => {
  await run([row("A")]);
  const job = await run([row("A", "Red", 3, "", pattern + "-XXXL1")], { mode: "update" });
  await store.products.updateOne({ sku: "A", "setConfigs.1.setId": "B" },
    { $set: { "setConfigs.1.colours": [], stock: 20 } });
  const edited = await store.products.findOne({ sku: "A" });
  expect(edited.setConfigs[1].colours).toEqual([]);
  const result = await done(await service.rollback(actor, job.jobId), "partially-rolled-back");
  expect(result.results[0].issues.join()).toMatch(/Set B/);
  expect(await store.products.findOne({ sku: "A" })).toEqual(edited);
});