import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  it,
  vi,
} from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ExcelJS from "exceljs";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import Product from "../models/Product.js";
import { combinedImportService } from "../services/combinedImportService.js";
import { catalogue, collections } from "../services/combinedImportStore.js";
import { hasHold } from "../services/combinedImportProducts.js";
import {
  createOrder,
  markOrderPaid,
  markOrderFailed,
  reserveForOrder,
  releaseExpiredReservations,
  updateOrderStatus,
} from "../services/orderService.js";

vi.mock("../services/orderEmailService.js", () => ({
  sendOrderConfirmationEmail: async () => {},
}));
vi.mock("../services/zohoSyncService.js", () => ({
  pushOrderToZoho: async () => {},
}));

const flags = { mode: "update", overwriteStock: true };
const actor = "test-admin";
const prefix = "https://images.example.test/";
const r2 = {
  isR2Configured: () => true,
  getMissingR2Env: () => [],
  publicUrlForKey: (key) => prefix + key,
  keyFromPublicUrl: (url) => url.slice(prefix.length),
  r2ObjectExists: async () => false,
};
let mongo, dir, store, service, product;

beforeAll(async () => {
  vi.stubEnv("GST_DEFAULT_RATE", "5");
  vi.stubEnv("GST_DEFAULT_HSN", "6211");
  vi.stubEnv("RESEND_API_KEY", "");
  mongo = await MongoMemoryServer.create({ instance: { ip: "127.0.0.1" } });
  await mongoose.connect(mongo.getUri("reservations_test"));
  store = collections(mongoose.connection.db);
  await Product.init();
  dir = await mkdtemp(join(tmpdir(), "reservations-"));
  service = combinedImportService({ root: join(dir, "private"), env: {}, r2 });
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongo?.stop();
  if (dir) await rm(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

async function seed(sku) {
  return Product.create({
    sku,
    slug: sku.toLowerCase(),
    name: "Suit",
    description: "Cotton suit",
    price: 749,
    gstRate: 5,
    hsnCode: "6211",
    image: prefix + "red.webp",
    stock: 80,
    setConfigs: [
      {
        setId: "A",
        piecesPerSet: 4,
        sizes: ["M", "L", "XL", "XXL"].map((size) => ({ size, qty: 1 })),
        colours: [{ colour: "Red", availableSets: 20 }],
      },
    ],
  });
}

beforeEach(async () => {
  product = await seed("SUIT");
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const c of await store.db.collections()) await c.deleteMany({});
});

const line = (p = product, colour = "Red", sets = 2) => ({
  productId: String(p._id),
  setId: "A",
  colour,
  sets,
});
const buy = (...items) =>
  createOrder(
    new mongoose.Types.ObjectId(),
    { name: "Test", email: "test@example.invalid" },
    items.length ? items : [line()],
    {
      addressLine1: "Test Road",
      city: "Jaipur",
      state: "Rajasthan",
      country: "India",
      pincode: "302001",
    },
  );
const pay = (o) => markOrderPaid(o._id, { cfPaymentId: "test-only" });
// Payment settles stock. Only an administrator can confirm fulfilment.
const admin = { role: "admin", id: String(new mongoose.Types.ObjectId()) };
const confirm = (o) => updateOrderStatus(o._id, { status: "confirmed" }, admin);
async function settle(o) {
  await pay(o);
  await confirm(o);
}
const cancel = (o) => updateOrderStatus(o._id, { status: "cancelled" }, admin);
const saved = () => store.products.findOne({ _id: product._id });
const order = (o) => store.orders.findOne({ _id: o._id });

async function stock(sets) {
  const p = await saved();
  expect(p.setConfigs[0].colours[0].availableSets).toBe(sets);
  expect(p.stock).toBe(sets * 4);
}

async function check(blocked) {
  const result = await catalogue(store, new Set(["SUIT"]));
  expect(result.activeReservations.has("SUIT")).toBe(blocked);
  expect(await hasHold(store, product._id)).toBe(blocked);
}

async function preview(...skus) {
  const book = new ExcelJS.Workbook();
  book
    .addWorksheet("Import")
    .addRows([
      [
        "SKU",
        "Product Name",
        "Description",
        "Price",
        "Category",
        "Colour",
        "Set Pattern",
        "Sets",
        "Image File",
      ],
      ...(skus.length ? skus : ["SUIT"]).map((s) => [
        s,
        "",
        "",
        "",
        "",
        "Red",
        "M1-L1-XL1-XXL1",
        17,
        "",
      ]),
    ]);
  const xlsx = join(dir, "update.xlsx");
  await book.xlsx.writeFile(xlsx);
  return service.preview(actor, { xlsx }, flags);
}

async function finish(request, status = "completed") {
  const { jobId } = await request;
  let job;
  await vi.waitFor(
    async () => {
      job = await service.status(actor, jobId, true);
      expect(job.status).not.toBe("running");
    },
    { timeout: 20000 },
  );
  expect(job.status, JSON.stringify(job)).toBe(status);
  return job;
}

const commit = (p, status) =>
  finish(service.commit(actor, p.previewToken, flags), status);

it("blocks a paid pending sale until an administrator confirms it", async () => {
  const o = await buy();
  await pay(o);
  expect(await order(o)).toMatchObject({
    paymentStatus: "paid", status: "pending", stockDeducted: true,
  });
  await check(true);
  expect((await preview()).plan.groups[0].status).toBe("skipped-conflict");
  await stock(18);
  await confirm(o);
  expect(await order(o)).toMatchObject({
    status: "confirmed", confirmedBy: admin.id, confirmedAt: expect.any(Date),
  });
  await check(false);
  await stock(18);
});

it.each([false, true])(
  "allows a verified paid sale, cancelled = %s",
  async (cancelled) => {
    const o = await buy();
    await pay(o);
    await pay(o);
    if (cancelled) await cancel(o);
    else await confirm(o);
    const initial = cancelled ? 20 : 18;
    await stock(initial);
    const history = await order(o);
    expect(history.setStockReserved).toBe(true);
    const moves = await store.moves.find({}).toArray();
    expect(moves.map((m) => m.change)).toEqual(cancelled ? [-2, 2] : [-2]);
    await check(false);
    const p = await preview();
    expect(p.plan.groups[0].status).toBe("will-update");
    const job = await commit(p);
    await stock(17);
    expect(await order(o)).toEqual(history);
    expect(await store.moves.find({ type: /^order_/ }).toArray()).toEqual(
      moves,
    );
    await finish(service.rollback(actor, job.jobId), "rolled-back");
    await finish(service.rollback(actor, job.jobId), "rolled-back");
    await stock(initial);
    expect(
      await store.moves.countDocuments({ type: "set_import_rollback" }),
    ).toBe(1);
    expect(await store.ids.findOne({ sku: "SUIT", setId: "A" })).toBeTruthy();
  },
);

it("keeps the unpaid SKU intact while committing its neighbour", async () => {
  await seed("OTHER");
  await buy();
  await check(true);
  const p = await preview("SUIT", "OTHER");
  expect(p.plan.groups[0].status).toBe("skipped-conflict");
  const job = await commit(p, "completed-with-failures");
  expect(job.counts).toMatchObject({ completed: 1, skipped: 1 });
  await stock(18);
  expect((await store.products.findOne({ sku: "OTHER" })).stock).toBe(68);
});

it("keeps an older unpaid hold when a newer order settles", async () => {
  const first = await buy();
  await settle(await buy());
  await check(true);
  await stock(16);
  await cancel(first);
  await check(false);
  await stock(18);
});

it("requires release evidence after expiry and accepts a proven late deduction", async () => {
  const o = await buy();
  await store.orders.updateOne(
    { _id: o._id },
    { $set: { setReservedUntil: new Date(0) } },
  );
  await check(true);
  expect(await releaseExpiredReservations()).toBe(1);
  await check(false);
  await settle(o);
  await check(false);
  await stock(18);
  await cancel(o);
  await check(false);
  await stock(20);
});

it("distinguishes a failed payment from a finished release and a new hold", async () => {
  const o = await buy();
  await store.orders.updateOne(
    { _id: o._id },
    { $set: { paymentStatus: "failed" } },
  );
  await check(true);
  await markOrderFailed(o._id);
  await check(false);
  await reserveForOrder(await order(o));
  await check(true);
  await settle(o);
  await check(false);
  await stock(18);
});

it.each([
  ["deduction not claimed", { stockDeducted: false }],
  ["paid but pending", { status: "pending" }],
  ["no payment time", { paidAt: null }],
  ["unexplained return", { stockRestored: true }],
  ["short stock", { stockShortLines: ["unresolved"] }],
  ["return only claimed", { status: "cancelled", stockRestored: true }],
  ["cancelled without return", { status: "cancelled" }],
])("blocks contradictory history (%s)", async (_, patch) => {
  const o = await buy();
  await settle(o);
  await store.orders.updateOne({ _id: o._id }, { $set: patch });
  await check(true);
  await stock(18);
});

it.each([
  "missing",
  "wrong order",
  "wrong quantity",
  "wrong colour",
  "duplicate",
])("rejects %s evidence of a paid cancellation", async (fault) => {
  const o = await buy();
  await pay(o);
  await cancel(o);
  const { _id, ...receipt } = await store.moves.findOne({
    type: "order_cancel",
  });
  if (fault === "missing") await store.moves.deleteOne({ _id });
  if (fault === "duplicate") await store.moves.insertOne(receipt);
  if (fault === "wrong order")
    await store.moves.updateOne(
      { _id },
      { $set: { note: "Order " + o.orderNumber + "0 cancelled" } },
    );
  if (fault === "wrong quantity")
    await store.moves.updateOne({ _id }, { $set: { change: 1, after: 19 } });
  if (fault === "wrong colour")
    await store.moves.updateOne({ _id }, { $set: { colour: "Blue" } });
  await check(true);
  await stock(20);
});

it.each(["paid return", "unpaid release"])(
  "blocks a real interruption on the second colour during %s",
  async (kind) => {
    await store.products.updateOne(
      { _id: product._id },
      {
        $push: {
          "setConfigs.0.colours": { colour: "Blue", availableSets: 10 },
        },
        $set: { stock: 120 },
      },
    );
    const o = await buy(line(), line(product, "Blue"));
    if (kind === "paid return") await pay(o);
    const original = Product.findOneAndUpdate;
    let calls = 0;
    const guard = vi
      .spyOn(Product, "findOneAndUpdate")
      .mockImplementation(function (...args) {
        if (++calls === 2) throw new Error("Stopped during return");
        return original.apply(this, args);
      });
    try {
      await expect(cancel(o)).rejects.toThrow("Stopped during return");
      const interrupted = await order(o);
      expect(interrupted.stockRestored).toBe(false);
      expect(interrupted.setStockReserved).toBe(true);
      expect(interrupted.restoreJob.cursor).toBe(1);
    } finally {
      guard.mockRestore();
    }
    expect(calls).toBe(2);
    const before = await saved();
    expect(before.setConfigs[0].colours.map((c) => c.availableSets)).toEqual([
      20, 8,
    ]);
    expect(before.stock).toBe(112);
    await check(true);
    const p = await preview();
    expect(p.plan.groups[0].status).toBe("skipped-conflict");
    await expect(service.commit(actor, p.previewToken, flags)).rejects.toThrow(
      /No eligible/,
    );
    expect(await saved()).toEqual(before);
    // The unfinished line must be recoverable without crediting the first line twice.
    await cancel(o);
    await cancel(o);
    const recovered = await order(o);
    expect(recovered.restoreJob).toBeUndefined();
    expect(recovered.stockRestored).toBe(kind === "paid return");
    expect((await saved()).setConfigs[0].colours.map(c=>c.availableSets)).toEqual([20,10]);
    await check(false);
  },
);

it("requires evidence for the other SKU of a cancelled order", async () => {
  const other = await seed("OTHER");
  const o = await buy(line(), line(other));
  await pay(o);
  await cancel(o);
  await check(false);
  await store.moves.deleteOne({ type: "order_cancel", product: other._id });
  await check(true);
});

it("blocks a reservation logged before its order is saved", async () => {
  await store.moves.insertOne({
    product: product._id,
    setId: "A",
    colour: "Red",
    unit: "sets",
    type: "order_reserve",
    before: 20,
    after: 18,
    change: -2,
    note: "Held for ORD-99",
    createdAt: new Date(),
  });
  await check(true);
  await store.moves.insertOne({
    product: product._id,
    setId: "A",
    colour: "Red",
    unit: "sets",
    type: "order_release",
    before: 18,
    after: 20,
    change: 2,
    note: "Hold rolled back (ORD-99)",
    createdAt: new Date(),
  });
  await check(false);
});

it("rejects a stale preview even when a new sale has already settled", async () => {
  const p = await preview();
  await settle(await buy());
  await check(false);
  const job = await commit(p, "completed-with-failures");
  expect(job.counts.skipped).toBe(1);
  await stock(18);
});

it("rechecks the hold after preparing an otherwise unchanged product", async () => {
  const p = await preview();
  const proto = Object.getPrototypeOf(store.entries);
  const original = proto.updateOne;
  const hook = vi.spyOn(proto, "updateOne").mockImplementation(async function (
    ...args
  ) {
    const result = await original.apply(this, args);
    if (
      this.collectionName === "combinedImportEntries" &&
      args[1].$set?.state === "prepared"
    ) {
      await store.orders.insertOne({
        setStockReserved: true,
        items: [{ product: product._id }],
      });
    }
    return result;
  });
  const job = await commit(p, "completed-with-failures");
  hook.mockRestore();
  expect(job.results[0].issues.join(" ")).toMatch(/reservation/i);
  await stock(20);
});

it.each([false, true])(
  "resumes after an uncertain write, applied = %s",
  async (applied) => {
    await settle(await buy());
    const p = await preview();
    const proto = Object.getPrototypeOf(store.products);
    const original = proto.replaceOne;
    const hook = vi
      .spyOn(proto, "replaceOne")
      .mockImplementation(async function (...args) {
        if (this.collectionName !== "products")
          return original.apply(this, args);
        if (applied) await original.apply(this, args);
        throw new Error("Interrupted write");
      });
    const job = await commit(p, "interrupted");
    hook.mockRestore();
    if (!applied)
      await store.orders.insertOne({
        setStockReserved: true,
        items: [{ product: product._id }],
      });
    const status = applied ? "completed" : "completed-with-failures";
    const result = await finish(service.resume(actor, job.jobId), status);
    expect(result.counts.skipped).toBe(applied ? 0 : 1);
    await stock(applied ? 17 : 18);
    expect(await store.moves.countDocuments({ type: "set_import" })).toBe(
      applied ? 1 : 0,
    );
  },
);

it("preserves a later paid sale and gallery when rollback is repeated", async () => {
  await settle(await buy());
  const job = await commit(await preview());
  await settle(await buy());
  await store.products.updateOne(
    { _id: product._id },
    {
      $set: {
        colourImages: [{ colour: "Red", images: [prefix + "later.webp"] }],
      },
    },
  );
  const latest = await saved();
  for (let i = 0; i < 2; i++)
    await finish(service.rollback(actor, job.jobId), "partially-rolled-back");
  expect(await saved()).toEqual(latest);
  await stock(15);
});

it.each(["order", "movement", "quote"])(
  "retains later %s activity even if the quantity looks unchanged",
  async (kind) => {
    await settle(await buy());
    const job = await commit(await preview());
    const refs = { product: product._id, colour: "Red", setId: "A" };
    const createdAt = new Date();
    if (kind === "order")
      await store.orders.insertOne({ items: [refs], createdAt });
    if (kind === "movement")
      await store.moves.insertOne({ ...refs, type: "colour_set", createdAt });
    if (kind === "quote")
      await store.quotes.insertOne({
        checkoutItems: [{ ...refs, productId: String(product._id) }],
        createdAt,
      });
    await finish(service.rollback(actor, job.jobId), "partially-rolled-back");
    await stock(17);
  },
);

it("keeps a simultaneous hold until both checkouts have settled", async () => {
  const [a, b] = await Promise.all([buy(), buy()]);
  await stock(16);
  await settle(a);
  await check(true);
  await settle(b);
  await check(false);
  await stock(16);
});

it("rejects an actual sale racing the final product comparison", async () => {
  const p = await preview();
  const proto = Object.getPrototypeOf(store.products);
  const original = proto.replaceOne;
  let sale;
  const hook = vi.spyOn(proto, "replaceOne").mockImplementation(async function (
    ...args
  ) {
    if (this.collectionName === "products" && !sale) {
      sale = await buy();
      await pay(sale);
    }
    return original.apply(this, args);
  });
  const job = await commit(p, "completed-with-failures");
  hook.mockRestore();
  expect((await order(sale)).paymentStatus).toBe("paid");
  expect(job.counts.skipped).toBe(1);
  expect(await store.moves.countDocuments({ type: "set_import" })).toBe(0);
  await stock(18);
});

it("preserves another five-piece set and its permanent ID", async () => {
  const sizes = ["M", "L", "XL", "XXL", "XXXL"].map((size) => ({
    size,
    qty: 1,
  }));
  await store.products.updateOne(
    { _id: product._id },
    {
      $push: {
        setConfigs: {
          setId: "B",
          sizes,
          piecesPerSet: 5,
          colours: [{ colour: "Red", availableSets: 6 }],
        },
      },
      $set: { stock: 110 },
    },
  );
  const o = await buy({ ...line(), setId: "B" });
  await check(true);
  await settle(o);
  await commit(await preview());
  const p = await saved();
  expect(p.stock).toBe(17 * 4 + 4 * 5);
  expect(p.setConfigs[1].colours[0].availableSets).toBe(4);
  expect(await store.ids.findOne({ sku: "SUIT", setId: "B" })).toBeTruthy();
});

it("does not clear a paid marker when its reserve evidence is missing", async () => {
  const o = await buy();
  await settle(o);
  await store.moves.deleteOne({ type: "order_reserve" });
  await check(true);
  await stock(18);
  expect((await order(o)).setStockReserved).toBe(true);
});

it("keeps an order with missing flags blocked when a set quantity is present", async () => {
  await store.orders.insertOne({
    items: [{ product: product._id, setId: "A", colour: "Red", sets: 2 }],
  });
  await check(true);
});

it("retains historical set IDs from a fully released checkout", async () => {
  const o = await buy();
  await cancel(o);
  const result = await catalogue(store, new Set(["SUIT"]));
  expect(result.activeReservations.size).toBe(0);
  expect(result.reservedIdsBySku.get("SUIT").has("A")).toBe(true);
});

it("does not mistake a historical piece sale for a set reservation", async () => {
  await store.orders.insertOne({
    paymentStatus: "paid",
    stockDeducted: true,
    setStockReserved: false,
    items: [{ product: product._id, pieces: 10, sets: 2 }],
  });
  await check(false);
});
