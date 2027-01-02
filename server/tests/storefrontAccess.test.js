// Local fixtures only. No service credentials or application startup.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as rolePolicy from "../config/staffAccess.js";
import { onTestFinished, vi } from "vitest";
import { randomUUID } from "node:crypto";
import express from "express";
import mongoose from "mongoose";
import { MongoMemoryServer, MongoMemoryReplSet } from "mongodb-memory-server";
import Product from "../models/Product.js";
import Order from "../models/Order.js";
import User from "../models/User.js";
import Presence from "../models/Presence.js";
import Notice from "../models/Notification.js";
import AuditLog from "../models/AuditLog.js";
import Rate from "../models/ShippingRate.js";
import Quote from "../models/ShippingQuote.js";
import { respondToQuote } from "../services/shippingService.js";
import { createOrder, markOrderPaid, expireStaleUnpaidOrders } from "../services/orderService.js";
import { createAccessToken } from "../utils/authUtils.js";
import products from "../routes/productRoutes.js";
import orders from "../routes/orderRoutes.js";
import auth from "../routes/authRoutes.js";
import notifications from "../routes/notificationRoutes.js";

const id = () => new mongoose.Types.ObjectId();
process.env.AUTH_SECRET = randomUUID();

for (const replica of [false, true]) describe(replica ? "replica set" : "standalone", () => {
  let db, host, base, buyer, vendor, admin, staff, product;
  async function account(role, company = "") {
    const _id = id(), sessionId = randomUUID(), email = String(_id) + "@example.test";
    await User.collection.insertOne({ _id, role, email, company, phone: String(_id),
      isActive: true, currentSessionId: sessionId, name: "QA" });
    return { _id, token: createAccessToken({ id: String(_id), sessionId, role, email }) };
  }
  function call(path, who, body, method = body ? "POST" : "GET") {
    return fetch(base + path, {
      method, headers: { "Content-Type": "application/json",
        ...(who ? { Authorization: "Bearer " + who.token } : {}) },
      body: JSON.stringify(body),
    });
  }
  beforeAll(async () => {
    expect(process.env.NODE_ENV).toBe("test");
    expect(mongoose.connection.readyState).toBe(0);
    db = replica ? await MongoMemoryReplSet.create({ replSet: { count: 1, ip: "127.0.0.1" } })
      : await MongoMemoryServer.create({ instance: { ip: "127.0.0.1" } });
    const uri = db.getUri("storefront");
    expect(uri).toMatch(/^mongodb:\/\/127\.0\.0\.1:/);
    await mongoose.connect(uri);
    await Promise.all([Order, User, Product, Presence, Quote, Notice].map(model => model.createIndexes()));
    buyer = await account("customer");
    vendor = await account("customer", "Retailer");
    admin = await account("admin");
    staff = await account("staff");
    product = await Product.create({ name: "Test suit", slug: "test-suit", price: 8234.12,
      originalPrice: 9400, description: "Cotton", stock: 37, image: "/one.jpg",
      bulkDiscountTiers: [{ minPieces: 10, discountPercent: 10 }] });
    const app = express();
    app.use(express.json());
    app.use("/products", products);
    app.use("/orders", orders);
    app.use("/auth", auth);
    app.use("/notification", notifications);
    await new Promise(resolve => { host = app.listen(0, "127.0.0.1", resolve); });
    base = "http://127.0.0.1:" + host.address().port;
  });
  afterAll(async () => {
    if (host) await new Promise(resolve => host.close(resolve));
    await mongoose.disconnect();
    await db?.stop();
  });
  it("production seed is unavailable before processing authorization",async()=>{
    const old=process.env.NODE_ENV;
    try {
      process.env.NODE_ENV="production";
      const response=await fetch(base+"/products/seed",{method:"POST"});
      expect(response.status).toBe(404);
    } finally {process.env.NODE_ENV=old;}
  });
  it("catalogue ranks SKU and name, normalises attributes and hides stock across all public reads", async () => {
    const common = {price:9173, description:"Printed", image:"/front.jpg",
      category:"Kurtis",fabric:"Cotton",stock:5,isFeatured:true};
    const [hero] = await Product.create([
      {...common,name:"Indigo Kurti",sku:"AJ-109",slug:"indigo",
        setConfigs:[4,5].map(n=>({setId:"A"+n,piecesPerSet:n,sizes:[{size:"M",qty:n}],
          colours:[{colour:"Blue",availableSets:n===4?9:0}]}))},
      {...common,name:"AJ 109",sku:"CT-001",slug:"exact"},
      {...common,name:"Classic AJ109",sku:"CT-002",slug:"partial",stock:4},
      {...common,name:"Hidden Cotton Kurti",slug:"unlisted",isAvailable:false},
    ]);
    const read = async path => {
      const res = await call("/products" + path);
      expect(res.status).toBe(200);
      const body=await res.text();
      expect(body).not.toMatch(/unlisted|"(stock|lowStockSets|lowStockThreshold|dispatchEligible|stockReceipt|availableSets|price|originalPrice|bulkDiscountTiers|zohoItemId)"/i);
      return JSON.parse(body);
    };
    const shippingAddress={addressLine1:"1 Market Road",city:"Jaipur",state:"Rajasthan",country:"India",pincode:"302001"};
    for(const line of [{productId:hero.id,setId:"A4",colour:"Blue",sets:10},{productId:product.id,pieces:40}]){
      const res=await call("/orders/quote",buyer,{items:[line],shippingAddress});
      expect(res.status).toBe(400);
      const body=await res.json();
      expect(body.message).toMatch(/requested quantity is no longer available/);
      expect(body.message).not.toMatch(/9|37/);
    }
    const result=await read("?search=aj109");
    expect(result.products.map(p=>p.slug)).toEqual(["indigo","exact","partial"]);
    expect(result.products.map(p=>p.canOrder)).toEqual([true,true,false]);
    const detail=(await read("/indigo")).product;
    expect(detail.setConfigs.map(s=>s.colours[0].canOrder)).toEqual([true,false]);
    for(const query of ["ＡＪ １０９"," coTton   Kurti ","cotton-kurtis blue","cototn indigo","indig"]){
      const data=await read("?fabric=cotton&category=Kurtis&search="+encodeURIComponent(query));
      expect(data.products[0].slug).toBe("indigo");
    }
    expect((await read("?search=aj109&limit=1&page=2")).products[0].slug).toBe("exact");
    expect((await read("?search=AJ-108")).products).toEqual([]);
    expect((await read("?search=(.*)")).products).toEqual([]);
    expect((await read("/categories")).fabrics).toContain("Cotton");
    await Product.updateOne({_id:hero._id},{$set:{"setConfigs.0.colours.0.availableSets":0}});
    expect((await read("?search=indigo")).products[0].canOrder).toBe(false);
    expect((await read("?featured=true")).products.map(p=>p.slug)).toEqual(["exact"]);
    await Product.updateOne({_id:hero._id},{$set:{isAvailable:false}});
    expect((await read("?search=indigo")).products).toEqual([]);
    expect((await call("/products/indigo")).status).toBe(404);
  });
  it("catalogue rejects query injection and abusive limits", async () => {
    for(const q of ["search%5B%24ne%5D=x","category=a&category=b","limit=0","page=1e6","search="+"a".repeat(81)])
      expect((await call("/products?"+q)).status).toBe(400);
    const res=await (await call("/products?limit=999&search=%20%20")).json();
    expect(res.pagination.limit).toBe(60);
    expect(res.products.length).toBeGreaterThan(0);
  });


  it("keeps shared product responses public and verifies each private price read", async () => {
    for (const path of ["/products?search=suit", "/products/test-suit"]) {
      const res = await call(path);
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).toContain("test-suit");
      expect(text).not.toMatch(/8234|9400|price|discount/i);
    }
    const prices = who => call("/products/check-availability", who, { ids: [product.id] });
    expect(await (await prices()).json()).not.toHaveProperty("prices");
    for (const who of [buyer, admin]) {
      const res = await prices(who);
      expect(res.headers.get("cache-control")).toContain("no-store");
      expect(res.headers.get("vary")).toContain("Authorization");
      expect((await res.json()).prices[0]).toMatchObject({ price: 8234.12, originalPrice: 9400 });
    }
    const old = await account("customer");
    await User.updateOne({ _id: old._id }, { $set: { currentSessionId: randomUUID() } });
    expect((await prices(old)).status).toBe(401);
  });
  it("deduplicates people, hides identity, and rejects stale heartbeats after switching or leaving", async () => {
    const browser = randomUUID(), tab = randomUUID(), guest = randomUUID();
    const beat = async (who, key, sequence = 1, slug = "test-suit", leave = false, b = browser) =>
      (await call("/auth/heartbeat", who, { presence: { browser: b, tab: key, sequence, slug, leave } })).json();
    await beat(vendor, tab);
    await beat(vendor, randomUUID(), 1, "other", false, randomUUID());
    await beat(admin, randomUUID());
    await beat(null, guest);
    await beat(null, randomUUID());
    const me = randomUUID();
    expect(await beat(buyer, me, 1, "test-suit", false, randomUUID()))
      .toEqual({ success: true, vendors: 1, customers: 1, others: 2 });
    await beat(vendor, tab, 3, "different");
    expect((await beat(vendor, tab, 2)).others).toBe(2);
    await beat(null, guest, 3, "", true);
    await beat(null, guest, 2);
    await Presence.updateMany({ kind: "guest", active: true }, { $set: { expiresAt: new Date(1) } });
    expect((await beat(buyer, me, 2)).others).toBe(0);
    expect((await beat(buyer, me, 3, "")).others).toBe(0);
    expect((await Presence.collection.indexes()).some(i => i.expireAfterSeconds === 0)).toBe(true);
  });
  it("allows only one admin confirmation after settlement and leaves stock and paid orders intact", async () => {
    // Preserve the original staff-enabled scenario in this test only.
    const future = vi.spyOn(rolePolicy, "staffAccessEnabled").mockReturnValue(true);
    onTestFinished(() => future.mockRestore());
    const key = { _id: id() };
    await Order.collection.insertOne({ ...key, userId: buyer._id, orderNumber: "ORD-QA",
      status: "pending", paymentStatus: "pending", stockDeducted: false, stockRestored: false,
      paymentSessionId: "private-session", adminNotes: "internal-only",
      createdAt: new Date(1), items: [{ product: product._id, pieces: 3 }] });
    const move = async (who, status = "confirmed") => (await call("/orders/" + key._id + "/status",
      who, { status, role: "admin" }, "PATCH")).status;
    const detail = "/orders/" + key._id;
    expect((await call(detail)).status).toBe(401);
    for (const route of [detail, "/orders/my-orders"]) {
      const reply = await call(route, buyer);
      expect(reply.status).toBe(200);
      expect(await reply.text()).not.toMatch(/private-session|internal-only/);
    }
    expect((await call(detail, vendor)).status).toBe(404);
    expect((await call(detail + "/invoice", vendor)).status).toBe(404);
    expect((await call(detail + "?admin=1", buyer)).status).toBe(403);
    expect((await call(detail + "?admin=1", staff)).status).toBe(403);
    expect((await call(detail + "?admin=1", admin)).status).toBe(200);
    expect((await call(detail, staff)).status).toBe(200);
    expect(await move(admin)).toBe(409);
    await Order.collection.updateOne(key, { $set: { paidAt: new Date(), paymentStatus: "paid" } });
    expect(await move(admin)).toBeGreaterThanOrEqual(400);
    await Order.collection.updateOne(key, { $set: { stockDeducted: true } });
    expect(await move(admin)).toBe(409);
    await Order.collection.updateOne(key, { $set: { stockShortLines: [] } });
    await expireStaleUnpaidOrders(1);
    expect((await Order.collection.findOne(key)).status).toBe("pending");
    expect(await move(buyer)).toBe(403);
    expect(await move(staff)).toBe(403);
    expect(await move(admin, "processing")).toBe(409);
    expect((await Promise.all([move(admin), move(admin)])).sort()).toEqual([200, 409]);
    expect(await move(admin)).toBe(409);
    expect(await Order.collection.findOne(key)).toMatchObject({ status: "confirmed",
      paymentStatus: "paid", confirmedBy: String(admin._id), confirmedAt: expect.any(Date) });
    expect(await AuditLog.countDocuments({ action: "order.confirmed" })).toBe(1);
    expect(await Notice.countDocuments({ relatedOrderId: key._id })).toBe(1);
    const reply = await call(detail, buyer);
    expect(reply.headers.get("cache-control")).toContain("no-store");
    const { order } = await reply.json();
    expect(order.status).toBe("confirmed");
    expect(order.confirmedBy).toBeUndefined();
    expect(await move(staff, "processing")).toBe(200);
    expect((await Product.findById(product._id)).stock).toBe(37);
  });
  it("blocks confirmation and skips the cancellation credit if pieces sold before payment", async () => {
    const p = await Product.create({ name: "Last pieces", slug: "last", price: 500, image: "/x.jpg",
      description: "Last pieces", stock: 10, gstRate: 5, hsnCode: "6211" });
    const o = await createOrder(buyer._id, { name: "QA", email: "qa@example.test" },
      [{ productId: p.id, pieces: 10 }], { addressLine1: "1 Road", city: "Jaipur",
        state: "Rajasthan", pincode: "302001", country: "India" });
    await Product.updateOne({ _id: p._id }, { $set: { stock: 2 } });
    await markOrderPaid(o._id, { cfPaymentId: "short" });
    await markOrderPaid(o._id, { cfPaymentId: "short" });
    const move = status => call("/orders/" + o._id + "/status", admin, { status }, "PATCH");
    expect((await move("confirmed")).status).toBe(409);
    expect((await move("cancelled")).status).toBe(409);
    for (const action of ["support","approve"])
      expect((await call("/orders/" + o._id + "/cancellation", admin,
        {action,stage:"pending",reason:"Verified unavailable pieces"})).status).toBe(200);
    expect((await Order.findById(o._id)).refundRequired).toBe(true);
    expect((await Product.findById(p._id)).stock).toBe(2);
  });
  it("persists one quote notice across simultaneous send, lost reply and recovery", async () => {
    await Rate.create({ scope: "international", key: "germany", name: "Germany", mode: "quote",
      currency: "EUR", incrementKg: 0.5, perKgCharge: 12, active: true, isDemo: false });
    const q = await Quote.create({ userId: buyer._id, checkoutId: randomUUID(), shippingAddressId: id(),
      signature: "fixture", destination: { country: "Germany" } });
    const data = { actualKg: 1.001, revision: 0, perKgCharge: 12, validDays: 3 };
    const send = payload => respondToQuote(q.id, { ...data, ...payload }, "admin");
    await expect(send({ preview: true })).rejects.toMatchObject({ statusCode: 400 });
    const save = Notice.create;
    try {
      Notice.create = async () => { throw Error("Unavailable"); };
      const result = await Promise.allSettled([send(), send()]);
      expect(result.filter(r => r.status === "fulfilled")).toHaveLength(1);
      expect(await Quote.collection.findOne({ _id: q._id })).toMatchObject({
        noticePending: true, calculation: { chargeableKg: 1.001, amount: 12.01 },
      });
      Notice.create = async function (doc) { await save.call(this, doc); throw Error("Lost reply"); };
      expect((await call("/notification/unread-count", vendor)).status).toBe(200);
      expect((await Quote.collection.findOne({ _id: q._id })).noticePending).toBe(true);
      const retry = () => call("/notification/unread-count", buyer);
      const resultCodes = await Promise.all([retry(), retry()]);
      expect(resultCodes.map(r => r.status)).toEqual([200, 200]);
    } finally { Notice.create = save; }
    const rows = await Notice.find({ link: "/checkout?shippingQuote=" + q.id }).lean();
    expect(rows).toHaveLength(1);
    expect(String(rows[0].recipientId)).toBe(String(buyer._id));
    expect(rows[0].message).toMatch(/INR 12\.01.*Expires/);
    expect((await Quote.collection.findOne({ _id: q._id })).noticePending).toBeUndefined();
  });
});
