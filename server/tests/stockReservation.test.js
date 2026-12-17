// File ->> Server/tests/stockReservation.test.js

import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import mongoose from "mongoose";
import ExcelJS from "exceljs";
import { MongoMemoryServer } from "mongodb-memory-server";
import Product from "../models/Product.js";
import Order from "../models/Order.js";
import StockMovement from "../models/StockMovement.js";
import {
  createOrder,
  markOrderPaid,
  markOrderFailed,
  updateOrderStatus,
  releaseExpiredReservations,
  reserveForOrder,
} from "../services/orderService.js";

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
  await Promise.all([Product.deleteMany({}), Order.deleteMany({}), StockMovement.deleteMany({})]);
});

let n = 0;
const kurti = (pink = 10) => {
  n += 1;
  return Product.create({
    name: `Res ${n}`, slug: `res-${n}`, sku: `RS-${n}`, description: "d", price: 500, image: "x", gstRate: 5, hsnCode: "6211",
    setConfigs: [{ setId: "A", piecesPerSet: 5, sizes: [{ size: "M", qty: 2 }, { size: "L", qty: 3 }], colours: [{ colour: "Pink", availableSets: pink }, { colour: "Red", availableSets: 4 }] }],
  });
};
const addr = { addressLine1: "1 Rd", city: "Jaipur", state: "Rajasthan", pincode: "302001", country: "India" };
const buyer = { name: "B", email: "b@x.com", phone: "", company: "" };
const mk = (p, sets, colour = "Pink") => createOrder(new mongoose.Types.ObjectId(), buyer, [{ productId: String(p._id), setId: "A", colour, sets }], addr);
const pink = async (p) => (await Product.findById(p._id)).setConfigs[0].colours.find((c) => c.colour === "Pink").availableSets;

describe("stock reservation (set-based lines)", () => {
  it("holds on order, keeps the hold through payment, and never deducts twice (retries and duplicate webhooks)", async () => {
    const p = await kurti();
    const o = await mk(p, 3);
    expect(await pink(p)).toBe(7);
    await markOrderPaid(o._id, { cfPaymentId: "a" });
    await markOrderPaid(o._id, { cfPaymentId: "a" });
    await Promise.all([markOrderPaid(o._id, { cfPaymentId: "a" }), markOrderPaid(o._id, { cfPaymentId: "a" })]);
    expect(await pink(p)).toBe(7);
    expect(await StockMovement.countDocuments({ colour: "Pink", type: { $in: ["order_reserve", "order_sale"] } })).toBe(1);
    expect((await Product.findById(p._id)).stock).toBe((7 + 4) * 5);
  });

  it("a second customer cannot take sets another customer is holding", async () => {
    const p = await kurti(4);
    await mk(p, 3);
    await expect(mk(p, 2)).rejects.toThrow(/only 1 set available/);
    expect(await pink(p)).toBe(1);
    expect(await Order.countDocuments()).toBe(1);
  });

  it("is all-or-nothing across lines: the loser of a race returns every set it had already held", async () => {
    const p = await kurti(5); // Red has 4
    const both = [
      { productId: String(p._id), setId: "A", colour: "Pink", sets: 2 },
      { productId: String(p._id), setId: "A", colour: "Red", sets: 3 },
    ];
    const redOnly = [{ productId: String(p._id), setId: "A", colour: "Red", sets: 3 }];
    const results = await Promise.allSettled([
      createOrder(new mongoose.Types.ObjectId(), buyer, both, addr),
      createOrder(new mongoose.Types.ObjectId(), buyer, redOnly, addr),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const fresh = await Product.findById(p._id);
    const red = fresh.setConfigs[0].colours.find((c) => c.colour === "Red").availableSets;
    const pinkLeft = fresh.setConfigs[0].colours.find((c) => c.colour === "Pink").availableSets;
    expect(red).toBe(1);
    expect(pinkLeft).toBe(results[0].status === "fulfilled" ? 3 : 5);
  });

  it("failed payment releases the hold once; a later payment re-takes it", async () => {
    const p = await kurti();
    const o = await mk(p, 3);
    await markOrderFailed(o._id);
    await markOrderFailed(o._id);
    expect(await pink(p)).toBe(10);
    await reserveForOrder(await Order.findById(o._id).lean()); // retry (payment-session step)
    expect(await pink(p)).toBe(7);
    await markOrderPaid(o._id, { cfPaymentId: "r" });
    expect(await pink(p)).toBe(7);
  });

  it("expired holds go back on sale; paying after expiry re-takes the sets if still free", async () => {
    const p = await kurti();
    const o = await mk(p, 3);
    await Order.updateOne({ _id: o._id }, { $set: { setReservedUntil: new Date(Date.now() - 1000) } });
    expect(await releaseExpiredReservations()).toBe(1);
    expect(await releaseExpiredReservations()).toBe(0);
    expect(await pink(p)).toBe(10);
    await markOrderPaid(o._id, { cfPaymentId: "late" });
    expect(await pink(p)).toBe(7);
    expect((await Order.findById(o._id)).adminNotes || "").not.toMatch(/STOCK ALERT/);
  });

  it("paying after expiry when the sets were sold meanwhile flags the order and never goes negative", async () => {
    const p = await kurti(3);
    const a = await mk(p, 3);
    await Order.updateOne({ _id: a._id }, { $set: { setReservedUntil: new Date(Date.now() - 1000) } });
    const b = await mk(p, 3); // creating b frees a's expired hold first, then takes the sets
    expect(await pink(p)).toBe(0);
    await markOrderPaid(a._id, { cfPaymentId: "late" });
    expect(await pink(p)).toBe(0);
    const flagged = await Order.findById(a._id);
    expect(flagged.adminNotes).toMatch(/STOCK ALERT/);
    expect(flagged.stockShortLines).toHaveLength(1);
    await updateOrderStatus(a._id, { status: "cancelled" });
    expect(await pink(p)).toBe(0); // the sets were never taken for this order, so none come back
    await updateOrderStatus(b._id, { status: "cancelled" });
    expect(await pink(p)).toBe(3);
  });

  it("cancelling an unpaid order releases the hold once; cancelling a paid order restores once", async () => {
    const p = await kurti();
    const unpaid = await mk(p, 2);
    await updateOrderStatus(unpaid._id, { status: "cancelled" });
    expect(await pink(p)).toBe(10);
    const paid = await mk(p, 4);
    await markOrderPaid(paid._id, { cfPaymentId: "x" });
    await updateOrderStatus(paid._id, { status: "cancelled" });
    expect(await pink(p)).toBe(10);
  });

  it("legacy piece-based products keep the old behaviour (deducted at payment, not at order)", async () => {
    const legacy = await Product.create({ name: "Old", slug: "old", sku: "OLD-1", description: "d", price: 500, image: "x", stock: 50, gstRate: 5, hsnCode: "6211" });
    const o = await createOrder(new mongoose.Types.ObjectId(), buyer, [{ productId: String(legacy._id), pieces: 10 }], addr);
    expect((await Product.findById(legacy._id)).stock).toBe(50);
    await markOrderPaid(o._id, { cfPaymentId: "l" });
    await markOrderPaid(o._id, { cfPaymentId: "l" });
    expect((await Product.findById(legacy._id)).stock).toBe(40);
  });
});