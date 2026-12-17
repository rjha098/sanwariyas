// FILE: server/tests/combinedImportListing.test.js
// ACTION: NEW
import { afterAll, beforeAll, expect, it } from "vitest";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";
import Product from "../models/Product.js";
import { listColourInventory } from "../services/setInventoryService.js";
import { getAdminProducts } from "../services/productService.js";

let mongo, sample;
const date = new Date("2025-01-01");
const sizes = ["M", "L", "XL", "XXL"].map(size => ({ size, qty: 1 }));

beforeAll(async () => {
  mongo = await MongoMemoryServer.create({ instance: { ip: "127.0.0.1" } });
  await mongoose.connect(mongo.getUri("listing_test"), { autoIndex: false, autoCreate: false });
  sample = Array.from({ length: 3005 }, (_, i) => ({
    _id: new mongoose.Types.ObjectId(), name: "Test outfit " + i, sku: "PROD-" + i,
    slug: "prod-" + i, category: i <= 4 ? "Linen" : "Cotton", lowStockSets: 5,
    stock: 52, updatedAt: date, createdAt: date,
    colourImages: [{ colour: "Red", images: ["red.jpg"] }],
    setConfigs: [{ setId: "A", piecesPerSet: 4, sizes, colours: [
      { colour: "Red", availableSets: 10 }, { colour: "Blue", availableSets: 3 },
      { colour: "Green", availableSets: 0 },
    ] }],
  }));
  await Product.collection.insertMany(sample);
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongo?.stop();
});

it("reaches the last colour inventory page and preserves totals", async () => {
  const r = await listColourInventory({ page: 301, limit: 10 });
  expect(r.products.map(p => p.sku)).toEqual(["PROD-4", "PROD-3", "PROD-2", "PROD-1", "PROD-0"]);
  expect(r.pagination).toEqual({ page: 301, limit: 10, pages: 301, total: 3005 });
  expect(r.summary).toEqual({
    products: 3005, colours: 9015, totalSets: 39065, outColours: 3005, lowColours: 3005,
  });
  expect(r.products[0].sets[0].colours[0].images).toEqual(["red.jpg"]);
});

it("applies both filters to one colour and marks nonmatching siblings", async () => {
  const r = await listColourInventory({ search: "linen", colour: "blu", status: "low", limit: 2 });
  expect(r.products).toHaveLength(2);
  expect(r.summary).toEqual({ products: 5, colours: 15, totalSets: 65, outColours: 5, lowColours: 5 });
  expect(r.products[0].sets[0].colours.map(c => c.matches)).toEqual([false, true, false]);
  const no = await listColourInventory({ colour: "red", status: "low" });
  expect(no.products).toHaveLength(0);
  expect(no.summary.products).toBe(0);
});

it("retains totals on an empty page and supports literal and SKU searches", async () => {
  expect((await listColourInventory({ page: 500 })).summary.totalSets).toBe(39065);
  expect((await listColourInventory({ search: "prod-3003", status: "out" })).pagination.total).toBe(1);
  expect((await listColourInventory({ colour: ".*" })).pagination.total).toBe(0);
  const r = await listColourInventory({ search: "PROD-3002", status: "in", limit: 1000 });
  expect(r.pagination.limit).toBe(50);
});

it("keeps admin order stable across tied timestamps beyond 3000", async () => {
  const r = await getAdminProducts({ page: 251, limit: 12 });
  expect(r.products.map(p => p.sku)).toEqual(["PROD-4", "PROD-3", "PROD-2", "PROD-1", "PROD-0"]);
  expect(r.pagination.pages).toBe(251);
  const page = await getAdminProducts({ search: "Linen", page: 2, limit: 3 });
  expect(page.products.map(p => p.sku)).toEqual(["PROD-1", "PROD-0"]);
});

it("keeps empty products and supports multiple sets and a zero threshold", async () => {
  const a = sample[0].setConfigs[0];
  const b = { ...a, setId: "B", piecesPerSet: 5, sizes: [...sizes, { size: "XXXL", qty: 1 }] };
  const extra = [
    { ...sample[0], _id: new mongoose.Types.ObjectId(), sku: "EDGE-1", slug: "edge-1",
      stock: 0, setConfigs: [{ ...a, colours: [] }] },
    { ...sample[0], _id: new mongoose.Types.ObjectId(), sku: "EDGE-2", slug: "edge-2",
      stock: 117, lowStockSets: 0, setConfigs: [a, b] },
  ];
  try {
    await Product.collection.insertMany(extra);
    const r = await listColourInventory({ search: "EDGE-" });
    expect(r.summary).toEqual({ products: 2, colours: 6, lowColours: 0, outColours: 2, totalSets: 26 });
    const query = { search: "EDGE-", colour: "Blue" };
    expect((await listColourInventory({ ...query, status: "in" })).pagination.total).toBe(1);
    expect((await listColourInventory({ ...query, status: "low" })).pagination.total).toBe(0);
  } finally {
    await Product.collection.deleteMany({ _id: { $in: extra.map(p => p._id) } });
  }
});