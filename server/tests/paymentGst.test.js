// File ->> Server/tests/paymantGst.test.js

import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";

const cf = vi.hoisted(() => ({ created: [], fetchStatus: "ACTIVE" }));
vi.mock("cashfree-pg", () => ({
  CFEnvironment: { SANDBOX: "SANDBOX", PRODUCTION: "PRODUCTION" },
  Cashfree: class {
    PGCreateOrder = async (req) => {
      cf.created.push(req);
      if (cf.lost) throw Error("SIMULATED_CREATE_TIMEOUT");
      return {
        data: {
          payment_session_id: `sess-${cf.created.length}`,
          ...req, order_status: "ACTIVE",
          order_id: req.order_id,
        },
      };
    };
    PGOrderFetchPayments = async () => {
      if (cf.duringRead) await cf.duringRead();
      return { data: cf.payments };
    };
    PGFetchOrder = async (id) => {
      cf.lookups++;
      if (cf.lookupErrors?.length) throw cf.lookupErrors.shift();
      return ({
      data: {
        order_id: id,
        order_status: cf.fetchStatus,
        order_amount: cf.created.at(-1)?.order_amount,
        order_currency: "INR",
        payment_session_id: "sess-" + cf.created.length,
        customer_details: cf.created.at(-1)?.customer_details,
        ...cf.override,
      },
    }); };
  },
}));

const { default: Order } = await import("../models/Order.js");
const { default: Product } = await import("../models/Product.js");
const { createOrder,decideAmount } = await import("../services/orderService.js");
const paymentService = await import("../services/paymentService.js");
const { createSession } = await import("../controllers/paymentController.js");

let mem;
beforeAll(async () => {
  process.env.CASHFREE_APP_ID = "test_app_id";
  process.env.CASHFREE_SECRET_KEY = "cfsk_ma_test_dummy";
  process.env.CASHFREE_ENV = "SANDBOX";
  process.env.GST_DEFAULT_HSN = "621142";
  process.env.GST_DEFAULT_RATE = "5";
  mem = await MongoMemoryServer.create();
  await mongoose.connect(mem.getUri("test"));
});
afterAll(async () => {
  await mongoose.disconnect();
  await mem.stop();
});
beforeEach(() => {
  cf.created.length = 0;
  cf.fetchStatus = "ACTIVE";
  cf.override = {};
  cf.duringRead = null;
  cf.lookups=0; cf.lookupErrors=[];
  cf.lost = false;
  cf.payments = [];
});

let n = 0;
const gstOrder = async (state = "Rajasthan") => {
  n += 1;
  const p = await Product.create({
    name: `P${n}`,
    slug: `pay-p${n}`,
    sku: `ZZ-PAY${n}`,
    description: "d",
    price: 749,
    image: "x",
    stock: 500,
  });
  const userId = new mongoose.Types.ObjectId();
  const o = await createOrder(
    userId,
    { name: "B", email: "b@x.com", phone: "9876543210" },
    [{ productId: String(p._id), pieces: 10 }],
    {
      addressLine1: "a",
      city: "c",
      state,
      pincode: "302001",
      country: "India",
    }, {forReview:true,checkoutId:crypto.randomUUID()},
  );
  await decideAmount(o._id,{id:String(new mongoose.Types.ObjectId()),role:"admin"},
    {revision:0,action:"confirm",charge:0,actualKg:2,note:"GST fixture",totalAmount:o.totalAmount});
  return { o, userId };
};
const call = async (order, userId, handle = createSession, event = {}) => {
  const res = {
    code: 200,
    body: null,
    status(c) {
      this.code = c;
      return this;
    },
    json(b) {
      this.body = b;
      return this;
    },
  };
  await handle(
    {
      body:{revision:1,amount:order.totalAmount},
      ...event,
      params: { orderId: String(order._id) },
      authUser: { id: String(userId), role: "customer" },
    },
    res,
  );
  return res;
};

describe("Cashfree + GST", () => {
  it("requires approval evidence even for a legacy GST order",async()=>{
    const {o,userId}=await gstOrder();
    await Order.updateOne({_id:o._id},{$unset:{review:1}});
    expect((await call(o,userId)).code).toBe(409);
    expect(cf.created).toHaveLength(0);
  });
  it("7D lost create binds the buyer and reuses its reserved ID under contention", async () => {
    const { o, userId } = await gstOrder();
    expect((await call(o, new mongoose.Types.ObjectId())).code).toBe(403);
    cf.lost = true;
    cf.override = { customer_details: { customer_id: "unrelated" } };
    expect((await call(o, userId)).code).toBe(503);
    expect((await Order.findById(o._id)).paymentSessionId).toBe("");
    cf.override = {};
    const results = await Promise.all([call(o, userId), call(o, userId)]);
    expect(results.some(r => r.body.resumed)).toBe(true);
    expect(new Set(cf.created.map(r => r.order_id))).toEqual(new Set([o.orderNumber]));
    expect((await Order.findById(o._id)).paymentAttempt).toBe(1);
  });

  it("7D uncertain attempts cannot settle, fail or start a new charge", async () => {
    const { verifyPayment } = await import("../controllers/paymentController.js");
    const { o, userId } = await gstOrder();
    await call(o, userId);
    const read = () => Order.collection.findOne({ _id: o._id });
    const before = await read();
    for (const bad of [{order_currency: null}, {order_amount: "7865.001"},
        {order_amount: "7.865e3"}, {order_id: "ORD-0"}, {customer_details: undefined},
        {order_status: "UNKNOWN"}, {order_status: "PAID"}]) {
      cf.override = bad;
      expect((await call(o, userId, verifyPayment)).code).toBe(503);
      expect((await call(o, userId)).code).toBe(503);
    }
    cf.override = {};
    cf.payments = [{order_id: o.orderNumber, payment_status: "PENDING"}];
    expect((await call(o, userId, verifyPayment)).body.canResume).toBe(false);
    cf.fetchStatus = "EXPIRED";
    expect((await call(o, userId, verifyPayment)).code).toBe(503);
    expect((await call(o, userId)).code).toBe(503);
    expect(await read()).toEqual(before);
    expect(cf.created).toHaveLength(1);
  });

  it("7D signed success rejects wrong buyer, unissued retry and missing identity", async () => {
    const { createHmac } = await import("node:crypto");
    const { handleWebhook } = await import("../controllers/paymentController.js");
    const { o, userId } = await gstOrder();
    await call(o, userId);
    const send = async (body, payment, buyer = String(userId)) => {
      const timestamp = String(Date.now());
      const rawBody = Buffer.from(JSON.stringify({ type: "PAYMENT_SUCCESS_WEBHOOK", data: {
        customer_details: { customer_id: buyer }, order: { ...cf.created[0], ...body },
        payment: { cf_payment_id: 302, payment_status: "SUCCESS", ...payment },
      }}));
      const signature = createHmac("sha256", process.env.CASHFREE_SECRET_KEY)
        .update(timestamp).update(rawBody).digest("base64");
      return call(o, userId, handleWebhook, { rawBody, headers: {
        "x-webhook-timestamp": timestamp, "x-webhook-signature": signature,
      }});
    };
    expect((await send({}, {}, "wrong")).code).toBe(400);
    await send({order_id: o.orderNumber + "-R2"});
    await send({}, {cf_payment_id: null});
    await send({}, {payment_status: undefined});
    await send({order_currency: null});
    await send({}, {payment_currency: "INR", payment_amount: 1});
    const saved = await Order.findById(o._id);
    expect(saved.paymentStatus).toBe("pending");
    expect(saved.stockDeducted).toBe(false);
    expect(saved.paymentIssue).toMatch(/did not match/);
  });

  for (const webhookFirst of [true, false])
  it("7D two successes and a delayed webhook preserve each ID, webhook first " + webhookFirst, async () => {
    const { verifyPayment, handleWebhook } = await import("../controllers/paymentController.js");
    const { createHmac } = await import("node:crypto");
    const { o, userId } = await gstOrder();
    await call(o, userId);
    cf.fetchStatus = "EXPIRED";
    await call(o, userId);
    const id = o.orderNumber + "-R2";
    cf.fetchStatus = "PAID";
    const payment = { order_id: id, payment_status: "SUCCESS", payment_amount: o.totalAmount,
      payment_currency: "INR", cf_payment_id: "first" };
    cf.payments = [payment, payment, { ...payment, cf_payment_id: "second" }];
    const timestamp = String(Date.now());
    const rawBody = JSON.stringify({ type:"PAYMENT_SUCCESS_WEBHOOK", data:{
      order: cf.created[0], payment: { ...payment, order_id: o.orderNumber,
        cf_payment_id:"older", payment_currency:"USD", payment_amount:89 },
    }});
    const signature = createHmac("sha256", process.env.CASHFREE_SECRET_KEY)
      .update(timestamp + rawBody).digest("base64");
    const send = () => call(o, userId, handleWebhook, {rawBody, headers:{
      "x-webhook-timestamp": timestamp, "x-webhook-signature": signature,
    }});
    if (webhookFirst) cf.duringRead = async () => {
      cf.duringRead = null;
      expect((await send()).code).toBe(200);
    };
    const result = webhookFirst ? await call(o, userId, verifyPayment) :
      (await Promise.all([call(o, userId, verifyPayment), call(o, userId, verifyPayment)]))[0];
    expect(result.body.paymentStatus).toBe("paid");
    await Promise.all([send(),send()]);
    const saved = await Order.findById(o._id);
    expect(saved.cfOrderId).toBe(id);
    expect(saved.cfPaymentId).toBe(webhookFirst ? "older" : "first");
    expect(saved.cfPaymentCurrency).toBe(webhookFirst ? "USD" : "INR");
    expect(saved.cfPaymentAmount).toBe(webhookFirst ? 89 : o.totalAmount);
    expect(saved.duplicatePaymentIds.sort()).toEqual([webhookFirst ? "first" : "older", "second"]);
    expect(saved.refundRequired).toBe(true);
    expect((await Product.findById(o.items[0].product)).stock).toBe(490);
  });
  it("uses the combined tier across 4 and 5 piece colours, from cart to invoice and gateway", async () => {
    const { cartPrices, linePrice, toOrderItems, totalSetsOf, cartMinError } =
      await import("../../client/src/lib/setRules.js");
    const { quoteOrder } = await import("../services/orderService.js");
    const { syncCart } = await import("../services/cartSyncService.js");
    const { default: ShippingSettings } = await import("../models/ShippingSettings.js");
    const { default: ShippingRate } = await import("../models/ShippingRate.js");
    const { buildInvoicePdf } = await import("../services/invoiceService.js");
    const { default: PDFDocument } = await import("pdfkit");
    const bulkDiscountTiers = [{ minPieces: 9, discountPercent: 12.5 },
      { minPieces: 5, discountPercent: 5 }, { minPieces: 10, discountPercent: 20 }];
    const setConfigs = [4, 5].map((qty, i) => ({
      setId: "S" + i, piecesPerSet: qty, sizes: [{ size: "M", qty }],
      colours: [{ colour: i ? "Blue" : "Red", availableSets: 3 }],
    }));
    const p = await Product.create({ sku: "TIERS", slug: "tiers", name: "Set", image: "x",
      description: "x", price: 101.13, stock: 27, hsnCode: "6211", gstRate: 5, setConfigs, bulkDiscountTiers });
    const productId = String(p._id);
    const lines = setConfigs.map((s) => ({
      productId, colour: s.colours[0].colour, setId: s.setId, piecesPerSet: s.piecesPerSet,
      price: p.price, pieces: s.piecesPerSet, sets: 1, bulkDiscountTiers,
    }));
    const cart = toOrderItems(lines);
    const u = new mongoose.Types.ObjectId();
    const buyer = { name: "Buyer", email: "b@example.test", phone: "9876543210" };
    const addr = { addressLine1: "A", city: "Jaipur", pincode: "302001", country: "India", state: "Rajasthan" };
    expect(cartMinError(totalSetsOf(lines))).toBe("");
    expect(cartMinError(totalSetsOf(lines.slice(0, 1)))).toMatch(/minimum/i);
    expect(linePrice(p, 10).subtotal).toBe(809);
    expect(cartPrices(lines).subtotal).toBe(796.41);
    expect((await syncCart(lines)).lines[0].current.bulkDiscountTiers.length).toBe(3);
    await expect(quoteOrder(cart.slice(0, 1), addr)).rejects.toThrow(/minimum/i);
    await expect(quoteOrder(cart, { ...addr, state: "constructor" })).rejects.toThrow(/recognised/);
    await expect(quoteOrder([{ ...cart[0], sets: "1,1" }, cart[1]], addr)).rejects.toThrow(/Invalid/);
    const duplicate = { ...cart[0], productId: productId.toUpperCase(), sets: 3 };
    await expect(quoteOrder([cart[0], duplicate], addr)).rejects.toThrow(/available/);
    await ShippingSettings.create({ _id: "default", enabled: true });
    await ShippingRate.create({ scope: "india", key: "rajasthan", name: "Rajasthan",
      active: true, mode: "rate", perPieceCharge: 2.17 });
    const original = PDFDocument.prototype.text, printed = [];
    try {
      const q = await quoteOrder(cart, addr, { userId: u });
      expect(q.items.map((i) => i.subtotal)).toEqual(cartPrices(lines).lines.map((i) => i.subtotal));
      expect(q.productSubtotal).toBe(796.41);
      expect(q.shipping.charge).toBe(19.53);
      expect(q.cgstAmount).toBe(20.4);
      expect(q.sgstAmount).toBe(20.4);
      expect(q.totalAmount).toBe(857);
      const other = await quoteOrder(cart, { ...addr, state: "Gujarat" }, { userId: u });
      expect(other.igstAmount).toBe(39.82);
      expect(other.cgstAmount).toBe(0);
      const o = await createOrder(u, buyer, cart, addr);
      expect(o.items.map((i) => i.pricePerPiece)).toEqual([88.49, 88.49]);
      expect(o.items.map((i) => i.shippingShare)).toEqual([8.68, 10.85]);
      expect(o.totalAmount).toBe(q.totalAmount);
      await paymentService.createPaymentSession(o);
      expect(cf.created[0].order_amount).toBe(857);
      expect(cf.created[0].order_currency).toBe("INR");
      PDFDocument.prototype.text = function (s, ...rest) {
        printed.push(String(s));
        return original.call(this, s, ...rest);
      };
      await buildInvoicePdf(o, { tradeName: "Shop", legalName: "Shop", addressLines: [], phones: [] });
      for (const value of ["796.41", "19.53", "815.94", "40.80", "857.00"])
        expect(printed.join(" ")).toContain(value);
      await Product.collection.updateOne({ _id: p._id },
        { $set: { "setConfigs.0.sizes": [{ size: "M", qty: 2 }, { size: "m", qty: 2 }] } });
      await expect(quoteOrder(cart, addr)).rejects.toThrow(/composition/);
    } finally {
      PDFDocument.prototype.text = original;
      await ShippingSettings.deleteOne({ _id: "default" });
      await ShippingRate.deleteOne({ key: "rajasthan" });
    }
  });

  it("sends exactly the GST-inclusive total in INR", async () => {
    const { o } = await gstOrder();
    expect(o.totalAmount).toBe(7865);
    await paymentService.createPaymentSession(o);
    expect(cf.created[0].order_amount).toBe(7865);
    expect(cf.created[0].order_currency).toBe("INR");
  });

  it("session creation for a GST order succeeds with the same amount; retry resumes, no duplicate", async () => {
    const { o, userId } = await gstOrder("Gujarat");
    const a = await call(o, userId);
    expect(a.body.success).toBe(true);
    expect(cf.created).toHaveLength(1);
    expect(cf.created[0].order_amount).toBe(o.totalAmount);
    const b = await call(o, userId);
    expect(b.body.resumed).toBe(true);
    expect(cf.created).toHaveLength(1);
  });

  it("expired Cashfree order: new attempt uses the same validated amount", async () => {
    const { o, userId } = await gstOrder();
    await call(o, userId);
    cf.fetchStatus = "EXPIRED";
    const r = await call(o, userId);
    expect(r.body.success).toBe(true);
    expect(cf.created).toHaveLength(2);
    expect(cf.created[1].order_id).toMatch(/-R\d+$/);
    expect(cf.created[1].order_amount).toBe(cf.created[0].order_amount);
    const saved = await Order.findById(o._id).lean();
    expect(saved.totalAmount).toBe(7865);
  });

  it("already-paid order cannot be paid again", async () => {
    const { o, userId } = await gstOrder();
    await Order.updateOne({ _id: o._id }, { $set: { paymentStatus: "paid" } });
    const r = await call(o, userId);
    expect(r.code).toBe(400);
    expect(cf.created).toHaveLength(0);
  });

  it("old order without a GST snapshot cannot create or resume a payment", async () => {
    const userId = new mongoose.Types.ObjectId();
    const p = await Product.create({
      name: "Old",
      slug: "old-p",
      sku: "ZZ-OLD1",
      description: "d",
      price: 100,
      image: "x",
      stock: 50,
    });
    const old = await Order.create({
      orderNumber: "ORD-OLD1",
      userId,
      buyerName: "L",
      buyerEmail: "l@x.com",
      cfOrderId: "ORD-OLD1",
      paymentSessionId: "stale-session",
      shippingAddress: {
        addressLine1: "a",
        city: "c",
        state: "Rajasthan",
        pincode: "302001",
      },
      items: [
        {
          product: p._id,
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
    const r = await call(old, userId);
    expect(r.code).toBe(409);
    expect(r.body.message).toContain("before GST");
    expect(cf.created).toHaveLength(0);
  });

  it("a new order never reuses an old no-GST order, even for the same cart and amount", async () => {
    const userId = new mongoose.Types.ObjectId();
    const p = await Product.create({
      name: "Z",
      slug: "zero-p",
      sku: "ZZ-ZERO1",
      description: "d",
      price: 100,
      image: "x",
      stock: 50,
      hsnCode: "621142",
      gstRate: 0,
    });
    const old = await Order.create({
      orderNumber: "ORD-OLD2",
      userId,
      buyerName: "L",
      buyerEmail: "l@x.com",
      shippingAddress: {
        addressLine1: "a",
        city: "c",
        state: "Rajasthan",
        pincode: "302001",
      },
      items: [
        {
          product: p._id,
          name: "Z",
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
    const fresh = await createOrder(
      userId,
      { name: "L", email: "l@x.com" },
      [{ productId: String(p._id), pieces: 10 }],
      {
        addressLine1: "a",
        city: "c",
        state: "Rajasthan",
        pincode: "302001",
        country: "India",
      },
    );
    expect(String(fresh._id)).not.toBe(String(old._id));
    expect(fresh.tax.treatment).toBe("domestic");
  });
});

describe("Payment and cart handoff", () => {
  const verify = async (o,u) => call(o,u,(await import("../controllers/paymentController.js")).verifyPayment);
  const lookupError = status => Object.assign(new Error("private gateway detail"),{response:{status}});
  it("offers the same active attempt after a lost create and a failed first lookup",async()=>{
    const {o,userId}=await gstOrder();
    cf.lost=true;
    cf.lookupErrors=[lookupError(503)];
    expect((await call(o,userId)).code).toBe(503);
    const before=await Order.collection.findOne({_id:o._id});
    expect(before.paymentAttempt).toBe(1);
    expect(before.paymentSessionId).toBe("");
    const result=await verify(o,userId);
    expect(result.body).toMatchObject({paymentStatus:"pending",canResume:true});
    expect(result.body.paymentSessionId).toBeUndefined();
    expect(await Order.collection.findOne({_id:o._id})).toEqual(before);
    expect((await call(o,userId)).body.resumed).toBe(true);
    expect(cf.created).toHaveLength(1);
  });
  it("never resumes a lost session with a pending payment or changed policy",async()=>{
    const {o,userId}=await gstOrder();
    cf.lost=true;cf.lookupErrors=[lookupError(503)];
    await call(o,userId);
    cf.payments=[{order_id:o.orderNumber,payment_status:"PENDING"}];
    expect((await verify(o,userId)).body.canResume).toBe(false);
    cf.payments=[];
    await Order.updateOne({_id:o._id},{$unset:{paymentPolicy:1}});
    expect((await verify(o,userId)).body.canResume).toBe(false);
    expect(cf.created).toHaveLength(1);
  });
  it("recovers one transient read failure without repeating create",async()=>{
    const {o,userId}=await gstOrder();
    await call(o,userId);
    cf.lookupErrors=[lookupError(502)];
    expect((await verify(o,userId)).body.canResume).toBe(true);
    expect(cf.lookups).toBe(2);
    expect(cf.created).toHaveLength(1);
  });
  it("keeps a provider 404 on hold without a second create or leaking details",async()=>{
    const {o,userId}=await gstOrder();
    await call(o,userId);
    const before=await Order.collection.findOne({_id:o._id});
    cf.lookupErrors=[lookupError(404),lookupError(404)];
    const result=await verify(o,userId);
    expect(result.code).toBe(503);
    expect(result.body.code).toBe("PAYMENT_LOOKUP_MISSING");
    expect(JSON.stringify(result.body)).not.toContain("private gateway detail");
    expect(cf.lookups).toBe(1);
    expect((await call(o,userId)).code).toBe(503);
    expect(cf.created).toHaveLength(1);
    expect(await Order.collection.findOne({_id:o._id})).toEqual(before);
  });
  it("does not offer an active token after its safe window",async()=>{
    const {o,userId}=await gstOrder();
    await call(o,userId);
    cf.override={order_expiry_time:new Date(Date.now()+30000).toISOString()};
    expect((await verify(o,userId)).body.canResume).toBe(false);
  });
  it("rejects invalid phone before consuming a gateway attempt",async()=>{
    const {o,userId}=await gstOrder();
    await Order.collection.updateOne({_id:o._id},{$set:{buyerPhone:"", "shippingAddress.alternatePhone":""}});
    expect((await call(o,userId)).code).toBe(400);
    expect((await Order.findById(o._id)).paymentAttempt).toBe(0);
    expect(cf.created).toHaveLength(0);
  });
  it("an approved order without an issued attempt can still start after a status check",async()=>{
    const {o,userId}=await gstOrder();
    expect((await verify(o,userId)).body.canResume).toBe(true);
    expect(cf.lookups).toBe(0);
    expect(cf.created).toHaveLength(0);
  });
  it("resolves a paid lost create once and never creates another order",async()=>{
    const {o,userId}=await gstOrder();
    cf.lost=true;cf.lookupErrors=[lookupError(503)];
    await call(o,userId);
    cf.fetchStatus="PAID";
    cf.payments=[{order_id:o.orderNumber,payment_status:"SUCCESS",cf_payment_id:"one",payment_amount:o.totalAmount,payment_currency:"INR"}];
    expect((await verify(o,userId)).body.paymentStatus).toBe("paid");
    expect((await verify(o,userId)).body.paymentStatus).toBe("paid");
    expect((await Product.findById(o.items[0].product)).stock).toBe(490);
    expect(cf.created).toHaveLength(1);
  });
  it("excludes held pieces once from free stock and releases on expiry",async()=>{
    const {syncCart}=await import("../services/cartSyncService.js");
    const {o}=await gstOrder();
    const productId=String(o.items[0].product);
    const lines=[{productId,pieces:10}];
    await Product.collection.updateOne({_id:o.items[0].product},{$set:{stock:15}});
    const r=await syncCart(lines);
    expect(r.lines[0].status).toBe("changed");
    expect(JSON.stringify(r)).not.toMatch(/"stock"|"availableSets"/);
    expect((await syncCart([{productId,pieces:5}])).lines[0].status).toBe("ok");
    await Order.collection.updateOne({_id:o._id},{$set:{"review.pieceUntil":new Date(0)}});
    expect((await syncCart(lines)).lines[0].status).toBe("ok");
  });
  it("does not pass a second cart line for the same product as independent stock",async()=>{
    const {syncCart}=await import("../services/cartSyncService.js");
    const {o}=await gstOrder();
    const productId=String(o.items[0].product);
    const r=await syncCart([{productId,pieces:300},{productId:productId.toUpperCase(),pieces:300}]);
    expect(r.lines.every(x=>x.status!=="ok")).toBe(true);
  });
});

it("shares matching signed deliveries, returns every failure, and permits redelivery",async()=>{
  const {handleWebhook}=await import("../controllers/paymentController.js");
  const service=await import("../services/orderService.js");
  const {createHmac}=await import("node:crypto");
  const {o,userId}=await gstOrder();
  await call(o,userId);
  const timestamp=String(Date.now());
  const rawBody=JSON.stringify({type:"PAYMENT_SUCCESS_WEBHOOK",data:{
    order:cf.created[0],payment:{order_id:o.orderNumber,payment_status:"SUCCESS",
      cf_payment_id:"one-hook",payment_amount:o.totalAmount,payment_currency:"INR"},
  }});
  const signature=createHmac("sha256",process.env.CASHFREE_SECRET_KEY).update(timestamp+rawBody).digest("base64");
  const send=(sig=signature)=>call(o,userId,handleWebhook,{rawBody,headers:{
    "x-webhook-timestamp":timestamp,"x-webhook-signature":sig,
  }});
  const gate=Promise.withResolvers(),ready=Promise.withResolvers();
  const snapshot=await service.getOrderByCfOrderId(o.orderNumber);
  const find=vi.spyOn(service,"getOrderByCfOrderId").mockResolvedValue(snapshot);
  const fault=vi.spyOn(service,"markOrderPaid").mockImplementation(async()=>{
    ready.resolve();
    await gate.promise;
    throw Error("simulated write outage");
  });
  const first=send();
  try {
    await ready.promise;
    expect((await send("invalid")).code).toBe(400);
    const second=send();
    // Both reads use the same resolved snapshot. Finish queued continuations.
    await new Promise(resolve=>setImmediate(resolve));
    expect(find).toHaveBeenCalledTimes(2);
    gate.resolve();
    expect((await Promise.all([first,second])).map(r=>r.code)).toEqual([500,500]);
    expect(fault).toHaveBeenCalledTimes(1);
    expect((await Order.findById(o._id)).paymentStatus).toBe("pending");
  } finally {gate.resolve();fault.mockRestore();find.mockRestore();}
  expect((await send()).code).toBe(200);
  expect(await Order.findById(o._id)).toMatchObject({paymentStatus:"paid",cfPaymentId:"one-hook",stockDeducted:true});
  expect((await Product.findById(o.items[0].product)).stock).toBe(490);
});
describe("Piece review contention", () => {
  const lock = async (job) => (await import("../services/importGuard.js")).reserveImport(job);
  const active = async (o) => Order.collection.findOne({_id:o._id});
  const revision = async (o) => decideAmount(o._id,{id:String(new mongoose.Types.ObjectId()),role:"admin"},
    {revision:1,action:"confirm",charge:0,actualKg:2,note:"Review again",totalAmount:o.totalAmount});

  it("waits for another process reviewing pieces without starting another attempt",async()=>{
    const {o,userId}=await gstOrder();
    const other=await lock("review-pieces");
    const done=new Promise(resolve=>setTimeout(resolve,350)).then(()=>other.release());
    try {
      const result=await call(o,userId);
      expect(result.code).toBe(200);
      expect(cf.created).toHaveLength(1);
      expect((await active(o)).paymentAttempt).toBe(1);
    } finally { await done; }
  });

  it("allows independent reviews and first sessions to finish under contention",async()=>{
    const rows=[];
    for(let i=0;i<6;i++) rows.push(await gstOrder());
    const edits=await Promise.all(rows.map(({o})=>revision(o)));
    expect(edits.map(r=>r.revision)).toEqual(Array(6).fill(2));
    const responses=await Promise.all(rows.map(({o,userId})=>call(o,userId,createSession,
      {body:{revision:2,amount:o.totalAmount}})));
    expect(responses.map(r=>r.code)).toEqual(Array(6).fill(200));
    expect(new Set(cf.created.map(r=>r.order_id)).size).toBe(6);
    expect(cf.created).toHaveLength(6);
    for (const {o} of rows) expect((await active(o)).paymentAttempt).toBe(1);
  });

  it("refuses a real import, keeps its owner and makes no provider call",async()=>{
    const {o,userId}=await gstOrder();
    const other=await lock("inventory-import");
    try {
      expect((await call(o,userId)).code).toBe(409);
      expect((await active(o)).paymentAttempt).toBe(0);
      expect(cf.created).toHaveLength(0);
      expect(await other.guard()).toBeInstanceOf(Date);
    } finally { await other.release(); }
  });

  it("times out safely on a long review and permits a later clean request",async()=>{
    const {o,userId}=await gstOrder();
    const other=await lock("review-pieces");
    try {
      expect((await call(o,userId)).code).toBe(409);
      expect((await active(o)).paymentAttempt).toBe(0);
      expect(cf.created).toHaveLength(0);
      expect(await other.guard()).toBeInstanceOf(Date);
    } finally { await other.release(); }
    expect((await call(o,userId)).code).toBe(200);
    expect(cf.created).toHaveLength(1);
  });

  it("rejects an item repriced before the competing review releases",async()=>{
    const {o,userId}=await gstOrder();
    const other=await lock("review-pieces");
    const done=new Promise(resolve=>setTimeout(resolve,250)).then(async()=>{
      try {await Product.updateOne({_id:o.items[0].product},{$inc:{price:1}});}
      finally {await other.release();}
    });
    try {
      expect((await call(o,userId)).code).toBe(409);
      expect((await active(o)).paymentAttempt).toBe(0);
      expect(cf.created).toHaveLength(0);
    } finally {await done;}
  });
});

it("rechecks stock before renewing an expired piece hold after a short wait",async()=>{
  const {o,userId}=await gstOrder();
  await Order.updateOne({_id:o._id},{$set:{"review.pieceUntil":new Date(0)}});
  const other=await (await import("../services/importGuard.js")).reserveImport("review-pieces");
  const done=new Promise(resolve=>setTimeout(resolve,300)).then(()=>other.release());
  try {
    expect((await call(o,userId)).code).toBe(200);
    const saved=await Order.collection.findOne({_id:o._id});
    expect(+saved.review.pieceUntil).toBeGreaterThan(Date.now());
    expect(saved.paymentAttempt).toBe(1);
    expect(cf.created).toHaveLength(1);
  } finally {await done;}
});

describe("Review lease and settlement recovery", () => {
  it("claims an idle review lock in one durable write", async () => {
    const { acquireLease, collections } = await import("../services/combinedImportStore.js");
    const { locks } = collections(mongoose.connection.db);
    const start = vi.spyOn(locks, "insertOne");
    const update = vi.spyOn(locks, "updateOne");
    let lease;
    try {
      lease = await acquireLease({ locks }, "review-pieces");
      expect(start).toHaveBeenCalledTimes(1);
      expect(start.mock.calls[0][1].writeConcern).toEqual({ w: "majority", j: true });
      expect(update).not.toHaveBeenCalled();
      expect(await lease.guard()).toBeInstanceOf(Date);
    } finally {
      await lease?.release();
      start.mockRestore();
      update.mockRestore();
    }
  });

  it("never takes a live import and only reclaims an expired lease", async () => {
    const { acquireLease, collections } = await import("../services/combinedImportStore.js");
    const store = collections(mongoose.connection.db);
    const old = await acquireLease(store, "inventory-import");
    let next;
    try {
      await expect(acquireLease(store, "review-pieces")).rejects.toThrow(/running/);
      expect(await old.guard()).toBeInstanceOf(Date);
      await store.locks.updateOne({ owner: old.owner }, { $set: { until: new Date(0) } });
      next = await acquireLease(store, "review-pieces");
      await old.release();
      expect(next.owner).not.toBe(old.owner);
      expect(await next.guard()).toBeInstanceOf(Date);
    } finally {
      await old.release();
      await next?.release();
    }
  });

  it("never retries an uncertain first lock write as a takeover", async () => {
    const { acquireLease } = await import("../services/combinedImportStore.js");
    const locks = {
      insertOne: vi.fn().mockRejectedValue(Error("unknown write outcome")),
      updateOne: vi.fn(),
    };
    await expect(acquireLease({ locks }, "review-pieces")).rejects.toThrow(/unknown write outcome/);
    expect(locks.insertOne).toHaveBeenCalledTimes(1);
    expect(locks.updateOne).not.toHaveBeenCalled();
  });

  for (const age of ["active", "expired"]) {
    it("clears the " + age + " handoff only on a verified paid write after worker loss", async () => {
      const { createHmac } = await import("node:crypto");
      const { handleWebhook } = await import("../controllers/paymentController.js");
      const { o, userId } = await gstOrder();
      expect((await call(o, userId)).code).toBe(200);
      const key = crypto.randomUUID();
      await Order.collection.updateOne({ _id: o._id }, { $set: {
        "review.sessionKey": key, "review.sessionUntil": new Date(age === "active" ? Date.now() + 120000 : 0),
        paymentSessionId: "",
      } });
      const read = () => Order.collection.findOne({ _id: o._id });
      const timestamp = String(Date.now());
      const rawBody = JSON.stringify({ type: "PAYMENT_SUCCESS_WEBHOOK", data: {
        order: cf.created[0],
        payment: { order_id: o.orderNumber, payment_status: "SUCCESS", payment_amount: o.totalAmount,
          payment_currency: "INR", cf_payment_id: "settled" + o.orderNumber },
      } });
      const signature = createHmac("sha256", process.env.CASHFREE_SECRET_KEY)
        .update(timestamp + rawBody).digest("base64");
      const send = sig => call(o, userId, handleWebhook, { rawBody, headers: {
        "x-webhook-timestamp": timestamp, "x-webhook-signature": sig,
      } });
      expect((await send("invalid")).code).toBe(400);
      expect((await read()).review.sessionKey).toBe(key);
      expect((await send(signature)).code).toBe(200);
      const paid = await read();
      expect(paid.paymentStatus).toBe("paid");
      expect(paid.review).not.toHaveProperty("sessionKey");
      expect(paid.review).not.toHaveProperty("sessionUntil");
      expect(paid.stockDeducted).toBe(true);
      expect(paid.taxInvoiceNumber).toBeTruthy();
      expect((await send(signature)).code).toBe(200);
      expect((await read()).taxInvoiceNumber).toBe(paid.taxInvoiceNumber);
      expect((await read()).paymentAttempt).toBe(1);
      expect((await Product.findById(o.items[0].product)).stock).toBe(490);
      expect(cf.created).toHaveLength(1);
    });
  }
});

describe("Review write acknowledgement", () => {
  async function delayed(ms, task, afterInsert = async () => {}) {
    const locks = mongoose.connection.db.collection("combinedImportLocks");
    const prototype = Object.getPrototypeOf(locks);
    const insert = prototype.insertOne;
    let calls = 0;
    const hook = vi.spyOn(prototype, "insertOne").mockImplementation(async function (doc, ...args) {
      const result = await insert.call(this, doc, ...args);
      if (this.collectionName === "combinedImportLocks" && doc.jobId === "review-pieces") {
        calls++;
        await afterInsert();
        await new Promise(resolve => setTimeout(resolve, ms));
      }
      return result;
    });
    try {
      return await task();
    } finally {
      hook.mockRestore();
      expect(calls).toBe(1);
      expect(await locks.countDocuments()).toBe(0);
    }
  }
  it("accepts a slow uncontested approval after validating its own lease", async () => {
    const { o } = await gstOrder();
    const edit = await delayed(2250, () => decideAmount(o._id,
      { id: String(new mongoose.Types.ObjectId()), role: "admin" },
      { revision: 1, action: "confirm", charge: 0, actualKg: 2, note: "Confirmed", totalAmount: o.totalAmount }));
    expect(edit.revision).toBe(2);
    expect(cf.created).toHaveLength(0);
  });
  it("starts one payment after a slow uncontested acknowledgement", async () => {
    const { o, userId } = await gstOrder();
    const reply = await delayed(2250, () => call(o, userId));
    expect(reply.code).toBe(200);
    expect(cf.created).toHaveLength(1);
    expect((await Order.collection.findOne({ _id: o._id })).paymentAttempt).toBe(1);
  });
  it("rejects a price change during that write without contacting the gateway", async () => {
    const { o, userId } = await gstOrder();
    const reply = await delayed(2250, () => call(o, userId),
      () => Product.updateOne({ _id: o.items[0].product }, { $inc: { price: 1 } }));
    expect(reply.code).toBe(409);
    expect(cf.created).toHaveLength(0);
    expect((await Order.collection.findOne({ _id: o._id })).paymentAttempt).toBe(0);
  });
  it("refuses a successful write acknowledged beyond the overall queue budget", async () => {
    const { o, userId } = await gstOrder();
    const reply = await delayed(10200, () => call(o, userId));
    expect(reply.code).toBe(409);
    expect(cf.created).toHaveLength(0);
    expect((await Order.collection.findOne({ _id: o._id })).paymentAttempt).toBe(0);
  });
});
