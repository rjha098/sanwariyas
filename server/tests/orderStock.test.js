// File ->> Server/tests/orderStock.test.js

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import Order from "../models/Order.js";
import Product from "../models/Product.js";
import { markOrderPaid } from "../services/orderService.js";

let mem;
beforeAll(async () => {
  mem = await MongoMemoryServer.create();
  await mongoose.connect(mem.getUri("test"));
});
afterAll(async () => {
  await mongoose.disconnect();
  await mem.stop();
});

const makeOrder = async (product, n) =>
  Order.create({
    orderNumber: `ORD-T${n}`,
    userId: new mongoose.Types.ObjectId(),
    buyerName: "Buyer",
    buyerEmail: "b@x.com",
    shippingAddress: { addressLine1: "a", city: "c", state: "s", pincode: "302001" },
    items: [
      {
        product: product._id,
        name: "T",
        pricePerPiece: 100,
        pieces: 10,
        sets: 2,
        remainderPieces: 0,
        moqMet: true,
        subtotal: 1000,
      },
    ],
    totalPieces: 10,
    totalSets: 2,
    totalAmount: 1000,
  });

const makeProduct = (slug, sku) =>
  Product.create({
    name: "T",
    slug,
    sku,
    description: "d",
    price: 100,
    image: "x",
    stock: 50,
  });

describe("paid order stock handling (B-01)", () => {
  it("schema declares stockDeducted", () => {
    expect(Order.schema.path("stockDeducted")).toBeDefined();
  });

  it("deducts 10 pieces once, even if the payment is processed twice", async () => {
    const p = await makeProduct("t1", "ZZ-TEST001");
    const o = await makeOrder(p, 1);
    await markOrderPaid(o._id, { cfPaymentId: "p1" });
    await markOrderPaid(o._id, { cfPaymentId: "p1" }); // duplicate webhook
    expect((await Product.findById(p._id)).stock).toBe(40);
  });

  it("still deducts for an old order that has no stockDeducted field", async () => {
    const p = await makeProduct("t2", "ZZ-TEST002");
    const o = await makeOrder(p, 2);
    await Order.collection.updateOne({ _id: o._id }, { $unset: { stockDeducted: "" } });
    await markOrderPaid(o._id, { cfPaymentId: "p2" });
    expect((await Product.findById(p._id)).stock).toBe(40);
  });
});