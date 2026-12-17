// FILE: server/tests/bulkImportIntegration.test.js
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32 } from "node:zlib";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import sharp from "sharp";
import Product from "../models/Product.js";
import { getJob, startImportJob } from "../services/bulkImportService.js";
import { uploadBuffer, deleteByUrls } from "../services/r2Service.js";
import { logMovement } from "../services/inventoryService.js";
import { syncStockFromZoho } from "../services/zohoSyncService.js";

vi.mock("../services/r2Service.js", () => ({
  isR2Configured: () => true,
  getMissingR2Env: () => [],
  uploadBuffer: vi.fn(async () => {
    throw new Error("Unexpected upload during CSV stock test");
  }),
  deleteByUrls: vi.fn(),
}));
vi.mock("../services/inventoryService.js", () => ({ logMovement: vi.fn() }));
vi.mock("../services/zohoService.js", () => ({
  isStockMasterZoho: () => false,
}));
vi.mock("../services/zohoSyncService.js", () => ({
  syncStockFromZoho: vi.fn(),
}));

let mongo, dir, zip, testDb;
let serial = 0;

// One uncompressed JPEG in a standard ZIP. No external files are needed.
function photoZip(bytes) {
  const name = Buffer.from("photo.jpg");
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(33, 12);
  local.writeUInt32LE(crc32(bytes), 14);
  local.writeUInt32LE(bytes.length, 18);
  local.writeUInt32LE(bytes.length, 22);
  local.writeUInt16LE(name.length, 26);

  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  local.copy(central, 6, 4, 30);

  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + name.length, 12);
  end.writeUInt32LE(local.length + name.length + bytes.length, 16);
  return Buffer.concat([local, name, bytes, central, name, end]);
}

async function seed(sku, pieces) {
  const sizes = ["M", "L", "XL", "XXL", "XXXL"].slice(0, pieces);
  await Product.create({
    sku,
    slug: sku.toLowerCase(),
    name: "Original suit",
    description: "Printed cotton suit",
    category: "Suits",
    price: 749,
    gstRate: 5,
    hsnCode: "6211",
    image: "https://images.example.test/red.webp",
    stock: pieces ? 10 * pieces : 40,
    setConfigs: pieces
      ? [
          {
            setId: "A",
            piecesPerSet: pieces,
            sizes: sizes.map((size) => ({ size, qty: 1 })),
            colours: [{ colour: "Red", availableSets: 10 }],
          },
        ]
      : [],
  });
}

beforeAll(async () => {
  if (
    mongoose.connection.readyState !== 0 ||
    Product.db !== mongoose.connection
  ) {
    throw new Error("Expected an unused default Mongoose connection");
  }
  mongo = await MongoMemoryServer.create({ instance: { ip: "127.0.0.1" } });
  await mongoose.connect(mongo.getUri("legacy_csv_test"));
  testDb = mongoose.connection.db;
  await Product.init();
  await seed("FOUR", 4);
  await seed("FIVE", 5);
  await seed("PLAIN", 0);
  await seed("RACE", 0);
  dir = await mkdtemp(join(tmpdir(), "legacy-csv-"));
  const jpeg = await sharp({
    create: { width: 60, height: 90, channels: 3, background: "red" },
  })
    .jpeg()
    .toBuffer();
  zip = photoZip(jpeg);
}, 120000);

afterEach(() => {
  try {
    expect(uploadBuffer).not.toHaveBeenCalled();
    expect(deleteByUrls).not.toHaveBeenCalled();
    expect(syncStockFromZoho).not.toHaveBeenCalled();
  } finally {
    vi.restoreAllMocks();
    vi.clearAllMocks();
  }
});

afterAll(async () => {
  try {
    if (testDb && mongoose.connection.db === testDb)
      await mongoose.disconnect();
  } finally {
    await mongo?.stop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

function row(sku, stock, image = "", slug = sku.toLowerCase()) {
  return [
    sku,
    "Updated suit",
    slug,
    "Printed cotton suit",
    749,
    "Suits",
    stock,
    image,
  ].join(",");
}

const read = (sku) => Product.collection.findOne({ sku });
const snapshot = () => Product.collection.find({}).sort({ sku: 1 }).toArray();

async function run(
  rows,
  { header = "stock", mode = "upsert", dryRun = true } = {},
) {
  if (
    !testDb ||
    mongoose.connection.db !== testDb ||
    Product.db.db !== testDb
  ) {
    throw new Error("Refusing to run outside the temporary database");
  }
  const file = String(++serial);
  const csvPath = join(dir, file + ".csv");
  const zipPath = join(dir, file + ".zip");
  const columns = [
    "sku",
    "name",
    "slug",
    "description",
    "price",
    "category",
    header,
    "image",
  ];
  await writeFile(csvPath, [columns.join(","), ...rows, ""].join("\r\n"));
  await writeFile(zipPath, zip);

  const before = dryRun ? await snapshot() : null;
  const started = await startImportJob({
    csvPath,
    zipPath,
    mode,
    dryRun,
    actor: "test-admin",
  });
  const id =
    typeof started === "string" ? started : (started?.id ?? started?.jobId);
  expect(id).toBeTruthy();

  let job;
  await vi.waitFor(
    () => {
      job = getJob(id);
      expect(["done", "failed"]).toContain(job?.status);
    },
    { timeout: 20000, interval: 50 },
  );
  expect(job.status, job.error || "CSV import job failed").toBe("done");
  expect(job.rows).toHaveLength(rows.length);
  if (dryRun) {
    expect(await snapshot()).toEqual(before);
    expect(logMovement).not.toHaveBeenCalled();
  }
  return job.rows;
}

it.each(["stock", "quantity", "qty"])(
  "checks mixed rows using %s",
  async (header) => {
    const result = await run(
      [
        row("FOUR", 12, "photo.jpg"),
        row("FIVE", 0),
        row("PLAIN", 0),
        row("NEW", 12, "photo.jpg"),
      ],
      { header },
    );
    expect(result.map((r) => r.status)).toEqual([
      "invalid",
      "invalid",
      "will-update",
      "will-create",
    ]);
    expect(result[0].message).toMatch(/set inventory/i);
    expect(result[1].message).toMatch(/set inventory/i);
  },
);

it("allows blank stock and blank photos for existing set products", async () => {
  const result = await run([row("FOUR", ""), row("FIVE", "   ")]);
  expect(result.map((r) => r.status)).toEqual(["will-update", "will-update"]);
});

it("rejects explicit stock even when the piece total matches", async () => {
  const [result] = await run([row("FOUR", 40)]);
  expect(result.status).toBe("invalid");
  expect(result.message).toMatch(/set inventory/i);
});

it("preserves create-only rejection for an existing SKU", async () => {
  const [result] = await run([row("FOUR", 12)], { mode: "create" });
  expect(result.status).toBe("invalid");
  expect(result.message).toMatch(/sku already exists/i);
  expect(result.message).not.toMatch(/set inventory/i);
});

it("retains both the stock conflict and another product's slug conflict", async () => {
  const [result] = await run([row("FOUR", 12, "", "five")]);
  expect(result.status).toBe("invalid");
  expect(result.message).toMatch(/set inventory/i);
  expect(result.message).toMatch(/already used by another product/i);
});

it("does not turn a fractional quantity into a valid blank", async () => {
  const [result] = await run([row("PLAIN", "1.5")]);
  expect(result.status).toBe("invalid");
  expect(result.message).toMatch(/stock must be a whole number/i);
});

it("commits only eligible updates and logs only the plain stock change", async () => {
  const four = await read("FOUR");
  const five = await read("FIVE");
  const result = await run(
    [row("FOUR", 12, "photo.jpg"), row("FIVE", ""), row("PLAIN", 0)],
    { dryRun: false },
  );

  expect(result[0].message).toMatch(/set inventory/i);
  expect(await read("FOUR")).toEqual(four);
  const edited = await read("FIVE");
  expect(edited.name).toBe("Updated suit");
  expect(edited.stock).toBe(50);
  expect(edited.setConfigs).toEqual(five.setConfigs);
  expect(edited.image).toBe(five.image);
  expect((await read("PLAIN")).stock).toBe(0);
  expect(logMovement).toHaveBeenCalledTimes(1);
  expect(logMovement.mock.calls[0][0]).toMatchObject({
    type: "import",
    before: 40,
    after: 0,
  });
});

it("protects a sale arriving immediately before the import saves", async () => {
  const original = Product.prototype.save;
  let raced = false;
  vi.spyOn(Product.prototype, "save").mockImplementation(async function (
    ...args
  ) {
    if (this.sku === "RACE" && !raced) {
      raced = true;
      await Product.collection.updateOne(
        { _id: this._id },
        { $inc: { stock: -2 } },
      );
    }
    return original.apply(this, args);
  });
  const [result] = await run([row("RACE", 12)], { dryRun: false });
  expect(raced).toBe(true);
  expect(result.message).toMatch(/changed during import/i);
  const saved = await read("RACE");
  expect(saved.stock).toBe(38);
  expect(saved.name).toBe("Original suit");
  expect(logMovement).not.toHaveBeenCalled();
});
