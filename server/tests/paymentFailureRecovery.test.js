// server/tests/paymentFailureRecovery.test.js
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHmac } from "node:crypto";
import { promisify } from "node:util";
import mongoose from "mongoose";
import { MongoMemoryServer, MongoMemoryReplSet } from "mongodb-memory-server";
import Order from "../models/Order.js";
import Product from "../models/Product.js";
import Movement from "../models/StockMovement.js";
import Recovery from "../models/StockRecovery.js";

// Node's runner also works on Windows installations missing Vite.
const api = process.env.VITEST
  ? await import("vitest")
  : await import("node:test");
const { describe, it, beforeAll = api.before, afterAll = api.after } = api;

const config = {
  NODE_ENV: "test",
  CASHFREE_ENV: "SANDBOX",
  CASHFREE_APP_ID: "file37-test",
  CASHFREE_SECRET_KEY: "cfsk_ma_file37_dummy",
  SET_RESERVATION_MINUTES: "30",
  STOCK_RECOVERY_TEST_ENABLED: "1",
};
const id = () => new mongoose.Types.ObjectId();
let orders, handleWebhook;
let serial = 37000;

function sign(rawBody, timestamp = String(Date.now())) {
  const signature = createHmac("sha256", config.CASHFREE_SECRET_KEY)
    .update(timestamp + rawBody)
    .digest("base64");
  return {
    rawBody,
    headers: {
      "x-webhook-timestamp": timestamp,
      "x-webhook-signature": signature,
    },
  };
}

function failure(f, kind = "FAILED", paymentId = f.firstId) {
  return sign(
    JSON.stringify({
      type: "PAYMENT_" + kind + "_WEBHOOK",
      event_time: new Date().toISOString(),
      data: {
        order: { order_id: f.number, order_amount: 100, order_currency: "INR" },
        customer_details: { customer_id: String(f.userId) },
        payment:
          paymentId === null
            ? undefined
            : { cf_payment_id: paymentId, payment_status: kind },
      },
    }),
  );
}

async function send(event, expected = 200) {
  const res = {
    code: 200,
    status(code) {
      this.code = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
  await handleWebhook(structuredClone(event), res);
  assert.equal(res.code, expected);
  assert.equal(res.body?.success, expected === 200);
}

async function fixture(kind = "") {
  const cursor = id(),
    number = "ORD-" + ++serial;
  const product = id(),
    other = id(),
    userId = id(),
    key = { _id: id() };
  const sizes = [{ size: "M", qty: 4 }];
  const add = (_id, sku, plain = false) =>
    Product.collection.insertOne({
      _id,
      sku,
      slug: sku,
      name: sku,
      stock: plain ? 15 : 28,
      setConfigs: plain
        ? []
        : [
            {
              setId: "A",
              piecesPerSet: 4,
              sizes,
              colours: [
                { colour: "Red", availableSets: 5 },
                { colour: "Blue", availableSets: 2 },
              ],
            },
          ],
    });
  await add(product, number);
  const line = {
    product,
    setId: "A",
    colour: "Red",
    sets: 2,
    piecesPerSet: 4,
    pieces: 8,
    setSizes: sizes,
  };
  const items = [line];
  if (kind === "multi") {
    await add(other, number + "-B");
    items.push({ ...line, product: other });
  }
  if (kind === "mixed") {
    await add(other, number + "-P", true);
    items.push(
      { ...line, colour: "Blue", sets: 1, pieces: 4 },
      { product: other, pieces: 5, sets: 1 },
    );
  }
  await Order.collection.insertOne({
    ...key,
    userId,
    orderNumber: number,
    invoiceNumber: "INV-" + serial,
    status: "pending",
    paymentStatus: "pending",
    paidAt: null,
    cfOrderId: number,
    paymentAttempt: 1,
    paymentSessionId: "session-1",
    stockDeducted: false,
    stockRestored: false,
    stockShortLines: [],
    setStockReserved: false,
    totalAmount: 100,
    items,
  });
  const f = {
    key,
    cursor,
    number,
    product,
    other,
    userId,
    firstId: serial * 10,
    read: () => Order.collection.findOne(key),
    edit: (fields) => Order.collection.updateOne(key, { $set: fields }),
    balance: (_id = product) => Product.collection.findOne({ _id }),
    returns: (pid = product) =>
      Movement.collection
        .find({ product: pid, type: "order_release" })
        .toArray(),
    hold: async () =>
      orders.reserveForOrder(await Order.findById(key._id).lean()),
  };
  await f.hold();
  return f;
}

// Interrupt only after MongoDB acknowledges a real write. The parent keeps
// the temporary database alive, but shares no application state with this child.
async function crash(uri, event, point) {
  assert.ok(uri.startsWith("mongodb://127.0.0.1:"));
  const js = `
    import mongoose from "mongoose";
    import Order from "./models/Order.js";
    import Product from "./models/Product.js";
    import Movement from "./models/StockMovement.js";
    import { handleWebhook } from "./controllers/paymentController.js";
    const { DB, EVENT, POINT } = process.env;
    if (!DB.startsWith("mongodb://127.0.0.1:")) process.exit(2);
    await mongoose.connect(DB, {autoCreate:false, autoIndex:false});
    const coll = POINT === "claim" ? Order.collection :
      POINT === "movement" ? Movement.collection : Product.collection;
    const op = POINT === "movement" ? "insertOne" : "updateOne";
    const write = coll[op];
    coll[op] = async function(...a) {
      const r = await write.apply(this, a);
      const u = a[1];
      if (r.acknowledged && (POINT === "movement" ||
        (r.modifiedCount === 1 && (
          (POINT === "claim" && u.$push?.paymentFailureReceipts?.recoveryKey) ||
          (POINT === "credit" && u.$set?.["stockReceipt.movementId"]) ||
          (POINT === "clear" && u.$unset?.stockReceipt))))) process.exit(77);
      return r;
    };
    await handleWebhook(JSON.parse(EVENT), {status(){return this}, json(){}});
    process.exit(3);
  `;
  const env = {
    ...config,
    DB: uri,
    EVENT: JSON.stringify(event),
    POINT: point,
  };
  for (const k of ["SystemRoot", "TEMP", "TMP", "PATH", "HOME", "USERPROFILE"])
    if (process.env[k]) env[k] = process.env[k];
  await assert.rejects(
    promisify(execFile)(process.execPath, ["--input-type=module", "-e", js], {
      env,
      timeout: 30000,
      windowsHide: true,
      cwd: new URL("../", import.meta.url),
    }),
    { code: 77 },
  );
}

// Pause another boundary without changing any application file.
async function interrupt(f, method = "updateOne", target = f.product) {
  const c = method === "insertOne" ? Movement.collection : Product.collection;
  const write = c[method];
  let hit = false;
  c[method] = async function (q, ...args) {
    if (target.equals(q.product ?? q._id)) {
      hit = true;
      throw Error("TEST_INTERRUPTED");
    }
    return write.call(this, q, ...args);
  };
  try {
    await send(failure(f), 500);
  } finally {
    c[method] = write;
  }
  assert.ok(hit);
}

const pass = (after) => orders.resumePendingFailures({ after, limit: 20 });
async function recover(f) {
  const results = await pass(f.cursor);
  return results.find((x) => x._id.equals(f.key._id))?.status;
}

async function closed(f, count = 1) {
  const order = await f.read(),
    p = await f.balance();
  assert.equal(order.paymentStatus, "failed");
  assert.equal(order.setStockReserved, false);
  assert.equal(order.setReservedUntil, undefined);
  assert.equal(order.stockDeducted, false);
  assert.equal(order.stockRestored, false);
  assert.deepEqual(
    order.paymentFailureReceipts.map((r) => r.state),
    ["done"],
  );
  assert.equal(order.paymentFailureReceipts[0].recoveryKey, undefined);
  assert.equal(p.stockReceipt, undefined);
  assert.equal(p.stockVersion, count * 2);
  assert.equal(p.stock, 28);
  assert.deepEqual(
    p.setConfigs[0].colours.map((c) => c.availableSets),
    [5, 2],
  );
  const moves = await f.returns();
  assert.equal(moves.length, count);
  assert.ok(
    moves.every(
      (m) =>
        m.actor === "system" &&
        m.note === "Payment failed (" + f.number + ")" &&
        m.unit === "sets" &&
        m.after - m.before === m.change,
    ),
  );
  assert.equal(await recover(f), undefined);
}

// Boot the actual index hook in a fresh process. Replace only index.js
// dependencies unrelated to recovery. No HTTP listener or .env loader.
async function boot(uri, f, enabled) {
  assert.ok(uri.startsWith("mongodb://127.0.0.1:"));
  const js = `
    import { registerHooks } from "node:module";
    import assert from "node:assert/strict";
    import mongoose from "mongoose";
    import { setTimeout as delay } from "node:timers/promises";
    const { DB, NUMBER, STOCK_RECOVERY_TEST_ENABLED: flag } = process.env;
    assert.ok(DB.startsWith("mongodb://127.0.0.1:"));
    const { realpathSync } = await import("node:fs");
    const { pathToFileURL } = await import("node:url");
    const root = pathToFileURL(realpathSync("./index.js")).href;
    const fake = [
      'const noop = () => {};',
      'const app = {use:noop, set:noop, get:noop, listen:noop};',
      'const express = Object.assign(() => app, {json:noop, raw:noop, static:noop, urlencoded:noop});',
      'export default express;',
      'export const retryOrderEffects = async () => {};',
      'export {noop as loginFailures, noop as authNetwork, noop as authAction, noop as logFailure,',
      'noop as legacyPublicImages, noop as resumeInterruptedCatalogues, noop as hide500Details,',
      'noop as makeRateLimitStore, noop as startImportMaintenance, noop as startZohoScheduler,',
      'noop as logPaymentConfigAtBoot, noop as expireStaleUnpaidOrders,',
      'noop as releaseExpiredReservations, noop as reconcilePendingPayments};',
    ].join(" ");
    let loads = 0;
    globalThis.testConnect = () => mongoose.connect(DB, {autoIndex:false,autoCreate:false});
    registerHooks({
      resolve(name, ctx, next) {
        if (ctx.parentURL !== root && (name === "./config/env.js" || name === "./config/db.js"))
          throw Error("Refusing an unisolated startup.");
        if (ctx.parentURL !== root || name === "mongoose") return next(name, ctx);
        if (name === "./services/stockRecoveryWorker.js") {
          loads++;
          return next(name, ctx);
        }
        const code = name === "./config/db.js" ? "export default globalThis.testConnect;" : fake;
        return {shortCircuit:true, url:"data:text/javascript," + encodeURIComponent(code)};
      }
    });
    try {
      await import(root);
      await mongoose.connection.asPromise();
      const db = mongoose.connection.db;
      const row = () => db.collection("orders").findOne({orderNumber:NUMBER});
      const deadline = Date.now() + 15000;
      do {
        await delay(50);
        if (flag !== "1" || ((await row()).paymentFailureReceipts[0].state === "done" &&
          !await db.collection("combinedImportLocks").findOne({_id:"catalogue-import"}))) break;
      } while (Date.now() < deadline);
      assert.equal(loads, Number(flag));
      assert.equal((await row()).paymentFailureReceipts[0].state, flag === "1" ? "done" : "pending");
      assert.equal(await db.collection("combinedImportLocks").countDocuments(), 0);
    } finally { await mongoose.disconnect(); }
  `;
  const env = {
    ...config,
    DB: uri,
    NUMBER: f.number,
    STOCK_RECOVERY_TEST_ENABLED: enabled ? "1" : "0",
  };
  for (const k of ["SystemRoot", "TEMP", "TMP", "PATH", "HOME", "USERPROFILE"])
    if (process.env[k]) env[k] = process.env[k];
  await promisify(execFile)(
    process.execPath,
    ["--input-type=module", "-e", js],
    {
      env,
      timeout: 30000,
      windowsHide: true,
      cwd: new URL("../", import.meta.url),
    },
  );
}

async function journalFixture(held) {
  const { openStockJournal } =
    await import("../services/stockRecoveryJournal.js");
  const journal = await openStockJournal();
  const n = "ORD-" + ++serial;
  const product = id(),
    movementId = id(),
    previous = id();
  const sizes = [{ size: "M", qty: 4 }];
  const target = held
    ? { setId: "S1", colour: "Red" }
    : { setId: "", colour: "" };
  const qty = held ? 2 : 10;
  const type = held ? "order_reserve" : "order_sale";
  const note = (held ? "Held for " : "Order ") + n;
  const unit = held ? "sets" : "pieces";
  const o = {
    _id: id(),
    orderNumber: n,
    invoiceNumber: "INV-" + n,
    status: held ? "pending" : "cancelled",
    paymentStatus: held ? "failed" : "paid",
    paidAt: held ? null : new Date(),
    setStockReserved: held,
    stockDeducted: !held,
    stockRestored: false,
    stockRecoveryId: previous,
    stockShortLines: [],
    ...(held ? { setReservedUntil: new Date(1000) } : {}),
    items: [
      {
        product,
        ...target,
        pieces: held ? 8 : 10,
        ...(held ? { sets: 2, piecesPerSet: 4, setSizes: sizes } : {}),
      },
    ],
  };
  await Product.collection.insertOne({
    _id: product,
    sku: n,
    slug: n,
    name: n,
    stockVersion: 1,
    stock: held ? 20 : 6,
    setConfigs: held
      ? [
          {
            setId: "S1",
            piecesPerSet: 4,
            sizes,
            colours: [
              { colour: "Red", availableSets: 3 },
              { colour: "Blue", availableSets: 2 },
            ],
          },
        ]
      : [],
  });
  await Order.collection.insertOne(o);
  await Recovery.collection.insertOne({
    _id: previous,
    orderId: o._id,
    orderNumber: n,
    cycleId: id(),
    type,
    note,
    actor: "system",
    status: "done",
    completedAt: new Date(),
    ...(held ? { expectedExpiry: o.setReservedUntil } : {}),
    lines: [
      {
        product,
        movementId,
        unit,
        ...target,
        quantity: qty,
        ...(held ? { piecesPerSet: 4 } : {}),
        phase: "done",
        appliedVersion: 1,
      },
    ],
  });
  const after = held ? 3 : 6;
  await Movement.create({
    _id: movementId,
    product,
    unit,
    ...target,
    type,
    note,
    actor: "system",
    before: after + qty,
    after,
    change: -qty,
  });
  const ref = await journal.beginReturn(
    o,
    held ? "Payment failed" : "Order cancelled",
  );
  return { product, ref, journal, orderId: o._id };
}

async function maintained(test) {
  const { startStockRecoveryMaintenance: start } =
    await import("../services/stockRecoveryWorker.js");
  const worker = start();
  assert.ok(worker);
  try {
    await test(worker, start);
  } finally {
    await worker.stop();
  }
}

for (const replica of [false, true]) {
  describe(replica ? "replica set" : "standalone", () => {
    let server,
      uri,
      connected = false;
    const saved = new Map();

    beforeAll(
      async () => {
        assert.equal(
          mongoose.connection.readyState,
          0,
          "Use an isolated test process",
        );
        for (const k of new Set([
          ...Object.keys(config),
          ...Object.keys(process.env),
        ])) {
          if (
            !(
              Object.hasOwn(config, k) ||
              /^(CASHFREE_|ZOHO_|RESEND_|VAPID_|MONGO_URI$|MONGODB_URI$)/i.test(
                k,
              )
            )
          )
            continue;
          saved.set(k, process.env[k]);
          delete process.env[k];
        }
        Object.assign(process.env, config);
        orders = await import("../services/orderService.js");
        ({ handleWebhook } =
          await import("../controllers/paymentController.js"));
        server = replica
          ? await MongoMemoryReplSet.create({ replSet: { count: 1 } })
          : await MongoMemoryServer.create();
        uri = server.getUri("sanwariyas_recovery_test_" + id());
        assert.ok(uri.startsWith("mongodb://127.0.0.1:"));
        await mongoose.connect(uri);
        connected = true;
        const hello = await mongoose.connection.db
          .admin()
          .command({ hello: 1 });
        assert.equal(Boolean(hello.setName), replica);
        await Promise.all([
          Order.init(),
          Product.init(),
          Movement.init(),
          Recovery.init(),
        ]);
      },
      api.beforeAll ? 90000 : { timeout: 90000 },
    );

    afterAll(
      async () => {
        try {
          if (connected) await mongoose.disconnect();
        } finally {
          try {
            await server?.stop();
          } finally {
            for (const [k, value] of saved) {
              if (value === undefined) delete process.env[k];
              else process.env[k] = value;
            }
          }
        }
      },
      api.afterAll ? 45000 : { timeout: 45000 },
    );

    it("requires explicit test mode and coalesces overlapping passes", async () => {
      const { startStockRecoveryMaintenance: start } =
        await import("../services/stockRecoveryWorker.js");
      process.env.STOCK_RECOVERY_TEST_ENABLED = "0";
      try {
        assert.equal(start(), null);
      } finally {
        process.env.STOCK_RECOVERY_TEST_ENABLED = "1";
      }
      const c = mongoose.connection,
        before = c.listenerCount("connected");
      let old;
      await maintained(async (w) => {
        old = w;
        assert.equal(w, start());
        const run = w.run();
        assert.equal(run, w.run());
        assert.deepEqual(await run, {
          state: "ok",
          done: 0,
          review: 0,
          deferred: 0,
        });
      });
      assert.equal((await old.run()).state, "stopped");
      assert.equal(c.listenerCount("connected"), before);
    });

    it(
      "restarts after credit via the index open hook only with explicit opt-in",
      async () => {
        const f = await fixture(),
          event = failure(f);
        await crash(uri, event, "credit");
        await boot(uri, f, false);
        assert.ok((await f.balance()).stockReceipt);
        assert.equal((await f.returns()).length, 0);
        await boot(uri, f, true);
        assert.equal((await f.read()).paymentFailureReceipts[0].state, "done");
        await closed(f);
        await send(event);
        await closed(f);
      },
      api.beforeAll ? 105000 : { timeout: 105000 },
    );

    it("defers both queues while an importer owns the lock", async () => {
      const { reserveImport } = await import("../services/importGuard.js");
      const f = await fixture(),
        j = await journalFixture(false);
      await interrupt(f);
      const lease = await reserveImport("fixture-import");
      try {
        await maintained(async (w) =>
          assert.deepEqual(await w.run(), { state: "busy" }),
        );
        await lease.guard();
        assert.equal((await f.balance()).stock, 20);
        assert.equal((await f.balance(j.product)).stock, 6);
        assert.equal(
          (await Recovery.collection.findOne(j.ref)).leaseToken,
          undefined,
        );
      } finally {
        await lease.release();
      }
      await maintained(async (w) => assert.equal((await w.run()).done, 2));
      await closed(f);
      const p = await f.balance(j.product);
      assert.equal(p.stock, 16);
      assert.equal(p.stockVersion, 2);
      assert.equal(p.stockReceipt, undefined);
      assert.equal(
        (await Order.collection.findOne({ _id: j.orderId })).stockRestored,
        true,
      );
      assert.equal(
        await Movement.countDocuments({
          product: j.product,
          type: "order_cancel",
        }),
        1,
      );
    });

    it("stops on lease loss after credit and preserves another owner's lock", async () => {
      const f = await fixture();
      await interrupt(f);
      const locks = mongoose.connection.db.collection("combinedImportLocks");
      const c = Product.collection,
        write = c.updateOne;
      const key = { _id: "catalogue-import", owner: "test-successor" };
      let taken = 0;
      c.updateOne = async function (q, u, ...args) {
        const r = await write.call(this, q, u, ...args);
        if (
          f.product.equals(q._id) &&
          r.modifiedCount &&
          u.$set?.["stockReceipt.movementId"]
        ) {
          taken = (
            await locks.updateOne(
              { _id: key._id, jobId: "stock-recovery" },
              { $set: { owner: key.owner } },
            )
          ).modifiedCount;
        }
        return r;
      };
      try {
        await maintained(async (w) =>
          assert.deepEqual(await w.run(), { state: "retry" }),
        );
        assert.equal(taken, 1);
        assert.ok(await locks.findOne(key));
        assert.equal((await f.returns()).length, 0);
        assert.ok((await f.balance()).stockReceipt);
        assert.equal((await f.read()).setStockReserved, true);
      } finally {
        c.updateOne = write;
        await locks.deleteOne(key);
      }
      await maintained(async (w) => assert.equal((await w.run()).done, 1));
      await closed(f);
    });

    it("resumes an expired set journal without repeating its stock credit", async () => {
      const { applyStockReturnLines } =
        await import("../services/stockRecoveryReturnLines.js");
      const { product, ref, journal, orderId } = await journalFixture(true);
      const claim = await journal.claim(ref._id),
        c = Movement.collection,
        write = c.insertOne;
      c.insertOne = async () => {
        throw Error("TEST_INTERRUPTED");
      };
      try {
        await assert.rejects(applyStockReturnLines(claim), /TEST_INTERRUPTED/);
      } finally {
        c.insertOne = write;
      }
      const balance = () => Product.collection.findOne({ _id: product });
      assert.ok((await balance()).stockReceipt);
      await maintained(async (w) => {
        assert.equal((await w.run()).done, 0);
        await Recovery.collection.updateOne(
          { _id: ref._id, leaseToken: claim.leaseToken },
          { $set: { nextAttemptAt: new Date(0) } },
        );
        assert.equal((await w.run()).done, 1);
        assert.equal((await w.run()).done, 0);
      });
      const p = await balance();
      assert.equal(p.stock, 28);
      assert.equal(p.stockVersion, 2);
      assert.equal(p.stockReceipt, undefined);
      assert.deepEqual(
        p.setConfigs[0].colours.map((c) => c.availableSets),
        [5, 2],
      );
      assert.equal(
        (await Order.collection.findOne({ _id: orderId })).setStockReserved,
        false,
      );
      assert.equal(
        await Movement.countDocuments({ product, type: "order_release" }),
        1,
      );
      assert.equal(
        (await Recovery.collection.findOne({ _id: ref._id })).status,
        "done",
      );
    });

    it("keeps the signed queue available if journal indexes are missing", async () => {
      const f = await fixture(),
        j = await journalFixture(false);
      await interrupt(f);
      const diff = Recovery.diffIndexes;
      Recovery.diffIndexes = async () => ({ toCreate: [{ orderId: 1 }] });
      try {
        await maintained(async (w) =>
          assert.deepEqual(await w.run(), {
            state: "retry",
            done: 1,
            review: 0,
            deferred: 0,
          }),
        );
        assert.equal((await f.balance(j.product)).stock, 6);
      } finally {
        Recovery.diffIndexes = diff;
      }
      await closed(f);
      await maintained(async (w) => assert.equal((await w.run()).done, 1));
      assert.equal((await f.balance(j.product)).stock, 16);
    });

    it(
      "waits for real lease expiry after losing the lock at journal link",
      async () => {
        const { product, ref, orderId } = await journalFixture(false);
        const locks = mongoose.connection.db.collection("combinedImportLocks");
        const key = { _id: "catalogue-import", owner: "test-import" };
        const c = Order.collection,
          write = c.updateOne;
        const read = () => Recovery.collection.findOne({ _id: ref._id });
        const stock = async () =>
          (await Product.collection.findOne({ _id: product })).stock;
        await maintained(async (w) => {
          c.updateOne = async function (q, u, ...args) {
            const r = await write.call(this, q, u, ...args);
            if (r.modifiedCount && ref._id.equals(u.$set?.stockRecoveryId))
              await locks.updateOne(
                { _id: key._id, jobId: "stock-recovery" },
                { $set: { owner: key.owner } },
              );
            return r;
          };
          try {
            assert.equal((await w.run()).state, "retry");
            assert.ok(await locks.findOne(key));
            assert.ok((await read()).leaseToken);
            assert.equal(await stock(), 6);
            assert.equal(
              await Movement.countDocuments({ product, type: "order_cancel" }),
              0,
            );
          } finally {
            c.updateOne = write;
            await locks.deleteOne(key);
          }
          // No run() call here. Only the automatic timer may resume this job.
          const deadline = Date.now() + 45000;
          while ((await read()).status !== "done" && Date.now() < deadline)
            await new Promise((resolve) => setTimeout(resolve, 250));
          assert.equal((await read()).status, "done");
          assert.equal((await c.findOne({ _id: orderId })).stockRestored, true);
          assert.equal(await stock(), 16);
          assert.equal(
            await Movement.countDocuments({ product, type: "order_cancel" }),
            1,
          );
        });
      },
      api.beforeAll ? 60000 : { timeout: 60000 },
    );

    it("drains an active stop without closing an unfinished order", async () => {
      const f = await fixture();
      await interrupt(f);
      const c = Movement.collection,
        write = c.insertOne;
      await maintained(async (w) => {
        let stopping;
        c.insertOne = async function (m, ...args) {
          const result = await write.call(this, m, ...args);
          if (f.product.equals(m.product) && m.type === "order_release")
            stopping = w.stop();
          return result;
        };
        try {
          assert.equal((await w.run()).state, "retry");
          assert.ok(stopping);
          await stopping;
          assert.equal((await w.run()).state, "stopped");
          assert.equal((await f.returns()).length, 1);
          assert.ok((await f.balance()).stockReceipt);
          assert.equal((await f.read()).setStockReserved, true);
        } finally {
          c.insertOne = write;
        }
      });
      await maintained(async (w) => assert.equal((await w.run()).done, 1));
      await closed(f);
    });

    it("pages past five pre-key holds and wraps without clearing them", async () => {
      const old = [];
      for (let i = 0; i < 5; i++) {
        const row = await fixture();
        await interrupt(row);
        await Order.collection.updateOne(row.key, {
          $unset: { "paymentFailureReceipts.0.recoveryKey": 1 },
        });
        old.push(row);
      }
      const f = await fixture();
      await interrupt(f);
      await maintained(async (w) => {
        assert.deepEqual(await w.run(), {
          state: "ok",
          done: 0,
          review: 5,
          deferred: 0,
        });
        assert.equal((await f.balance()).stock, 20);
        assert.equal((await w.run()).done, 1);
        assert.equal((await w.run()).review, 5);
      });
      await closed(f);
      for (const row of old) {
        assert.equal((await row.read()).setStockReserved, true);
        assert.equal((await row.balance()).stock, 20);
        assert.equal((await row.returns()).length, 0);
      }
    });

    for (const point of ["claim", "credit", "movement", "clear"]) {
      it(
        "recovers a process exit after " + point + " exactly once",
        async () => {
          const f = await fixture(),
            event = failure(f);
          await crash(uri, event, point);
          const o = await f.read(),
            p = await f.balance(),
            r = o.paymentFailureReceipts[0];
          assert.equal(r.state, "pending");
          assert.match(r.recoveryKey, /^[a-f0-9]{64}$/);
          assert.equal(o.setStockReserved, true);
          assert.equal(p.stock, point === "claim" ? 20 : 28);
          assert.equal(
            Boolean(p.stockReceipt),
            ["credit", "movement"].includes(point),
          );
          assert.equal(
            (await f.returns()).length,
            ["movement", "clear"].includes(point) ? 1 : 0,
          );
          if (point === "credit") {
            await assert.rejects(
              orders.markOrderPaid(o._id, {
                cfOrderId: f.number,
                cfPaymentId: "late",
              }),
              { statusCode: 503 },
            );
            assert.equal(await orders.releaseReservation(o._id), false);
          }
          assert.equal(await recover(f), "done");
          await Promise.all([send(event), send(failure(f))]);
          await closed(f);
          await f.hold();
          await send(failure(f));
          assert.equal((await f.read()).setStockReserved, true);
          assert.equal((await f.balance()).stock, 20);
          assert.equal((await f.returns()).length, 1);
        },
        api.beforeAll ? 45000 : { timeout: 45000 },
      );
    }

    it(
      "X01 recovery - a mixed first hold survives a no-ID exit and competing retries",
      async () => {
        const f = await fixture("mixed"),
          event = failure(f, "USER_DROPPED", null);
        const plain = await f.balance(f.other);
        await crash(uri, event, "credit");
        const order = await f.read(),
          p = await f.balance();
        assert.equal(order.paymentFailureReceipts[0].attemptKey, null);
        assert.ok(p.stockReceipt);
        assert.equal((await f.returns()).length, 0);
        await send(failure(f, "FAILED", null), 500);
        assert.deepEqual(await f.read(), order);
        assert.deepEqual(await f.balance(), p);
        await Promise.all([recover(f), send(event), send(event)]);
        await closed(f, 2);
        assert.deepEqual(await f.balance(f.other), plain);
        assert.equal((await f.returns(f.other)).length, 0);
      },
      api.beforeAll ? 45000 : { timeout: 45000 },
    );

    it("X01 recovery - a direct claim cannot bypass the no-ID check", async () => {
      const { claimPaymentFailure } =
        await import("../services/paymentFailureReplay.js");
      const f = await fixture();
      await send(failure(f));
      await f.hold();
      const order = await f.read(),
        p = await f.balance();
      const { rawBody, headers } = failure(f, "USER_DROPPED", null);
      const signed = {
        rawBody,
        signature: headers["x-webhook-signature"],
        timestamp: headers["x-webhook-timestamp"],
      };
      for (const mode of [false, true])
        await assert.rejects(claimPaymentFailure(order, signed, mode), {
          code: "FAILURE_RETURN_REVIEW",
          statusCode: 503,
        });
      assert.deepEqual(await f.read(), order);
      assert.deepEqual(await f.balance(), p);
      assert.equal((await f.returns()).length, 1);
    });

    it("X01 recovery - missing first-hold evidence cannot create a receipt", async () => {
      const f = await fixture(),
        order = await f.read(),
        p = await f.balance();
      const c = Movement.collection,
        find = c.find;
      try {
        c.find = function (filter, ...rest) {
          if (filter.note?.$in?.includes("Held for " + f.number))
            return find.call(this, { _id: { $in: [] } }, ...rest);
          return find.call(this, filter, ...rest);
        };
        await send(failure(f, "FAILED", null), 500);
      } finally {
        c.find = find;
      }
      assert.deepEqual(await f.read(), order);
      assert.deepEqual(await f.balance(), p);
      await send(failure(f, "FAILED", null));
      await closed(f);
    });

    it("X01 recovery - a pre-guard keyed replacement stays in review", async () => {
      const f = await fixture();
      await orders.releaseReservation(f.key._id);
      await f.hold();
      const row = await f.read(),
        p = await f.balance();
      const event = failure(f, "USER_DROPPED", null);
      // Reconstruct the actual File 42 digest for this temporary order.
      const { createHash } = await import("node:crypto");
      const digest = (text) => createHash("sha256").update(text).digest("hex");
      const bodyKey = digest("cashfree:failure:body:v1\n" + event.rawBody);
      const cycleId = row.setReservation.cycleId,
        attemptKey = null;
      const fields = {};
      for (const k of [
        "orderNumber",
        "userId",
        "totalAmount",
        "status",
        "paymentStatus",
        "paidAt",
        "cfOrderId",
        "cfPaymentId",
        "paymentAttempt",
        "paymentSessionId",
        "setReservation",
        "setStockReserved",
        "setReservedUntil",
        "items",
        "stockRecoveryId",
        "stockDeducted",
        "stockRestored",
        "stockShortLines",
      ])
        if (Object.hasOwn(row, k)) fields[k] = row[k];
      const hash = createHash("sha256").update("signed-return-v1");
      const add = (doc) => hash.update(mongoose.mongo.BSON.serialize(doc));
      add({ _id: row._id, fields, cycleId, bodyKey, attemptKey, previous: [] });
      const { failureMovements } =
        await import("../services/paymentFailureReplay.js");
      const prior = await failureMovements(f.number);
      assert.equal(prior.length, 3);
      for (const m of prior) add(m);
      await f.edit({
        paymentFailureReceipts: [
          {
            cycleId,
            bodyKey,
            attemptKey,
            state: "pending",
            recoveryKey: hash.digest("hex"),
          },
        ],
      });
      const pending = await f.read();
      assert.equal(await recover(f), "review");
      await send(event, 500);
      assert.deepEqual(await f.read(), pending);
      assert.deepEqual(await f.balance(), p);
      assert.deepEqual(await failureMovements(f.number), prior);
    });

    it("X01 recovery - an ambiguous drop cannot block verified payment success", async () => {
      const f = await fixture();
      await send(failure(f, "USER_DROPPED", null));
      await f.hold();
      const p = await f.balance(),
        before = await f.read();
      const drop = failure(f, "FAILED", null);
      await send(drop, 500);
      const paid = failure(f, "SUCCESS", f.firstId + 1);
      await send(paid);
      await Promise.all([send(drop), send(paid)]);
      const o = await f.read();
      assert.equal(o.paymentStatus, "paid");
      assert.equal(o.cfPaymentId, String(f.firstId + 1));
      assert.equal(o.stockDeducted, true);
      assert.equal(o.setStockReserved, true);
      assert.deepEqual(o.paymentFailureReceipts, before.paymentFailureReceipts);
      assert.deepEqual(await f.balance(), p);
      assert.equal((await f.returns()).length, 1);
    });

    it("resumes a matching signed attempt, rejecting tampering and other IDs", async () => {
      const f = await fixture();
      await interrupt(f, "insertOne");
      const pending = await f.read(),
        product = await f.balance();
      const bad = failure(f);
      bad.rawBody += " ";
      await send(bad, 400);
      await send(failure(f, "FAILED", f.firstId + 1), 500);
      assert.deepEqual(await f.read(), pending);
      assert.deepEqual(await f.balance(), product);
      await send(failure(f));
      await closed(f);
    });

    it("coordinates competing workers and signed retries", async () => {
      const f = await fixture();
      await interrupt(f);
      await Promise.all([
        recover(f),
        recover(f),
        recover(f),
        send(failure(f)),
        send(failure(f)),
      ]);
      await closed(f);
    });

    it("does not repeat the first colour after a second product stops", async () => {
      const f = await fixture("multi");
      await interrupt(f, "updateOne", f.other);
      assert.equal((await f.balance()).stock, 28);
      assert.equal((await f.balance(f.other)).stock, 20);
      assert.equal(await recover(f), "done");
      await closed(f);
      const other = await f.balance(f.other);
      assert.equal(other.stock, 28);
      assert.equal(other.stockReceipt, undefined);
      assert.equal((await f.returns(f.other)).length, 1);
    });

    it("fences a paused credit even when a replacement hold restores the old balance", async () => {
      const f = await fixture(),
        c = Product.collection,
        write = c.updateOne;
      let paused = false;
      c.updateOne = async function (q, ...a) {
        if (!paused && f.product.equals(q._id)) {
          paused = true;
          assert.equal(await recover(f), "done");
          await f.hold();
        }
        return write.call(this, q, ...a);
      };
      try {
        await send(failure(f));
      } finally {
        c.updateOne = write;
      }
      assert.ok(paused);
      const p = await f.balance();
      assert.deepEqual(
        [p.stock, p.stockVersion, p.stockReceipt],
        [20, 3, undefined],
      );
      assert.equal((await f.read()).setStockReserved, true);
      assert.equal((await f.returns()).length, 1);
    });

    it("recovers two colours on one product and leaves pieces alone", async () => {
      const f = await fixture("mixed");
      const plain = await f.balance(f.other);
      await interrupt(f, "insertOne");
      assert.equal((await f.balance()).stock, 24);
      assert.equal(await recover(f), "done");
      await closed(f, 2);
      assert.deepEqual(await f.balance(f.other), plain);
      assert.equal((await f.returns(f.other)).length, 0);
    });

    it("preflights every product before crediting a changed order", async () => {
      const f = await fixture("multi");
      await Product.collection.updateOne(
        { _id: f.other },
        { $set: { "setConfigs.0.sizes.0.size": "XL" } },
      );
      await send(failure(f), 500);
      assert.equal(await recover(f), "review");
      assert.deepEqual(
        [(await f.balance()).stock, (await f.balance(f.other)).stock],
        [20, 20],
      );
      assert.equal(
        (await f.returns()).length + (await f.returns(f.other)).length,
        0,
      );
    });

    it("stops when product two changes mid-return and resumes only the missing credit", async () => {
      const f = await fixture("multi"),
        c = Product.collection,
        write = c.updateOne;
      const event = failure(f);
      let hit = false;
      c.updateOne = async function (q, update, ...rest) {
        if (
          !hit &&
          f.other.equals(q._id) &&
          update.$set?.["stockReceipt.movementId"]
        ) {
          hit = true;
          assert.equal((await f.balance()).stock, 28);
          assert.equal((await f.returns()).length, 1);
          await write.call(
            this,
            { _id: f.other },
            {
              $set: { "setConfigs.0.sizes.0.size": "XL" },
              $inc: { stockVersion: 1 },
            },
          );
        }
        return write.call(this, q, update, ...rest);
      };
      try {
        await send(event, 500);
      } finally {
        c.updateOne = write;
      }
      assert.ok(hit);
      const first = await f.balance(),
        firstMoves = await f.returns();
      assert.equal((await f.read()).paymentFailureReceipts[0].state, "pending");
      assert.equal(await recover(f), "review");
      assert.equal((await f.balance(f.other)).stock, 20);
      assert.equal((await f.returns(f.other)).length, 0);
      assert.deepEqual(await f.balance(), first);
      assert.deepEqual(await f.returns(), firstMoves);
      // Only this synthetic fixture reverts its simulated composition change.
      await c.updateOne(
        { _id: f.other },
        {
          $set: { "setConfigs.0.sizes.0.size": "M" },
          $inc: { stockVersion: 1 },
        },
      );
      assert.equal(await recover(f), "done");
      await send(event);
      await closed(f);
      assert.deepEqual(await f.balance(), first);
      assert.deepEqual(await f.returns(), firstMoves);
      const second = await f.balance(f.other);
      assert.deepEqual(
        [second.stock, second.stockVersion, second.stockReceipt],
        [28, 4, undefined],
      );
      assert.equal((await f.returns(f.other)).length, 1);
    });

    it("recognises a committed close after the database reply is lost", async () => {
      const f = await fixture(),
        c = Order.collection,
        write = c.updateOne;
      let hit = false;
      c.updateOne = async function (q, update, ...rest) {
        const result = await write.call(this, q, update, ...rest);
        if (
          f.key._id.equals(q._id) &&
          update.$set?.["paymentFailureReceipts.0.state"] === "done" &&
          result.modifiedCount === 1
        ) {
          hit = true;
          throw Error("TEST_CLOSE_REPLY_LOST");
        }
        return result;
      };
      const event = failure(f);
      try {
        await send(event);
      } finally {
        c.updateOne = write;
      }
      assert.ok(hit);
      await send(event);
      await closed(f);
    });

    it("preserves an unrelated sale when the conditional write loses its race", async () => {
      const f = await fixture(),
        c = Product.collection,
        write = c.updateOne;
      let hit = false;
      c.updateOne = async function (q, ...a) {
        if (!hit && f.product.equals(q._id)) {
          hit = true;
          await write.call(
            this,
            { _id: f.product },
            {
              $inc: {
                "setConfigs.0.colours.1.availableSets": -1,
                stock: -4,
                stockVersion: 1,
              },
            },
          );
        }
        return write.call(this, q, ...a);
      };
      try {
        await send(failure(f));
      } finally {
        c.updateOne = write;
      }
      assert.ok(hit);
      const p = await f.balance();
      assert.deepEqual(
        [p.stock, p.stockVersion, p.stockReceipt],
        [24, 3, undefined],
      );
      assert.deepEqual(
        p.setConfigs[0].colours.map((c) => c.availableSets),
        [5, 1],
      );
      assert.equal((await f.returns()).length, 1);
    });

    for (const issue of [
      "old receipt",
      "order changed",
      "debit changed",
      "foreign marker",
      "wrong version",
      "wrong movement",
      "paid",
      "journal linked",
    ]) {
      it("blocks unsafe work for " + issue, async () => {
        const f = await fixture();
        const product = Product.collection,
          moves = Movement.collection;
        if (issue === "wrong movement") {
          const insert = moves.insertOne;
          moves.insertOne = async function (m, ...args) {
            await insert.call(this, m, ...args);
            throw Error("TEST_LOST_REPLY");
          };
          try {
            await send(failure(f), 500);
          } finally {
            moves.insertOne = insert;
          }
          await moves.updateOne(
            { product: f.product, type: "order_release" },
            { $inc: { change: 1 } },
          );
        } else
          await interrupt(
            f,
            issue === "wrong version" ? "insertOne" : "updateOne",
          );
        if (issue === "old receipt")
          await Order.collection.updateOne(f.key, {
            $unset: { "paymentFailureReceipts.0.recoveryKey": 1 },
          });
        if (issue === "order changed")
          await f.edit({ paymentSessionId: "other-session" });
        if (issue === "debit changed")
          await moves.updateOne(
            { product: f.product },
            { $set: { actor: "changed" } },
          );
        if (issue === "foreign marker")
          await product.updateOne(
            { _id: f.product },
            { $set: { stockReceipt: { recoveryId: id(), movementId: id() } } },
          );
        if (issue === "wrong version")
          await product.updateOne(
            { _id: f.product },
            { $inc: { stockVersion: 1 } },
          );
        if (issue === "paid")
          await f.edit({ paymentStatus: "paid", paidAt: new Date() });
        if (issue === "journal linked") await f.edit({ stockRecoveryId: id() });
        const o = await f.read(),
          p = await f.balance(),
          before = await f.returns();
        assert.equal(await recover(f), "review");
        assert.deepEqual(await f.read(), o);
        assert.deepEqual(await f.balance(), p);
        assert.deepEqual(await f.returns(), before);
      });
    }

    it("pages past old holds without clearing them or exposing hashes", async () => {
      const a = await fixture(),
        b = await fixture();
      await interrupt(a);
      await interrupt(b);
      await Order.collection.updateOne(a.key, {
        $unset: { "paymentFailureReceipts.0.recoveryKey": 1 },
      });
      await assert.rejects(
        orders.resumePendingFailures({ limit: 21 }),
        TypeError,
      );
      const first = await orders.resumePendingFailures({
        after: a.cursor,
        limit: 1,
      });
      assert.deepEqual(first, [{ _id: a.key._id, status: "review" }]);
      const next = await orders.resumePendingFailures({
        after: first[0]._id,
        limit: 1,
      });
      assert.deepEqual(next, [{ _id: b.key._id, status: "done" }]);
      await closed(b);
      assert.equal((await a.balance()).stock, 20);
    });
  });
}
