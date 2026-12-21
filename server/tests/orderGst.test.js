// File ->> Server/tests/orderGst.test.js

import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { exportCheckout } from "./fixtures/exportCheckout.js";
import Order from "../models/Order.js";
import Product from "../models/Product.js";
import {
  createOrder,
  quoteOrder,
  markOrderPaid,
  ensureTaxInvoiceNumber,
} from "../services/orderService.js";
import { buildInvoicePdf, amountInWords } from "../services/invoiceService.js";
import { getGstConfig, isLutActive } from "../config/gst.js";

let mem;
beforeAll(async () => {
  mem = await MongoMemoryServer.create();
  await mongoose.connect(mem.getUri("test"));
});
afterAll(async () => {
  await mongoose.disconnect();
  await mem.stop();
});

const ENV_KEYS = [
  "GST_DEFAULT_HSN",
  "GST_DEFAULT_RATE",
  "LUT_EXPORT_ENABLED",
  "LUT_ARN",
  "LUT_VALID_FROM",
  "LUT_VALID_TO",
  "COMPANY_GSTIN",
];
const saved = {};
ENV_KEYS.forEach((k) => (saved[k] = process.env[k]));
const setEnv = (o) => Object.entries(o).forEach(([k, v]) => (process.env[k] = v));
afterEach(() => {
  ENV_KEYS.forEach((k) => {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  });
});

let n = 0;
const makeProduct = (extra = {}) => {
  n += 1;
  return Product.create({
    name: `P${n}`,
    slug: `gst-p${n}`,
    sku: `ZZ-GST${n}`,
    description: "d",
    price: 749,
    image: "x",
    stock: 500,
    ...extra,
  });
};
const addr = (state, country = "India") => ({
  addressLine1: "1 Road",
  city: "City",
  state,
  pincode: "302001",
  country,
});
const user = () => new mongoose.Types.ObjectId();
const buyer = { name: "B", email: "b@x.com" };

describe("order GST (server-side)", () => {
  it("Rajasthan: CGST+SGST saved, total includes GST, uses env defaults", async () => {
    setEnv({ GST_DEFAULT_HSN: "621142", GST_DEFAULT_RATE: "5" });
    const p = await makeProduct();
    const o = await createOrder(user(), buyer, [{ productId: String(p._id), pieces: 10 }], addr("Rajasthan"));
    expect(o.tax.treatment).toBe("domestic");
    expect(o.tax.taxableAmount).toBe(7490);
    expect(o.tax.cgstAmount).toBe(187.25);
    expect(o.tax.sgstAmount).toBe(187.25);
    expect(o.tax.igstAmount).toBe(0);
    expect(o.totalAmount).toBe(7865);
    expect(o.items[0].hsnCode).toBe("621142");
    expect(o.items[0].gstRate).toBe(5);
    expect(o.tax.usedDefaultTaxConfig).toBe(true);
    expect(o.tax.placeOfSupplyCode).toBe("08");
  });

  it("Gujarat: IGST; product-level HSN/rate wins over defaults", async () => {
    setEnv({ GST_DEFAULT_HSN: "621142", GST_DEFAULT_RATE: "5" });
    const p = await makeProduct({ hsnCode: "620463", gstRate: 12 });
    const o = await createOrder(user(), buyer, [{ productId: String(p._id), pieces: 10 }], addr("Gujarat"));
    expect(o.items[0].hsnCode).toBe("620463");
    expect(o.tax.igstAmount).toBe(898.8);
    expect(o.tax.cgstAmount).toBe(0);
    expect(o.tax.usedDefaultTaxConfig).toBe(false);
    expect(o.totalAmount).toBe(8389);
  });

  it("unknown Indian state is rejected", async () => {
    setEnv({ GST_DEFAULT_HSN: "621142", GST_DEFAULT_RATE: "5" });
    const p = await makeProduct();
    await expect(
      createOrder(user(), buyer, [{ productId: String(p._id), pieces: 10 }], addr("Narnia")),
    ).rejects.toThrow("not a recognised Indian state");
  });

  it("product without tax details and no env default cannot be ordered", async () => {
    setEnv({ GST_DEFAULT_HSN: "", GST_DEFAULT_RATE: "" });
    const p = await makeProduct();
    await expect(
      createOrder(user(), buyer, [{ productId: String(p._id), pieces: 10 }], addr("Rajasthan")),
    ).rejects.toThrow("tax details not set");
  });

  it("international order is blocked while LUT export is disabled / unconfirmed", async () => {
    setEnv({ GST_DEFAULT_HSN: "621142", GST_DEFAULT_RATE: "5", LUT_EXPORT_ENABLED: "false" });
    const p = await makeProduct();
    await expect(
      createOrder(user(), buyer, [{ productId: String(p._id), pieces: 10 }], addr("New York", "United States")),
    ).rejects.toThrow("International orders cannot be placed online yet");
    setEnv({ LUT_EXPORT_ENABLED: "true", LUT_ARN: "", LUT_VALID_FROM: "", LUT_VALID_TO: "" });
    expect(isLutActive()).toBe(false);
    setEnv({ LUT_ARN: "ARN1", LUT_VALID_FROM: "2020-04-01", LUT_VALID_TO: "2021-03-31" });
    expect(isLutActive()).toBe(false);
  });

  it("export under an active LUT: zero tax, export details saved", async () => {
    setEnv({
      GST_DEFAULT_HSN: "621142",
      GST_DEFAULT_RATE: "5",
      LUT_EXPORT_ENABLED: "true",
      LUT_ARN: "TEST-ARN-1",
      LUT_VALID_FROM: "2000-01-01",
      LUT_VALID_TO: "2099-12-31",
    });
    const p = await makeProduct();
    const id = user(), items = [{ productId: String(p._id), pieces: 10 }], address = addr("New York", "USA");
    const o = await createOrder(id, buyer, items, address, await exportCheckout(id, items, address));
    expect(o.tax.treatment).toBe("export_lut");
    expect(o.tax.customerCountryCode).toBe("US");
    expect(o.tax.totalTax).toBe(0);
    expect(o.tax.igstAmount).toBe(0);
    expect(o.tax.currency).toBe("INR");
    expect(o.tax.lutArn).toBe("TEST-ARN-1");
    expect(o.tax.lutDeclaration).toBe("SUPPLY MEANT FOR EXPORT UNDER LUT WITHOUT PAYMENT OF IGST");
    expect(o.totalAmount).toBe(7490 + 40);
  });

  it("quote matches the order that is created, and saves nothing", async () => {
    setEnv({ GST_DEFAULT_HSN: "621142", GST_DEFAULT_RATE: "5" });
    const p = await makeProduct();
    const before = await Order.countDocuments();
    const q = await quoteOrder([{ productId: String(p._id), pieces: 10 }], addr("Gujarat"));
    expect(await Order.countDocuments()).toBe(before);
    const o = await createOrder(user(), buyer, [{ productId: String(p._id), pieces: 10 }], addr("Gujarat"));
    expect(q.totalAmount).toBe(o.totalAmount);
    expect(q.igstAmount).toBe(o.tax.igstAmount);
  });

  it("duplicate request is reused; changing state re-computes tax on the same order", async () => {
    setEnv({ GST_DEFAULT_HSN: "621142", GST_DEFAULT_RATE: "5" });
    const p = await makeProduct();
    const u = user();
    const cart = [{ productId: String(p._id), pieces: 10 }];
    const a = await createOrder(u, buyer, cart, addr("Rajasthan"));
    const b = await createOrder(u, buyer, cart, addr("Rajasthan"));
    expect(String(b._id)).toBe(String(a._id));
    expect(b.reused).toBe(true);
    const c = await createOrder(u, buyer, cart, addr("Gujarat"));
    expect(String(c._id)).not.toBe(String(a._id));
    expect(c.tax.igstAmount).toBe(374.5);
  });

  it("product tax change does not modify an existing order", async () => {
    setEnv({ GST_DEFAULT_HSN: "621142", GST_DEFAULT_RATE: "5" });
    const p = await makeProduct();
    const o = await createOrder(user(), buyer, [{ productId: String(p._id), pieces: 10 }], addr("Rajasthan"));
    await Product.updateOne({ _id: p._id }, { $set: { gstRate: 18 } });
    const again = await Order.findById(o._id).lean();
    expect(again.items[0].gstRate).toBe(5);
    expect(again.totalAmount).toBe(7865);
  });
});

describe("sequential tax invoice numbers", () => {
  const makePaidOrders = async (count) => {
    setEnv({ GST_DEFAULT_HSN: "621142", GST_DEFAULT_RATE: "5" });
    const ids = [];
    for (let i = 0; i < count; i += 1) {
      const p = await makeProduct();
      const o = await createOrder(user(), buyer, [{ productId: String(p._id), pieces: 10 }], addr("Rajasthan"));
      ids.push(o._id);
    }
    return ids;
  };

  it("assigned on payment, unique and consecutive under simultaneous payments", async () => {
    const ids = await makePaidOrders(8);
    await Promise.all(ids.map((id) => markOrderPaid(id, { cfPaymentId: `cf-${id}` })));
    const orders = await Order.find({ _id: { $in: ids } }).lean();
    const nums = orders.map((o) => o.taxInvoiceNumber);
    expect(nums.every((x) => /^SW\/\d{2}-\d{2}\/\d{5}$/.test(x))).toBe(true);
    expect(new Set(nums).size).toBe(8);
    const seqs = nums.map((x) => Number(x.split("/")[2])).sort((a, b) => a - b);
    expect(seqs[7] - seqs[0]).toBe(7);
    expect(nums[0].length).toBeLessThanOrEqual(16);
  });

  it("is not assigned to unpaid orders, and never re-assigned", async () => {
    const [id] = await makePaidOrders(1);
    expect(await ensureTaxInvoiceNumber(id)).toBe("");
    await markOrderPaid(id, { cfPaymentId: "x1" });
    const first = (await Order.findById(id).lean()).taxInvoiceNumber;
    await markOrderPaid(id, { cfPaymentId: "x1" });
    expect(await ensureTaxInvoiceNumber(id)).toBe(first);
    expect((await Order.findById(id).lean()).taxInvoiceNumber).toBe(first);
  });

  it("legacy order (no tax snapshot) gets no tax invoice number", async () => {
    const p = await makeProduct();
    const legacy = await Order.create({
      orderNumber: `ORD-LEG${Date.now()}`,
      userId: user(),
      buyerName: "L",
      buyerEmail: "l@x.com",
      shippingAddress: { addressLine1: "a", city: "c", state: "s", pincode: "302001" },
      items: [{ product: p._id, name: "T", pricePerPiece: 100, pieces: 10, sets: 2, remainderPieces: 0, moqMet: true, subtotal: 1000 }],
      totalPieces: 10,
      totalSets: 2,
      totalAmount: 1000,
    });
    const oldNumber = legacy.invoiceNumber;
    await markOrderPaid(legacy._id, { cfPaymentId: "leg" });
    const after = await Order.findById(legacy._id).lean();
    expect(after.taxInvoiceNumber).toBeUndefined();
    expect(after.invoiceNumber).toBe(oldNumber);
  });
});

describe("GST invoice PDF", () => {
  const company = { tradeName: "SANWARIYAS", legalName: "SONALI KANTHER", gstin: "08FQWPK2006R1Z0", addressLines: ["Jaipur"], phones: ["1"], email: "a@b.c" };
  const pages = (buf) => (buf.toString("latin1").match(/\/Type \/Page\b(?!s)/g) || []).length;

  it("amount in words", () => {
    expect(amountInWords(7865)).toBe("Rupees Seven Thousand Eight Hundred Sixty Five Only");
    expect(amountInWords(125000.5)).toBe("Rupees One Lakh Twenty Five Thousand and Fifty Paise Only");
    expect(amountInWords(0)).toBe("Rupees Zero Only");
  });

  const paidOrder = async (state, country, many = 1) => {
    setEnv({ GST_DEFAULT_HSN: "621142", GST_DEFAULT_RATE: "5" });
    const cart = [];
    for (let i = 0; i < many; i += 1) {
      const p = await makeProduct({ name: `Long product name number ${i} `.repeat(3) });
      cart.push({ productId: String(p._id), pieces: 10 });
    }
    const id = user(), address = addr(state, country);
    const o = await createOrder(id, buyer, cart, address,
      country === "USA" ? await exportCheckout(id, cart, address) : {});
    await markOrderPaid(o._id, { cfPaymentId: "pdf" });
    return Order.findById(o._id).lean();
  };

  it("domestic, intra-state and inter-state invoices render", async () => {
    const a = await buildInvoicePdf(await paidOrder("Rajasthan"), company);
    const b = await buildInvoicePdf(await paidOrder("Gujarat"), company);
    expect(a.subarray(0, 4).toString()).toBe("%PDF");
    expect(b.subarray(0, 4).toString()).toBe("%PDF");
    expect(pages(a)).toBe(1);
  });

  it("many products spill over to multiple pages", async () => {
    const pdf = await buildInvoicePdf(await paidOrder("Rajasthan", "India", 14), company);
    expect(pages(pdf)).toBeGreaterThan(1);
  });

  it("export invoice renders", async () => {
    setEnv({ LUT_EXPORT_ENABLED: "true", LUT_ARN: "TEST-ARN-1", LUT_VALID_FROM: "2000-01-01", LUT_VALID_TO: "2099-12-31" });
    const snapshot = await paidOrder("New York", "USA");
    const { default: PDFDocument } = await import("pdfkit");
    const original = PDFDocument.prototype.text, printed = [];
    let pdf;
    try {
      PDFDocument.prototype.text = function (s, ...args) {
        printed.push(String(s));
        return original.call(this, s, ...args);
      };
      process.env.LUT_ARN = "DIFFERENT";
      pdf = await buildInvoicePdf(snapshot, { ...company, gstin: "CHANGED" });
    } finally { PDFDocument.prototype.text = original; }
    expect(printed.join(" ")).toContain("TEST-ARN-1");
    expect(printed.join(" ")).toContain(snapshot.tax.lutDeclaration);
    expect(printed.join(" ")).not.toMatch(/DIFFERENT|CHANGED/);
    process.env.LUT_VALID_TO = "2099-02-31";
    expect(isLutActive()).toBe(false);
    expect(pdf.subarray(0, 4).toString()).toBe("%PDF");
  });

  it("legacy order still renders with the original layout", async () => {
    const pdf = await buildInvoicePdf(
      { invoiceNumber: "INV-OLD", orderNumber: "ORD-1", createdAt: new Date(), status: "pending", paymentStatus: "pending", buyerName: "x", buyerEmail: "x@x.com", shippingAddress: addr("Rajasthan"), items: [{ name: "T", pricePerPiece: 100, pieces: 10, sets: 2, remainderPieces: 0, subtotal: 1000 }], totalPieces: 10, totalAmount: 1000 },
      company,
    );
    expect(pdf.subarray(0, 4).toString()).toBe("%PDF");
  });
});

describe("gst config", () => {
  it("reads defaults and rejects an invalid default rate", () => {
    setEnv({ GST_DEFAULT_RATE: "7" });
    expect(getGstConfig().defaultRate).toBe(null);
    setEnv({ GST_DEFAULT_RATE: "5" });
    expect(getGstConfig().defaultRate).toBe(5);
    expect(getGstConfig().invoicePrefix.length).toBeGreaterThan(0);
  });
});

describe("bulk import fields reach the product safely", () => {
  it("import fields set HSN/rate on create; blank columns leave an existing product untouched", async () => {
    const { validateRow } = await import("../utils/bulkImportRules.js");
    const base = { sku: "BI-1", name: "Bulk", description: "D", price: "100", category: "c", image: "a.jpg" };
    const withTax = validateRow({ ...base, hsnCode: "621142", gstRate: "12" });
    const created = await Product.create({ ...withTax.data, slug: "bulk-bi-1", image: "x" });
    expect(created.hsnCode).toBe("621142");
    expect(created.gstRate).toBe(12);
    const blank = validateRow({ ...base, price: "120" });
    const existing = await Product.findById(created._id);
    const fields = { ...blank.data };
    delete fields.imageNames;
    Object.assign(existing, fields);
    await existing.save();
    const after = await Product.findById(created._id).lean();
    expect(after.price).toBe(120);
    expect(after.hsnCode).toBe("621142");
    expect(after.gstRate).toBe(12);
  });
});