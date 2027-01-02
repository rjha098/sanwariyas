// File ->> Server/tests/shippingGst.test.js

import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import Product from "../models/Product.js";
import Order from "../models/Order.js";
import { randomUUID } from "node:crypto";
import ShippingRate from "../models/ShippingRate.js";
import ShippingQuote from "../models/ShippingQuote.js";
import ShippingSettings from "../models/ShippingSettings.js";
import AuditLog from "../models/AuditLog.js";
import { createOrder, quoteOrder } from "../services/orderService.js";
import {
  chargeableWeightKg,
  decideQuote,
  ensureSeeded,
  getMyQuote,
  requestQuote,
  respondToQuote,
  updateRate,
  updateSettings,
} from "../services/shippingService.js";
import { logAudit, sanitizeForAudit } from "../services/auditService.js";
import { gstinCheckChar, validateGstin } from "../utils/gstin.js";
import { buildOrderItemsForShipping } from "../services/orderService.js";

let mem;
beforeAll(async () => {
  mem = await MongoMemoryServer.create();
  await mongoose.connect(mem.getUri("test"));
});
afterAll(async () => {
  await mongoose.disconnect();
  await mem?.stop();
});
beforeEach(async () => {
  Object.assign(process.env, {
    GST_DEFAULT_HSN: "621142",
    GST_DEFAULT_RATE: "5",
    LUT_EXPORT_ENABLED: "true",
    LUT_ARN: "TEST-ARN",
    LUT_VALID_FROM: "2000-01-01",
    LUT_VALID_TO: "2099-12-31",
  });
  await Promise.all([
    Product.deleteMany({}),
    Order.deleteMany({}),
    ShippingRate.deleteMany({}),
    ShippingQuote.deleteMany({}),
    ShippingSettings.deleteMany({}),
    AuditLog.collection.deleteMany({}),
  ]);
});

let n = 0;
const makeProduct = (extra = {}) => {
  n += 1;
  return Product.create({
    name: `Ship ${n}`,
    slug: `ship-${n}`,
    sku: `SH-${n}`,
    description: "d",
    price: 1000,
    image: "x",
    stock: 1000,
    gstRate: 5,
    hsnCode: "6211",
    weightGrams: 400,
    ...extra,
  });
};

const addr = (state = "Rajasthan", country = "India") => ({
  addressLine1: "1 Road",
  city: "City",
  state,
  pincode: country === "India" ? "302001" : "10001",
  country,
});
const buyer = { name: "B", email: "b@x.com", phone: "", company: "" };
const uid = () => new mongoose.Types.ObjectId();
const cart = (p, pieces = 10) => [{ productId: String(p._id), pieces }];

const enableShipping = (patch = {}) =>
  updateSettings({ enabled: true, internationalEnabled: true, ...patch }, "t");
const liveRate = async (scope, key, name, values = {}) =>
  ShippingRate.create({
    scope,
    key,
    name,
    mode: "rate",
    active: true,
    perPieceCharge: 25,
    estimatedDays: "3-5 days",
    ...values,
  });

describe("GSTIN validation", () => {
  it("accepts a valid GSTIN, normalising case and spaces", () => {
    expect(validateGstin(" 27aapfu0939f1zv ")).toEqual({
      value: "27AAPFU0939F1ZV",
      error: "",
    });
  });
  it("treats blank as 'no GSTIN'", () => {
    expect(validateGstin("")).toEqual({ value: "", error: "" });
    expect(validateGstin(undefined).error).toBe("");
  });
  it("rejects bad format, state code and check digit", () => {
    expect(validateGstin("12345").error).toMatch(/15-character/);
    expect(validateGstin("99AAPFU0939F1ZV").error).toMatch(/check digit|state/);
    expect(validateGstin("27AAPFU0939F1ZX").error).toMatch(/check digit/);
    const first14 = "50AAPFU0939F1Z";
    const bad = first14 + gstinCheckChar(first14);
    expect(validateGstin(bad).error).toMatch(/state code/);
  });
});

describe("customer GST on orders", () => {
  it("stores a valid GSTIN with the order and leaves the delivery address untouched", async () => {
    const p = await makeProduct();
    const order = await createOrder(uid(), buyer, cart(p), addr("Gujarat"), {
      customerGst: {
        gstin: "27aapfu0939f1zv",
        legalName: "Acme Traders",
        registeredAddress: "Mumbai office",
      },
    });
    expect(order.customerGst).toMatchObject({
      gstin: "27AAPFU0939F1ZV",
      legalName: "Acme Traders",
    });
    expect(order.shippingAddress.state).toBe("Gujarat");
    expect(order.shippingAddress.addressLine1).toBe("1 Road");
  });
  it("stores nothing when there is no GSTIN, and drops name/address typed without one", async () => {
    const p = await makeProduct();
    const order = await createOrder(uid(), buyer, cart(p), addr(), {
      customerGst: {
        gstin: "",
        legalName: "Ghost Ltd",
        registeredAddress: "x",
      },
    });
    expect(order.customerGst).toMatchObject({
      gstin: "",
      legalName: "",
      registeredAddress: "",
    });
  });
  it("rejects an invalid GSTIN with a 400 and creates no order", async () => {
    const p = await makeProduct();
    await expect(
      createOrder(uid(), buyer, cart(p), addr(), {
        customerGst: { gstin: "27AAPFU0939F1ZX" },
      }),
    ).rejects.toMatchObject({ statusCode: 400 });
    expect(await Order.countDocuments()).toBe(0);
  });
  it("does not change GST amounts", async () => {
    const p = await makeProduct();
    const a = await createOrder(uid(), buyer, cart(p), addr());
    const b = await createOrder(uid(), buyer, cart(p), addr(), {
      customerGst: { gstin: "27AAPFU0939F1ZV" },
    });
    expect(b.tax.totalTax).toBe(a.tax.totalTax);
    expect(b.totalAmount).toBe(a.totalAmount);
  });
});

describe("shipping disabled (default)", () => {
  it("behaves exactly like before: no charge, no quote needed", async () => {
    const p = await makeProduct();
    const order = await createOrder(uid(), buyer, cart(p), addr("Kerala"));
    expect(order.shipping.method).toBe("none");
    expect(order.shipping.charge).toBe(0);
    expect(order.totalAmount).toBe(10500); // 10 x 1000 + 5% GST
  });
});

describe("shipping rates, chargeable weight and GST", () => {
  it("rounds weight up to the slab", () => {
    expect(chargeableWeightKg(1.2, 0.5)).toBe(1.5);
    expect(chargeableWeightKg(1.0, 0.5)).toBe(1);
    expect(chargeableWeightKg(0.1, 0.5)).toBe(0.5);
    expect(chargeableWeightKg(0, 0.5)).toBe(0);
  });

  it("seeds every state/UT and country as inactive demo rows in quote mode", async () => {
    await ensureSeeded();
    await ensureSeeded();
    const india = await ShippingRate.find({ scope: "india" }).lean();
    const intl = await ShippingRate.countDocuments({ scope: "international" });
    expect(india).toHaveLength(36);
    expect(intl).toBeGreaterThan(50);
    expect(
      india.every(
        (r) => r.active === false && r.mode === "quote" && r.isDemo === true && r.perKgCharge == null && r.perPieceCharge == null,
      ),
    ).toBe(true);
    expect(india.map((r) => r.name)).toEqual(
      expect.arrayContaining(["Rajasthan", "Ladakh", "Lakshadweep", "Delhi"]),
    );
  });

  it("charges per piece, keeps weight informational and adds GST to freight", async () => {
    const p = await makeProduct(); // 10 pcs x 400 g = 4 kg
    await enableShipping();
    await liveRate("india", "rajasthan", "Rajasthan");
    const q = await quoteOrder(cart(p), addr("Rajasthan"), { userId: uid() });
    expect(q.shipping).toMatchObject({
      method: "rate",
      charge: 250,
      chargeableKg: 4,
      requiresQuote: false,
    });
    expect(q.productSubtotal).toBe(10000);
    expect(q.taxableAmount).toBe(10250);
    expect(q.totalTax).toBe(512.5); // 5% of 10250, intra-state CGST + SGST
    expect(q.cgstAmount + q.sgstAmount).toBe(512.5);
    expect(q.totalAmount).toBe(10763); // 10762.50 rounded to the rupee
    const order = await createOrder(uid(), buyer, cart(p), addr("Rajasthan"));
    expect(order.totalAmount).toBe(q.totalAmount);
    expect(order.shipping).toMatchObject({
      method: "rate",
      charge: 250,
      rateKey: "india:rajasthan",
    });
    expect(order.tax.shippingAmount).toBe(250);
  });

  it("uses IGST for another state and spreads shipping over lines at their own rates", async () => {
    const a = await makeProduct({ gstRate: 5 });
    const b = await makeProduct({ gstRate: 12 });
    await enableShipping();
    await liveRate("india", "gujarat", "Gujarat", {
      perPieceCharge: 30,
    });
    const q = await quoteOrder(
      [
        { productId: String(a._id), pieces: 5 },
        { productId: String(b._id), pieces: 5 },
      ],
      addr("Gujarat"),
      { userId: uid() },
    );
    expect(q.igstAmount).toBeGreaterThan(0);
    expect(q.cgstAmount).toBe(0);
    // 300 split 150/150: tax = 5% of (5000+150) + 12% of (5000+150)
    expect(q.totalTax).toBeCloseTo(0.05 * 5150 + 0.12 * 5150, 2);
    expect(q.shipping.charge).toBe(300);
  });

  it("ignores any shipping amount the browser sends", async () => {
    const p = await makeProduct();
    await enableShipping();
    await liveRate("india", "rajasthan", "Rajasthan");
    const order = await createOrder(
      uid(),
      buyer,
      [{ productId: String(p._id), pieces: 10, shippingCharge: 1, price: 1 }],
      addr("Rajasthan"),
      { shippingCharge: 1 },
    );
    expect(order.shipping.charge).toBe(250);
  });

  it("an inactive demo rate or missing state means 'Contact for Shipping Quote' and blocks the order", async () => {
    const p = await makeProduct();
    await enableShipping();
    await ensureSeeded();
    const q = await quoteOrder(cart(p), addr("Kerala"), { userId: uid() });
    expect(q.shipping).toMatchObject({
      requiresQuote: true,
      message: "Contact for Shipping Quote",
    });
    expect(q.totalAmount).toBeNull();
    await expect(
      createOrder(uid(), buyer, cart(p), addr("Kerala")),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: "SHIPPING_QUOTE_REQUIRED",
    });
    expect(await Order.countDocuments()).toBe(0);
  });

  it("international: even a live legacy per-piece rate cannot skip review", async () => {
    const p = await makeProduct();
    await enableShipping();
    await liveRate("international", "united states", "United States", {
      perPieceCharge: 350.25,
    });
    const us = addr("New York", "United States");
    await expect(createOrder(uid(), buyer, cart(p), us)).rejects.toMatchObject({ code: "SHIPPING_QUOTE_REQUIRED" });
    const preview = await quoteOrder(cart(p), us);
    expect(preview.treatment).toBe("export_lut");
    expect(preview.totalTax).toBe(0);
    expect(preview.totalAmount).toBeNull();
    await expect(
      createOrder(uid(), buyer, cart(p), addr("Berlin", "Germany")),
    ).rejects.toMatchObject({
      code: "SHIPPING_QUOTE_REQUIRED",
    });
  });

  it("only validated admin edits are accepted, and a live rate needs a positive per-piece price", async () => {
    await ensureSeeded();
    const row = await ShippingRate.findOne({ scope: "india", key: "goa" });
    await expect(updateRate(row._id, { perPieceCharge: -5 }, "a")).rejects.toThrow(
      /per-piece rate/,
    );
    await expect(
      updateRate(row._id, { mode: "rate", active: true, perPieceCharge: 0 }, "a"),
    ).rejects.toThrow(/positive per-piece/);
    const { after } = await updateRate(
      row._id,
      { mode: "rate", active: true, perPieceCharge: 120 },
      "a",
    );
    expect(after).toMatchObject({
      active: true,
      mode: "rate",
      perPieceCharge: 120,
      isDemo: false,
    });
  });
});

describe("manual shipping quote flow", () => {
  const binding = { checkoutId: randomUUID(), shippingAddressId: uid() };
  const price = async (id, actualKg, revision = 0, extra = {}) => {
    return respondToQuote(id, { actualKg, revision, validDays: 5, perKgCharge: 20, ...extra }, "admin");
  };
  const setup = async () => {
    const p = await makeProduct();
    await enableShipping();
    const userId = uid();
    const items = await buildOrderItemsForShipping(cart(p));
    const address = addr("Berlin", "Germany");
    await liveRate("international", "germany", "Germany", {
      mode: "quote", currency: "EUR", incrementKg: 0.5, volumetricDivisor: 5000, perKgCharge: 20,
    });
    return { p, userId, items, address };
  };

  it("request -> admin price -> customer approve -> order uses the approved INR amount", async () => {
    const { p, userId, items, address } = await setup();
    const requested = await requestQuote({ ...binding,
      userId,
      items,
      address,
      note: "Need DHL",
    });
    expect(requested.status).toBe("requested");
    const again = await requestQuote({ ...binding, userId, items, address });
    expect(again._id).toBe(requested._id);

    await expect(
      createOrder(userId, buyer, cart(p), address, {
        ...binding, shippingQuoteId: requested._id,
      }),
    ).rejects.toThrow(/not been approved/);
    await expect(
      decideQuote({ userId, quoteId: requested._id, approve: true }),
    ).rejects.toThrow(/priced/);

    await expect(
      price(requested._id, 4.1, 0, { amountInr: 8100 }),
    ).rejects.toThrow(/server calculates/);
    await price(
      requested._id, 4.1, 0,
      {
        estimatedDays: "8-10 days",
        validDays: 5,
      },
    );
    const priced = await getMyQuote({ userId, quoteId: requested._id });
    expect(priced).toMatchObject({
      status: "quoted",
      amountInr: 82,
      currency: "INR",
      amount: 82,
    });

    await expect(
      createOrder(userId, buyer, cart(p), address, {
        ...binding, shippingQuoteId: requested._id,
      }),
    ).rejects.toThrow(/not been approved/);
    await decideQuote({ userId, quoteId: requested._id, approve: true, revision: priced.revision });

    const fresh = { ...binding, checkoutId: randomUUID() };
    const untouched = await quoteOrder(cart(p), address, { userId, ...fresh });
    expect(untouched.shipping.quote).toBeNull();
    const other = await Promise.all([1, 2].map(() => requestQuote({ userId, items, address, ...fresh })));
    expect(other[0]._id).toBe(other[1]._id);
    expect(other[0]._id).not.toBe(requested._id);
    await expect(createOrder(userId, buyer, cart(p), address, {
      ...fresh, shippingQuoteId: requested._id,
    })).rejects.toMatchObject({ statusCode: 409 });
    await ShippingRate.updateOne({ key: "germany" }, { $set: { perKgCharge: 40 } });
    const order = await createOrder(userId, buyer, cart(p), address, {
      ...binding, shippingQuoteId: requested._id,
    });
    expect(order.shipping).toMatchObject({
      method: "quote",
      charge: 82,
      quoteCurrency: "INR",
      quoteAmount: 82,
      estimatedDays: "8-10 days",
    });
    expect(order.shipping.calculation).toMatchObject({ actualKg: 4.1, chargeableKg: 4.1, perKgCharge: 20 });
    expect(order.totalAmount).toBe(10000 + 82);
    expect((await ShippingQuote.findById(requested._id)).status).toBe("used");

    const retry = await createOrder(userId, buyer, cart(p), address, {
      ...binding, shippingQuoteId: requested._id,
    });
    expect(String(retry._id)).toBe(String(order._id));
  });

  it("rejects a quote after the cart or address changes, once expired, or for another customer", async () => {
    const { p, userId, items, address } = await setup();
    const q = await requestQuote({ ...binding, userId, items, address });
    const { after } = await price(q._id, 5);
    await decideQuote({ userId, quoteId: q._id, revision: after.revision, approve: true });

    await expect(
      createOrder(userId, buyer, cart(p, 15), address, {
        ...binding, shippingQuoteId: q._id,
      }),
    ).rejects.toThrow(/changed after/);
    await expect(
      createOrder(userId, buyer, cart(p), addr("Paris", "France"), {
        ...binding, shippingQuoteId: q._id,
      }),
    ).rejects.toThrow(/changed after|not found/);
    await expect(
      createOrder(uid(), buyer, cart(p), address, { ...binding, shippingQuoteId: q._id }),
    ).rejects.toThrow(/not found/);
    await expect(getMyQuote({ userId: uid(), quoteId: q._id })).rejects.toThrow(
      /not found/,
    );

    await ShippingQuote.updateOne(
      { _id: q._id },
      { $set: { validUntil: new Date(Date.now() - 1000) } },
    );
    await expect(
      createOrder(userId, buyer, cart(p), address, { ...binding, shippingQuoteId: q._id }),
    ).rejects.toThrow(/expired/);
    expect((await ShippingQuote.findById(q._id)).status).toBe("expired");
  });

  it("keeps every freight share non-negative when repeated half-paise rounding exceeds the fee", async () => {
    await enableShipping();
    const userId = uid(), address = addr("Gujarat");
    const products = await Promise.all([5, 12, 18, 5].map((gstRate) => makeProduct({ gstRate })));
    const raw = products.map((p) => cart(p, 5)[0]);
    const items = await buildOrderItemsForShipping(raw);
    const { _id: quoteId } = await requestQuote({ userId, items, address });
    const { after } = await respondToQuote(quoteId, { revision: 0, actualKg: 1, perKgCharge: 0.02, validDays: 3 }, "admin");
    await decideQuote({ userId, quoteId, approve: true, revision: after.revision });
    const original = Order.create;
    let order, inserted = false;
    try {
      Order.create = async function (...args) {
        await original.apply(this, args);
        inserted = true;
        throw Error("TEST_REPLY_LOST");
      };
      order = await createOrder(userId, buyer, raw, address, { shippingQuoteId: quoteId });
    } finally { Order.create = original; }
    expect(inserted).toBe(true);
    expect(await Order.countDocuments({ userId })).toBe(1);
    expect(order.items.map((i) => i.shippingShare)).toEqual([0.01, 0.01, 0, 0]);
    expect(order.tax.taxableAmount).toBe(20000.02);
  });

  it("retries a quoted checkout holding the final sets without a second debit", async () => {
    await enableShipping();
    const userId = uid(), address = addr();
    const p = await makeProduct({ stock: 8, setConfigs: [{
      setId: "A", piecesPerSet: 4, sizes: [{ size: "M", qty: 4 }],
      colours: [{ colour: "Red", availableSets: 2 }],
    }] });
    const raw = [{ productId: String(p._id), setId: "A", colour: "Red", sets: 2 }];
    const items = await buildOrderItemsForShipping(raw);
    const { _id: quoteId } = await requestQuote({ userId, items, address });
    const { after } = await respondToQuote(quoteId, { revision: 0, actualKg: 1, perKgCharge: 25, validDays: 3 }, "admin");
    await decideQuote({ userId, quoteId, approve: true, revision: after.revision });
    const args = [userId, buyer, raw, address, { shippingQuoteId: quoteId }];
    const order = await createOrder(...args);
    const before = await Product.collection.findOne({ _id: p._id });
    expect(before.stock).toBe(0);
    expect(String((await createOrder(...args))._id)).toBe(String(order._id));
    expect(await Product.collection.findOne({ _id: p._id })).toEqual(before);
    await expect(createOrder(uid(), buyer, raw, address, args[4])).rejects.toThrow(/stock|not found/i);
    expect(await Order.countDocuments({ userId })).toBe(1);
  });

  it("binds the approved revision, destination and one order across competing retries", async () => {
    const { p, userId, items, address } = await setup();
    const { _id: quoteId } = await requestQuote({ ...binding, userId, items, address });
    const first = await price(quoteId, 5);
    const next = await price(quoteId, 6.2, first.after.revision, { perKgCharge: 25 });
    const decide = (revision) => decideQuote({ userId, quoteId, approve: true, revision });
    await expect(decide(first.after.revision)).rejects.toMatchObject({ statusCode: 409 });
    await decide(next.after.revision);
    await expect(respondToQuote(quoteId, { amount: 1 }, "admin")).rejects.toMatchObject({ statusCode: 409 });
    const submit = (a = address) => createOrder(userId, buyer, cart(p), a, { ...binding, shippingQuoteId: quoteId });
    await expect(submit({ ...address, city: "Other" })).rejects.toThrow(/changed after/);
    await expect(submit({ ...address, addressLine1: "2 Road" })).rejects.toThrow(/changed after/);
    const pair = await Promise.allSettled([submit(), submit()]);
    const linked = await ShippingQuote.findById(quoteId).lean();
    expect(linked.status).toBe("used");
    expect(await Order.countDocuments({ userId })).toBe(1);
    expect(pair.some((r) => r.status === "fulfilled")).toBe(true);
    for (const r of pair) {
      if (r.status === "rejected") expect(r.reason.statusCode).toBe(409);
      else expect(String(r.value._id)).toBe(String(linked.orderId));
    }
    await Order.updateOne({ _id: linked.orderId }, { $set: { createdAt: new Date(1) } },
      { timestamps: false, overwriteImmutable: true });
    expect(String((await submit())._id)).toBe(String(linked.orderId));
    await ShippingQuote.updateOne({ _id: quoteId }, { $set: { validUntil: new Date(0) } });
    await expect(submit()).rejects.toThrow(/expired/);
    expect(await Order.countDocuments({ userId })).toBe(1);
  });

  it("keeps the stored conversion of a previously approved legacy quote", async () => {
    const { p, userId, items, address } = await setup();
    const q = await requestQuote({ userId, items, address, ...binding });
    const calculation = { actualKg: 4.1, chargeableKg: 4.5, perKgCharge: 20, currency: "EUR", amount: 90 };
    await ShippingQuote.updateOne({ _id: q._id }, { $set: {
      status: "approved", calculation, currency: "EUR", amount: 90, amountInr: 8100,
      approvedAt: new Date(), validUntil: new Date(Date.now() + 86400000),
    } });
    const order = await createOrder(userId, buyer, cart(p), address, { ...binding, shippingQuoteId: q._id });
    expect(order.shipping).toMatchObject({ charge: 8100, quoteAmount: 90, quoteCurrency: "EUR", calculation });
    expect(order.totalAmount).toBe(18100);
  });

  it("a declined quote can never be used", async () => {
    const { p, userId, items, address } = await setup();
    const q = await requestQuote({ ...binding, userId, items, address });
    const { after } = await price(q._id, 5);
    await decideQuote({ userId, quoteId: q._id, revision: after.revision, approve: false });
    await expect(
      createOrder(userId, buyer, cart(p), address, { ...binding, shippingQuoteId: q._id }),
    ).rejects.toThrow(/not been approved/);
  });
});

describe("audit log", () => {
  it("records who did what with before/after and strips secrets", async () => {
    await logAudit({
      actor: "admin@x.com",
      action: "shipping.rate_changed",
      entityType: "shipping_rate",
      entityId: "r1",
      before: {
        baseCharge: 10,
        password: "hunter2",
        nested: { apiKey: "k", otp: "123456" },
      },
      after: { baseCharge: 20, cashfreeSecret: "s", token: "t" },
    });
    const row = await AuditLog.findOne().lean();
    expect(row.actor).toBe("admin@x.com");
    expect(row.before.baseCharge).toBe(10);
    expect(row.before.password).toBe("[redacted]");
    expect(row.before.nested.apiKey).toBe("[redacted]");
    expect(row.before.nested.otp).toBe("[redacted]");
    expect(row.after.cashfreeSecret).toBe("[redacted]");
    expect(JSON.stringify(row)).not.toMatch(/hunter2|123456/);
    expect(sanitizeForAudit({ a: "x".repeat(900) }).a.length).toBeLessThan(600);
  });

  it("cannot be edited or deleted", async () => {
    await logAudit({ actor: "a", action: "x.y", entityType: "t" });
    const row = await AuditLog.findOne();
    await expect(
      AuditLog.updateOne({ _id: row._id }, { $set: { action: "hacked" } }),
    ).rejects.toThrow(/cannot be modified/);
    await expect(AuditLog.deleteOne({ _id: row._id })).rejects.toThrow(
      /cannot be modified/,
    );
    await expect(AuditLog.deleteMany({})).rejects.toThrow(/cannot be modified/);
    await expect(
      AuditLog.findByIdAndUpdate(row._id, { action: "z" }),
    ).rejects.toThrow(/cannot be modified/);
    row.action = "changed";
    await expect(row.save()).rejects.toThrow(/cannot be modified/);
    expect(await AuditLog.countDocuments()).toBe(1);
  });
});
