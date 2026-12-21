// File ->> Server/tests/inventoryConsistency.test.js

import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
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
  releaseExpiredReservations,
  expireStaleUnpaidOrders,
} from "../services/orderService.js";
import {
  previewImport,
  commitImport,
  rollbackImport,
  changeColourStock,
  listColourInventory,
} from "../services/setInventoryService.js";
import { buildInventoryWorkbook } from "../services/inventoryExportService.js";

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
  delete process.env.LOW_STOCK_ALERT_COOLDOWN_HOURS;
  await Promise.all([
    Product.deleteMany({}),
    Order.deleteMany({}),
    Notification.deleteMany({}),
    StockMovement.deleteMany({}),
  ]);
});

let n = 0;
const mkProduct = (
  colours = [
    ["Pink", 10],
    ["Red", 4],
  ],
  extra = {},
) => {
  n += 1;
  return Product.create({
    name: `Inv ${n}`,
    slug: `inv-${n}`,
    sku: `IV-${n}`,
    description: "d",
    price: 500,
    image: "x",
    gstRate: 5,
    hsnCode: "6211",
    setConfigs: [
      {
        setId: "A",
        piecesPerSet: 5,
        sizes: [
          { size: "M", qty: 1 },
          { size: "L", qty: 1 },
          { size: "XL", qty: 2 },
          { size: "XXL", qty: 1 },
        ],
        colours: colours.map(([colour, availableSets]) => ({
          colour,
          availableSets,
        })),
      },
    ],
    ...extra,
  });
};
const addr = {
  addressLine1: "1 Rd",
  city: "Jaipur",
  state: "Rajasthan",
  pincode: "302001",
  country: "India",
};
const buyer = { name: "B", email: "b@x.com", phone: "", company: "" };
const mkOrder = (p, sets, colour = "Pink") =>
  createOrder(
    new mongoose.Types.ObjectId(),
    buyer,
    [{ productId: String(p._id), setId: "A", colour, sets }],
    addr,
  );
const sets = async (p, colour = "Pink") =>
  (await Product.findById(p._id)).setConfigs[0].colours.find(
    (c) => c.colour === colour,
  ).availableSets;

// The agreed model: one common composition per set, colour-wise available sets, everything else derived.
const assertConsistent = async (p) => {
  const fresh = await Product.findById(p._id).lean();
  let pieces = 0;
  for (const set of fresh.setConfigs) {
    expect(set.sizes.reduce((s, z) => s + z.qty, 0)).toBe(set.piecesPerSet);
    for (const c of set.colours) {
      expect(Number.isInteger(c.availableSets)).toBe(true);
      expect(c.availableSets).toBeGreaterThanOrEqual(0);
      pieces += c.availableSets * set.piecesPerSet;
    }
  }
  expect(fresh.stock).toBe(pieces);
  const wb = await buildInventoryWorkbook();
  const rows = (name) =>
    wb
      .getWorksheet(name)
      .getSheetValues()
      .slice(2)
      .map((r) => r.slice(1))
      .filter((r) => r[0] === fresh.sku || r[1] === fresh.name);
  const sizeRows = wb
    .getWorksheet("Size-wise Stock (derived)")
    .getSheetValues()
    .slice(2)
    .map((r) => r.slice(1))
    .filter((r) => r[0] === fresh.sku);
  const sizePieces = sizeRows.reduce((s, r) => s + r[7], 0);
  expect(sizePieces).toBe(pieces);
  for (const set of fresh.setConfigs) {
    for (const c of set.colours) {
      for (const z of set.sizes) {
        const row = sizeRows.find((r) => r[3] === c.colour && r[4] === z.size);
        expect(row[7]).toBe(z.qty * c.availableSets);
      }
    }
  }
  const totalRow = wb
    .getWorksheet("Product Totals")
    .getSheetValues()
    .slice(2)
    .map((r) => r.slice(1))
    .find((r) => r[0] === fresh.sku);
  expect(totalRow[5]).toBe(pieces);
  expect(rows("Colour Stock").length).toBe(
    fresh.setConfigs.flatMap((s) => s.colours).length,
  );
};

const workbook = async (sku, colours) => {
  const wb = new ExcelJS.Workbook();
  const c = wb.addWorksheet("Set Composition");
  c.addRow(["SKU", "Set ID", "Size", "Pieces per Set"]);
  [
    ["M", 1],
    ["L", 1],
    ["XL", 2],
    ["XXL", 1],
  ].forEach(([s, q]) => c.addRow([sku, "A", s, q]));
  const s = wb.addWorksheet("Colour Stock");
  s.addRow([
    "SKU",
    "Set ID",
    "Colour",
    "Available Sets",
    "Colour Image References",
  ]);
  colours.forEach(([colour, qty]) => s.addRow([sku, "A", colour, qty, ""]));
  return Buffer.from(await wb.xlsx.writeBuffer());
};

describe("size-wise inventory stays consistent through the whole lifecycle", () => {
  it("import, order, payment, cancel, expiry, admin edit, overwrite and rollback", async () => {
    const base = await Product.create({
      name: "Lifecycle",
      slug: "lifecycle",
      sku: "LC-1",
      description: "d",
      price: 500,
      image: "x",
      gstRate: 5,
      hsnCode: "6211",
      stock: 9,
    });
    const imp = await previewImport({
      buffer: await workbook("LC-1", [
        ["Pink", 20],
        ["Red", 12],
        ["Black", 8],
      ]),
      actor: "a",
    });
    const done = await commitImport({ previewId: imp.previewId, actor: "a" });
    await assertConsistent(base);
    expect((await Product.findById(base._id)).stock).toBe(200);

    const o1 = await mkOrder(base, 3, "Pink");
    await assertConsistent(base); // held
    await markOrderPaid(o1._id, { cfPaymentId: "1" });
    await assertConsistent(base);
    const o2 = await mkOrder(base, 2, "Red");
    await assertConsistent(base);
    await updateOrderStatus(o2._id, { status: "cancelled" });
    await assertConsistent(base); // hold released
    await updateOrderStatus(o1._id, { status: "cancelled" });
    await assertConsistent(base); // paid -> restored
    expect(await sets(base, "Pink")).toBe(20);
    expect(await sets(base, "Red")).toBe(12);

    const o3 = await mkOrder(base, 4, "Black");
    await Order.updateOne(
      { _id: o3._id },
      { $set: { setReservedUntil: new Date(Date.now() - 1000) } },
    );
    await releaseExpiredReservations();
    await assertConsistent(base);
    expect(await sets(base, "Black")).toBe(8);

    await changeColourStock({
      productId: base._id,
      setId: "A",
      colour: "Red",
      mode: "adjust",
      value: "-5",
      actor: "a",
    });
    await assertConsistent(base);
    const over = await previewImport({
      buffer: await workbook("LC-1", [["Pink", 50]]),
      actor: "a",
    });
    const overDone = await commitImport({
      previewId: over.previewId,
      actor: "a",
      overwriteExisting: true,
    });
    await assertConsistent(base);
    expect(await sets(base, "Pink")).toBe(50);
    await rollbackImport({ batchId: overDone.batchId, actor: "a" });
    await assertConsistent(base);
    expect(await sets(base, "Pink")).toBe(20);
    await rollbackImport({ batchId: done.batchId, actor: "a" });
    const after = await Product.findById(base._id);
    expect(after.setConfigs).toHaveLength(0);
    expect(after.stock).toBe(9);
  });
});

describe("overselling and duplicate deductions", () => {
  it("12 simultaneous 2-set orders for 7 sets: exactly 3 succeed and stock never goes negative", async () => {
    const p = await mkProduct([
      ["Pink", 7],
      ["Red", 4],
    ]);
    const results = await Promise.allSettled(
      Array.from({ length: 12 }, () => mkOrder(p, 2, "Pink")),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(3);
    expect(
      results
        .filter((r) => r.status === "rejected")
        .every(
          (r) => r.reason.statusCode === 400 || r.reason.statusCode === 409,
        ),
    ).toBe(true);
    expect(await sets(p)).toBe(1);
    expect(await Order.countDocuments()).toBe(3);
    await assertConsistent(p);
  });

  it("repeated and concurrent payment confirmations deduct exactly once", async () => {
    const p = await mkProduct();
    const o = await mkOrder(p, 3);
    await Promise.all(
      Array.from({ length: 6 }, () =>
        markOrderPaid(o._id, { cfPaymentId: "dup" }),
      ),
    );
    await markOrderPaid(o._id, { cfPaymentId: "dup" });
    expect(await sets(p)).toBe(7);
    expect(
      await StockMovement.countDocuments({
        type: { $in: ["order_reserve", "order_sale"] },
        colour: "Pink",
      }),
    ).toBe(1);
    await assertConsistent(p);
  });

  it("a payment that arrives for an order cancelled meanwhile never deducts stock again", async () => {
    const p = await mkProduct();
    const o = await mkOrder(p, 3);
    await updateOrderStatus(o._id, { status: "cancelled" });
    expect(await sets(p)).toBe(10);
    await markOrderPaid(o._id, { cfPaymentId: "late" }).catch(() => {});
    expect(await sets(p)).toBe(10);
    await assertConsistent(p);
  });

  it("auto-cancelling stale unpaid orders returns their held sets even if the sweeper never ran", async () => {
    const p = await mkProduct();
    const o = await mkOrder(p, 3);
    await Order.collection.updateOne(
      { _id: o._id },
      {
        $set: {
          createdAt: new Date(Date.now() - 49 * 3600 * 1000),
          setReservedUntil: new Date(Date.now() + 3600 * 1000),
        },
      },
    );
    expect(await sets(p)).toBe(7);
    // Exercise the legacy hold under the same isolated gate as the recovery suite.
    expect(process.env.NODE_ENV).toBe("test");
    expect(mongoose.connection.host).toBe("127.0.0.1");
    expect(mongoose.connection.name).toBe("test");
    const previous = process.env.STOCK_RECOVERY_TEST_ENABLED;
    try {
      process.env.STOCK_RECOVERY_TEST_ENABLED = "0";
      expect(await expireStaleUnpaidOrders(48)).toBe(0);
      expect(await sets(p)).toBe(7);
      process.env.STOCK_RECOVERY_TEST_ENABLED = "1";
      expect(await expireStaleUnpaidOrders(48)).toBe(1);
      expect(await expireStaleUnpaidOrders(48)).toBe(0);
    } finally {
      if (previous === undefined) delete process.env.STOCK_RECOVERY_TEST_ENABLED;
      else process.env.STOCK_RECOVERY_TEST_ENABLED = previous;
    }
    expect(await sets(p)).toBe(10);
    expect((await Order.findById(o._id)).status).toBe("cancelled");
    await assertConsistent(p);
  });
});

describe("low-stock admin alerts", () => {
  const lowAlerts = () =>
    Notification.find({ title: "Colour low in stock" }).lean();
  const outAlerts = () =>
    Notification.find({ title: "Colour out of stock" }).lean();

  it("alerts the admin once, naming the product, colour and set, and links to inventory", async () => {
    const p = await mkProduct([
      ["Pink", 12],
      ["Red", 30],
    ]);
    await mkOrder(p, 3, "Pink"); // 12 -> 9, at/below 10
    const alerts = await lowAlerts();
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({
      isGlobalAdmin: true,
      link: "/operations-center/products",
    });
    expect(alerts[0].message).toContain(
      `${p.name} (${p.sku}) — Pink, set A: 9 sets left`,
    );
    const view = await listColourInventory({ status: "low" });
    expect(view.summary.lowColours).toBe(1);
    expect(
      view.products[0].sets[0].colours
        .filter((c) => c.matches)
        .map((c) => c.colour),
    ).toEqual(["Pink"]);
  });

  it("does not repeat while the colour stays low, even when holds are released and retaken", async () => {
    const p = await mkProduct([
      ["Pink", 12],
      ["Red", 30],
    ]);
    const a = await mkOrder(p, 3, "Pink");
    await updateOrderStatus(a._id, { status: "cancelled" }); // back to 12
    await mkOrder(p, 3, "Pink"); // crosses again
    await mkOrder(p, 2, "Pink"); // already low
    expect(await lowAlerts()).toHaveLength(1);
  });

  it("alerts again after the cooldown, or every time when the cooldown is 0", async () => {
    const p = await mkProduct([
      ["Pink", 12],
      ["Red", 30],
    ]);
    const a = await mkOrder(p, 3, "Pink");
    await Notification.collection.updateMany(
      {},
      { $set: { createdAt: new Date(Date.now() - 25 * 3600 * 1000) } },
    );
    await updateOrderStatus(a._id, { status: "cancelled" });
    const b = await mkOrder(p, 3, "Pink");
    expect(await lowAlerts()).toHaveLength(2);
    process.env.LOW_STOCK_ALERT_COOLDOWN_HOURS = "0";
    await updateOrderStatus(b._id, { status: "cancelled" });
    await mkOrder(p, 3, "Pink");
    expect(await lowAlerts()).toHaveLength(3);
  });

  it("sends a separate out-of-stock alert when a colour reaches zero", async () => {
    const p = await mkProduct([
      ["Pink", 12],
      ["Red", 30],
    ]);
    await mkOrder(p, 3, "Pink");
    await mkOrder(p, 9, "Pink");
    expect(await sets(p)).toBe(0);
    expect(await lowAlerts()).toHaveLength(1);
    const out = await outAlerts();
    expect(out).toHaveLength(1);
    expect(out[0].message).toContain("Pink, set A: 0 sets left");
  });

  it("respects each product's own threshold and tracks colours independently", async () => {
    const strict = await mkProduct(
      [
        ["Pink", 9],
        ["Red", 9],
      ],
      { lowStockSets: 3 },
    );
    await mkOrder(strict, 3, "Pink"); // 9 -> 6, threshold 3: no alert
    expect(await lowAlerts()).toHaveLength(0);
    await mkOrder(strict, 4, "Pink"); // 6 -> 2: alert
    expect(await lowAlerts()).toHaveLength(1);
    await mkOrder(strict, 7, "Red"); // 9 -> 2: Red is a separate colour, so it alerts too
    const messages = (await lowAlerts()).map((a) => a.message);
    expect(messages.some((m) => m.includes("— Pink,"))).toBe(true);
    expect(messages.some((m) => m.includes("— Red,"))).toBe(true);
  });

  it("an admin stock change that crosses the threshold also alerts", async () => {
    const p = await mkProduct([
      ["Pink", 30],
      ["Red", 30],
    ]);
    await changeColourStock({
      productId: p._id,
      setId: "A",
      colour: "Pink",
      mode: "set",
      value: 4,
      actor: "a",
    });
    expect(await lowAlerts()).toHaveLength(1);
  });
});
