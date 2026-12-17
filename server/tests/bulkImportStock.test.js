// FILE: server/tests/bulkImportStock.test.js
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import ProductModel from "../models/Product.js";
import {
  bulkStockConflict,
  guardBulkStockSave,
} from "../services/bulkImportStock.js";

function fourPieceSet() {
  return {
    setId: "A",
    piecesPerSet: 4,
    sizes: ["M", "L", "XL", "XXL"].map((size) => ({ size, qty: 1 })),
    colours: [{ colour: "Red", availableSets: 10 }],
  };
}

describe("legacy product CSV stock decisions", () => {
  it("leaves a new product eligible for creation", () => {
    expect(bulkStockConflict(null, 12)).toBeNull();
  });

  it.each([12, 0, 40])("rejects explicit stock %i for a set product", (value) => {
    const product = { stock: 40, setConfigs: [fourPieceSet()] };
    const reason = bulkStockConflict(product, value);
    expect(reason).toMatch(/set inventory/i);
    expect(() => guardBulkStockSave(product, { stock: value })).toThrow(reason);
    expect(product.stock).toBe(40);
    expect(product.$where).toBeUndefined();
  });

  it.each(["", "   ", null, undefined])("ignores blank stock %j", (value) => {
    const product = { stock: 40, setConfigs: [fourPieceSet()] };
    const fields = { stock: value, name: "Updated suit" };
    expect(bulkStockConflict(product, value)).toBeNull();
    guardBulkStockSave(product, fields);
    expect(fields).toEqual({ name: "Updated suit" });
    expect(product.$where).toBeUndefined();
  });

  it("blocks a configuration that cannot be read safely", () => {
    expect(bulkStockConflict({ setConfigs: {} }, 12)).toMatch(/cannot verify/i);
  });

  it("requires a missing stock field to remain absent when a default masks it", () => {
    const product = { stock: 0, $isDefault: (key) => key === "stock" };
    guardBulkStockSave(product, { stock: 12 });
    expect(product.$where.stock).toEqual({ $exists: false });
  });
});

describe("legacy product CSV conditional saves", () => {
  let mongo, connection, Product;
  let serial = 0;

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create({ instance: { ip: "127.0.0.1" } });
    connection = mongoose.createConnection(mongo.getUri("bulk_stock_test"));
    await connection.asPromise();
    Product = connection.model("Product", ProductModel.schema);
    await Product.init();
  }, 120000);

  afterAll(async () => {
    try {
      await connection?.close();
    } finally {
      await mongo?.stop();
    }
  });

  async function seed(sets = []) {
    serial += 1;
    const sku = "SUIT-" + serial;
    const created = await Product.create({
      sku,
      slug: sku.toLowerCase(),
      name: "Cotton suit",
      description: "Printed cotton suit",
      price: 749,
      gstRate: 5,
      hsnCode: "6211",
      image: "https://images.example.test/red.webp",
      stock: 40,
      setConfigs: sets,
    });
    return Product.findOne({ sku: created.sku }).orFail();
  }

  const read = (doc) => Product.collection.findOne({ _id: doc._id });

  async function expectConflict(doc) {
    await expect(doc.save()).rejects.toMatchObject({
      name: expect.stringMatching(/^(DocumentNotFoundError|VersionError)$/),
    });
  }

  it("allows a plain product to be set to zero", async () => {
    const doc = await seed();
    const fields = { stock: 0 };
    guardBulkStockSave(doc, fields);
    Object.assign(doc, fields);
    await doc.save();
    expect((await read(doc)).stock).toBe(0);
  });

  it("preserves derived stock and colours during a metadata-only edit", async () => {
    const doc = await seed([fourPieceSet()]);
    const before = await read(doc);
    const fields = { name: "Updated cotton suit" };
    guardBulkStockSave(doc, fields);
    Object.assign(doc, fields);
    await doc.save();
    const after = await read(doc);
    expect(after.name).toBe(fields.name);
    expect(after.stock).toBe(40);
    expect(after.setConfigs).toEqual(before.setConfigs);
  });

  it("rejects a document that omitted setConfigs from its projection", async () => {
    const doc = await seed([fourPieceSet()]);
    const partial = await Product.findById(doc._id).select("sku stock").orFail();
    expect(() => guardBulkStockSave(partial, { stock: 12 })).toThrow(/cannot verify/i);
    expect((await read(doc)).stock).toBe(40);
  });

  it("preserves a concurrent sale even when updatedAt is unchanged", async () => {
    const doc = await seed();
    guardBulkStockSave(doc, { stock: 12 });
    doc.stock = 12;
    await Product.collection.updateOne({ _id: doc._id }, { $inc: { stock: -2 } });
    await expectConflict(doc);
    expect((await read(doc)).stock).toBe(38);
  });

  it("blocks a conversion to sets even when stock and updatedAt are unchanged", async () => {
    const doc = await seed();
    guardBulkStockSave(doc, { stock: 12 });
    doc.stock = 12;
    doc.name = "Stale import";
    await Product.collection.updateOne(
      { _id: doc._id },
      { $set: { setConfigs: [fourPieceSet()] } },
    );
    await expectConflict(doc);
    const after = await read(doc);
    expect(after.stock).toBe(40);
    expect(after.name).toBe("Cotton suit");
    expect(after.setConfigs[0].colours[0].availableSets).toBe(10);
  });

  it("keeps an existing save condition in force", async () => {
    const doc = await seed();
    doc.$where = { sku: "OTHER-SKU" };
    guardBulkStockSave(doc, { stock: 12 });
    doc.stock = 12;
    await expectConflict(doc);
    expect((await read(doc)).stock).toBe(40);
  });

  it("preserves a later edit even if the stock total is unchanged", async () => {
    const doc = await seed();
    expect(doc.updatedAt).toBeInstanceOf(Date);
    guardBulkStockSave(doc, { stock: 12 });
    doc.stock = 12;
    await Product.collection.updateOne(
      { _id: doc._id },
      { $set: { name: "Later edit", updatedAt: new Date(+doc.updatedAt + 5000) } },
    );
    await expectConflict(doc);
    expect(await read(doc)).toMatchObject({ stock: 40, name: "Later edit" });
  });
});