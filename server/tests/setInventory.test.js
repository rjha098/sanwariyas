// File ->> Server/tests/setInventory.test.js

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import mongoose from "mongoose";
import ExcelJS from "exceljs";
import { MongoMemoryServer } from "mongodb-memory-server";
import Product from "../models/Product.js";
import Order from "../models/Order.js";
import Notification from "../models/Notification.js";
import StockMovement from "../models/StockMovement.js";
import {
  createOrder,
  markOrderPaid,
  updateOrderStatus,
} from "../services/orderService.js";
import {
  previewImport,
  commitImport,
  rollbackImport,
  changeColourStock,
  addColour,
  removeColour,
  listColourInventory,
} from "../services/setInventoryService.js";
import { validateComposition, stockStatus } from "../utils/setRules.js";

let mem;
beforeAll(async () => {
  process.env.GST_DEFAULT_HSN = "6204";
  process.env.GST_DEFAULT_RATE = "5";
  mem = await MongoMemoryServer.create();
  await mongoose.connect(mem.getUri("test"));
});
afterAll(async () => {
  await mongoose.disconnect();
  await mem.stop();
});
beforeEach(async () => {
  await Promise.all([
    Product.deleteMany({}),
    Order.deleteMany({}),
    Notification.deleteMany({}),
    StockMovement.deleteMany({}),
  ]);
});

let n = 0;
const makeProduct = (extra = {}) => {
  n += 1;
  return Product.create({
    name: `Kurti ${n}`,
    slug: `kurti-${n}`,
    sku: `SW-${1000 + n}`,
    description: "d",
    price: 500,
    image: "https://cdn.example.com/products/main.webp",
    images: ["https://cdn.example.com/products/pink-front.webp"],
    ...extra,
  });
};

const workbook = async ({ composition = [], stock = [], skipSheet } = {}) => {
  const wb = new ExcelJS.Workbook();
  if (skipSheet !== "comp") {
    const c = wb.addWorksheet("Set Composition");
    c.addRow(["SKU", "Set ID", "Size", "Pieces per Set"]);
    composition.forEach((r) => c.addRow(r));
  }
  const s = wb.addWorksheet("Colour Stock");
  s.addRow(["SKU", "Set ID", "Colour", "Available Sets", "Colour Image References"]);
  stock.forEach((r) => s.addRow(r));
  return Buffer.from(await wb.xlsx.writeBuffer());
};

const kurtiComposition = (sku) => [
  [sku, "A", "M", 1],
  [sku, "A", "L", 1],
  [sku, "A", "XL", 2],
  [sku, "A", "XXL", 1],
];

const importOk = async (buffer, opts = {}) => {
  const preview = await previewImport({ buffer, fileName: "t.xlsx", actor: "admin@x.com" });
  expect(preview.errors).toEqual([]);
  return commitImport({ previewId: preview.previewId, actor: "admin@x.com", ...opts });
};

const seedKurti = async () => {
  const product = await makeProduct();
  await importOk(
    await workbook({
      composition: kurtiComposition(product.sku),
      stock: [
        [product.sku, "A", "Pink", 20, ""],
        [product.sku, "A", "Red", 12, ""],
        [product.sku, "A", "Black", 8, ""],
      ],
    }),
  );
  return Product.findById(product._id);
};

const colourSets = (product, colour) =>
  product.setConfigs[0].colours.find((c) => c.colour === colour).availableSets;

const addr = {
  addressLine1: "1 Test Road",
  city: "Jaipur",
  state: "Rajasthan",
  pincode: "302001",
  country: "India",
};
const buyer = { name: "B", email: "b@x.com", phone: "", company: "" };
const line = (product, colour, sets, setId = "A") => ({
  productId: String(product._id),
  setId,
  colour,
  sets,
});
const order = (cart) => createOrder(new mongoose.Types.ObjectId(), buyer, cart, addr);

describe("composition rules", () => {
  it("accepts a 5-piece set with a missing size and a size holding 2 pieces", () => {
    const r = validateComposition([
      { size: "m", qty: 1 },
      { size: "L", qty: 1 },
      { size: "XL", qty: 2 },
      { size: "XXL", qty: 1 },
    ]);
    expect(r.errors).toEqual([]);
    expect(r.piecesPerSet).toBe(5);
  });
  it("accepts a 4-piece set", () => {
    const r = validateComposition([
      { size: "S", qty: 1 },
      { size: "M", qty: 1 },
      { size: "L", qty: 1 },
      { size: "XL", qty: 1 },
    ]);
    expect(r.errors).toEqual([]);
    expect(r.piecesPerSet).toBe(4);
  });
  it.each([3, 6])("rejects a set that totals %i pieces", (qty) => {
    expect(validateComposition([{ size: "M", qty }]).errors[0]).toContain("4 or 5");
  });
  it("rejects duplicate sizes and zero quantities", () => {
    expect(validateComposition([{ size: "M", qty: 0 }, { size: "L", qty: 5 }]).errors.length).toBeGreaterThan(0);
    expect(validateComposition([{ size: "M", qty: 2 }, { size: "m", qty: 3 }]).errors[0]).toContain("more than once");
  });
  it("classifies stock status", () => {
    expect(stockStatus(0)).toBe("out");
    expect(stockStatus(8)).toBe("low");
    expect(stockStatus(12)).toBe("in");
  });
});

describe("excel import", () => {
  it("imports one composition and applies it to every colour with different stock", async () => {
    const p = await seedKurti();
    expect(p.setConfigs).toHaveLength(1);
    expect(p.setConfigs[0].piecesPerSet).toBe(5);
    expect(p.setConfigs[0].sizes.map((s) => `${s.size}:${s.qty}`)).toEqual(["M:1", "L:1", "XL:2", "XXL:1"]);
    expect(colourSets(p, "Pink")).toBe(20);
    expect(colourSets(p, "Red")).toBe(12);
    expect(colourSets(p, "Black")).toBe(8);
    expect(p.stock).toBe(200); // (20+12+8) sets x 5 pieces, derived
  });

  it("supports a 4-piece set on another product and different compositions per product", async () => {
    const a = await seedKurti();
    const b = await makeProduct();
    await importOk(
      await workbook({
        composition: [[b.sku, "A", "S", 1], [b.sku, "A", "M", 1], [b.sku, "A", "L", 1], [b.sku, "A", "XL", 1]],
        stock: [[b.sku, "A", "Maroon", 15, ""]],
      }),
    );
    const fresh = await Product.findById(b._id);
    expect(fresh.setConfigs[0].piecesPerSet).toBe(4);
    expect(fresh.stock).toBe(60);
    expect(a.setConfigs[0].piecesPerSet).toBe(5);
  });

  it("reports row-level errors and blocks the commit", async () => {
    const p = await makeProduct();
    const buffer = await workbook({
      composition: [
        [p.sku, "A", "M", 3],
        [p.sku, "A", "L", 3],
        ["NOPE-1", "A", "M", 1],
        [p.sku, "B", "M", 1],
        [p.sku, "B", "M", 4],
      ],
      stock: [
        [p.sku, "A", "Pink", "abc", ""],
        [p.sku, "B", "Red", 5, ""],
        [p.sku, "C", "Red", 5, ""],
        ["NOPE-1", "A", "Red", 5, ""],
        [p.sku, "B", "Red", 6, ""],
      ],
    });
    const preview = await previewImport({ buffer, actor: "a" });
    expect(preview.canCommit).toBe(false);
    const messages = preview.errors.map((e) => e.message).join(" | ");
    expect(messages).toContain("adds up to 6");
    expect(messages).toContain("SKU not found");
    expect(messages).toContain("already listed");
    expect(messages).toContain("whole number");
    expect(messages).toContain("no size composition");
    expect(preview.errors.every((e) => e.row !== undefined && e.sheet !== undefined)).toBe(true);
    await expect(commitImport({ previewId: preview.previewId, actor: "a" })).rejects.toThrow(/errors/);
    expect((await Product.findById(p._id)).setConfigs).toHaveLength(0);
  });

  it("flags a colour image reference that matches no image of the product", async () => {
    const p = await makeProduct();
    const preview = await previewImport({
      buffer: await workbook({
        composition: kurtiComposition(p.sku),
        stock: [[p.sku, "A", "Blue", 4, "not-on-this-product.jpg"]],
      }),
      actor: "a",
    });
    expect(preview.canCommit).toBe(false);
    expect(preview.errors[0].message).toContain("does not match any image");
    expect(preview.errors[0]).toMatchObject({ sheet: "Colour Stock", row: 2 });
  });

  it("rejects a workbook without the Set Composition sheet", async () => {
    await expect(previewImport({ buffer: await workbook({ skipSheet: "comp" }), actor: "a" })).rejects.toThrow(/Set Composition/);
  });

  it("rejects a file that is not xlsx", async () => {
    await expect(previewImport({ buffer: Buffer.from("sku,set\n1,2"), actor: "a" })).rejects.toThrow(/xlsx/);
  });

  it("maps colour image references to the right colour, in order", async () => {
    const p = await makeProduct();
    await importOk(
      await workbook({
        composition: kurtiComposition(p.sku),
        stock: [
          [p.sku, "A", "Pink", 5, "pink-front, https://cdn.example.com/products/pink-back.webp"],
          [p.sku, "A", "Red", 5, ""],
        ],
      }),
    );
    const fresh = await Product.findById(p._id).lean();
    const pink = fresh.colourImages.find((c) => c.colour === "Pink");
    expect(pink.images).toEqual([
      "https://cdn.example.com/products/pink-front.webp",
      "https://cdn.example.com/products/pink-back.webp",
    ]);
    expect(fresh.colourImages.find((c) => c.colour === "Red")).toBeUndefined();
  });

  it("never silently overwrites existing stock", async () => {
    const p = await seedKurti();
    const buffer = await workbook({
      composition: kurtiComposition(p.sku),
      stock: [[p.sku, "A", "Pink", 99, ""], [p.sku, "A", "Green", 7, ""]],
    });
    const preview = await previewImport({ buffer, actor: "admin@x.com" });
    expect(preview.summary.conflicts).toBe(1);
    expect(preview.rows.find((r) => r.colour === "Pink").needsOverwrite).toBe(true);

    const kept = await commitImport({ previewId: preview.previewId, actor: "admin@x.com" });
    expect(kept.summary.skippedExisting).toBe(1);
    const afterKeep = await Product.findById(p._id);
    expect(colourSets(afterKeep, "Pink")).toBe(20);
    expect(colourSets(afterKeep, "Green")).toBe(7);

    const second = await previewImport({ buffer, actor: "admin@x.com" });
    await commitImport({ previewId: second.previewId, actor: "admin@x.com", overwriteExisting: true });
    expect(colourSets(await Product.findById(p._id), "Pink")).toBe(99);
  });

  it("rolls an import back without touching stock sold in the meantime", async () => {
    const p = await makeProduct({ stock: 55 });
    const result = await importOk(
      await workbook({
        composition: kurtiComposition(p.sku),
        stock: [[p.sku, "A", "Pink", 10, ""], [p.sku, "A", "Red", 4, ""]],
      }),
    );
    await changeColourStock({ productId: p._id, setId: "A", colour: "Pink", mode: "adjust", value: "-3", actor: "t" });
    const rolled = await rollbackImport({ batchId: result.batchId, actor: "admin@x.com" });
    expect(rolled.rolledBack).toBe(true);
    const fresh = await Product.findById(p._id);
    expect(fresh.setConfigs).toHaveLength(0);
    expect(fresh.stock).toBe(55); // the pre-import legacy value is restored
    await expect(rollbackImport({ batchId: result.batchId, actor: "x" })).rejects.toThrow(/already rolled back/);
  });

  it("rolls back an overwrite to the previous stock", async () => {
    const p = await seedKurti();
    const buffer = await workbook({ composition: kurtiComposition(p.sku), stock: [[p.sku, "A", "Pink", 50, ""]] });
    const preview = await previewImport({ buffer, actor: "a" });
    const result = await commitImport({ previewId: preview.previewId, actor: "a", overwriteExisting: true });
    expect(colourSets(await Product.findById(p._id), "Pink")).toBe(50);
    await rollbackImport({ batchId: result.batchId, actor: "a" });
    expect(colourSets(await Product.findById(p._id), "Pink")).toBe(20);
  });
});

describe("set based ordering", () => {
  it("accepts 1 set of a 4-piece product + 1 set of a 5-piece product (2 sets, 9 pieces)", async () => {
    const five = await seedKurti();
    const fourP = await makeProduct();
    await importOk(
      await workbook({
        composition: [[fourP.sku, "A", "S", 1], [fourP.sku, "A", "M", 1], [fourP.sku, "A", "L", 1], [fourP.sku, "A", "XL", 1]],
        stock: [[fourP.sku, "A", "Maroon", 15, ""]],
      }),
    );
    const o = await order([line(five, "Pink", 1), line(fourP, "Maroon", 1)]);
    expect(o.totalSets).toBe(2);
    expect(o.totalPieces).toBe(9);
    expect(o.items.map((i) => i.pieces).sort()).toEqual([4, 5]);
    expect(o.items.find((i) => i.colour === "Pink").setSizes.map((s) => s.qty)).toEqual([1, 1, 2, 1]);
  });

  it("rejects fewer than 2 sets in total", async () => {
    const p = await seedKurti();
    await expect(order([line(p, "Pink", 1)])).rejects.toThrow(/Minimum order is 2 sets/);
  });

  it("allows 2 sets made of two different colours of one product", async () => {
    const p = await seedKurti();
    const o = await order([line(p, "Pink", 1), line(p, "Red", 1)]);
    expect(o.totalSets).toBe(2);
    expect(o.totalPieces).toBe(10);
  });

  it("rejects more sets than the selected colour has", async () => {
    const p = await seedKurti();
    await expect(order([line(p, "Black", 9)])).rejects.toThrow(/only 8 sets available/);
  });

  it("merges duplicate lines before checking stock", async () => {
    const p = await seedKurti();
    await expect(order([line(p, "Black", 5), line(p, "Black", 5)])).rejects.toThrow(/only 8 sets available/);
  });

  it("does not trust client pieces, sizes, colour or set values", async () => {
    const p = await seedKurti();
    await expect(order([{ productId: String(p._id), pieces: 10 }])).rejects.toThrow(/choose a colour/);
    await expect(order([line(p, "Purple", 2)])).rejects.toThrow(/colour is not available/);
    await expect(order([line(p, "Pink", 2, "Z")])).rejects.toThrow(/set is not available/);
    await expect(order([line(p, "Pink", 1.5)])).rejects.toThrow(/Invalid cart item/);
    const o = await order([{ ...line(p, "Pink", 2), pieces: 1, pricePerPiece: 1, setSizes: [{ size: "M", qty: 5 }] }]);
    expect(o.items[0].pieces).toBe(10);
    expect(o.items[0].pricePerPiece).toBe(500);
    expect(o.items[0].setSizes.map((s) => s.size)).toEqual(["M", "L", "XL", "XXL"]);
  });

  it("keeps legacy piece-based products working (cart minimum is 2 sets in total)", async () => {
    const legacy = await makeProduct({ stock: 100 });
    const o = await order([{ productId: String(legacy._id), pieces: 10 }]);
    expect(o.totalSets).toBe(2);
    await expect(order([{ productId: String(legacy._id), pieces: 5 }])).rejects.toThrow(/Minimum order is 2 sets/);
    const p = await seedKurti();
    const mixed = await order([{ productId: String(legacy._id), pieces: 5 }, line(p, "Pink", 1)]);
    expect(mixed.totalSets).toBe(2);
    expect(mixed.totalPieces).toBe(10);
  });
});

describe("colour-wise stock deduction", () => {
  it("deducts only the ordered colour, once, even when payment is processed twice", async () => {
    const p = await seedKurti();
    const o = await order([line(p, "Pink", 3), line(p, "Red", 2)]);
    await markOrderPaid(o._id, { cfPaymentId: "pay1" });
    await markOrderPaid(o._id, { cfPaymentId: "pay1" });
    const fresh = await Product.findById(p._id);
    expect(colourSets(fresh, "Pink")).toBe(17);
    expect(colourSets(fresh, "Red")).toBe(10);
    expect(colourSets(fresh, "Black")).toBe(8);
    expect(fresh.stock).toBe((17 + 10 + 8) * 5);
    expect(await StockMovement.countDocuments({ type: "order_reserve", colour: "Pink" })).toBe(1);
    expect(await StockMovement.countDocuments({ type: "order_sale", colour: "Pink" })).toBe(0);
  });

  it("holds the sets as soon as the order is placed (before payment)", async () => {
    const p = await seedKurti();
    await order([line(p, "Pink", 3)]);
    expect(colourSets(await Product.findById(p._id), "Pink")).toBe(17);
  });

  it("never oversells when two customers order the last sets at the same moment", async () => {
    const p = await seedKurti();
    await changeColourStock({ productId: p._id, setId: "A", colour: "Black", mode: "set", value: 3, actor: "t" });
    const results = await Promise.allSettled([order([line(p, "Black", 2)]), order([line(p, "Black", 2)])]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.find((r) => r.status === "rejected").reason).toMatchObject({ statusCode: 409 });
    expect(colourSets(await Product.findById(p._id), "Black")).toBe(1);
    expect(await Order.countDocuments()).toBe(1);
  });

  it("restores the same colour when a paid order is cancelled, once", async () => {
    const p = await seedKurti();
    const o = await order([line(p, "Pink", 2)]);
    await markOrderPaid(o._id, { cfPaymentId: "pay" });
    await updateOrderStatus(o._id, { status: "cancelled" });
    expect(colourSets(await Product.findById(p._id), "Pink")).toBe(20);
    await updateOrderStatus(o._id, { status: "cancelled" }).catch(() => {});
    expect(colourSets(await Product.findById(p._id), "Pink")).toBe(20);
  });

  it("raises one low-stock alert when a colour crosses the threshold", async () => {
    const p = await seedKurti();
    const o = await order([line(p, "Red", 3)]); // 12 -> 9, threshold 10
    await markOrderPaid(o._id, { cfPaymentId: "x" });
    const alerts = await Notification.find({ title: "Colour low in stock" }).lean();
    expect(alerts).toHaveLength(1);
    expect(alerts[0].message).toContain("Red");
    const o2 = await order([line(p, "Red", 2)]); // 9 -> 7, already low: no repeat
    await markOrderPaid(o2._id, { cfPaymentId: "y" });
    expect(await Notification.countDocuments({ title: "Colour low in stock" })).toBe(1);
  });
});

describe("admin colour management", () => {
  it("adds, edits and deletes colours with safe guards", async () => {
    const p = await seedKurti();
    await addColour({ productId: p._id, setId: "A", colour: "navy blue", availableSets: 6, actor: "t" });
    await expect(addColour({ productId: p._id, setId: "A", colour: "NAVY BLUE", availableSets: 1 })).rejects.toThrow(/already exists/);
    await changeColourStock({ productId: p._id, setId: "A", colour: "Navy blue", mode: "adjust", value: "+4", actor: "t" });
    await expect(changeColourStock({ productId: p._id, setId: "A", colour: "Navy blue", mode: "adjust", value: "-11" })).rejects.toThrow(/fewer than that/);
    expect(colourSets(await Product.findById(p._id), "Navy blue")).toBe(10);
    await expect(removeColour({ productId: p._id, setId: "A", colour: "Navy blue" })).rejects.toThrow(/Confirm/);
    await removeColour({ productId: p._id, setId: "A", colour: "Navy blue", confirm: true });
    const fresh = await Product.findById(p._id);
    expect(fresh.setConfigs[0].colours.map((c) => c.colour)).toEqual(["Pink", "Red", "Black"]);
    expect(fresh.stock).toBe(200);
  });

  it("lists products with colour status and supports colour and status filters", async () => {
    await seedKurti();
    const all = await listColourInventory({});
    const black = all.products[0].sets[0].colours.find((c) => c.colour === "Black");
    expect(black).toMatchObject({ availableSets: 8, totalPieces: 40, status: "low" });
    expect(all.products[0].sets[0].compositionLabel).toBe("M: 1 | L: 1 | XL: 2 | XXL: 1");
    expect(all.summary.lowColours).toBe(1);
    expect((await listColourInventory({ status: "out" })).products).toHaveLength(0);
    expect((await listColourInventory({ colour: "pin" })).products).toHaveLength(1);
    expect((await listColourInventory({ colour: "zzz" })).products).toHaveLength(0);
  });
});
describe("workbook recovery record", () => {
  const build = sku => workbook({
    composition: kurtiComposition(sku),
    stock: [[sku,"A","Rose",4,""]],
  });
  it("never changes stock if the recovery record cannot be stored", async () => {
    const {default: Batch} = await import("../models/SetImportBatch.js");
    const p = await makeProduct({stock:55});
    const spy = vi.spyOn(Batch.collection,"insertOne").mockRejectedValueOnce(Error("write unavailable"));
    try { await expect(importOk(await build(p.sku))).rejects.toThrow(); }
    finally { spy.mockRestore(); }
    expect((await Product.findById(p._id)).stock).toBe(55);
    expect(await StockMovement.countDocuments({product:p._id})).toBe(0);
  });
  it("retains a lost stock acknowledgement for review and blocks automatic replay", async () => {
    const {default: Batch} = await import("../models/SetImportBatch.js");
    const p = await makeProduct({stock:55});
    const buffer = await build(p.sku);
    const original = Product.collection.updateOne.bind(Product.collection);
    const spy = vi.spyOn(Product.collection,"updateOne").mockImplementationOnce(async (...args)=>{
      await original(...args);
      throw Error("reply lost");
    });
    try { await expect(importOk(buffer)).rejects.toThrow(/review/i); }
    finally { spy.mockRestore(); }
    const record = await Batch.findOne({"products.product":p._id}).lean();
    expect(record.summary.writePending).toBe(true);
    expect(record.products[0].stockBefore).toBe(55);
    expect((await Product.findById(p._id)).stock).toBe(20);
    await expect(rollbackImport({batchId:record._id})).rejects.toMatchObject({statusCode:409});
    await expect(importOk(buffer)).rejects.toMatchObject({statusCode:409});
  });
  it("rejects duplicate quantity columns in the two-sheet template", async () => {
    const p=await makeProduct();
    const wb=new ExcelJS.Workbook();
    await wb.xlsx.load(await build(p.sku));
    wb.getWorksheet("Colour Stock").getCell("F1").value="Sets";
    await expect(previewImport({buffer:await wb.xlsx.writeBuffer()})).rejects.toThrow(/duplicate/i);
  });
});

it("compensates only confirmed products when the next product changes before write",async()=>{
  const {default: Batch}=await import("../models/SetImportBatch.js");
  const products=[await makeProduct({stock:55}),await makeProduct({stock:60})];
  const buffer=await workbook({
    composition:products.flatMap(p=>kurtiComposition(p.sku)),
    stock:products.map(p=>[p.sku,"A","Rose",4,""]),
  });
  const original=Product.collection.updateOne.bind(Product.collection);
  let calls=0,changed;
  const spy=vi.spyOn(Product.collection,"updateOne").mockImplementation(async(filter,...rest)=>{
    if (++calls===2) {
      changed=String(filter._id);
      await original({_id:filter._id},{$set:{stock:72,stockVersion:2}});
    }
    return original(filter,...rest);
  });
  try{await expect(importOk(buffer)).rejects.toMatchObject({statusCode:409});}
  finally{spy.mockRestore();}
  expect(changed).toBeTruthy();
  for(const p of products) {
    const fresh=await Product.findById(p._id);
    expect(fresh.stock).toBe(String(p._id)===changed?72:p.stock);
    expect(fresh.setConfigs).toHaveLength(0);
  }
  const saved=await Batch.findOne({"products.product":products[0]._id}).lean();
  expect(saved.rolledBackAt).toBeInstanceOf(Date);
  expect(saved.summary.writePending).toBe(false);
});

it("recognizes a completed batch after losing its last database reply",async()=>{
  const {default: Batch}=await import("../models/SetImportBatch.js");
  const p=await makeProduct({stock:45});
  const original=Batch.updateOne.bind(Batch);
  let lost=false;
  const spy=vi.spyOn(Batch,"updateOne").mockImplementation(async(filter,change,...rest)=>{
    const res=await original(filter,change,...rest);
    if (change.$set?.summary) { lost=true; throw Error("reply lost"); }
    return res;
  });
  let result;
  try{result=await importOk(await workbook({composition:kurtiComposition(p.sku),stock:[[p.sku,"A","Rose",4,""]]}));}
  finally{spy.mockRestore();}
  expect(lost).toBe(true);
  expect(result.summary.applied).toBe(1);
  expect((await Product.findById(p._id)).stock).toBe(20);
  await rollbackImport({batchId:result.batchId});
  expect((await Product.findById(p._id)).stock).toBe(45);
});
