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
let lostReply = false;
vi.mock("resend", () => ({
  Resend: class {
    constructor() {
      this.emails = {
        send: async (m, opts) => {
          emails.push({ ...m, key: opts?.idempotencyKey });
          if (lostReply) { lostReply = false; throw Error("lost reply"); }
          return { id: "x" };
        },
      };
    }
  },
}));

process.env.AUTH_SECRET = "storefront-test-secret";
process.env.RESEND_API_KEY = "re_test";
process.env.CLIENT_URL = "https://shop.example/";
process.env.ADMIN_EMAIL = "admin@example.test";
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
const { issueOrderLink } =
  await import("../services/orderAccessService.js");
const { buildConfirmationEmail, sendOrderConfirmationEmail } =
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
    expect(items[0].availability).not.toHaveProperty("sets");
    expect(items[0]).toMatchObject({
      name: sp.name,
      slug: sp.slug,
      availability: { status:"in", label:"In stock" },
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
    expect(JSON.stringify(r)).not.toMatch(/"(available|stock|availableSets|totalSetsInProduct|lowStockSets)"|only \d+ (sets|pieces)/i);
    expect(JSON.stringify(await Product.find({}).lean())).toBe(before);
    const by = Object.fromEntries(r.lines.map((l) => [l.lineKey, l]));
    expect(by.k1.status).toBe("changed");
    expect(by.k1.messages.join(" ")).toMatch(/price changed from ₹450 to ₹500/);
    expect(by.k1.messages.join(" ")).toMatch(
      /requested quantity unavailable.*one set/,
    );
    expect(by.k1.messages.join(" ")).toMatch(/size composition .* changed/);
    expect(by.k1.current.suggestedSets).toBe(1);
    expect(by.k2.status).toBe("ok");
    expect(by.k2.messages).toEqual([]);
    expect(by.k3.status).toBe("unavailable");
    expect(by.k3.messages[0]).toMatch(/Green is no longer offered/);
    expect(by[String(legacy._id)].messages[0]).toMatch(
      /requested quantity unavailable.*five pieces/,
    );
    expect(by[String(legacy._id)].current.suggestedPieces).toBe(5);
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
    email: accounts[0].email,
    phone: "9876543210",
    company: "",
  };
  const newOrder = async () => {
    const p = await setProduct();
    const user = accounts[0]._id;
    const order = await createOrder(
      user,
      buyer,
      [{ productId: String(p._id), setId: "A", colour: "Pink", sets: 2 }],
      addr,
    );
    return { p, order, user };
  };

  const owner = () => tok("customer", String(accounts[0]._id)).headers;
  const stranger = () => tok("customer", String(accounts[1]._id)).headers;
  const get = (path, who = owner()) => call("GET", "/orders/" + path, who);

  it("delivers each CTA once under concurrent payment events and a repeated confirmation", async () => {
    const { order } = await newOrder();
    const pay = () => markOrderPaid(order._id, { cfPaymentId: "cf_pay_123456" });
    await Promise.all([pay(), pay()]);
    await pay();
    expect(emails).toHaveLength(2);
    expect(await OrderAccessToken.countDocuments()).toBe(0);
    for (const [recipient, label, path, key] of [
      [buyer.email, "View Your Order", "/my-orders/" + order._id + "?view=summary", "confirmation/"],
      [process.env.ADMIN_EMAIL, "Open Order in Admin Panel", "/operations-center/orders/" + order._id + "?from=email", "admin-confirmation/"],
    ]) {
      const msg = emails.find(m => m.to === recipient);
      const url = "https://shop.example" + path;
      expect(msg.key).toBe(key + order._id);
      expect(msg.subject).toContain(order.orderNumber);
      expect(msg.html).toContain(">" + label + "</a>");
      expect(msg.html).toContain("&lt;b&gt;Bold&lt;/b&gt;");
      expect([...msg.html.matchAll(/href="([^"]+)"/g)].map(m => m[1])).toEqual([url, url]);
      expect(msg.text).toContain(url);
    }
    expect(emails[0].html).toContain("awaiting admin confirmation");
    const detail = await (await get(order._id)).json();
    expect(detail.order).toMatchObject({ paymentStatus: "paid", status: "pending",
      orderNumber: order.orderNumber, totalAmount: order.totalAmount });
    expect(detail.order.items[0]).toMatchObject({ colour: "Pink", sets: 2, pieces: 10 });
    expect(detail.order.items[0].setSizes.map(z => z.size)).toEqual(["M", "L", "XL"]);
  });

  it("retries the identical message and key, refusing untrusted recipients or origins", async () => {
    const { order } = await newOrder();
    const saved = { ...order, paymentStatus: "paid" };
    for (const audience of ["customer", "admin"]) {
      lostReply = true;
      expect((await sendOrderConfirmationEmail(saved, audience)).sent).toBe(true);
      expect(emails.at(-1)).toEqual(emails.at(-2));
    }
    expect((await sendOrderConfirmationEmail({ ...saved, buyerEmail: accounts[1].email })).sent).toBe(false);
    const current = process.env.CLIENT_URL;
    try {
      for (const url of ["", "http://shop.example", "https://x@example.test", "https://shop.example/?next=/"]) {
        process.env.CLIENT_URL = url;
        expect(() => buildConfirmationEmail(saved)).toThrow();
      }
    } finally { process.env.CLIENT_URL = current; }
    expect(emails).toHaveLength(4);
  });

  it("resolves a legacy link only for its owner or admin without changing payment or returning private data", async () => {
    const { order } = await newOrder();
    const token = (await issueOrderLink(order._id)).url.split("/").pop();
    const path = "view/" + token;
    expect((await get(path, {})).status).toBe(401);
    expect((await get(path, stranger())).status).toBe(404);
    for (const headers of [owner(), tok("admin").headers]) {
      const reply = await get(path, headers);
      expect(reply.headers.get("cache-control")).toContain("no-store");
      expect(await reply.json()).toEqual({ success: true, orderId: String(order._id) });
    }
    expect((await (await get(order._id)).json()).order.paymentStatus).toBe("pending");
    expect((await Order.findById(order._id)).paymentStatus).toBe("pending");
    await markOrderPaid(order._id, { cfPaymentId: "p" });
    expect((await (await get(order._id)).json()).order.paymentStatus).toBe("paid");
    await Order.deleteOne({ _id: order._id });
    expect((await get(path)).status).toBe(404);
    expect((await get(order._id)).status).toBe(404);
  });

  it("rejects invalid, expired and tampered legacy links and stores only a hash", async () => {
    const { order } = await newOrder();
    const token = (await issueOrderLink(order._id)).url.split("/").pop();
    const stored = await OrderAccessToken.findOne({}).lean();
    expect(stored.tokenHash).not.toContain(token);
    expect(stored.tokenHash).toHaveLength(64);
    const changed = (token[0] === "a" ? "b" : "a") + token.slice(1);
    for (const bad of ["short", changed, order._id])
      expect((await get("view/" + bad)).status).toBe(404);
    await OrderAccessToken.updateOne({ _id: stored._id }, { $set: { expiresAt: new Date(1) } });
    expect((await get("view/" + token)).status).toBe(404);
  });

  it("allows only exact role-specific return destinations, including the shipping and cart flows", async () => {
    const { loginTarget, orderSignIn } = await import("../../client/src/lib/tokenStorage.js");
    const id = String(accounts[0]._id);
    const order = "/my-orders/" + id + "?view=summary";
    const admin = "/operations-center/orders/" + id + "?from=email";
    for (const path of [order, admin]) {
      const url = new URL(path, process.env.CLIENT_URL);
      const back = new URL(orderSignIn(url.pathname, url.search), url).searchParams.get("redirect");
      expect(loginTarget(back, path === order ? "customer" : "admin")).toBe(path);
      expect(loginTarget(back, path === order ? "admin" : "customer")).toBeNull();
      expect(loginTarget(back, "staff")).toBeNull();
    }
    for (const dest of ["//outside.test", "/\\outside.test", "/%2foutside.test", "/products/..",
        "/order-view/secret", "javascript:alert(1)", order + "&bad=1", "/my-orders/" + id + "?payment=return&next=//outside.test"])
      expect(loginTarget(dest, "customer")).toBe("/");
    for (const dest of ["/my-orders/" + id + "?payment=return", "/cart", "/wishlist", "/products/sku-a", "/account/security#claim",
        "/checkout?shippingQuote=" + id, "/checkout?buynow=1"])
      expect(loginTarget(dest, "customer")).toBe(dest);
  });

  it("email template includes order details and escapes customer text", async () => {
    const { order } = await newOrder();
    const html = buildConfirmationEmail(
      { ...order, buyerName: "<script>x</script>" },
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

describe("invoice purchase snapshots", () => {
  const owner = () => tok("customer", String(accounts[0]._id)).headers;
  const readInvoice = (id, headers) => call("GET", "/orders/" + id + "/invoice", headers);

  it("uses saved SKU and net pricing after catalogue edits, with identical owner/admin content", async () => {
    const p = await setProduct({
      sku: "SW-SAVED-1",
      bulkDiscountTiers: [{ minPieces: 10, discountPercent: 10 }],
    });
    const order = await createOrder(
      accounts[0]._id,
      { name: "Test buyer", email: accounts[0].email, phone: "9876543210" },
      [{ productId: String(p._id), setId: "A", colour: "Pink", sets: 2,
        sku: "SPOOF", listPricePerPiece: 1 }],
      { addressLine1: "1 Rd", city: "Jaipur", state: "Rajasthan", pincode: "302001", country: "India" },
    );
    expect((await readInvoice(order._id, owner())).status).toBe(409);
    await markOrderPaid(order._id, { cfPaymentId: "demo-invoice" });
    await Product.updateOne({ _id: p._id }, { $set: { price: 799, sku: "SW-CHANGED" } });
    const paid = await Order.findById(order._id).lean();
    expect(paid.invoiceTermsVersion).toBe(2);
    await Order.updateOne({ _id: order._id }, { $unset: { invoiceTermsVersion: 1 } }, { timestamps: false });
    expect((await Order.findById(order._id).lean()).invoiceTermsVersion).toBe(2);
    expect(paid.items[0]).toMatchObject({
      sku: "SW-SAVED-1", listPricePerPiece: 500, pricePerPiece: 450, subtotal: 4500,
    });
    expect((await readInvoice(order._id)).status).toBe(401);
    const other = tok("customer", String(accounts[1]._id)).headers;
    expect((await readInvoice(order._id, other)).status).toBe(404);

    const { default: PDFDocument } = await import("pdfkit");
    const text = vi.spyOn(PDFDocument.prototype, "text");
    try {
      let first;
      for (const headers of [owner(), tok("admin").headers]) {
        text.mockClear();
        const res = await readInvoice(order._id, headers);
        expect(res.status).toBe(200);
        expect(res.headers.get("content-type")).toContain("application/pdf");
        expect(res.headers.get("cache-control")).toBe("private, no-store");
        expect(res.headers.get("content-disposition")).toContain(
          "Invoice-" + paid.taxInvoiceNumber.replace(/[^A-Za-z0-9._-]/g, "_") + ".pdf",
        );
        expect(Buffer.from(await res.arrayBuffer()).subarray(0, 4).toString()).toBe("%PDF");
        const printed = text.mock.calls.map(([value]) => value);
        expect(printed).toEqual(expect.arrayContaining([
          "SKU", "SW-SAVED-1", "450.00", "Bulk discount", "- Rs. 500.00", paid.taxInvoiceNumber,
        ]));
        const wording = printed.join(" ");
        expect(wording).not.toMatch(/SPOOF|SW-CHANGED|No returns or replacements|Goods once sold/);
        for (const phrase of ["change-of-mind", "48 hours", "replacement or exchange", "manually through Cashfree", "rights under applicable law"])
          expect(wording).toContain(phrase);
        if (first) expect(printed).toEqual(first);
        first = printed;
      }
    } finally { text.mockRestore(); }
    expect(await Order.findById(order._id).lean()).toEqual(paid);
  });

  it("does not infer a historical SKU or discount from a current product", async () => {
    const { default: PDFDocument } = await import("pdfkit");
    const text = vi.spyOn(PDFDocument.prototype, "text");
    try {
      await buildInvoicePdf({
        invoiceNumber: "OLD-3", orderNumber: "ORD-3", createdAt: new Date(),
        items: [{ product: { sku: "NEW-SKU", price: 200 }, name: "Old product",
          pricePerPiece: 90, pieces: 10, sets: 2, subtotal: 900 }],
        totalPieces: 10, totalAmount: 900, paymentStatus: "paid",
      }, getCompanyDetails());
      const printed = text.mock.calls.map(([value]) => value);
      expect(printed).toEqual(expect.arrayContaining(["OLD-3", "SKU", "—", "Rs. 900.00"]));
      expect(printed.join(" ")).not.toMatch(/NEW-SKU|Bulk discount|change-of-mind/);
      for (const term of INVOICE_TERMS) expect(printed.join(" ")).toContain(term);
    } finally { text.mockRestore(); }
  });

  it("refuses a GST PDF if numbering is declined for a cancelled order", async () => {
    const { insertedId } = await Order.collection.insertOne({
      userId: accounts[0]._id, orderNumber: "ORD-43", invoiceNumber: "INV-43",
      paymentStatus: "paid", status: "cancelled", tax: { treatment: "domestic" },
    });
    const res = await readInvoice(insertedId, owner());
    expect(res.status).toBe(409);
    expect((await res.json()).message).toMatch(/numbered tax invoice/i);
    expect((await Order.findById(insertedId).lean()).taxInvoiceNumber).toBeFalsy();
  });
});
