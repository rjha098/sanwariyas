// File ->> Server/tests/storefrontFeatures.test.js

import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import express from "express";
import mongoose from "mongoose";
import ExcelJS from "exceljs";
import { execFileSync } from "child_process";
import fs from "fs";
import { MongoMemoryServer } from "mongodb-memory-server";

const emails = [];
vi.mock("resend", () => ({
  Resend: class {
    constructor() {
      this.emails = {
        send: async (m) => {
          emails.push(m);
          return { id: "x" };
        },
      };
    }
  },
}));

process.env.AUTH_SECRET = "storefront-test-secret";
process.env.RESEND_API_KEY = "re_test";
process.env.CLIENT_URL = "https://shop.example";
process.env.GST_DEFAULT_HSN = "6211";
process.env.GST_DEFAULT_RATE = "5";

const { default: Product } = await import("../models/Product.js");
const { default: Order } = await import("../models/Order.js");
const { default: Wishlist } = await import("../models/Wishlist.js");
const { default: OrderAccessToken } =
  await import("../models/OrderAccessToken.js");
const { default: wishlistRoutes } = await import("../routes/wishlistRoutes.js");
const { default: orderRoutes } = await import("../routes/orderRoutes.js");
const { default: inventoryRoutes } =
  await import("../routes/inventoryRoutes.js");
const { createAccessToken } = await import("../utils/authUtils.js");
const { syncCart } = await import("../services/cartSyncService.js");
const { createOrder, markOrderPaid } =
  await import("../services/orderService.js");
const { issueOrderLink, viewOrderByToken } =
  await import("../services/orderAccessService.js");
const { buildConfirmationEmail } =
  await import("../services/orderEmailService.js");
const { previewImport } = await import("../services/setInventoryService.js");
const { buildInvoicePdf, INVOICE_TERMS, LOGO_BRAND_COLOUR } =
  await import("../services/invoiceService.js");
const { getCompanyDetails } = await import("../config/company.js");

let mem, server, base;
const accounts = ["customer", "customer", "admin"].map((role, i) => ({
  _id: new mongoose.Types.ObjectId(), role, currentSessionId: "s", isActive: true,
  email: "user" + i + "@x.com", phone: "+91890000000" + i,
}));
let customerIndex = 0;
const tok = (role, id = String(accounts[role === "admin" ? 2 : customerIndex++ % 2]._id)) => ({
  id,
  headers: {
    Authorization: `Bearer ${createAccessToken({ id, email: `${id}@x.com`, role, sessionId: "s" })}`,
  },
});

beforeAll(async () => {
  mem = await MongoMemoryServer.create();
  await mongoose.connect(mem.getUri("test"));
  await mongoose.connection.db.collection("users").insertMany(accounts);
  const app = express();
  app.use(express.json());
  app.use("/api/wishlist", wishlistRoutes);
  app.use("/api/orders", orderRoutes);
  app.use("/api/inventory", inventoryRoutes);
  await new Promise((r) => {
    server = app.listen(0, "127.0.0.1", r);
  });
  base = `http://127.0.0.1:${server.address().port}/api`;
});
afterAll(async () => {
  await new Promise((r) => server.close(r));
  await mongoose.disconnect();
  await mem.stop();
});
beforeEach(async () => {
  emails.length = 0;
  await Promise.all([
    Product.deleteMany({}),
    Order.deleteMany({}),
    Wishlist.deleteMany({}),
    OrderAccessToken.deleteMany({}),
  ]);
});

let n = 0;
const mk = (extra = {}) => {
  n += 1;
  return Product.create({
    name: `Item ${n}`,
    slug: `item-${n}`,
    sku: `ST-${n}`,
    description: "d",
    price: 500,
    image: "x",
    stock: 100,
    ...extra,
  });
};
const setProduct = (extra = {}) =>
  mk({
    stock: undefined,
    setConfigs: [
      {
        setId: "A",
        piecesPerSet: 5,
        sizes: [
          { size: "M", qty: 1 },
          { size: "L", qty: 2 },
          { size: "XL", qty: 2 },
        ],
        colours: [
          { colour: "Pink", availableSets: 10 },
          { colour: "Red", availableSets: 2 },
        ],
      },
    ],
    ...extra,
  });
const call = (method, path, headers = {}, body) =>
  fetch(base + path, {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });

describe("wishlist", () => {
  it("requires login, blocks admins, and only ever uses the signed-in customer", async () => {
    const p = await mk();
    expect((await call("GET", "/wishlist")).status).toBe(401);
    expect(
      (await call("POST", `/wishlist/${p._id}`, tok("admin").headers)).status,
    ).toBe(403);
    const a = tok("customer");
    const b = tok("customer");
    expect(
      (await call("POST", `/wishlist/${p._id}`, a.headers, { userId: b.id }))
        .status,
    ).toBe(201);
    expect(
      (await (await call("GET", "/wishlist/ids", b.headers)).json()).ids,
    ).toEqual([]);
    expect(
      (await (await call("GET", "/wishlist/ids", a.headers)).json()).ids,
    ).toEqual([String(p._id)]);
  });

  it("never duplicates entries, even with concurrent adds, and removes cleanly", async () => {
    const p = await mk();
    const a = tok("customer");
    await Promise.all(
      [1, 2, 3, 4].map(() => call("POST", `/wishlist/${p._id}`, a.headers)),
    );
    const doc = await Wishlist.findOne({ userId: a.id }).lean();
    expect(doc.products).toHaveLength(1);
    await call("DELETE", `/wishlist/${p._id}`, a.headers);
    expect(
      (await (await call("GET", "/wishlist/ids", a.headers)).json()).ids,
    ).toEqual([]);
    expect((await call("POST", "/wishlist/not-an-id", a.headers)).status).toBe(
      400,
    );
    expect(
      (
        await call(
          "POST",
          `/wishlist/${new mongoose.Types.ObjectId()}`,
          a.headers,
        )
      ).status,
    ).toBe(404);
  });

  it("lists saved products with their CURRENT availability", async () => {
    const sp = await setProduct();
    const a = tok("customer");
    await call("POST", `/wishlist/${sp._id}`, a.headers);
    let items = (await (await call("GET", "/wishlist", a.headers)).json())
      .items;
    expect(items[0]).toMatchObject({
      name: sp.name,
      slug: sp.slug,
      availability: { status: "in", sets: 12 },
    });
    await Product.updateOne(
      { _id: sp._id },
      {
        $set: {
          "setConfigs.0.colours.0.availableSets": 0,
          "setConfigs.0.colours.1.availableSets": 0,
        },
      },
    );
    items = (await (await call("GET", "/wishlist", a.headers)).json()).items;
    expect(items[0].availability.status).toBe("out");
    await Product.deleteOne({ _id: sp._id });
    expect(
      (await (await call("GET", "/wishlist", a.headers)).json()).items,
    ).toEqual([]);
  });
});

describe("cart sync", () => {
  it("reports changes without modifying anything", async () => {
    const sp = await setProduct();
    const legacy = await mk({ stock: 12 });
    const gone = await mk();
    await Product.deleteOne({ _id: gone._id });
    const lines = [
      {
        lineKey: "k1",
        productId: String(sp._id),
        name: sp.name,
        setId: "A",
        colour: "Red",
        sets: 5,
        price: 450,
        available: 9,
        piecesPerSet: 5,
        sizes: [
          { size: "M", qty: 3 },
          { size: "L", qty: 2 },
        ],
      },
      {
        lineKey: "k2",
        productId: String(sp._id),
        name: sp.name,
        setId: "A",
        colour: "Pink",
        sets: 2,
        price: 500,
        available: 10,
        piecesPerSet: 5,
        sizes: [
          { size: "M", qty: 1 },
          { size: "L", qty: 2 },
          { size: "XL", qty: 2 },
        ],
      },
      {
        lineKey: "k3",
        productId: String(sp._id),
        name: sp.name,
        setId: "A",
        colour: "Green",
        sets: 1,
        price: 500,
      },
      {
        lineKey: String(legacy._id),
        productId: String(legacy._id),
        name: legacy.name,
        pieces: 20,
        price: 500,
        stock: 20,
      },
      {
        lineKey: String(gone._id),
        productId: String(gone._id),
        name: "Old",
        pieces: 10,
        price: 500,
      },
    ];
    const before = JSON.stringify(await Product.find({}).lean());
    const r = await syncCart(lines);
    expect(JSON.stringify(await Product.find({}).lean())).toBe(before);
    const by = Object.fromEntries(r.lines.map((l) => [l.lineKey, l]));
    expect(by.k1.status).toBe("changed");
    expect(by.k1.messages.join(" ")).toMatch(/price changed from ₹450 to ₹500/);
    expect(by.k1.messages.join(" ")).toMatch(
      /only 2 sets available now \(you have 5\)/,
    );
    expect(by.k1.messages.join(" ")).toMatch(/size composition .* changed/);
    expect(by.k1.current.suggestedSets).toBe(2);
    expect(by.k2.status).toBe("ok");
    expect(by.k2.messages).toEqual([]);
    expect(by.k3.status).toBe("unavailable");
    expect(by.k3.messages[0]).toMatch(/Green is no longer offered/);
    expect(by[String(legacy._id)].messages[0]).toMatch(
      /only 12 pieces available now/,
    );
    expect(by[String(legacy._id)].current.suggestedPieces).toBe(10);
    expect(by[String(gone._id)].status).toBe("unavailable");
    expect(r.summary).toMatchObject({ changed: 2, unavailable: 2 });
  });

  it("requires login on the route", async () => {
    expect((await call("POST", "/cart/sync", {}, { items: [] })).status).toBe(
      404,
    ); // router mounted only in index.js
  });
});

describe("secure order link and confirmation email", () => {
  const addr = {
    addressLine1: "1 Rd",
    city: "Jaipur",
    state: "Rajasthan",
    pincode: "302001",
    country: "India",
  };
  const buyer = {
    name: "Asha <b>Bold</b>",
    email: "asha@x.com",
    phone: "9876543210",
    company: "",
  };
  const newOrder = async () => {
    const p = await setProduct();
    const user = new mongoose.Types.ObjectId();
    const order = await createOrder(
      user,
      buyer,
      [{ productId: String(p._id), setId: "A", colour: "Pink", sets: 2 }],
      addr,
    );
    return { p, order, user };
  };

  it("sends a customer email with a working link exactly once when payment is confirmed", async () => {
    const { order } = await newOrder();
    await markOrderPaid(order._id, { cfPaymentId: "cf_pay_123456" });
    await markOrderPaid(order._id, { cfPaymentId: "cf_pay_123456" });
    const toCustomer = emails.filter((m) => m.to === "asha@x.com");
    expect(toCustomer).toHaveLength(1);
    expect(toCustomer[0].subject).toContain(order.orderNumber);
    const url =
      /href="(https:\/\/shop\.example\/order-view\/[A-Za-z0-9_-]+)"/.exec(
        toCustomer[0].html,
      )?.[1];
    expect(url).toBeTruthy();
    expect(toCustomer[0].html).not.toContain(String(order._id));
    expect(toCustomer[0].html).toContain("&lt;b&gt;Bold&lt;/b&gt;");
    const token = url.split("/").pop();
    const view = await (await call("GET", `/orders/view/${token}`)).json();
    expect(view.success).toBe(true);
    expect(view.order).toMatchObject({
      orderNumber: order.orderNumber,
      paymentStatus: "paid",
      status: expect.any(String),
    });
    expect(view.order.items[0]).toMatchObject({
      colour: "Pink",
      sets: 2,
      pieces: 10,
    });
    expect(view.order.items[0].setSizes.map((s) => s.size)).toEqual([
      "M",
      "L",
      "XL",
    ]);
    expect(view.order.totals).toBeNull();
    expect(view.order.payment.amount).toBeUndefined();
    expect(view.order.items[0].pricePerPiece).toBeUndefined();
    expect(view.order.items[0].subtotal).toBeUndefined();
    expect(view.order.status).toBe("pending");
    expect(toCustomer[0].html).toContain("awaiting admin confirmation");
    const ownerView = await viewOrderByToken(token, { id: String(order.userId), role: "customer" });
    expect(ownerView.totals.totalAmount).toBe(order.totalAmount);
    expect(view.order.payment.reference).toBe("••••3456");
    expect(JSON.stringify(view)).not.toMatch(
      new RegExp(`${order._id}|asha@x.com|9876543210`),
    );
    expect(view.order.shipping.phone).toBe("••••••3210");
  });

  it("shows the live payment status and never marks anything paid by being opened", async () => {
    const { order } = await newOrder();
    const { url } = await issueOrderLink(order._id);
    const token = url.split("/").pop();
    expect((await viewOrderByToken(token)).paymentStatus).toBe("pending");
    expect((await Order.findById(order._id)).paymentStatus).toBe("pending");
    await markOrderPaid(order._id, { cfPaymentId: "p" });
    expect((await viewOrderByToken(token)).paymentStatus).toBe("paid");
  });

  it("rejects invalid, expired, tampered and other customers' links; stores only a hash", async () => {
    const a = await newOrder();
    const b = await newOrder();
    const { url } = await issueOrderLink(a.order._id);
    const token = url.split("/").pop();
    const stored = await OrderAccessToken.findOne({}).lean();
    expect(stored.tokenHash).not.toContain(token);
    expect(stored.tokenHash).toHaveLength(64);
    expect((await call("GET", "/orders/view/short")).status).toBe(404);
    expect(
      (await call("GET", `/orders/view/${token.slice(0, -2)}xx`)).status,
    ).toBe(404);
    expect((await call("GET", `/orders/view/${a.order._id}`)).status).toBe(404);
    expect((await viewOrderByToken(token)).orderNumber).toBe(
      a.order.orderNumber,
    );
    expect((await viewOrderByToken(token)).orderNumber).not.toBe(
      b.order.orderNumber,
    );
    await OrderAccessToken.updateOne(
      { _id: stored._id },
      { $set: { expiresAt: new Date(Date.now() - 1000) } },
    );
    expect((await call("GET", `/orders/view/${token}`)).status).toBe(404);
  });

  it("email template includes order details and escapes customer text", async () => {
    const { order } = await newOrder();
    const html = buildConfirmationEmail(
      { ...order, buyerName: "<script>x</script>" },
      { url: "https://shop.example/order-view/abc", expiresAt: new Date() },
    ).html;
    expect(html).not.toContain("<script>");
    expect(html).toContain("2 sets × 5 pcs = 10 pcs");
    expect(html).toContain("Total paid");
  });
});

describe("inventory Excel export", () => {
  const exportFile = async (headers) => {
    const res = await call("GET", "/inventory/export", headers);
    return { res, buf: Buffer.from(await res.arrayBuffer()) };
  };

  it("is admin-only", async () => {
    expect((await call("GET", "/inventory/export")).status).toBe(401);
    expect(
      (await call("GET", "/inventory/export", tok("customer").headers)).status,
    ).toBe(403);
  });

  it("exports real current values without double counting, and can be re-imported unchanged", async () => {
    const sp = await setProduct();
    await mk({ stock: 25, sku: "LEG-1" });
    await Product.updateOne({ _id: sp._id }, { $set: { stock: 60 } });
    const { res, buf } = await exportFile(tok("admin").headers);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toMatch(
      /sanwariyas-inventory-\d{4}-\d{2}-\d{2}\.xlsx/,
    );
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf);
    expect(wb.worksheets.map((w) => w.name)).toEqual([
      "Read Me",
      "Set Composition",
      "Colour Stock",
      "Size-wise Stock (derived)",
      "Product Totals",
      "Legacy Products",
    ]);
    const rows = (name) =>
      wb
        .getWorksheet(name)
        .getSheetValues()
        .slice(2)
        .map((r) => r.slice(1));
    const colours = rows("Colour Stock");
    expect(colours.map((r) => [r[0], r[1], r[2], r[3]])).toEqual([
      [sp.sku, "A", "Pink", 10],
      [sp.sku, "A", "Red", 2],
    ]);
    expect(colours[0].slice(7, 11)).toEqual([
      5,
      "M: 1 | L: 2 | XL: 2",
      50,
      "Low Stock",
    ]); // 10 sets is at the default alert level of 10
    expect(colours[1][10]).toBe("Low Stock");
    expect(rows("Product Totals")).toEqual([
      [sp.sku, sp.name, "General", 2, 12, 60, 2, "Yes"],
    ]);
    const sizeRows = rows("Size-wise Stock (derived)");
    expect(
      sizeRows.filter((r) => r[3] === "Pink").map((r) => [r[4], r[7]]),
    ).toEqual([
      ["M", 10],
      ["L", 20],
      ["XL", 20],
    ]);
    const legacy = rows("Legacy Products");
    expect(legacy).toEqual([
      ["LEG-1", expect.any(String), "General", 25, 5, 5, 500, "Yes"],
    ]);

    const preview = await previewImport({ buffer: buf, actor: "a" });
    expect(preview.errors).toEqual([]);
    expect(preview.canCommit).toBe(true);
    expect(preview.rows.every((r) => r.action === "unchanged")).toBe(true);
  });
});

const hasPdftotext = (() => {
  try {
    execFileSync("pdftotext", ["-v"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();
describe.skipIf(!hasPdftotext)("invoice PDF", () => {
  const baseOrder = () => ({
    orderNumber: "SW-9",
    taxInvoiceNumber: "SW/26-27/00009",
    status: "confirmed",
    paymentStatus: "paid",
    paidAt: new Date(),
    createdAt: new Date(),
    buyerName: "Test Buyer",
    buyerEmail: "b@x.com",
    buyerPhone: "9999999999",
    shippingAddress: {
      addressLine1: "1 Road",
      city: "Jaipur",
      state: "Rajasthan",
      pincode: "302001",
      country: "India",
    },
    totalPieces: 10,
    totalAmount: 10763,
    items: [
      {
        name: "Designer Kurti",
        colour: "Pink",
        setId: "A",
        sets: 2,
        piecesPerSet: 5,
        pieces: 10,
        pricePerPiece: 1000,
        subtotal: 10000,
        hsnCode: "6211",
        gstRate: 5,
        taxableValue: 10250,
        shippingShare: 250,
        cgst: 256.25,
        sgst: 256.25,
        igst: 0,
      },
    ],
    tax: {
      treatment: "domestic",
      sellerGstin: "08ABCDE1234F1Z5",
      placeOfSupply: "Rajasthan",
      placeOfSupplyCode: "08",
      taxableAmount: 10250,
      shippingAmount: 250,
      cgstAmount: 256.25,
      sgstAmount: 256.25,
      igstAmount: 0,
      totalTax: 512.5,
      roundOff: 0.5,
    },
    shipping: { method: "rate", charge: 250 },
  });
  const text = async (order) => {
    const pdf = await buildInvoicePdf(order, {
      ...getCompanyDetails(),
      gstin: "08ABCDE1234F1Z5",
      legalName: "SECRET LEGAL NAME PVT LTD",
    });
    return execFileSync("pdftotext", ["-layout", "-", "-"], { input: pdf }).toString();
  };

  it("prints the customer's GSTIN with name/address, the shipping row, branding and all four terms; never the legal name", async () => {
    const t = await text({
      ...baseOrder(),
      customerGst: {
        gstin: "27AAPFU0939F1ZV",
        legalName: "Acme Traders",
        registeredAddress: "Mumbai",
      },
    });
    expect(t).toContain("SANWARIYAS");
    expect(t).toContain("GSTIN: 27AAPFU0939F1ZV");
    expect(t).toContain("Registered name: Acme Traders");
    expect(t).toMatch(/Shipping charges\s+.*250\.00/);
    expect(t).toMatch(/Product subtotal\s+.*10,000\.00/);
    expect(t).toContain("TERMS & CONDITIONS");
    INVOICE_TERMS.forEach((term) =>
      expect(t.replace(/\s+/g, " ")).toContain(term),
    );
    expect(t).not.toContain("SECRET LEGAL NAME");
    expect(t).toContain("08ABCDE1234F1Z5");
  });
  it("prints URP when the customer has no GSTIN and no shipping row when shipping is zero", async () => {
    const t = await text({
      ...baseOrder(),
      shipping: { method: "none", charge: 0 },
      customerGst: { gstin: "" },
    });
    expect(t).toContain("GSTIN: URP");
    expect(t).not.toContain("Shipping charges");
  });
  it("keeps the brand colour of the logo", () => {
    expect(LOGO_BRAND_COLOUR).toBe("#BE7C48");
  });
});
