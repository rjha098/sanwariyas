// File ->> Server/tests/shippingRoutes.test.js

import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { createHash } from "node:crypto";
import express from "express";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";

process.env.AUTH_SECRET = "shipping-routes-secret";
process.env.GST_DEFAULT_HSN = "6211";
process.env.GST_DEFAULT_RATE = "5";
Object.assign(process.env, {
  CASHFREE_INTERNATIONAL_ENABLED: "true",
  LUT_EXPORT_ENABLED: "true",
  LUT_ARN: "TEST-ARN",
  LUT_VALID_FROM: "2000-01-01",
  LUT_VALID_TO: "2099-12-31",
});

const { default: shippingRoutes } = await import("../routes/shippingRoutes.js");
const { default: User } = await import("../models/User.js");
const { default: Product } = await import("../models/Product.js");
const { default: Order } = await import("../models/Order.js");
const { default: ShippingRate } = await import("../models/ShippingRate.js");
const { default: ShippingQuote } = await import("../models/ShippingQuote.js");
const { default: ShippingSettings } =
  await import("../models/ShippingSettings.js");
const { default: Notification } = await import("../models/Notification.js");
const { default: AuditLog } = await import("../models/AuditLog.js");
const { createAccessToken } = await import("../utils/authUtils.js");
const { createOrder, quoteOrder } = await import("../services/orderService.js");

let mem,
  server,
  base,
  seq = 0;
beforeAll(async () => {
  mem = await MongoMemoryServer.create();
  await mongoose.connect(mem.getUri("test"));
  process.env.ADMIN_EMAIL = "boss@x.com";
  const { setAdminSession } = await import("../utils/authUtils.js");
  await setAdminSession(process.env.ADMIN_EMAIL, "s");
  const app = express();
  app.use(express.json());
  app.use("/api/shipping", shippingRoutes);
  await new Promise((r) => {
    server = app.listen(0, "127.0.0.1", r);
  });
  base = `http://127.0.0.1:${server.address().port}/api/shipping`;
});
afterAll(async () => {
  await new Promise((r) => server.close(r));
  await mongoose.disconnect();
  await mem.stop();
});
beforeEach(async () => {
  await Promise.all([
    User.deleteMany({}),
    Product.deleteMany({}),
    Order.deleteMany({}),
    ShippingRate.deleteMany({}),
    ShippingQuote.deleteMany({}),
    ShippingSettings.deleteMany({}),
    Notification.deleteMany({}),
    AuditLog.collection.deleteMany({}),
  ]);
});

const admin = () => ({
  Authorization: `Bearer ${createAccessToken({ role: "admin", email: "boss@x.com", sessionId: "s" })}`,
  "Content-Type": "application/json",
});
const mkCustomer = async (country = "Germany") => {
  seq += 1;
  const _id = new mongoose.Types.ObjectId();
  const addrId = new mongoose.Types.ObjectId();
  const pin = country === "India" ? "302001" : "10115";
  await User.collection.insertOne({
    _id,
    name: `C${seq}`,
    email: `c${seq}@x.com`,
    phone: `+9188000${String(seq).padStart(5, "0")}`,
    role: "customer",
    isActive: true,
    currentSessionId: "s",
    addresses: [
      {
        _id: addrId,
        label: "Home",
        addressLine1: "1 Main St",
        addressLine2: "",
        city: country === "India" ? "Jaipur" : "Berlin",
        state: country === "India" ? "Rajasthan" : "Berlin",
        pincode: pin,
        country,
        alternatePhone: "",
        isDefault: true,
      },
    ],
  });
  return {
    id: String(_id),
    addrId: String(addrId),
    headers: {
      Authorization: `Bearer ${createAccessToken({ id: String(_id), email: `c${seq}@x.com`, role: "customer", sessionId: "s" })}`,
      "Content-Type": "application/json",
    },
  };
};
const call = (method, path, headers = {}, body) =>
  fetch(base + path, {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
const mkProduct = (extra = {}) => {
  seq += 1;
  return Product.create({
    name: `P${seq}`,
    slug: `p-${seq}`,
    sku: `P-${seq}`,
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

describe("shipping endpoints: access control", () => {
  it("anonymous -> 401, customer -> 403 on every admin endpoint; anonymous -> 401 on customer endpoints", async () => {
    const c = await mkCustomer();
    for (const [m, p] of [
      ["GET", "/admin/settings"],
      ["PUT", "/admin/settings"],
      ["GET", "/admin/rates"],
      ["PUT", "/admin/rates/abc"],
      ["GET", "/admin/quotes"],
      ["POST", "/admin/quotes/abc/respond"],
    ]) {
      expect(
        (await call(m, p, {}, m === "GET" ? undefined : {})).status,
        `${m} ${p} anon`,
      ).toBe(401);
      expect(
        (await call(m, p, c.headers, m === "GET" ? undefined : {})).status,
        `${m} ${p} customer`,
      ).toBe(403);
    }
    for (const [m, p] of [
      ["POST", "/quotes"],
      ["GET", "/quotes/abc"],
      ["POST", "/quotes/abc/approve"],
      ["POST", "/quotes/abc/reject"],
    ]) {
      expect(
        (await call(m, p, {}, m === "GET" ? undefined : {})).status,
        `${m} ${p}`,
      ).toBe(401);
    }
  });
});

describe("admin shipping management", () => {
  it("saves settings, seeds rates, validates edits and records an audit entry", async () => {
    expect(
      (await (await call("GET", "/admin/settings", admin())).json()).settings
        .enabled,
    ).toBe(false);
    expect(
      (await call("PUT", "/admin/settings", admin(), { enabled: "yes" }))
        .status,
    ).toBe(400);
    expect(
      (
        await call("PUT", "/admin/settings", admin(), {
          enabled: true,
          slabKg: 0.5,
          quoteValidityDays: 5,
        })
      ).status,
    ).toBe(200);
    const rates = await (
      await call(
        "GET",
        "/admin/rates?scope=international&search=germany",
        admin(),
      )
    ).json();
    const de = rates.rates[0];
    expect(de).toMatchObject({
      name: "Germany",
      active: false,
      isDemo: true,
      mode: "quote",
    });
    expect(
      (await call("PUT", `/admin/rates/${de._id}`, admin(), { perPieceCharge: -1 }))
        .status,
    ).toBe(400);
    const ok = await call("PUT", `/admin/rates/${de._id}`, admin(), {
      mode: "quote", active: true, currency: "EUR", incrementKg: 0.5,
      perKgCharge: 245.75,
    });
    expect(ok.status).toBe(200);
    expect((await ok.json()).rate).toMatchObject({
      active: true,
      isDemo: false,
    });
    const log = await AuditLog.findOne({
      action: "shipping.rate_changed",
    }).lean();
    expect(log).toMatchObject({
      actor: "env-admin-" + createHash("sha256").update("boss@x.com").digest("hex"),
      entityType: "shipping_rate",
    });
    expect(log.before.active).toBe(false);
    expect(log.after.active).toBe(true);
    expect(log.after.perKgCharge).toBe(245.75);
    expect(
      await AuditLog.countDocuments({ action: "shipping.settings_changed" }),
    ).toBe(1);
  });
});

describe("manual quote through the HTTP API", () => {
  it("request -> admin notified -> admin prices -> customer notified -> approve -> payable order with the approved amount", async () => {
    await call("PUT", "/admin/settings", admin(), { enabled: true, internationalEnabled: true });
    const c = await mkCustomer("Germany");
    const other = await mkCustomer("Germany");
    const p = await mkProduct();
    const items = [{ productId: String(p._id), pieces: 10 }];

    const checkoutId = crypto.randomUUID();
    const binding = { checkoutId, shippingAddressId: c.addrId };
    await ShippingRate.create({ scope: "international", name: "Germany", key: "germany",
      mode: "quote", active: true, currency: "EUR", perKgCharge: 10, incrementKg: 0.5 });
    const r1 = await call("POST", "/quotes", c.headers, {
      ...binding,
      items,
      note: "DHL please",
    });
    expect(r1.status).toBe(201);
    const q = (await r1.json()).quote;
    expect(q).toMatchObject({ status: "requested", totalPieces: 10 });
    expect(q.created).toBeUndefined();
    const r2 = await call("POST", "/quotes", c.headers, {
      ...binding,
      items,
    });
    expect((await r2.json()).quote._id).toBe(q._id);
    expect(
      await Notification.countDocuments({
        isGlobalAdmin: true,
        title: "Shipping quote requested",
      }),
    ).toBe(1);

    expect((await call("GET", `/quotes/${q._id}`, other.headers)).status).toBe(
      404,
    );
    expect(
      (await call("POST", `/quotes/${q._id}/approve`, other.headers)).status,
    ).toBe(404);
    expect(
      (await call("POST", `/quotes/${q._id}/approve`, c.headers)).status,
    ).toBe(409); // not priced yet
    expect(
      (
        await call("POST", "/quotes", c.headers, {
          shippingAddressId: String(new mongoose.Types.ObjectId()),
          items,
        })
      ).status,
    ).toBe(400);

    const parcel = { revision: q.revision, actualKg: "5", perKgCharge: "60", validDays: 5 };
    for (const bad of [
      { preview: true }, { lengthCm: 12 }, { amount: 1 }, { amountInr: 1 }, { currency: "EUR" },
      { validDays: undefined }, { validDays: 0 }, { validDays: 91 }, { validDays: 1.5 },
      { actualKg: "0.0001" }, { actualKg: -5 }, { actualKg: 100001 }, { perKgCharge: 0 },
      { perKgCharge: "1.111" }, { perKgCharge: "6e1" }, { actualKg: "0.001", perKgCharge: "0.01" },
    ]) {
      expect((await call("POST", "/admin/quotes/" + q._id + "/respond", admin(),
        { ...parcel, ...bad })).status).toBe(400);
    }
    const priced = await call(
      "POST",
      `/admin/quotes/${q._id}/respond`,
      admin(),
      {
        ...parcel,
        estimatedDays: "8-10 days",
      },
    );
    expect(priced.status).toBe(200);
    expect((await call("POST", "/admin/quotes/" + q._id + "/respond", admin(),
      { ...parcel })).status).toBe(409);
    expect(
      await Notification.countDocuments({
        recipientId: new mongoose.Types.ObjectId(c.id),
        title: "Your shipping quote is ready.", link: "/checkout?shippingQuote=" + q._id,
      }),
    ).toBe(1);
    expect(
      (await call("POST", `/quotes/${q._id}/approve`, c.headers)).status,
    ).toBe(409);
    const { quote: offer } = await priced.json();
    expect(offer).toMatchObject({ amountInr: 300, currency: "INR", estimatedDays: "8-10 days" });
    expect(
      (await call("POST", `/quotes/${q._id}/approve`, c.headers, { revision: offer.revision })).status,
    ).toBe(200);

    const address = {
      addressLine1: "1 Main St",
      city: "Berlin",
      state: "Berlin",
      pincode: "10115",
      country: "Germany",
    };
    const user = new mongoose.Types.ObjectId(c.id);
    const preview = await quoteOrder(items, address, {
      userId: user,
      ...binding, shippingQuoteId: q._id,
    });
    expect(preview.shipping).toMatchObject({
      method: "quote",
      charge: 300,
      requiresQuote: false,
    });
    const order = await createOrder(
      user,
      { name: "C", email: "c@x.com", phone: "", company: "" },
      items,
      address,
      { ...binding, shippingQuoteId: q._id },
    );
    expect(order.totalAmount).toBe(preview.totalAmount);
    expect(order.shipping).toMatchObject({
      method: "quote",
      charge: 300,
      quoteCurrency: "INR",
      quoteAmount: 300,
    });
    // The amount sent to Cashfree is order.totalAmount (see paymentService): goods + shipping, zero-rated export.
    expect(order.totalAmount).toBe(10000 + 300);
  });
});

describe("GST on shipping: totals stay exact with awkward paise", () => {
  it("line taxable values, per-line tax and the order total all reconcile", async () => {
    await call("PUT", "/admin/settings", admin(), { enabled: true });
    await ShippingRate.create({
      scope: "india",
      key: "gujarat",
      name: "Gujarat",
      mode: "rate",
      active: true,
      perPieceCharge: 6.67,
    });
    const a = await mkProduct({ gstRate: 5, price: 333.33 });
    const b = await mkProduct({ gstRate: 12, price: 777.77 });
    const c = await mkProduct({ gstRate: 18, price: 123.45 });
    const address = {
      addressLine1: "1 Rd",
      city: "Surat",
      state: "Gujarat",
      pincode: "395001",
      country: "India",
    };
    const order = await createOrder(
      new mongoose.Types.ObjectId(),
      { name: "B", email: "b@x.com", phone: "", company: "" },
      [
        { productId: String(a._id), pieces: 5 },
        { productId: String(b._id), pieces: 5 },
        { productId: String(c._id), pieces: 5 },
      ],
      address,
    );
    const sumShare = order.items.reduce((s, i) => s + i.shippingShare, 0);
    expect(+sumShare.toFixed(2)).toBe(100.05);
    const sumTaxable = order.items.reduce((s, i) => s + i.taxableValue, 0);
    expect(+sumTaxable.toFixed(2)).toBe(order.tax.taxableAmount);
    const sumIgst = order.items.reduce((s, i) => s + i.igst, 0);
    expect(+sumIgst.toFixed(2)).toBe(order.tax.igstAmount);
    expect(order.tax.cgstAmount + order.tax.sgstAmount).toBe(0);
    expect(order.totalAmount).toBe(
      Math.round(order.tax.taxableAmount + order.tax.totalTax),
    );
    expect(order.tax.shippingAmount).toBe(100.05);
    order.items.forEach((i) =>
      expect(i.taxableValue).toBeCloseTo(i.subtotal + i.shippingShare, 2),
    );
  });
});
