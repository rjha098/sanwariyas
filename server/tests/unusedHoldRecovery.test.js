// server/tests/unusedHoldRecovery.test.js
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import mongoose from "mongoose";
import { MongoMemoryServer, MongoMemoryReplSet } from "mongodb-memory-server";
import { Cashfree } from "cashfree-pg";
import Order from "../models/Order.js";
import Product from "../models/Product.js";
import Move from "../models/StockMovement.js";

const api = process.env.VITEST ? await import("vitest") : await import("node:test");
const { describe, it, beforeEach, afterEach, beforeAll = api.before, afterAll = api.after } = api;
const id = () => new mongoose.Types.ObjectId();
const opts = ms => api.beforeAll ? ms : { timeout: ms };
const cfg = {
  NODE_ENV: "test", STOCK_RECOVERY_TEST_ENABLED: "1", ZOHO_ENABLED: "false",
  CASHFREE_ENV: "SANDBOX", CASHFREE_APP_ID: "test51", CASHFREE_SECRET_KEY: "cfsk_ma_dummy51",
  SET_RESERVATION_MINUTES: "30",
};
let seq = 510000, orders, locks;
const expire = () => orders.expireStaleUnpaidOrders(48);
const old = new Date("2021-01-01T00:00:00Z");

async function fixture(kind = "", reserve = true) {
  const number = "ORD-" + ++seq, key = { _id: id() }, a = id(), b = id();
  const sizes = [{ size: "M", qty: 4 }];
  const seed = (_id, plain = false) => Product.collection.insertOne({
    _id, sku: String(_id), slug: String(_id), name: number, stock: plain ? 12 : 28,
    setConfigs: plain ? [] : [{ setId: "A", piecesPerSet: 4, sizes,
      colours: [{ colour: "Red", availableSets: 5 }, { colour: "Blue", availableSets: 2 }] }],
  });
  await seed(a);
  const item = { product: a, setId: "A", colour: "Red", sets: 2, piecesPerSet: 4,
    pieces: 8, setSizes: sizes };
  const items = [item];
  if (kind === "multi") {
    await seed(b);
    items.push({ ...item, product: b });
  } else if (kind === "mixed") {
    await seed(b, true);
    items.push({ ...item, colour: "Blue", sets: 1, pieces: 4 }, { product: b, pieces: 5 });
  }
  await Order.collection.insertOne({
    ...key, userId: id(), orderNumber: number, invoiceNumber: "INV-" + seq,
    taxInvoiceNumber: "TEST-" + seq, status: "pending", paymentStatus: "pending",
    totalAmount: 100, items, createdAt: old, cfOrderId: "", paymentAttempt: 0,
    paymentSessionId: "", cfPaymentId: "", paidAt: null, setStockReserved: false,
    stockDeducted: false, stockRestored: false, stockShortLines: [], paymentIssue: "",
    refundRequired: false, duplicatePaymentIds: [],
  });
  const read = () => Order.collection.findOne(key);
  const product = (_id = a) => Product.collection.findOne({ _id });
  const edit = fields => Order.collection.updateOne(key, { $set: fields });
  const moves = (pid = a) => Move.collection.find({ product: pid, type: "order_release" }).toArray();
  if (reserve) await orders.reserveForOrder(await read());
  const initial = await read();
  assert.equal((await product()).stock, !reserve ? 28 : kind === "mixed" ? 16 : 20);
  return { key, a, b, number, read, edit, product, moves, initial };
}

async function closed(f, count = 1) {
  const o = await f.read(), p = await f.product(), moves = await f.moves();
  assert.equal(o.status, "cancelled");
  assert.equal(o.paymentStatus, "pending");
  assert.equal(o.paymentIssue, "Auto-cancelled: unpaid after 48h.");
  assert.equal(o.paymentFailureReceipts, undefined);
  assert.equal(o.stockDeducted, false);
  assert.equal(o.stockRestored, false);
  assert.equal(o.setStockReserved, false);
  assert.equal(o.setReservedUntil, undefined);
  assert.deepEqual(o.setReservation, f.initial.setReservation);
  assert.deepEqual([p.stock, p.stockVersion, p.stockReceipt], [28, count * 2, undefined]);
  assert.deepEqual(p.setConfigs[0].colours.map(c => c.availableSets), [5, 2]);
  assert.equal(moves.length, count);
  for (const m of moves) {
    assert.equal(m.note, "Order auto-cancelled (" + f.number + ")");
    assert.equal(m.actor, "system");
    assert.equal(m.after - m.before, m.change);
    assert.ok(m.change > 0);
  }
  assert.equal(await expire(), 0);
  assert.deepEqual(await f.product(), p);
  assert.deepEqual(await f.moves(), moves);
}

// Only replace one model operation within this test and always restore it.
async function hook(c, method, intercept, run = expire) {
  const write = c[method];
  let hits = 0;
  c[method] = async function (...args) {
    const original = () => write.apply(this, args);
    return intercept(original, () => ++hits, ...args);
  };
  try { return await run(); }
  finally { c[method] = write; assert.ok(hits > 0, "boundary not reached"); }
}

async function pause(f, point = "credit") {
  const c = point === "claim" ? Order.collection : Product.collection;
  const result = await hook(c, "updateOne", async (write, hit, q, u) => {
    const r = await write();
    if (r.modifiedCount && (point === "claim" ? u.$set?.["setReservation.releaseKey"]
        : u.$set?.["stockReceipt.movementId"])) {
      hit();
      throw Error("TEST_LOST_REPLY");
    }
    return r;
  });
  assert.equal(result, 0);
  const row = await f.read();
  assert.equal(row.status, "cancelled");
  assert.equal(row.setStockReserved, true);
  assert.match(row.setReservation.releaseKey, /^[0-9a-f]{64}$/);
  return row;
}

async function crash(uri, point, action = "unused", target = "") {
  assert.ok(uri.startsWith("mongodb://127.0.0.1:"));
  const js = [
    'import mongoose from "mongoose";',
    'import Order from "./models/Order.js";',
    'import Product from "./models/Product.js";',
    'import Move from "./models/StockMovement.js";',
    'import { expireStaleUnpaidOrders } from "./services/orderService.js";',
    'const { DB, POINT } = process.env;',
    'if (!DB.startsWith("mongodb://127.0.0.1:")) process.exit(2);',
    'await mongoose.connect(DB, {autoIndex:false,autoCreate:false});',
    'const coll = ["claim", "payment"].includes(POINT) ? Order.collection : POINT === "movement" ? Move.collection : Product.collection;',
    'const method = POINT === "payment" ? "findOneAndUpdate" : POINT === "movement" ? "insertOne" : "updateOne";',
    'const write = coll[method];',
    'coll[method] = async function(q,u,...rest) {',
    '  const r = await write.call(this,q,u,...rest);',
    '  if (POINT === "payment" && u?.$set?.paymentStatus === "paid" && String(q._id) === process.env.TARGET && r) process.exit(77);',
    '  if (POINT === "setDebit" && process.env.ACTION === "sale" && r.acknowledged && r.modifiedCount === 1 && u?.$set?.["stockReceipt.unit"] === "sets") process.exit(77);',
    '  const paid = process.env.ACTION === "paid";',
    '  const pieces = (paid || process.env.ACTION === "sale") && (q.unit === "pieces" || u?.$set?.["stockReceipt.unit"] === "pieces");',
    '  if (r.acknowledged && ((POINT === "movement" && (paid ? q.type === "order_cancel" && pieces : q.type === "order_release")) ||',
    '    (r.modifiedCount === 1 && ((POINT === "claim" && (paid ? u.$set?.paidReturnKey : u.$set?.["setReservation.releaseKey"])) ||',
    '    (POINT === "credit" && u.$set?.["stockReceipt.movementId"] && ((!paid && process.env.ACTION !== "sale") || pieces)) ||',
    '    (POINT === "clear" && u.$unset?.stockReceipt && (!paid || q.stockReceipt?.unit === "pieces")))))) process.exit(77);',
    '  return r;',
    '};',
    'const {releaseExpiredReservations, markOrderFailed, updateOrderStatus} = await import("./services/orderService.js");',
    'const {ACTION, TARGET} = process.env;',
    'if (ACTION === "sale") await (await import("./services/orderService.js")).markOrderPaid(TARGET, { cfPaymentId: "paid-" + (await Order.findById(TARGET)).orderNumber });',
    'else if (ACTION === "expiry") await releaseExpiredReservations();',
    'else if (ACTION === "cancel" || ACTION === "paid") await updateOrderStatus(TARGET, {status:"cancelled"});',
    'else if (ACTION === "failed") await markOrderFailed(TARGET);',
    'else await expireStaleUnpaidOrders(48);',
    'process.exit(3);',
  ].join("\n");
  const env = { ...cfg, DB: uri, POINT: point, ACTION: action, TARGET: String(target) };
  for (const k of ["SystemRoot", "TEMP", "TMP", "PATH", "HOME", "USERPROFILE"])
    if (process.env[k]) env[k] = process.env[k];
  await assert.rejects(promisify(execFile)(process.execPath, ["--input-type=module", "-e", js],
    { env, cwd: new URL("../", import.meta.url), timeout: 30000, windowsHide: true }), { code: 77 });
}

for (const replica of [false, true]) {
  describe(replica ? "replica set" : "standalone", () => {
    const name = "sanwariyas_recovery_test_" + id(), saved = new Map();
    let server, client, uri, original, calls;
    beforeAll(async () => {
      assert.equal(mongoose.connection.readyState, 0);
      for (const k of new Set([...Object.keys(cfg), ...Object.keys(process.env)])) {
        if (!Object.hasOwn(cfg, k) && !/^(CASHFREE_|ZOHO_|VAPID_|RESEND_|MONGO_URI$|MONGODB_URI$)/i.test(k)) continue;
        saved.set(k, process.env[k]);
        delete process.env[k];
      }
      Object.assign(process.env, cfg);
      original = Cashfree.prototype.PGFetchOrder;
      assert.equal(typeof original, "function");
      Cashfree.prototype.PGFetchOrder = async () => { calls++; throw Error("No provider access"); };
      orders = await import("../services/orderService.js");
      server = replica ? await MongoMemoryReplSet.create({ replSet: { count: 1 } })
        : await MongoMemoryServer.create();
      uri = server.getUri(name);
      assert.ok(uri.startsWith("mongodb://127.0.0.1:"));
      await mongoose.connect(uri);
      client = mongoose.connection.getClient();
      const hello = await mongoose.connection.db.admin().command({ hello: 1 });
      assert.equal(Boolean(hello.setName), replica);
      locks = mongoose.connection.db.collection("combinedImportLocks");
      await Promise.all([Order.init(), Product.init(), Move.init()]);
    }, opts(90000));
    afterAll(async () => {
      try {
        if (client && client === mongoose.connection.getClient()) await mongoose.disconnect();
      } finally {
        if (original) Cashfree.prototype.PGFetchOrder = original;
        for (const [k, v] of saved) {
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        }
        await server?.stop();
      }
    }, opts(45000));
    beforeEach(async () => {
      assert.ok(client && client === mongoose.connection.getClient());
      assert.equal(mongoose.connection.name, name);
      assert.equal(mongoose.connection.host, "127.0.0.1");
      calls = 0;
      await Order.collection.deleteMany({});
      await locks.deleteMany({});
    });
    afterEach(() => assert.equal(calls, 0));

    // The checkout timer, admin and verification endpoint all use the
    // same credit path but commit different state in the order claim.
    for (const [action, point, reason] of [
      ["expiry", "credit", "Hold expired"],
      ["cancel", "claim", "Order cancelled"],
      ["failed", "movement", "Payment failed"],
    ]) {
      it("held return - restart " + action + " after " + point, async () => {
        const f = await fixture("multi");
        await f.edit({ "setReservation.startedAt": old, setReservedUntil: new Date(+old + 1000),
          cfOrderId: f.number, paymentAttempt: 1, paymentSessionId: "session-1" });
        const source = await f.read();
        await crash(uri, point, action, f.key._id);
        const pending = await f.read();
        assert.equal(pending.status, action === "cancel" ? "cancelled" : "pending");
        assert.equal(pending.paymentStatus, action === "failed" ? "failed" : "pending");
        assert.equal(pending.setStockReserved, true);
        assert.deepEqual(pending.setReservedUntil, source.setReservedUntil);
        assert.match(pending.setReservation.releaseKey, /^[a-f0-9]{64}$/);
        assert.equal((await f.product()).stock, point === "claim" ? 20 : 28);
        assert.equal((await f.product(f.b)).stock, 20);
        assert.equal((await f.moves()).length, point === "movement" ? 1 : 0);
        await assert.rejects(orders.markOrderPaid(f.key._id, { cfPaymentId: "late" }),
          { code: "STOCK_PAYMENT_BUSY", statusCode: 503 });
        await assert.rejects(orders.reserveForOrder(source), { statusCode: 409 });
        assert.equal(await orders.releaseReservation(f.key._id), false);
        if (action === "expiry") {
          const { createHmac } = await import("node:crypto");
          const { claimPaymentFailure } = await import("../services/paymentFailureReplay.js");
          const timestamp = String(Date.now());
          const rawBody = JSON.stringify({ type: "PAYMENT_FAILED_WEBHOOK",
            event_time: new Date().toISOString(), data: {
              order: { order_id: f.number, order_amount: 100, order_currency: "INR" },
              payment: { cf_payment_id: "456", payment_status: "FAILED" },
            } });
          const signature = createHmac("sha256", cfg.CASHFREE_SECRET_KEY)
            .update(timestamp + rawBody).digest("base64");
          await assert.rejects(claimPaymentFailure(source, { rawBody, timestamp, signature }, true),
            { code: "FAILURE_BUSY", statusCode: 503 });
        }
        assert.deepEqual(await f.read(), pending);
        const { default: Recovery } = await import("../models/StockRecovery.js");
        await Recovery.init();
        const { startStockRecoveryMaintenance } = await import("../services/stockRecoveryWorker.js");
        const worker = startStockRecoveryMaintenance();
        assert.ok(worker);
        try {
          assert.equal((await worker.run()).state, "busy");
          const expired = await locks.updateOne({ _id: "catalogue-import", jobId: "held-stock-return" },
            { $set: { until: new Date(0) } });
          assert.equal(expired.modifiedCount, 1);
          if (action === "failed") {
            await f.edit({ paymentSessionId: "changed" });
            assert.equal((await worker.run()).review, 1);
            assert.equal((await f.product(f.b)).stock, 20);
            await f.edit({ paymentSessionId: source.paymentSessionId });
          }
          assert.equal((await worker.run()).done, 1);
          assert.equal((await worker.run()).done, 0);
        } finally { await worker.stop(); }
        const settled = await f.read();
        assert.equal(settled.setStockReserved, false);
        assert.equal(settled.setReservedUntil, undefined);
        assert.deepEqual(settled.setReservation, source.setReservation);
        assert.equal(settled.paymentFailureReceipts, undefined);
        for (const pid of [f.a, f.b]) {
          const p = await f.product(pid), moves = await f.moves(pid);
          assert.deepEqual([p.stock, p.stockVersion, p.stockReceipt], [28, 2, undefined]);
          assert.equal(moves.length, 1);
          assert.equal(moves[0].note, reason + " (" + f.number + ")");
          assert.equal(moves[0].change, 2);
        }
        await orders.markOrderPaid(f.key._id, { cfPaymentId: "late" });
        await orders.markOrderPaid(f.key._id, { cfPaymentId: "late" });
        const paid = await f.read();
        assert.equal(paid.paymentStatus, "paid");
        assert.equal(paid.refundRequired, action === "cancel");
        for (const pid of [f.a, f.b]) {
          assert.equal((await f.product(pid)).stock, action === "cancel" ? 28 : 20);
          assert.equal((await f.moves(pid)).length, 1);
        }
      }, opts(45000));
    }

    it("held return - renewal wins the expiry race and replay cannot release a new cycle", async () => {
      const f = await fixture();
      await f.edit({ setReservedUntil: new Date(0) });
      const n = await hook(Order.collection, "updateOne", async (write, hit, q, u) => {
        if (u.$set?.["setReservation.releaseKey"] && hit() === 1)
          await orders.reserveForOrder(await f.read());
        return write();
      }, () => orders.releaseExpiredReservations());
      assert.equal(n, 0);
      assert.ok((await f.read()).setReservedUntil > new Date());
      assert.equal((await f.product()).stock, 20);
      assert.equal((await f.moves()).length, 0);
      assert.equal(await orders.releaseReservation(f.key._id), true);
      const previous = await f.read();
      await orders.reserveForOrder(previous);
      const current = await f.read();
      assert.ok(!current.setReservation.cycleId.equals(previous.setReservation.cycleId));
      assert.equal(await orders.releaseExpiredReservations(), 0);
      assert.deepEqual(await f.read(), current);
      assert.equal((await f.product()).stock, 20);
      await f.edit({ setReservedUntil: new Date(0) });
      assert.equal(await orders.releaseExpiredReservations(), 1);
      assert.equal((await f.product()).stock, 28);
      assert.equal((await f.moves()).length, 2);
    });

    const cancelPaid = f => orders.updateOrderStatus(f.key._id, { status: "cancelled" });
    const paidMoves = f => Move.collection.find({ type: "order_cancel",
      note: "Order " + f.number + " cancelled" }).toArray();
    const pay = f => orders.markOrderPaid(f.key._id, { cfPaymentId: "paid-" + f.number });

    // Use real reservation debits, receipts and movements. Seed only the
    // completed reservation flags after the last acknowledged test debit.
    async function journalHold(kind = "mixed") {
      const { default: R } = await import("../models/StockRecovery.js");
      const { openStockJournal } = await import("../services/stockRecoveryJournal.js");
      const { linkStockRecovery } = await import("../services/stockRecoveryLink.js");
      const { applyStockLine } = await import("../services/stockRecoveryApply.js");
      await R.init();
      const f = await fixture(kind, false), cycleId = id(), startedAt = new Date();
      const expectedExpiry = new Date(+startedAt + 1800000);
      const journal = await openStockJournal();
      const ref = await journal.begin({
        orderId: f.key._id, orderNumber: f.number, cycleId, expectedExpiry,
        type: "order_reserve", note: "Held for " + f.number, actor: "system",
        lines: f.initial.items.filter(i => i.setId).map(i => ({
          product: i.product, setId: i.setId, colour: i.colour, quantity: i.sets,
          piecesPerSet: i.piecesPerSet, unit: "sets",
        })),
      });
      let job = await linkStockRecovery(await journal.claim(ref._id));
      for (const l of job.lines) job = await applyStockLine(job, l.movementId);
      assert.ok(job.lines.every(l => l.phase === "done" && l.appliedVersion > 0));
      assert.equal((await R.collection.updateOne({ _id: ref._id, status: "pending",
        leaseToken: job.leaseToken, __v: job.__v }, { $set: { status: "done" },
        $currentDate: { completedAt: true }, $unset: { leaseToken: 1 } })).modifiedCount, 1);
      await f.edit({ setReservation: { cycleId, startedAt }, setStockReserved: true,
        setReservedUntil: expectedExpiry });
      assert.ok((await f.read()).stockRecoveryId.equals(ref._id));
      assert.equal((await f.product()).stock, kind === "mixed" ? 16 : 20);
      return { ...f, R, hold: await R.collection.findOne({ _id: ref._id }) };
    }

    async function releasedHold(kind = "mixed") {
      const f = await journalHold(kind);
      const { openStockJournal } = await import("../services/stockRecoveryJournal.js");
      const { recoverStockReturn } = await import("../services/stockRecoveryWorker.js");
      const journal = await openStockJournal();
      const ref = await journal.beginReturn(await f.read(), "Hold released");
      assert.equal((await recoverStockReturn(ref._id)).status, "done");
      const row = await f.read();
      assert.ok(row.stockRecoveryId.equals(ref._id) && row.setStockReserved === false);
      assert.equal(row.setReservedUntil, undefined);
      assert.equal((await f.product()).stock, 28);
      const sale = () => f.R.collection.findOne({ orderId: row._id, type: "order_sale" });
      const sold = () => Move.collection.find({ type: "order_sale", note: "Order " + f.number }).toArray();
      return { ...f, release: { _id: ref._id }, sale, sold };
    }

    it("released sale - shortage never creates a debit or cancellation credit for the missing sets", async () => {
      const f = await releasedHold();
      await Product.collection.updateOne({ _id: f.a }, {
        $set: { "setConfigs.0.colours.0.availableSets": 1, stock: 12 }, $inc: { stockVersion: 1 },
      });
      await pay(f);
      await pay(f);
      const row = await f.read(), j = await f.sale();
      assert.ok(row.stockDeducted && row.stockRecoveryId.equals(j._id) && j.previousId.equals(f.release._id));
      assert.deepEqual(row.stockShortLines, [f.a + "|A|red"]);
      assert.match(row.adminNotes, /STOCK ALERT/);
      assert.deepEqual(j.lines.map(l => l.skipReason || l.phase), ["short", "done", "done"]);
      assert.deepEqual([(await f.product()).stock, (await f.product(f.b)).stock], [8, 7]);
      assert.equal((await f.sold()).length, 2);
      await cancelPaid(f);
      await cancelPaid(f);
      const back = await f.R.collection.findOne({ orderId: row._id, type: "order_cancel" });
      assert.deepEqual(back.lines.map(l => String(l.sourceMovementId)).sort(),
        (await f.sold()).map(m => String(m._id)).sort());
      assert.deepEqual([(await f.product()).stock, (await f.product(f.b)).stock], [12, 12]);
      assert.equal((await paidMoves(f)).length, 2);
    });

    it("released sale - worker resumes a real exit after the first set debit exactly once", async () => {
      const { startStockRecoveryMaintenance } = await import("../services/stockRecoveryWorker.js");
      const f = await releasedHold();
      await crash(uri, "setDebit", "sale", f.key._id);
      const j = await f.sale(), first = await f.product();
      assert.ok(j.previousId.equals(f.release._id) && j._id.equals(first.stockReceipt.recoveryId));
      assert.deepEqual([first.stock, (await f.product(f.b)).stock, (await f.sold()).length], [20, 12, 0]);
      const worker = startStockRecoveryMaintenance();
      try {
        assert.equal((await worker.run()).state, "busy");
        // Only expire the exited process's leases in the isolated database.
        assert.equal((await locks.updateOne({ _id: "catalogue-import", jobId: "paid-stock-sale" },
          { $set: { until: new Date(0) } })).modifiedCount, 1);
        assert.equal((await f.R.collection.updateOne({ _id: j._id, leaseToken: j.leaseToken },
          { $set: { nextAttemptAt: new Date(0) } })).modifiedCount, 1);
        await f.R.collection.updateOne(f.release, { $inc: { "lines.1.appliedVersion": 1 } });
        assert.equal((await worker.run()).review, 1);
        assert.deepEqual(await f.product(), first);
        assert.equal((await f.sold()).length, 0);
        await f.R.collection.updateOne(f.release, { $inc: { "lines.1.appliedVersion": -1 } });
        assert.equal((await worker.run()).done, 1);
        assert.equal((await worker.run()).done, 0);
      } finally { await worker.stop(); }
      await pay(f);
      const row = await f.read(), p = await f.product();
      assert.deepEqual([row.status, row.stockDeducted, row.setStockReserved], ["pending", true, false]);
      assert.deepEqual([p.stock, p.stockReceipt, (await f.product(f.b)).stock], [16, undefined, 7]);
      assert.equal((await f.sold()).length, 3);
      assert.equal((await f.moves()).length, 2);
      await cancelPaid(f);
      assert.deepEqual([(await f.product()).stock, (await f.product(f.b)).stock], [28, 12]);
      assert.equal((await paidMoves(f)).length, 3);
    }, opts(45000));

    it("released sale - a stale second product blocks both debits and changed evidence blocks cancellation", async () => {
      const f = await releasedHold("multi"), a = await f.product();
      await Product.collection.updateOne({ _id: f.b }, { $inc: { stockVersion: -1 } });
      await assert.rejects(pay(f), { statusCode: 503 });
      assert.equal((await f.read()).paymentStatus, "paid");
      assert.deepEqual(await f.product(), a);
      assert.equal(await f.sale(), null);
      await Product.collection.updateOne({ _id: f.b }, { $inc: { stockVersion: 1 } });
      await pay(f);
      assert.deepEqual([(await f.product()).stock, (await f.product(f.b)).stock], [20, 20]);
      const second = (await f.moves(f.b))[0];
      await Move.collection.updateOne({ _id: second._id }, { $inc: { before: 1, after: 1 } });
      await assert.rejects(cancelPaid(f), { statusCode: 503 });
      assert.equal((await f.read()).status, "pending");
      assert.equal((await paidMoves(f)).length, 0);
      assert.deepEqual([(await f.product()).stock, (await f.product(f.b)).stock], [20, 20]);
    });

    it("released sale - a wrong source cannot authorize payment pickup even after a later repair", async () => {
      const f = await releasedHold(), a = await f.product(), b = await f.product(f.b);
      const source = f.hold.lines[0].movementId;
      await f.R.collection.updateOne(f.release, { $set: { "lines.0.sourceMovementId": id() } });
      await assert.rejects(pay(f), { statusCode: 503 });
      const row = await f.read();
      assert.deepEqual([row.paymentStatus, row.status, row.stockDeducted], ["paid", "pending", false]);
      assert.ok(f.release._id.equals(row.stockRecoveryId));
      await f.R.collection.updateOne(f.release, { $set: { "lines.0.sourceMovementId": source } });
      await assert.rejects(pay(f), { statusCode: 503 });
      assert.equal(await f.sale(), null);
      assert.equal((await f.sold()).length, 0);
      assert.deepEqual(await f.product(), a);
      assert.deepEqual(await f.product(f.b), b);
    });

    it("linked hold - payment exit recovers sets only and returns the original debits once", async () => {
      const { startStockRecoveryMaintenance } = await import("../services/stockRecoveryWorker.js");
      const f = await journalHold("multi"), a = await f.product(), b = await f.product(f.b);
      await crash(uri, "payment", "sale", f.key._id);
      const pending = await f.read();
      assert.deepEqual([pending.paymentStatus, pending.stockDeducted], ["paid", false]);
      const worker = startStockRecoveryMaintenance();
      try {
        assert.equal((await worker.run()).done, 1);
        assert.equal((await worker.run()).done, 0);
      } finally { await worker.stop(); }
      const o = await f.read();
      assert.ok(o.stockDeducted && o.stockRecoveryId.equals(f.hold._id));
      assert.equal(o.status, "pending");
      assert.equal((await pay(f)).stockRecoveryId, undefined);
      assert.deepEqual(await f.product(), a);
      assert.deepEqual(await f.product(f.b), b);
      assert.equal(await f.R.collection.countDocuments({ orderId: o._id, type: "order_sale" }), 0);
      await cancelPaid(f);
      await cancelPaid(f);
      const back = await f.R.collection.findOne({ orderId: o._id, type: "order_cancel" });
      assert.ok(back.previousId.equals(f.hold._id) && back.status === "done");
      assert.deepEqual(back.lines.map(l => String(l.sourceMovementId)).sort(),
        f.hold.lines.map(l => String(l.movementId)).sort());
      assert.deepEqual([(await f.product()).stock, (await f.product(f.b)).stock], [28, 28]);
      assert.equal((await paidMoves(f)).length, 2);
    }, opts(45000));

    it("linked hold - interrupted mixed sale keeps the reserve link and credits only sold lines", async () => {
      const { startStockRecoveryMaintenance } = await import("../services/stockRecoveryWorker.js");
      const f = await journalHold(), a = await f.product(), untracked = id();
      await Product.collection.insertOne({ _id: untracked, stock: null, setConfigs: [],
        sku: String(untracked), name: f.number, slug: String(untracked) });
      await f.edit({ items: [...f.initial.items, { product: untracked, pieces: 3 }] });
      await crash(uri, "credit", "sale", f.key._id);
      const pending = await f.read();
      const sale = () => f.R.collection.findOne({ _id: pending.stockRecoveryId, type: "order_sale" });
      const j = await sale(), b = await f.product(f.b);
      assert.ok(j.previousId.equals(f.hold._id) && j._id.equals(b.stockReceipt.recoveryId));
      assert.ok(j.lines.length === 2 && j.lines.every(l => l.unit === "pieces"));
      assert.equal(b.stock, 7);
      assert.equal(pending.stockDeducted, false);
      const worker = startStockRecoveryMaintenance();
      try {
        assert.equal((await worker.run()).state, "busy");
        // Only the exited child's leases in this temporary database.
        assert.equal((await locks.updateOne({ _id: "catalogue-import", jobId: "paid-stock-sale" },
          { $set: { until: new Date(0) } })).modifiedCount, 1);
        assert.equal((await f.R.collection.updateOne({ _id: j._id, leaseToken: j.leaseToken },
          { $set: { nextAttemptAt: new Date(0) } })).modifiedCount, 1);
        const source = { _id: f.hold._id };
        await f.R.collection.updateOne(source, { $inc: { "lines.0.appliedVersion": 2 } });
        assert.equal((await worker.run()).review, 1);
        assert.deepEqual(await f.product(f.b), b);
        await f.R.collection.updateOne(source, { $inc: { "lines.0.appliedVersion": -2 } });
        assert.equal((await worker.run()).done, 1);
      } finally { await worker.stop(); }
      await pay(f);
      assert.equal((await f.read()).status, "pending");
      assert.deepEqual(await f.product(), a);
      assert.equal((await sale()).lines[1].skipReason, "untracked");
      assert.equal(await Move.collection.countDocuments({ product: f.b, type: "order_sale" }), 1);
      await cancelPaid(f);
      await cancelPaid(f);
      assert.equal((await paidMoves(f)).length, 3);
      assert.deepEqual([(await f.product()).stock, (await f.product(f.b)).stock], [28, 12]);
      assert.equal((await f.product(untracked)).stock, null);
      assert.equal((await f.read()).stockRestored, true);
    }, opts(45000));

    it("linked hold - stale product version and a changed cycle block debit or return", async () => {
      const f = await journalHold(), a = await f.product(), b = await f.product(f.b);
      await Product.collection.updateOne({ _id: f.a }, { $inc: { stockVersion: -1 } });
      await assert.rejects(pay(f), { statusCode: 503 });
      const pending = await f.read();
      assert.deepEqual([pending.paymentStatus, pending.status, pending.stockDeducted],
        ["paid", "pending", false]);
      assert.deepEqual(await f.product(f.b), b);
      assert.equal(await f.R.collection.countDocuments({ orderId: pending._id, type: "order_sale" }), 0);
      await Product.collection.updateOne({ _id: f.a }, { $inc: { stockVersion: 1 } });
      await pay(f);
      assert.deepEqual(await f.product(), a);
      assert.equal((await f.product(f.b)).stock, 7);
      await f.edit({ "setReservation.cycleId": id() });
      await assert.rejects(cancelPaid(f), { statusCode: 503 });
      await Order.collection.updateOne(f.key, { $unset: { setReservation: 1 } });
      await assert.rejects(cancelPaid(f), { statusCode: 503 });
      assert.equal((await f.read()).status, "pending");
      assert.equal((await paidMoves(f)).length, 0);
      assert.deepEqual(await f.product(), a);
    });

    it("linked hold - incomplete evidence cannot authorize a new debit or historical pickup", async () => {
      const f = await journalHold(), a = await f.product(), b = await f.product(f.b);
      await f.R.collection.updateOne({ _id: f.hold._id }, { $set: { "lines.0.movementId": id() } });
      await assert.rejects(pay(f), { statusCode: 503 });
      const pending = await f.read();
      assert.ok(pending.stockRecoveryId.equals(f.hold._id));
      assert.equal(pending.paymentStatus, "paid");
      await f.R.collection.updateOne({ _id: f.hold._id },
        { $set: { "lines.0.movementId": f.hold.lines[0].movementId } });
      const rows = await orders.resumePaidSales(null, 5, () => {});
      assert.deepEqual(rows.map(r => r.status), ["review"]);
      assert.deepEqual(await f.read(), pending);
      assert.deepEqual(await f.product(), a);
      assert.deepEqual(await f.product(f.b), b);
    });

    it("sets only - worker finishes a real exit after payment without another debit", async () => {
      const { default: R } = await import("../models/StockRecovery.js");
      const { startStockRecoveryMaintenance } = await import("../services/stockRecoveryWorker.js");
      await R.init();
      const f = await fixture("multi"), a = await f.product(), b = await f.product(f.b);
      await crash(uri, "payment", "sale", f.key._id);
      const pending = await f.read();
      assert.deepEqual([pending.paymentStatus, pending.status, pending.stockDeducted],
        ["paid", "pending", false]);
      const worker = startStockRecoveryMaintenance();
      try {
        assert.equal((await worker.run()).done, 1);
        assert.equal((await worker.run()).done, 0);
      } finally { await worker.stop(); }
      const o = await f.read();
      assert.ok(pending.stockRecoveryId?.equals(o.stockRecoveryId));
      assert.deepEqual([o.status, o.stockDeducted, o.setStockReserved], ["pending", true, true]);
      assert.deepEqual(o.setReservation, pending.setReservation);
      assert.equal((await pay(f)).stockRecoveryId, undefined);
      assert.deepEqual(await f.product(), a);
      assert.deepEqual(await f.product(f.b), b);
      assert.equal(await R.collection.countDocuments({ orderId: o._id }), 0);
      assert.equal(await Move.collection.countDocuments({ note: "Order " + f.number }), 0);
      // The original debits still have to match when an admin cancels.
      const key = { product: f.b, type: "order_reserve" };
      await Move.collection.updateOne(key, { $inc: { before: 1, after: 1 } });
      await assert.rejects(cancelPaid(f), { statusCode: 503 });
      assert.equal((await f.read()).status, "pending");
      assert.equal((await paidMoves(f)).length, 0);
      await Move.collection.updateOne(key, { $inc: { before: -1, after: -1 } });
      await cancelPaid(f);
      await cancelPaid(f);
      assert.equal((await f.read()).stockRestored, true);
      assert.equal((await paidMoves(f)).length, 2);
      assert.deepEqual([(await f.product()).stock, (await f.product(f.b)).stock], [28, 28]);
    }, opts(45000));

    it("sets only - changed history, cart or reservation cannot complete a sale", async () => {
      const { claimVerifiedPayment } = await import("../services/stockRecoveryPayment.js");
      const { startStockRecoveryMaintenance } = await import("../services/stockRecoveryWorker.js");
      const f = await fixture(), stock = await f.product();
      await claimVerifiedPayment(f.key._id, { cfPaymentId: "paid-" + f.number });
      const original = await f.read(), key = { product: f.a, type: "order_reserve" };
      assert.ok(original.stockRecoveryId);
      const worker = startStockRecoveryMaintenance();
      try {
        await Move.collection.updateOne(key, { $inc: { before: 1, after: 1 } });
        assert.equal((await worker.run()).review, 1);
        await assert.rejects(pay(f), { statusCode: 503 });
        await Move.collection.updateOne(key, { $inc: { before: -1, after: -1 } });
        await f.edit({ totalAmount: 101 });
        assert.equal((await worker.run()).review, 1);
        await f.edit({ totalAmount: original.totalAmount, "setReservation.cycleId": id() });
        assert.equal((await worker.run()).review, 1);
        assert.equal((await f.read()).stockDeducted, false);
        await f.edit({ setReservation: original.setReservation });
        assert.equal((await worker.run()).done, 1);
      } finally { await worker.stop(); }
      assert.deepEqual(await f.product(), stock);
      assert.equal((await f.read()).status, "pending");
    });

    it("sets only - a missing pin after selection cannot authorize an automatic close", async () => {
      const { claimVerifiedPayment } = await import("../services/stockRecoveryPayment.js");
      const f = await fixture(), stock = await f.product();
      await claimVerifiedPayment(f.key._id, { cfPaymentId: "paid-" + f.number });
      const pending = await f.read();
      assert.ok(pending.stockRecoveryId);
      const rows = await hook(Order.collection, "findOne", async (read, hit, q) => {
        if (f.key._id.equals(q._id)) {
          hit();
          await Order.collection.updateOne(f.key, { $unset: { stockRecoveryId: 1 } });
        }
        return read();
      }, () => orders.resumePaidSales(null, 5, () => {}));
      assert.deepEqual(rows.map(r => r.status), ["review"]);
      assert.equal((await f.read()).stockDeducted, false);
      assert.deepEqual(await orders.resumePaidSales(null, 5, () => {}), []);
      assert.deepEqual(await f.product(), stock);
    });

    it("sets only - lost importer lease keeps the payment pending for safe retry", async () => {
      const { claimVerifiedPayment } = await import("../services/stockRecoveryPayment.js");
      const { startStockRecoveryMaintenance } = await import("../services/stockRecoveryWorker.js");
      const f = await fixture(), stock = await f.product();
      await claimVerifiedPayment(f.key._id, { cfPaymentId: "paid-" + f.number });
      const key = { _id: "catalogue-import", owner: "fixture-successor" };
      const worker = startStockRecoveryMaintenance();
      try {
        const result = await hook(Product.collection, "findOne", async (read, hit, q) => {
          const p = await read();
          if (f.a.equals(q._id)) {
            const r = await locks.updateOne({ _id: key._id, jobId: "paid-stock-sale" },
              { $set: { owner: key.owner } });
            if (r.modifiedCount) hit();
          }
          return p;
        }, () => worker.run());
        assert.equal(result.deferred, 1);
        assert.ok(await locks.findOne(key));
        assert.equal((await f.read()).stockDeducted, false);
        assert.deepEqual(await f.product(), stock);
        await locks.deleteOne(key);
        assert.equal((await worker.run()).done, 1);
        assert.equal((await f.read()).status, "pending");
        assert.deepEqual(await f.product(), stock);
      } finally { await worker.stop(); await locks.deleteOne(key); }
    });

    it("held sale - the worker resumes a real exit after the piece debit exactly once", async () => {
      const { default: R } = await import("../models/StockRecovery.js");
      const { startStockRecoveryMaintenance } = await import("../services/stockRecoveryWorker.js");
      await R.init();
      const f = await fixture("mixed"), held = await f.product();
      await crash(uri, "credit", "sale", f.key._id);
      const row = await f.read(), piece = await f.product(f.b);
      assert.deepEqual([row.paymentStatus, row.status, row.stockDeducted], ["paid", "pending", false]);
      const j = await R.collection.findOne({ _id: row.stockRecoveryId, type: "order_sale" });
      assert.ok(j.leaseToken && j._id.equals(piece.stockReceipt.recoveryId));
      assert.deepEqual(j.lines.map(l => l.unit), ["pieces"]);
      assert.equal(piece.stock, 7);
      assert.deepEqual(await f.product(), held);
      const worker = startStockRecoveryMaintenance();
      try {
        assert.equal((await worker.run()).state, "busy");
        // Only expire leases left by this exited child in the temporary database.
        assert.equal((await locks.updateOne({ _id: "catalogue-import", jobId: "paid-stock-sale" },
          { $set: { until: new Date(0) } })).modifiedCount, 1);
        assert.equal((await R.collection.updateOne({ _id: j._id, leaseToken: j.leaseToken },
          { $set: { nextAttemptAt: new Date(0) } })).modifiedCount, 1);
        // A different but arithmetically valid hold history must not resume this sale.
        const key = { product: f.a, type: "order_reserve", colour: "Red" };
        await Move.collection.updateOne(key, { $inc: { before: 1, after: 1 } });
        assert.equal((await worker.run()).review, 1);
        assert.deepEqual(await f.product(f.b), piece);
        assert.equal((await f.read()).stockDeducted, false);
        await Move.collection.updateOne(key, { $inc: { before: -1, after: -1 } });
        assert.equal((await worker.run()).done, 1);
        assert.equal((await worker.run()).done, 0);
      } finally { await worker.stop(); }
      const saved = await f.read();
      assert.deepEqual([saved.status, saved.stockDeducted, saved.setStockReserved], ["pending", true, true]);
      await pay(f);
      const b = await f.product(f.b);
      assert.deepEqual([b.stock, b.stockVersion, b.stockReceipt], [7, 1, undefined]);
      assert.equal(await Move.collection.countDocuments({ product: f.b, type: "order_sale" }), 1);
      assert.deepEqual(await f.product(), held);
      await cancelPaid(f);
      assert.deepEqual([(await f.product()).stock, (await f.product(f.b)).stock], [28, 12]);
    }, opts(45000));

    it("held sale - skipped pieces receive no cancellation credit", async () => {
      const f = await fixture("mixed"), short = id(), missing = id();
      await Product.collection.updateOne({ _id: f.b }, { $set: { stock: null } });
      await Product.collection.insertOne({ _id: short, sku: String(short), name: f.number,
        slug: String(short), stock: 1, setConfigs: [] });
      await f.edit({ items: [...f.initial.items, ...[short, missing].map(product =>
        ({ product, name: String(product), pieces: 3 }))] });
      await pay(f);
      const row = await f.read();
      assert.ok(row.stockDeducted && row.adminNotes.includes(String(short)) &&
        row.adminNotes.includes(String(missing)));
      assert.equal((await f.product()).stock, 16);
      await cancelPaid(f);
      await cancelPaid(f);
      assert.equal((await f.read()).stockRestored, true);
      assert.equal((await paidMoves(f)).length, 2);
      assert.equal((await f.product()).stock, 28);
      assert.equal((await f.product(f.b)).stock, null);
      assert.equal((await f.product(short)).stock, 1);
      assert.equal(await f.product(missing), null);
    });

    it("held sale - missing reservation evidence blocks confirmation and worker debits", async () => {
      const { startStockRecoveryMaintenance } = await import("../services/stockRecoveryWorker.js");
      const f = await fixture("mixed"), a = await f.product(), b = await f.product(f.b);
      assert.equal((await Move.collection.deleteOne({ product: f.a, type: "order_reserve" })).deletedCount, 1);
      await assert.rejects(pay(f), { statusCode: 503 });
      const row = await f.read();
      assert.deepEqual([row.paymentStatus, row.stockDeducted, row.status], ["paid", false, "pending"]);
      const worker = startStockRecoveryMaintenance();
      try { assert.equal((await worker.run()).review, 1); }
      finally { await worker.stop(); }
      assert.deepEqual(await f.read(), row);
      assert.deepEqual(await f.product(), a);
      assert.deepEqual(await f.product(f.b), b);
    });

    it("held sale - importer defers a pinned sale and the worker ignores unpinned payments", async () => {
      const { startStockRecoveryMaintenance } = await import("../services/stockRecoveryWorker.js");
      const { reserveImport } = await import("../services/importGuard.js");
      const f = await saleCart(), legacy = await saleCart();
      await legacy.edit({ paymentStatus: "paid", paidAt: new Date() });
      const original = await legacy.read(), lease = await reserveImport("fixture-import");
      try { await assert.rejects(pay(f), { statusCode: 503 }); }
      finally { await lease.release(); }
      assert.equal(await f.sale(), null);
      const worker = startStockRecoveryMaintenance();
      try { assert.equal((await worker.run()).done, 1); }
      finally { await worker.stop(); }
      assert.equal((await f.read()).stockDeducted, true);
      assert.equal((await f.product(f.b)).stock, 7);
      assert.deepEqual(await legacy.read(), original);
      assert.equal((await legacy.product(legacy.b)).stock, 12);
    });

    async function saleCart(mixed = false) {
      const { default: R } = await import("../models/StockRecovery.js");
      await R.init();
      const f = await fixture("mixed");
      await orders.releaseReservation(f.key._id);
      const items = mixed ? f.initial.items : f.initial.items.filter(i => !i.setId);
      await f.edit({ items });
      const sale = () => R.collection.findOne({ orderId: f.key._id, type: "order_sale" });
      const moves = () => Move.collection.find({ type: "order_sale", note: "Order " + f.number }).toArray();
      return { ...f, R, sale, sold: moves, items };
    }

    it("payment handoff - an exit at the cancelled payment write preserves the refund", async () => {
      const f = await fixture("mixed");
      await cancelPaid(f);
      const before = await f.read(), a = await f.product(), b = await f.product(f.b);
      assert.deepEqual([before.status, before.refundRequired, before.setStockReserved],
        ["cancelled", false, false]);
      await crash(uri, "payment", "sale", f.key._id);
      const saved = await f.read();
      assert.deepEqual([saved.paymentStatus, saved.status, saved.refundRequired, saved.stockDeducted],
        ["paid", "cancelled", true, false]);
      assert.match(saved.paymentIssue, /Refund required/);
      assert.equal(saved.cfPaymentId, "paid-" + f.number);
      await pay(f);
      const extra = () => orders.markOrderPaid(f.key._id, { cfPaymentId: "another" });
      await Promise.all([extra(), extra()]);
      const final = await f.read();
      assert.deepEqual(final.duplicatePaymentIds, ["another"]);
      assert.ok(final.refundRequired && final.status === "cancelled" && !final.stockDeducted);
      assert.deepEqual(await f.product(), a);
      assert.deepEqual(await f.product(f.b), b);
      assert.equal(await Move.countDocuments({ note: "Order " + f.number }), 0);
    }, opts(45000));

    it("payment handoff - two processes see one confirmed sale and one admin notice", async () => {
      const f = await saleCart(true);
      assert.ok(uri.startsWith("mongodb://127.0.0.1:"));
      const env = { ...cfg, DB: uri, TARGET: String(f.key._id), NUMBER: f.number };
      for (const k of ["SystemRoot", "TEMP", "TMP", "PATH", "HOME", "USERPROFILE"])
        if (process.env[k]) env[k] = process.env[k];
      // Only signal a real lock conflict. The child makes its own payment call.
      const js = [
        'import mongoose from "mongoose";',
        'import assert from "node:assert/strict";',
        'import { markOrderPaid } from "./services/orderService.js";',
        'const { DB, TARGET, NUMBER } = process.env;',
        'assert.ok(DB.startsWith("mongodb://127.0.0.1:"));',
        'await mongoose.connect(DB, { autoIndex: false, autoCreate: false });',
        'const proto = Object.getPrototypeOf(mongoose.connection.db.collection("combinedImportLocks"));',
        'const insert = proto.insertOne;',
        'proto.insertOne = async function(doc, ...args) {',
        '  try { return await insert.call(this, doc, ...args); }',
        '  catch (err) {',
        '    if (err.code === 11000 && doc._id === "catalogue-import" && doc.jobId === "paid-stock-sale")',
        '      console.log("SALE_BLOCKED");',
        '    throw err;',
        '  }',
        '};',
        'try {',
        '  const o = await markOrderPaid(TARGET, { cfPaymentId: "paid-" + NUMBER });',
        '  assert.deepEqual([o.orderNumber, o.status, o.stockDeducted], [NUMBER, "pending", true]);',
        '  assert.equal(o.stockRecoveryId, undefined);',
        '} finally { proto.insertOne = insert; await mongoose.disconnect(); }',
      ].join("\n");
      let waiter;
      await hook(Order.collection, "updateOne", async (write, hit, q, u) => {
        if (!f.key._id.equals(q._id) || !u.$set?.stockDeducted) return write();
        hit();
        const child = promisify(execFile)(process.execPath, ["--input-type=module", "-e", js],
          { env, cwd: new URL("../", import.meta.url), timeout: 30000, windowsHide: true });
        waiter = child.then(() => null, e => e);
        await Promise.race([
          new Promise(resolve => {
            let output = "";
            child.child.stdout.on("data", part => {
              output += part;
              if (output.includes("SALE_BLOCKED")) resolve();
            });
          }),
          waiter.then(e => { throw e || Error("Expected a real conflict"); }),
        ]);
        return write();
      }, () => pay(f));
      const error = await waiter;
      if (error) throw Error(error.stderr || error.message);
      const saved = await f.read();
      assert.equal(saved.status, "pending");
      assert.deepEqual(saved.duplicatePaymentIds, []);
      assert.equal((await f.sold()).length, 3);
      assert.deepEqual([(await f.product()).stock, (await f.product(f.b)).stock], [16, 7]);
      assert.equal(await mongoose.model("Notification").countDocuments({
        relatedOrderId: saved._id, title: "New Paid Order",
      }), 1);
      assert.equal(await locks.countDocuments({ _id: "catalogue-import" }), 0);
    }, opts(45000));

    it("paid sale - late mixed payment, skips and cancellation reconcile the true debits", async () => {
      const f = await saleCart(true), plain = id(), missing = id(), short = id();
      for (const [key, stock] of [[plain, null], [short, 1]]) {
        await Product.collection.insertOne({ _id: key, sku: String(key), name: f.number,
          slug: String(key), stock, setConfigs: [] });
      }
      await f.edit({ items: [...f.items, ...[plain, missing, short].map(product =>
        ({ product, name: String(product), pieces: 3 }))] });
      const returned = await pay(f);
      assert.equal(returned.stockRecoveryId, undefined);
      await pay(f);
      const o = await f.read(), j = await f.sale();
      assert.ok(o.stockDeducted && o.stockRecoveryId.equals(j._id));
      assert.equal(j.status, "done");
      assert.deepEqual(j.lines.map(l => l.skipReason || l.phase),
        ["done", "done", "done", "untracked", "missing", "short"]);
      assert.equal((await f.sold()).length, 3);
      assert.match(o.adminNotes, /STOCK ALERT/);
      assert.deepEqual([(await f.product()).stock, (await f.product(f.b)).stock], [16, 7]);
      assert.match(o.paymentIssue, /Stock review/);
      await assert.rejects(orders.updateOrderStatus(o._id, { status: "confirmed" },
        { role: "admin", id: String(id()), email: "admin@example.test" }), { statusCode: 409 });
      await cancelPaid(f);
      await cancelPaid(f);
      assert.equal((await f.read()).stockRestored, true);
      assert.equal((await paidMoves(f)).length, 3);
      assert.deepEqual([(await f.product()).stock, (await f.product(f.b)).stock], [28, 12]);
      assert.equal((await f.product(plain)).stock, null);
      assert.equal((await f.product(short)).stock, 1);
      assert.equal(await f.product(missing), null);
    });

    it("paid sale - recovery after a real exit during a debit and a competing retry", async () => {
      const f = await saleCart(true);
      await crash(uri, "credit", "sale", f.key._id);
      const row = await f.read(), j = await f.sale(), p = await f.product(f.b);
      assert.equal(row.paymentStatus, "paid");
      assert.equal(row.status, "pending");
      assert.equal(row.stockDeducted, false);
      assert.equal(p.stock, 7);
      assert.ok(j._id.equals(p.stockReceipt.recoveryId));
      assert.equal((await f.sold()).length, 2);
      await assert.rejects(orders.updateOrderStatus(row._id, { status: "confirmed" }), { statusCode: 503 });
      await assert.rejects(cancelPaid(f), { statusCode: 503 });
      await assert.rejects(pay(f), { statusCode: 503 });
      // Only expire this exited child's leases inside the temporary database.
      const lock = await locks.updateOne({ _id: "catalogue-import", jobId: "paid-stock-sale" },
        { $set: { until: new Date(0) } });
      assert.equal(lock.modifiedCount, 1);
      await f.R.collection.updateOne({ _id: j._id, leaseToken: j.leaseToken },
        { $set: { nextAttemptAt: new Date(0) } });
      const results = await Promise.allSettled([pay(f), pay(f)]);
      assert.ok(results.some(r => r.status === "fulfilled"));
      for (const r of results) if (r.status === "rejected") assert.equal(r.reason.statusCode, 503);
      await pay(f);
      const done = await f.read(), b = await f.product(f.b);
      assert.equal(done.stockDeducted, true);
      assert.equal(done.status, "pending");
      assert.deepEqual([b.stock, b.stockVersion, b.stockReceipt], [7, 1, undefined]);
      assert.equal((await f.sale()).status, "done");
      assert.equal((await f.sold()).length, 3);
      assert.equal((await f.product()).stock, 16);
    }, opts(45000));

    it("paid sale - a lost job close reply never repeats a deduction", async () => {
      const f = await saleCart();
      await hook(f.R.collection, "updateOne", async (write, hit, q, u) => {
        const r = await write();
        if (r.modifiedCount && u.$set?.status === "done") {
          hit();
          throw Error("TEST_LOST_SALE_REPLY");
        }
        return r;
      }, () => assert.rejects(pay(f), { statusCode: 503 }));
      assert.equal((await f.sale()).status, "done");
      assert.equal((await f.read()).stockDeducted, false);
      const p = await f.product(f.b);
      await orders.markOrderPaid(f.key._id, { cfPaymentId: "another" });
      const saved = await f.read();
      assert.ok(saved.refundRequired && saved.stockDeducted);
      assert.deepEqual(saved.duplicatePaymentIds, ["another"]);
      assert.equal((await f.sold()).length, 1);
      assert.deepEqual(await f.product(f.b), p);
    });

    it("paid sale - a receipt, an altered cart or a missing debit cannot be treated as skipped", async () => {
      const f = await saleCart();
      await Product.collection.updateOne({ _id: f.b }, { $set: { stockReceipt: null } });
      const before = await f.product(f.b);
      await assert.rejects(pay(f), { statusCode: 503 });
      assert.deepEqual(await f.product(f.b), before);
      assert.equal((await f.sale()).lines[0].phase, "pending");
      await f.edit({ "items.0.pieces": 4 });
      await assert.rejects(pay(f), { statusCode: 503 });
      assert.equal((await f.sold()).length, 0);
      assert.equal((await f.read()).stockDeducted, false);
      const g = await saleCart();
      await hook(g.R.collection, "updateOne", async (write, hit, q, u) => {
        const r = await write();
        if (r.modifiedCount && u.$set?.status === "done") {
          hit();
          await Move.collection.deleteOne({ product: g.b, type: "order_sale" });
        }
        return r;
      }, () => assert.rejects(pay(g), { statusCode: 503 }));
      await assert.rejects(pay(g), { statusCode: 503 });
      assert.equal((await g.read()).stockDeducted, false);
      assert.equal((await g.product(g.b)).stock, 7);
    });

    it("paid sale - success pinned before journal creation resumes after an import", async () => {
      const { reserveImport } = await import("../services/importGuard.js");
      const f = await saleCart();
      const lease = await reserveImport("test-import");
      try {
        await assert.rejects(pay(f), { statusCode: 503 });
        await lease.guard();
        assert.equal((await f.read()).paymentStatus, "paid");
        assert.ok((await f.read()).stockRecoveryId);
        assert.equal(await f.sale(), null);
        assert.equal((await f.product(f.b)).stock, 12);
      } finally { await lease.release(); }
      await orders.markOrderPaid(f.key._id);
      assert.equal((await f.sold()).length, 1);
      assert.equal((await f.product(f.b)).stock, 7);
      await cancelPaid(f);
      assert.equal((await f.product(f.b)).stock, 12);
      assert.equal((await paidMoves(f)).length, 1);
    });
    for (const point of ["claim", "credit", "movement", "clear"]) {
      it("paid cancellation - restart after " + point + " returns mixed lines once", async () => {
        const f = await fixture("mixed");
        await pay(f);
        assert.equal((await f.product(f.b)).stock, 7);
        await crash(uri, point, "paid", f.key._id);
        const pending = await f.read();
        assert.equal(pending.status, "cancelled");
        assert.equal(pending.paymentStatus, "paid");
        assert.equal(pending.stockRestored, false);
        assert.equal(pending.refundRequired, true);
        assert.match(pending.paidReturnKey, /^[a-f0-9]{64}$/);
        assert.equal((await Order.findById(f.key._id).lean()).paidReturnKey, undefined);
        assert.equal((await f.product()).stock, point === "claim" ? 16 : 28);
        assert.equal((await f.product(f.b)).stock, point === "claim" ? 7 : 12);
        assert.equal((await paidMoves(f)).length,
          point === "claim" ? 0 : point === "credit" ? 2 : 3);
        assert.equal(Boolean((await f.product(f.b)).stockReceipt),
          point === "credit" || point === "movement");
        const { default: Recovery } = await import("../models/StockRecovery.js");
        await Recovery.init();
        const { startStockRecoveryMaintenance } = await import("../services/stockRecoveryWorker.js");
        const worker = startStockRecoveryMaintenance();
        try {
          assert.equal((await worker.run()).state, "busy");
          const expired = await locks.updateOne({
            _id: "catalogue-import", jobId: "paid-stock-return",
          }, { $set: { until: new Date(0) } });
          assert.equal(expired.modifiedCount, 1);
          if (point === "credit") {
            const p = await f.product(f.b);
            await f.edit({ totalAmount: 101 });
            assert.equal((await worker.run()).review, 1);
            assert.deepEqual(await f.product(f.b), p);
            await f.edit({ totalAmount: 100 });
            await orders.markOrderPaid(f.key._id, { cfPaymentId: "second" });
          }
          assert.equal((await worker.run()).done, 1);
          assert.equal((await worker.run()).done, 0);
        } finally { await worker.stop(); }
        const final = await f.read();
        assert.equal(final.stockRestored, true);
        assert.equal(final.paidReturnKey, undefined);
        assert.equal(final.refundRequired, true);
        if (point === "credit") assert.match(final.paymentIssue, /DUPLICATE PAYMENT/);
        const p = await f.product(), b = await f.product(f.b);
        assert.deepEqual([p.stock, p.stockVersion, p.stockReceipt], [28, 4, undefined]);
        assert.deepEqual([b.stock, b.stockVersion, b.stockReceipt], [12, 2, undefined]);
        const moves = await paidMoves(f);
        assert.equal(moves.length, 3);
        assert.ok(moves.every(m => m.after - m.before === m.change && m.actor === "admin"));
        assert.deepEqual(moves.map(m => m.change).sort(), [1, 2, 5]);
        await Promise.all([cancelPaid(f), pay(f)]);
        assert.deepEqual(await paidMoves(f), moves);
        assert.deepEqual(await f.product(), p);
        assert.deepEqual(await f.product(f.b), b);
      }, opts(45000));
    }

    // Only seed the completed source journals. Returns use the real service,
    // order, stock receipts and movement collection.
    async function journalSale(skippedOnly = false) {
      const { default: R } = await import("../models/StockRecovery.js");
      await R.init();
      const f = await fixture("mixed");
      const skip = id();
      await Product.collection.insertOne({ _id: skip, sku: String(skip),
        name: f.number, slug: String(skip), stock: null, setConfigs: [] });
      if (skippedOnly) await orders.releaseReservation(f.key._id);
      await f.edit({ items: [...(skippedOnly ? [] : f.initial.items), { product: skip, pieces: 3 }] });
      await pay(f);
      const row = await f.read();
      if (skippedOnly) {
        const real = await R.collection.findOne({ _id: row.stockRecoveryId, type: "order_sale" });
        assert.equal(real?.lines[0].skipReason, "untracked");
        return { ...f, R, sale: real, skip, jobs: () => R.collection.find({
          orderId: f.key._id, type: "order_cancel",
        }).toArray() };
      }
      const base = { orderId: f.key._id, orderNumber: f.number, actor: "system",
        completedAt: new Date(), status: "done" };
      const sale = { ...base, _id: id(), cycleId: id(), type: "order_sale",
        note: "Order " + f.number, lines: [] };
      if (!skippedOnly) {
        const lines = async (product, type) => {
          const moves = await Move.collection.find({ product, type }).sort({ _id: 1 }).toArray();
          await Product.collection.updateOne({ _id: product }, { $set: { stockVersion: moves.length } });
          return moves.map((m, i) => ({ product, movementId: m._id, unit: m.unit,
            setId: m.setId, colour: m.colour, quantity: -m.change, appliedVersion: i + 1,
            phase: "done", ...(m.unit === "sets" ? { piecesPerSet: 4 } : {}) }));
        };
        sale.previousId = id();
        const hold = { ...base, _id: sale.previousId, cycleId: row.setReservation.cycleId,
          expectedExpiry: row.setReservedUntil, type: "order_reserve",
          note: "Held for " + f.number, lines: await lines(f.a, "order_reserve") };
        sale.lines = await lines(f.b, "order_sale");
        assert.equal(hold.lines.length, 2);
        assert.equal(sale.lines.length, 1);
        await R.collection.insertOne(hold);
      }
      sale.lines.push({ product: skip, movementId: id(), unit: "pieces", setId: "", colour: "",
        quantity: 3, phase: "skipped", skipReason: "untracked" });
      // This fixture simulates the older linked reservation and sale journals.
      // Replace only its own completed synthetic piece journal before the test.
      const replaced = await R.collection.deleteOne({ _id: row.stockRecoveryId,
        orderId: f.key._id, type: "order_sale", status: "done", completedAt: { $type: "date" } });
      assert.equal(replaced.deletedCount, 1);
      await R.collection.insertOne(sale);
      await f.edit({ stockRecoveryId: sale._id });
      return { ...f, R, sale, skip, jobs: () => R.collection.find({
        orderId: f.key._id, type: "order_cancel",
      }).toArray() };
    }

    for (const phase of ["claim", "credit"]) {
      it("journal cancellation - resume a worker exit after " + phase, async () => {
        const f = await journalSale();
        await crash(uri, phase, "paid", f.key._id);
        const row = await f.read(), b = await f.product(f.b);
        assert.equal(row.status, "cancelled");
        assert.equal(row.refundRequired, true);
        assert.equal(row.stockRestored, false);
        assert.match(row.paidReturnKey, /^[a-f0-9]{64}$/);
        assert.equal((await paidMoves(f)).length, 0);
        assert.equal((await f.jobs()).length, phase === "claim" ? 0 : 1);
        assert.equal(b.stock, phase === "claim" ? 7 : 12);
        const { startStockRecoveryMaintenance, recoverStockReturn } =
          await import("../services/stockRecoveryWorker.js");
        const worker = startStockRecoveryMaintenance();
        try {
          assert.equal((await worker.run()).state, "busy");
          await locks.updateOne({ _id: "catalogue-import", jobId: "paid-stock-return" },
            { $set: { until: new Date(0) } });
          if (phase === "credit") {
            const [j] = await f.jobs();
            assert.ok(j._id.equals(row.stockRecoveryId) && j._id.equals(b.stockReceipt.recoveryId));
            assert.equal((await worker.run()).done, 0);
            await f.R.collection.updateOne({ _id: j._id, leaseToken: j.leaseToken },
              { $set: { nextAttemptAt: new Date(0) } });
            assert.equal((await recoverStockReturn(j._id)).status, "unclaimed");
            assert.deepEqual(await f.product(f.b), b);
          } else {
            await f.edit({ totalAmount: 101 });
            assert.equal((await worker.run()).review, 1);
            assert.equal((await f.jobs()).length, 0);
            assert.deepEqual(await f.product(f.b), b);
            await f.edit({ totalAmount: 100 });
          }
          assert.equal((await worker.run()).done, 1);
          assert.equal((await worker.run()).done, 0);
        } finally { await worker.stop(); }
        const final = await f.read(), p = await f.product(), piece = await f.product(f.b);
        assert.deepEqual([final.refundRequired, final.stockRestored, final.paidReturnKey],
          [true, true, undefined]);
        assert.deepEqual([p.stock, p.stockVersion, p.stockReceipt], [28, 4, undefined]);
        assert.deepEqual([piece.stock, piece.stockVersion, piece.stockReceipt], [12, 2, undefined]);
        assert.equal((await f.product(f.skip)).stock, null);
        const jobs = await f.jobs(), j = jobs[0], moves = await paidMoves(f);
        assert.equal(jobs.length, 1);
        assert.ok(j.previousId.equals(f.sale._id) && j._id.equals(final.stockRecoveryId));
        assert.equal(j.status, "done");
        assert.deepEqual(moves.map(m => m.change).sort(), [1, 2, 5]);
        await cancelPaid(f);
        assert.deepEqual(await paidMoves(f), moves);
        assert.deepEqual(await f.product(f.b), piece);
        assert.deepEqual(await f.product(), p);
      }, opts(45000));
    }

    it("journal cancellation - lost queue and close replies reuse one job", async () => {
      const f = await journalSale();
      const lose = async (write, hit) => {
        await write();
        hit();
        throw Error("TEST_LOST_REPLY");
      };
      const retry = () => assert.rejects(cancelPaid(f), { statusCode: 503 });
      await hook(f.R.collection, "insertOne", lose, retry);
      const [queued] = await f.jobs();
      assert.ok(queued && f.sale._id.equals((await f.read()).stockRecoveryId));
      assert.equal((await paidMoves(f)).length, 0);
      await hook(Order.collection, "findOneAndUpdate", async (write, hit, q, u) =>
        u.$set?.stockRestored ? lose(write, hit) : write(), retry);
      const row = await f.read(), jobs = await f.jobs(), moves = await paidMoves(f);
      assert.equal(jobs.length, 1);
      assert.equal(jobs[0].status, "pending");
      assert.ok(queued._id.equals(row.stockRecoveryId));
      assert.equal(row.stockRestored, true);
      assert.equal(row.paidReturnKey, undefined);
      assert.equal(row.refundRequired, true);
      assert.equal(moves.length, 3);
      const { startStockRecoveryMaintenance } = await import("../services/stockRecoveryWorker.js");
      const worker = startStockRecoveryMaintenance();
      try {
        await f.R.collection.updateOne({ _id: queued._id, leaseToken: jobs[0].leaseToken },
          { $set: { nextAttemptAt: new Date(0) } });
        assert.equal((await worker.run()).done, 1);
      } finally { await worker.stop(); }
      assert.equal((await f.jobs())[0].status, "done");
      assert.deepEqual(await paidMoves(f), moves);
      assert.deepEqual([(await f.product()).stock, (await f.product(f.b)).stock], [28, 12]);
    });

    it("journal cancellation - checks later products before committing the cancellation", async () => {
      const f = await journalSale(), before = await f.read(), b = await f.product(f.b);
      await Product.collection.updateOne({ _id: f.a }, { $set: { "setConfigs.0.sizes.0.size": "XL" } });
      await assert.rejects(cancelPaid(f), { statusCode: 503 });
      assert.deepEqual(await f.read(), before);
      assert.deepEqual(await f.product(f.b), b);
      assert.equal((await f.jobs()).length, 0);
      assert.equal((await paidMoves(f)).length, 0);
    });

    it("journal cancellation - an entirely skipped sale only records the refund", async () => {
      const f = await journalSale(true), p = await f.product(f.skip);
      await cancelPaid(f);
      await cancelPaid(f);
      const row = await f.read();
      assert.deepEqual([row.status, row.paymentStatus, row.refundRequired, row.stockRestored,
        row.paidReturnKey], ["cancelled", "paid", true, true, undefined]);
      assert.ok(row.stockRecoveryId.equals(f.sale._id));
      assert.equal((await f.jobs()).length, 0);
      assert.equal((await paidMoves(f)).length, 0);
      assert.deepEqual(await f.product(f.skip), p);
    });

    it("paid cancellation - unproven piece debit or foreign receipt blocks every credit", async () => {
      const f = await fixture("mixed");
      await pay(f);
      const key = { product: f.b, type: "order_sale" };
      const debit = await Move.collection.findOne(key);
      await Move.collection.deleteOne({ _id: debit._id });
      await assert.rejects(cancelPaid(f), { statusCode: 503 });
      await Move.collection.insertOne(debit);
      await Product.collection.updateOne({ _id: f.b },
        { $set: { stockReceipt: { recoveryId: id(), movementId: id() } } });
      await assert.rejects(cancelPaid(f), { statusCode: 503 });
      const row = await f.read();
      assert.equal(row.status, "pending");
      assert.equal(row.paidReturnKey, undefined);
      assert.equal((await f.product()).stock, 16);
      assert.equal((await f.product(f.b)).stock, 7);
      assert.equal((await paidMoves(f)).length, 0);
    });

    it("paid cancellation - missing post-clear movement cannot mint replacement stock", async () => {
      const f = await fixture("multi");
      await pay(f);
      let first = true;
      await hook(Product.collection, "updateOne", async (write, hit, q, u) => {
        const r = await write();
        if (first && u.$unset?.stockReceipt && r.modifiedCount) {
          first = false;
          hit();
          throw Error("TEST_EXIT_AFTER_CLEAR");
        }
        return r;
      }, () => assert.rejects(cancelPaid(f), /TEST_EXIT_AFTER_CLEAR/));
      const [credit] = await paidMoves(f);
      await Move.collection.deleteOne({ _id: credit._id });
      await assert.rejects(cancelPaid(f), { statusCode: 503 });
      assert.equal((await f.product()).stock, 28);
      assert.equal((await f.product(f.b)).stock, 20);
      assert.equal((await f.read()).stockRestored, false);
      await Move.collection.insertOne(credit);
      await cancelPaid(f);
      assert.equal((await paidMoves(f)).length, 2);
      assert.equal((await f.product()).stock, 28);
      assert.equal((await f.product(f.b)).stock, 28);
    });

    it("paid cancellation - first close reply lost and concurrent admin retry", async () => {
      const f = await fixture();
      await pay(f);
      await hook(Order.collection, "updateOne", async (write, hit, q, u) => {
        const result = await write();
        if (u.$unset?.paidReturnKey && result.modifiedCount) {
          hit();
          throw Error("TEST_CLOSE_REPLY_LOST");
        }
        return result;
      }, async () => {
        const results = await Promise.allSettled([cancelPaid(f), cancelPaid(f)]);
        assert.ok(results.some(r => r.status === "fulfilled"));
        for (const r of results)
          if (r.status === "rejected") assert.equal(r.reason.statusCode, 409);
      });
      assert.equal((await f.read()).stockRestored, true);
      assert.equal((await f.product()).stock, 28);
      assert.equal((await paidMoves(f)).length, 1);
    });

    // Exercise the real journal on both temporary topologies. The public
    // import service retains its own standalone-only preflight.
    async function importCase(p) {
      const { acquireLease, collections, digest } = await import("../services/combinedImportStore.js");
      const { processEntry } = await import("../services/combinedImportJournal.js");
      const { buildCombinedPlan } = await import("../utils/combinedImportPlan.js");
      const store = collections(mongoose.connection.db);
      const sku = p.sku, job = { _id: String(id()), actor: "admin", direction: "import" };
      const read = () => store.products.findOne({ _id: p._id });
      const entry = { _id: job._id + ":00000", sku, state: "pending" };
      const sheet = { info: [], hiddenRows: [], warnings: [], rows: [{ row: 2, errors: [], warnings: [],
        values: { sku, name: "Suit", description: "Cotton", category: "Suits", price: "749", colour: "Red", pattern: "M1-L1-XL1-XXL1", sets: "8" } }] };
      const preview = doc => buildCombinedPlan(sheet, {
        mode: "update", overwriteStock: true, products: [doc],
      }).groups[0];
      const group = preview(p);
      const ctx = { store, job, stage: { fingerprints: [digest(p)] },
        catalogue: { current: new Map([[sku, p]]), reservedIdsBySku: new Map(),
          activeReservations: new Set() }, upload: async () => new Map() };
      await store.entries.insertOne(entry);
      const saved = () => store.entries.findOne({ _id: entry._id });
      async function run(undo = false) {
        const lease = await acquireLease(store, job._id);
        try {
          job.direction = undo ? "rollback" : "import";
          await processEntry({ ...ctx, guard: lease.guard }, await saved(), group, 0);
        } finally { await lease.release(); }
        return saved();
      }
      return { store, job, group, preview, read, saved, run };
    }

    async function importProduct() {
      const _id = id(), sku = "SW-" + ++seq;
      await Product.collection.insertOne({
        _id, sku, slug: sku.toLowerCase(), name: "Suit", description: "Cotton", price: 749,
        image: "/uploads/test.jpg", category: "Suits", stock: 20,
        setConfigs: [{ setId: "A", piecesPerSet: 4, label: "",
          sizes: ["M", "L", "XL", "XXL"].map(size => ({ size, qty: 1 })),
          colours: [{ colour: "Red", availableSets: 5 }] }], colourImages: [],
      });
      const c = await importCase(await Product.collection.findOne({ _id }));
      assert.equal(c.group.status, "will-update", JSON.stringify(c.group.rows));
      return c;
    }

    it("combined stock - a real interrupted return cannot enter an import", async () => {
      const f = await fixture(), row = await pause(f), p = await f.product();
      assert.ok(p.stockReceipt);
      const c = await importCase(p);
      assert.equal(c.group.status, "skipped-conflict");
      assert.equal(c.group.changes, null);
      assert.match(c.group.conflicts.join(), /recovery/i);
      assert.equal((await c.run()).state, "skipped");
      assert.deepEqual(await f.read(), row);
      assert.deepEqual(await f.product(), p);
      await expire();
      await closed(f);
    });

    it("combined stock - an acknowledged import resumes once and rollback advances the version", async () => {
      const c = await importProduct(), original = await c.read();
      const { prepareProduct } = await import("../services/combinedImportProducts.js");
      const metadata = prepareProduct(original, { fields: { name: "Updated" }, newSets: [],
        stockChanges: [], imageChanges: [], totalPieces: 20 }, new Map());
      assert.equal(Object.hasOwn(metadata.after, "stockVersion"), false);
      for (const stockVersion of [null, 0, -1, 1.5, Number.MAX_SAFE_INTEGER])
        assert.equal(c.preview({ ...original, stockVersion }).status, "skipped-conflict");
      await hook(c.store.products, "replaceOne", async (write, hit) => {
        assert.equal((await write()).matchedCount, 1);
        hit();
        throw Error("TEST_REPLY_LOST");
      }, () => assert.rejects(c.run(), /TEST_REPLY_LOST/));
      assert.equal((await c.saved()).state, "prepared");
      const applied = await c.read();
      assert.deepEqual([applied.stock, applied.stockVersion], [32, 1]);
      assert.equal((await c.run()).state, "completed");
      assert.deepEqual(await c.read(), applied);
      assert.equal((await c.run(true)).reverse, "completed");
      await c.run(true);
      const back = await c.read();
      assert.deepEqual([back.stock, back.stockVersion], [20, 2]);
      assert.deepEqual(back.setConfigs, original.setConfigs);
      assert.equal(await c.store.moves.countDocuments({ product: original._id }), 2);
      assert.equal(await c.store.audits.countDocuments({ entityId: String(original._id) }), 2);
    });

    it("combined stock - newer equal balances and pending receipts block rollback", async () => {
      for (const receipt of [true, false]) {
        const c = await importProduct();
        assert.equal((await c.run()).state, "completed");
        const p = await c.read();
        const patch = receipt ? { $set: { stockReceipt: { movementId: id(), recoveryId: id() } } }
          : { $inc: { stockVersion: 2 } };
        await c.store.products.updateOne({ _id: p._id }, patch);
        const current = await c.read();
        assert.equal((await c.run(true)).reverse, "skipped");
        assert.deepEqual(await c.read(), current);
        assert.equal(await c.store.moves.countDocuments({ product: p._id }), 1);
      }
    });

    it("combined stock - a receipt arriving after planning wins the final write", async () => {
      const c = await importProduct(), p = await c.read();
      const stockReceipt = { recoveryId: id(), movementId: id() };
      await hook(c.store.products, "replaceOne", async (write, hit) => {
        hit();
        await c.store.products.updateOne({ _id: p._id }, { $set: { stockReceipt } });
        return write();
      }, async () => assert.equal((await c.run()).state, "skipped"));
      assert.deepEqual(await c.read(), { ...p, stockReceipt });
      assert.equal(await c.store.moves.countDocuments({ product: p._id }), 0);
      assert.equal(await c.store.audits.countDocuments({ entityId: String(p._id) }), 0);
    });

    it("combined stock - an old prepared stock overwrite needs review before replay", async () => {
      const c = await importProduct(), p = await c.read();
      await hook(c.store.products, "replaceOne", async (write, hit) => {
        hit();
        throw Error("TEST_INTERRUPTED");
      }, () => assert.rejects(c.run(), /TEST_INTERRUPTED/));
      const e = await c.saved();
      assert.equal(e.state, "prepared");
      await c.store.entries.updateOne({ _id: e._id }, { $unset: { "forward.after.stockVersion": 1 } });
      assert.equal((await c.run()).state, "review");
      assert.deepEqual(await c.read(), p);
      assert.equal(await c.store.moves.countDocuments({ product: p._id }), 0);
    });

    const adminBody = stock => ({
      name: "Product " + ++seq, sku: "SKU-" + seq, description: "Fixture",
      image: "https://test.invalid/admin-" + seq + ".jpg", price: 150, stock,
    });

    it("product editor - tracked changes are private, attributed and retry safe", async () => {
      const admin = await import("../controllers/productController.js");
      const actor = String(id());
      async function request(body, key) {
        const res = { code: 200, status(n) { this.code = n; return this; },
          json(value) { this.value = value; } };
        const run = key ? admin.updateProduct : admin.createProduct;
        await run({ body, authUser: { role:"admin", id:actor, email: "staff@example.invalid" }, params: { id: key } }, res);
        assert.equal(res.code, key ? 200 : 201, res.value.message);
        const p = res.value.product;
        assert.equal(Object.hasOwn(p, "stockVersion"), false);
        assert.equal(Object.hasOwn(p, "stockReceipt"), false);
        return p;
      }
      const p = await request({ ...adminBody("0"), stockVersion: 90, actor: "other" });
      const key = { _id: p._id };
      assert.equal((await Product.collection.findOne(key)).stockVersion, 1);
      for (const stock of ["10", 10])
        await request({ stock, stockReceipt: {}, stockVersion: 98, actor: "other" }, p._id);
      await request({ description: "Changed" }, p._id);
      const tracked = await Product.collection.findOne(key);
      const { updateProduct } = await import("../services/productService.js");
      await assert.rejects(updateProduct(p._id, { stock: 2, updatedAt: old.toISOString() }),
        { statusCode: 409 });
      assert.equal(tracked.stockVersion, 2);
      assert.equal(tracked.stockReceipt, undefined);
      assert.equal(tracked.stock, 10);
      await request({ stock: "" }, p._id);
      const end = await Product.collection.findOne(key);
      assert.equal(end.stock, null);
      assert.equal(end.stockVersion, 3);
      const writes = await Move.find({ product: p._id, type: "manual_set" }).sort({ _id: 1 }).lean();
      assert.deepEqual(writes.map(m => [m.before, m.after, m.actor]),
        [[null, 0, actor], [0, 10, actor], [10, null, actor]]);
    });

    it("product editor - invalid counts and malformed legacy state never reset stock", async () => {
      const { createProduct, updateProduct } = await import("../services/productService.js");
      const c = Product.collection, key = { _id: id() };
      await c.insertOne({ ...key, ...adminBody(8), slug: "old-" + seq });
      const before = await c.findOne(key);
      for (const stock of [-1, "3.5", "oops", " ", false, [], Number.MAX_SAFE_INTEGER + 1]) {
        await assert.rejects(createProduct(adminBody(stock)), { statusCode: 400 });
        await assert.rejects(updateProduct(key._id, { stock }), { statusCode: 400 });
      }
      assert.deepEqual(await c.findOne(key), before);
      await updateProduct(key._id, { stock: 9 });
      const after = await c.findOne(key);
      assert.equal(after.stockVersion, 1);
      for (const fields of [{ stockVersion: null }, { stockVersion: Number.MAX_SAFE_INTEGER },
        { stockVersion: 1, stockReceipt: null }]) {
        await c.updateOne(key, { $set: fields });
        await assert.rejects(updateProduct(key._id, { stock: 12 }), { statusCode: 409 });
        assert.equal((await c.findOne(key)).stock, 9);
      }
      assert.equal(await Move.countDocuments({ product: key._id }), 1);
    });

    it("product editor - the winning revision, receipt or set conversion survives a stale save", async () => {
      const { createProduct, updateProduct } = await import("../services/productService.js");
      const c = Product.collection;
      for (const change of [{ stockVersion: 2 }, { stock: 6 }, { stockReceipt: null },
        { setConfigs: [{ setId: "B", piecesPerSet: 4, sizes: [{ size: "L", qty: 4 }],
          colours: [{ colour: "Gold", availableSets: 2 }] }] }]) {
        const p = await createProduct(adminBody(8)), key = { _id: p._id };
        let winner;
        await hook(c, "updateOne", async (write, hit, q, u) => {
          if (p._id.equals(q._id) && u.$set?.stock === 30) {
            hit();
            await c.updateOne(key, { $set: change });
            winner = await c.findOne(key);
          }
          return write();
        }, () => assert.rejects(updateProduct(p._id, { stock: 30, name: "Lost" }),
          { statusCode: 409 }));
        assert.deepEqual(await c.findOne(key), winner);
        assert.equal(await Move.countDocuments({ product: p._id }), 1);
      }
    });

    it("product editor - set and Zoho ownership survive metadata updates", async () => {
      const { createProduct, updateProduct } = await import("../services/productService.js");
      const sets = await createProduct(adminBody(8)), linked = await createProduct(adminBody(5));
      await Product.collection.updateOne({ _id: sets._id }, { $set: {
        setConfigs: [{ setId: "A", piecesPerSet: 4, sizes: [{ size: "M", qty: 4 }],
          colours: [{ colour: "Blue", availableSets: 2 }] }],
      } });
      assert.equal((await updateProduct(sets._id, { stock: 0, name: "Sets" })).stock, 8);
      const local = { ZOHO_ENABLED: "true", ZOHO_STOCK_MASTER: "true", ZOHO_CLIENT_ID: "local",
        ZOHO_CLIENT_SECRET: "local", ZOHO_REFRESH_TOKEN: "local", ZOHO_ORGANIZATION_ID: "local",
        ZOHO_PUSH_ORDERS: "false" };
      const prior = Object.keys(local).map(k => [k, process.env[k]]);
      try {
        Object.assign(process.env, local);
        await assert.rejects(createProduct(adminBody(8)), { statusCode: 409 });
        const result = await updateProduct(linked._id, { stock: 90, name: "Linked" });
        assert.equal(result.name, "Linked");
        assert.equal(result.stock, 5);
      } finally {
        for (const [k, v] of prior)
          if (v === undefined) delete process.env[k]; else process.env[k] = v;
      }
      for (const p of [sets, linked])
        assert.equal((await Product.collection.findOne({ _id: p._id })).stockVersion, 1);
    });

    it("product editor - deletion and edits preserve an active hold and interrupted return", async () => {
      const { updateProduct, deleteProduct } = await import("../services/productService.js");
      const f = await fixture();
      await assert.rejects(deleteProduct(f.a), { statusCode: 409 });
      const order = await pause(f), product = await f.product();
      assert.ok(product.stockReceipt);
      await assert.rejects(updateProduct(f.a, { sku: "NEW" }), { statusCode: 409 });
      await assert.rejects(deleteProduct(f.a), { statusCode: 409 });
      assert.deepEqual(await f.product(), product);
      assert.deepEqual(await f.read(), order);
      assert.equal(await locks.countDocuments(), 0);
      await expire();
      await closed(f);
    });

    it("product editor - deletion respects orders, open journals, leases and the final write", async () => {
      const { createProduct, deleteProduct } = await import("../services/productService.js");
      const { reserveImport } = await import("../services/importGuard.js");
      const Recovery = (await import("../models/StockRecovery.js")).default;
      const p = await createProduct(adminBody(3)), key = { _id: p._id };
      const blocked = () => assert.rejects(deleteProduct(p._id), { statusCode: 409 });
      const lease = await reserveImport("admin-test");
      try { await blocked(); await lease.guard(); } finally { await lease.release(); }
      const o = { _id: id() };
      await Order.collection.insertOne({ ...o, orderNumber: "TEST-" + seq, items: [{ product: p._id }],
        paymentStatus: "paid", status: "shipped" });
      await blocked();
      await Order.collection.updateOne(o, { $set: { status: "pending", paymentStatus: "failed",
        stockRecoveryId: id(), setReservedUntil: new Date(), setStockReserved: false } });
      await blocked();
      await Order.collection.updateOne(o, { $set: { status: "cancelled", paymentStatus: "paid",
        paidReturnKey: "pending" }, $unset: { stockRecoveryId: 1, setReservedUntil: 1 } });
      await blocked();
      await Order.collection.deleteOne(o);
      const r = { _id: id() };
      await Recovery.collection.insertOne({ ...r, type: "order_cancel", orderId: o._id,
        cycleId: id(), status: "review", lines: [{ product: p._id, movementId: id() }] });
      await blocked();
      await Recovery.collection.deleteOne(r);
      const successor = { _id: "catalogue-import", owner: "new-owner" };
      try {
        await hook(Recovery.collection, "findOne", async (write, hit) => {
          const doc = await write();
          const taken = await locks.updateOne({ _id: successor._id, jobId: "product-delete" },
            { $set: { owner: successor.owner } });
          assert.equal(taken.modifiedCount, 1);
          hit();
          return doc;
        }, blocked);
        assert.ok(await locks.findOne(successor));
      } finally { await locks.deleteOne(successor); }
      const c = Product.collection;
      for (const change of [{ stockReceipt: null }, { stockVersion: 2 }, { name: "Latest" }]) {
        await hook(c, "deleteOne", async (write, hit) => {
          hit();
          await c.updateOne(key, { $set: change });
          return write();
        }, blocked);
        assert.ok(await c.findOne(key));
        if (Object.hasOwn(change, "stockReceipt")) await c.updateOne(key, { $unset: { stockReceipt: 1 } });
      }
      assert.deepEqual(await deleteProduct(p._id), { deleted: true });
      assert.equal(await c.findOne(key), null);
      assert.equal(await locks.countDocuments(), 0);
    });

    it("inventory writers - a paused return owns its entire product", async () => {
      const { addColour, removeColour, changeColourStock } =
        await import("../services/setInventoryService.js");
      const f = await fixture();
      const order = await pause(f);
      const p = await f.product(), target = { productId: f.a, setId: "A", colour: "Blue" };
      assert.ok(p.stockReceipt);
      const before = await Move.countDocuments({ product: f.a });
      for (const change of [
        () => changeColourStock({ ...target, mode: "set", value: 0 }),
        () => changeColourStock({ ...target, mode: "adjust", value: 1 }),
        () => addColour({ ...target, colour: "Green", availableSets: 2 }),
        () => removeColour({ ...target, confirm: true }),
      ]) await assert.rejects(change(), { statusCode: 409 });
      assert.deepEqual(await f.product(), p);
      assert.deepEqual(await f.read(), order);
      assert.equal(await Move.countDocuments({ product: f.a }), before);
      await expire();
      await closed(f);
    });

    it("inventory writers - competing colour edit preserves the winning balance and movement", async () => {
      const { changeColourStock, addColour, removeColour } =
        await import("../services/setInventoryService.js");
      const f = await fixture(), c = Product.collection;
      // The journal already debited one line before these two admin writes.
      const reserved = (await f.product()).stockVersion;
      assert.equal(reserved, 1);
      const target = { productId: f.a, setId: "A", colour: "Green" };
      await addColour({ ...target, availableSets: 2 });
      assert.equal((await f.product()).stockVersion, reserved + 1);
      await c.updateOne({ _id: f.a }, { $set: { colourImages: [
        { colour: "Green", images: ["https://example.invalid/g"] },
        { colour: "Red", images: [] },
      ] } });
      let race = false;
      await hook(c, "updateOne", async (write, hit, q) => {
        if (!race && f.a.equals(q._id)) {
          race = true;
          hit();
          await changeColourStock({ ...target, mode: "adjust", value: 1 });
        }
        return write();
      }, () => assert.rejects(removeColour({ ...target, confirm: true }), { statusCode: 409 }));
      const p = await f.product();
      assert.deepEqual([p.stock, p.stockVersion, p.colourImages.length], [32, reserved + 2, 2]);
      assert.equal(p.setConfigs[0].colours[2].availableSets, 3);
      assert.equal(await Move.countDocuments({ product: f.a, colour: "Green" }), 2);
      assert.equal(await Move.countDocuments({
        product: f.a, colour: "Green", type: "colour_adjust", before: 2, after: 3,
      }), 1);
      await removeColour({ ...target, confirm: true });
      const final = await f.product();
      assert.deepEqual([final.stock, final.stockVersion, final.colourImages.map(x => x.colour)],
        [20, reserved + 3, ["Red"]]);
      assert.equal(final.setConfigs[0].colours.length, 2);
    });

    it("inventory writers - CSV and manual piece writes reject receipts and set conversion", async () => {
      const { changeStock, bulkStockFromCsv } = await import("../services/inventoryService.js");
      const f = await fixture("mixed"), c = Product.collection;
      const sku = String(f.b).toUpperCase();
      await c.updateOne({ _id: f.b }, { $set: { sku } });
      const csv = () => bulkStockFromCsv(Buffer.from("sku,delta\n" + sku + ",-2\n"));
      assert.equal((await csv()).updated, 1);
      const edit = () => changeStock({ productId: f.b, mode: "set", value: 16 });
      assert.equal((await edit()).before, 10);
      const p = await f.product(f.b);
      assert.deepEqual([p.stock, p.stockVersion], [16, 2]);
      const receipt = { movementId: id(), recoveryId: id(), type: "order_cancel",
        unit: "pieces", version: 2, before: 10, after: 16, appliedAt: new Date() };
      await hook(c, "updateOne", async (write, hit, q) => {
        if (q.$expr && f.b.equals(q._id)) {
          hit();
          await c.updateOne({ _id: f.b }, { $set: { stockReceipt: receipt } });
        }
        return write();
      }, () => assert.rejects(edit(), { statusCode: 409 }));
      assert.equal((await csv()).failed, 1);
      assert.deepEqual(await f.product(f.b), { ...p, stockReceipt: receipt });
      await c.updateOne({ _id: f.b }, { $unset: { stockReceipt: 1 } });
      const sets = (await f.product()).setConfigs;
      await hook(c, "updateOne", async (write, hit, q) => {
        if (q.$expr && f.b.equals(q._id)) {
          hit();
          await c.updateOne({ _id: f.b }, { $set: { setConfigs: sets, stock: 16 } });
        }
        return write();
      }, async () => assert.equal((await csv()).failed, 1));
      assert.deepEqual(await f.product(f.b), { ...p, setConfigs: sets, stock: 16 });
      assert.equal(await Move.countDocuments({ product: f.b }), 2);
      assert.equal(await Move.countDocuments({
        product: f.b, type: "csv_adjust", before: 12, after: 10,
      }), 1);
    });

    it("inventory writers - Zoho cannot overwrite a set, a receipt or a newer version", async () => {
      const { syncStockFromZoho } = await import("../services/zohoSyncService.js");
      const { clearTokenCache } = await import("../services/zohoService.js");
      const { changeStock } = await import("../services/inventoryService.js");
      const f = await fixture("mixed"), c = Product.collection, extra = id(), held = id(), invalid = id();
      // The mixed checkout has two reserved colours and one untouched piece product.
      const originalSets = await f.product();
      assert.equal(originalSets.stockVersion, 2);
      assert.equal((await f.product(f.b)).stockVersion, undefined);
      const sku = key => String(key).toUpperCase();
      for (const key of [f.a, f.b])
        await c.updateOne({ _id: key }, { $set: { sku: sku(key) } });
      for (const key of [extra, held, invalid])
        await c.insertOne({ _id: key, sku: sku(key), name: sku(key), slug: sku(key), stock: 7,
          ...(key === held ? { stockReceipt: null } : {}) });
      const items = [f.a, f.b, extra, held, invalid].map(key =>
        ({ sku: sku(key), item_id: String(key), available_stock: key === invalid ? "" : 19 }));
      const testEnv = { ZOHO_ENABLED: "true", ZOHO_STOCK_MASTER: "true",
        ZOHO_PUSH_ORDERS: "false", ZOHO_CLIENT_ID: "local", ZOHO_CLIENT_SECRET: "local",
        ZOHO_REFRESH_TOKEN: "local", ZOHO_ORGANIZATION_ID: "local" };
      const prior = Object.keys(testEnv).map(k => [k, process.env[k]]);
      const fetch = globalThis.fetch;
      clearTokenCache();
      globalThis.fetch = async url => {
        const path = new URL(url).pathname;
        if (path === "/oauth/v2/token") return Response.json({ access_token: "dummy", expires_in: 3600 });
        assert.ok(path.endsWith("/items"));
        await c.updateOne({ _id: f.b }, { $inc: { stockVersion: 1 } });
        return Response.json({ code: 0, items });
      };
      try {
        Object.assign(process.env, testEnv);
        await assert.rejects(changeStock({ productId: f.b, mode: "set", value: 3 }),
          { statusCode: 409 });
        const result = await syncStockFromZoho();
        assert.deepEqual([result.stockUpdated, result.skippedConcurrent], [1, 4]);
      } finally {
        globalThis.fetch = fetch;
        clearTokenCache();
        for (const [k, v] of prior) {
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        }
      }
      const values = await Promise.all([f.a, f.b, extra, held, invalid].map(key => f.product(key)));
      assert.deepEqual(values.map(p => p.stock), [16, 12, 19, 7, 7]);
      assert.deepEqual(values.map(p => p.stockVersion),
        [originalSets.stockVersion, 1, 1, undefined, undefined]);
      assert.deepEqual(values[0].setConfigs, originalSets.setConfigs);
      assert.equal(values[3].stockReceipt, null);
      assert.equal(await Move.countDocuments({
        product: { $in: [f.a, f.b, extra, held, invalid] }, type: "zoho_sync",
      }), 1);
      assert.equal(await Move.countDocuments({
        product: extra, type: "zoho_sync", before: 7, after: 19,
      }), 1);
    });

    it("checkout recovery - partial debit stays private and resumes once", async () => {
      const f = await fixture("multi", false);
      const { default: R } = await import("../models/StockRecovery.js");
      await R.init();
      const hold = () => orders.reserveForOrder(f.initial);
      await assert.rejects(hook(Product.collection, "updateOne", async (write, hit, q, u) => {
        const result = await write();
        if (result.modifiedCount && u.$set?.["stockReceipt.type"] === "order_reserve") {
          hit();
          throw Error("CHECKOUT_INTERRUPTED");
        }
        return result;
      }, hold), /CHECKOUT_INTERRUPTED/);
      assert.equal((await f.read()).setStockReserved, false);
      assert.equal((await f.product()).stock, 20);
      assert.equal((await f.product(f.b)).stock, 28);
      assert.equal((await Order.findById(f.key._id).lean()).stockRecoveryId, undefined);
      await assert.rejects(pay(f), { statusCode: 503 });
      await assert.rejects(cancelPaid(f), { statusCode: 409 });
      await assert.rejects(orders.nextPaymentAttempt(f.key._id), { statusCode: 503 });
      const { startStockRecoveryMaintenance } = await import("../services/stockRecoveryWorker.js");
      const worker = startStockRecoveryMaintenance();
      try {
        await f.edit({ totalAmount: 101 });
        assert.equal((await worker.run()).review, 1);
        assert.ok((await f.product()).stockReceipt);
        await f.edit({ totalAmount: 100 });
        assert.equal((await worker.run()).done, 1);
        assert.equal((await worker.run()).done, 0);
      } finally { await worker.stop(); }
      assert.equal((await f.read()).setStockReserved, true);
      assert.equal((await f.read()).stockRecoveryId, undefined);
      for (const product of [f.a, f.b]) {
        const p = await f.product(product);
        assert.deepEqual([p.stock, p.stockVersion, p.stockReceipt], [20, 1, undefined]);
        assert.equal(await Move.countDocuments({ product, type: "order_reserve" }), 1);
      }
    });

    it("checkout recovery - notice retries after insert or acknowledgement loss", async () => {
      const { startStockRecoveryMaintenance } = await import("../services/stockRecoveryWorker.js");
      await (await import("../models/StockRecovery.js")).default.init();
      const notices = mongoose.model("Notification").collection;
      const f = await fixture(), g = await fixture(), h = await fixture("", false);
      await cancelPaid(g);
      await h.edit({ paymentStatus: "paid", paidAt: new Date(), status: "confirmed", stockDeducted: true });
      await hook(Order.collection, "updateOne", async (write, hit, q, u) => {
        if (u.$pull?.pendingAdminNotices) { hit(); throw Error("ACK_LOST"); }
        return write();
      }, () => pay(f));
      await hook(notices, "insertOne", async (write, hit) => {
        hit(); throw Error("INSERT_LOST");
      }, async () => {
        await pay(g);
        await orders.markOrderPaid(g.key._id, { cfPaymentId: "duplicate" });
      });
      assert.deepEqual((await f.read()).pendingAdminNotices, ["paid"]);
      assert.equal((await g.read()).pendingAdminNotices.length, 2);
      assert.equal((await Order.findById(f.key._id).lean()).pendingAdminNotices, undefined);
      const worker = startStockRecoveryMaintenance();
      try { await worker.run(); await worker.run(); } finally { await worker.stop(); }
      for (const row of [f, g]) assert.deepEqual((await row.read()).pendingAdminNotices, []);
      assert.equal(await notices.countDocuments({ relatedOrderId: f.key._id, isGlobalAdmin: true }), 1);
      assert.equal(await notices.countDocuments({ relatedOrderId: g.key._id, isGlobalAdmin: true }), 2);
      assert.equal(await notices.countDocuments({ relatedOrderId: h.key._id }), 0);
    });

    it("checkout recovery - legacy CSV cannot erase a receipt or an equal-balance sale", async () => {
      const { guardBulkStockSave } = await import("../services/bulkImportStock.js");
      const f = await fixture("mixed", false);
      await Product.collection.updateOne({ _id: f.b }, { $set: {
        description: "Test", image: "test", price: 1, stockVersion: 3 } });
      const load = () => Product.findById(f.b).select("+stockVersion +stockReceipt");
      for (const update of [{ $inc: { stockVersion: 2 } }, { $set: { stockReceipt: null } }]) {
        const p = await load(), fields = { stock: 0 };
        guardBulkStockSave(p, fields);
        Object.assign(p, fields);
        await Product.collection.updateOne({ _id: f.b }, update);
        await assert.rejects(p.save(), e => ["DocumentNotFoundError", "VersionError"].includes(e.name));
        assert.equal((await f.product(f.b)).stock, 12);
      }
      const p = await load(), blank = { stock: "" };
      guardBulkStockSave(p, blank);
      assert.deepEqual(blank, {});
      await Product.collection.updateOne({ _id: f.b }, { $unset: { stockReceipt: 1 } });
      const saved = await load(), fields = { stock: 0 };
      guardBulkStockSave(saved, fields);
      Object.assign(saved, fields);
      await saved.save();
      const end = await f.product(f.b);
      assert.deepEqual([end.stock, end.stockVersion], [0, 6]);
    });

    it("checkout recovery - receipt and intervening sale fence workbook writes", async () => {
      const f = await fixture("", false);
      const sets = await import("../services/setInventoryService.js");
      const { default: Excel } = await import("exceljs");
      const book = new Excel.Workbook();
      book.addWorksheet("Set Composition").addRow(["SKU", "Set ID", "Size", "Pieces per Set"]);
      const sheet = book.addWorksheet("Colour Stock");
      sheet.addRow(["SKU", "Set ID", "Colour", "Available Sets"]);
      const sku = "TEST-" + f.number;
      await Product.collection.updateOne({ _id: f.a }, { $set: { sku } });
      sheet.addRow([sku, "A", "Red", 6]);
      const buffer = await book.xlsx.writeBuffer();
      const preview = async () => (await sets.previewImport({ buffer })).previewId;
      const commit = previewId => sets.commitImport({ previewId, overwriteExisting: true });
      const stale = await preview();
      await Product.collection.updateOne({ _id: f.a }, { $inc: { stockVersion: 2 } });
      await assert.rejects(commit(stale), { statusCode: 409 });
      const { batchId } = await commit(await preview());
      assert.equal((await f.product()).stock, 32);
      const block = { _id: f.a };
      await Product.collection.updateOne(block, { $set: { stockReceipt: null } });
      const snapshot = await f.product();
      await assert.rejects(sets.rollbackImport({ batchId }), { statusCode: 409 });
      assert.equal(await sets.deductSetLine(f.initial.items[0]), null);
      assert.equal(await sets.restoreSetLine(f.initial.items[0]), null);
      assert.deepEqual(await f.product(), snapshot);
      await Product.collection.updateOne(block, { $unset: { stockReceipt: 1 } });
      await sets.rollbackImport({ batchId });
      const restored = await f.product();
      assert.deepEqual([restored.stock, restored.stockVersion], [28, 4]);
    });

    it("unused hold - requires opt-in and the configured minimum age", async () => {
      const f = await fixture();
      process.env.STOCK_RECOVERY_TEST_ENABLED = "0";
      try { assert.equal(await expire(), 0); }
      finally { process.env.STOCK_RECOVERY_TEST_ENABLED = "1"; }
      assert.equal(await orders.expireStaleUnpaidOrders(0), 0);
      assert.deepEqual(await f.read(), f.initial);
      await f.edit({ createdAt: new Date() });
      assert.equal(await expire(), 0);
      assert.equal((await f.product()).stock, 20);
    });

    it("unused hold - active timer, mixed cart and competing sweeps", async () => {
      const f = await fixture("mixed"), plain = await f.product(f.b);
      assert.ok(f.initial.setReservedUntil > new Date());
      const counts = await Promise.all([expire(), expire(), expire()]);
      assert.equal(counts.reduce((n, x) => n + x), 1);
      await closed(f, 2);
      assert.deepEqual(await f.product(f.b), plain);
      assert.equal((await f.moves(f.b)).length, 0);
    });

    it("unused hold - rejects unproven, changed, paid or linked orders", async () => {
      const blocked = [];
      for (const fields of [{ paymentAttempt: 1 }, { paymentSessionId: "busy" },
        { paidAt: old }, { refundRequired: true }, { paymentIssue: "review" },
        { stockRecoveryId: id() }, { stockDeducted: true }, { paymentFailureReceipts: [{}] },
        { cfPaymentId: "success" }, { stockRestored: true }, { "setReservation.releaseKey": null },
        { setReservation: null }, { stockShortLines: ["x"] }, { totalAmount: 0 }]) {
        const f = await fixture();
        await f.edit(fields);
        blocked.push([f, await f.read()]);
      }
      const f = await fixture();
      await Order.collection.updateOne(f.key, { $unset: { paymentAttempt: 1 } });
      blocked.push([f, await f.read()]);
      assert.equal(await expire(), 0);
      for (const [x, before] of blocked) {
        assert.deepEqual(await x.read(), before);
        assert.equal((await x.product()).stock, 20);
        assert.equal((await x.moves()).length, 0);
      }
    });

    it("unused hold - missing, duplicate or altered debits stay pending", async () => {
      const a = await fixture(), b = await fixture(), d = await fixture();
      await Move.collection.deleteOne({ product: a.a });
      const m = await Move.collection.findOne({ product: b.a });
      await Move.collection.insertOne({ ...m, _id: id() });
      await Move.collection.updateOne({ product: d.a }, { $set: { actor: "other" } });
      assert.equal(await expire(), 0);
      for (const f of [a, b, d]) {
        assert.deepEqual(await f.read(), f.initial);
        assert.equal((await f.product()).stock, 20);
      }
    });

    it("unused hold - preflights both products before claiming", async () => {
      const a = await fixture("multi"), b = await fixture("multi");
      await Product.collection.updateOne({ _id: a.b }, { $set: { "setConfigs.0.sizes.0.size": "XL" } });
      await Product.collection.updateOne({ _id: b.b }, { $set: { stockReceipt: { recoveryId: id() } } });
      assert.equal(await expire(), 0);
      for (const f of [a, b]) {
        assert.deepEqual(await f.read(), f.initial);
        assert.equal((await f.product()).stock, 20);
        assert.equal((await f.moves()).length, 0);
      }
    });

    it("unused hold - an active importer defers cancellation", async () => {
      const { reserveImport } = await import("../services/importGuard.js");
      const f = await fixture(), lease = await reserveImport("test-import");
      try {
        assert.equal(await expire(), 0);
        await lease.guard();
        assert.deepEqual(await f.read(), f.initial);
      } finally { await lease.release(); }
      assert.equal(await expire(), 1);
      await closed(f);
    });

    for (const point of ["claim", "credit", "movement", "clear"]) {
      it("unused hold - worker exit after " + point + " and retry", async () => {
        const f = await fixture();
        await crash(uri, point);
        const o = await f.read(), p = await f.product();
        assert.equal(o.status, "cancelled");
        assert.equal(o.setStockReserved, true);
        assert.match(o.setReservation.releaseKey, /^[a-f0-9]{64}$/);
        assert.equal(p.stock, point === "claim" ? 20 : 28);
        assert.equal(Boolean(p.stockReceipt), ["credit", "movement"].includes(point));
        assert.equal((await f.moves()).length, ["movement", "clear"].includes(point) ? 1 : 0);
        assert.equal(await expire(), 0);
        assert.deepEqual(await f.read(), o);
        // Simulate expiry only on the lease left by this terminated test child.
        const changed = await locks.updateOne({ _id: "catalogue-import", jobId: "unused-hold-return" },
          { $set: { until: new Date(0) } });
        assert.equal(changed.modifiedCount, 1);
        assert.equal(await expire(), 0);
        await closed(f);
      }, opts(45000));
    }

    it("X04 preserves the stock hold if support claims the order before the expiry write", async () => {
      const f = await fixture();
      const count = await hook(Order.collection, "updateOne", async (write, hit, q, u) => {
        if (u.$set?.["setReservation.releaseKey"] && q._id.equals(f.key._id) && hit() === 1)
          await f.edit({ cancellation: { state: "requested", requestedAt: old } });
        return write();
      });
      assert.equal(count, 0);
      const order = await f.read();
      assert.equal(order.status, "pending");
      assert.equal(order.setStockReserved, true);
      assert.deepEqual(order.setReservation, f.initial.setReservation);
      assert.equal((await f.product()).stock, 20);
      assert.equal((await f.moves()).length, 0);
    });

    it("unused hold - a competing attempt or renewal wins before claim", async () => {
      const a = await fixture(), b = await fixture(), c = await fixture();
      const renewal = new Date(Date.now() + 7200000);
      await hook(Order.collection, "updateOne", async (write, hit, q, u) => {
        if (u.$set?.["setReservation.releaseKey"]) {
          hit();
          if (q._id.equals(a.key._id)) await orders.nextPaymentAttempt(q._id);
          if (q._id.equals(b.key._id)) await b.edit({ setReservedUntil: renewal });
          if (q._id.equals(c.key._id)) await c.edit({ setReservation: { cycleId: id(), startedAt: old } });
        }
        return write();
      });
      assert.equal((await a.read()).paymentAttempt, 1);
      assert.deepEqual((await b.read()).setReservedUntil, renewal);
      assert.ok(!(await c.read()).setReservation.cycleId.equals(c.initial.setReservation.cycleId));
      for (const f of [a, b, c]) {
        assert.equal((await f.read()).status, "pending");
        assert.equal((await f.product()).stock, 20);
      }
    });

    it("unused hold - payment wins before the cancellation write", async () => {
      const f = await fixture();
      const { claimVerifiedPayment } = await import("../services/stockRecoveryPayment.js");
      const result = await hook(Order.collection, "updateOne", async (write, hit, q, u) => {
        if (u.$set?.["setReservation.releaseKey"]) {
          hit();
          assert.ok(await claimVerifiedPayment(f.key._id, { cfPaymentId: "first" }));
        }
        return write();
      });
      assert.equal(result, 0);
      assert.equal((await f.read()).paymentStatus, "paid");
      assert.equal((await f.read()).status, "pending");
      assert.equal((await f.product()).stock, 20);
      assert.equal((await f.moves()).length, 0);
    });

    it("unused hold - private key blocks payment, legacy release and session until closed", async () => {
      const f = await fixture();
      await f.edit({ "setReservation.startedAt": old, setReservedUntil: new Date(+old + 1000) });
      f.initial = await f.read();
      const o = await pause(f);
      assert.equal((await Order.findById(o._id).lean()).setReservation, undefined);
      assert.ok(!JSON.stringify(await orders.getOrderById(String(o._id))).includes(o.setReservation.releaseKey));
      const doc = await Order.findById(o._id).select("+setReservation");
      assert.equal(doc.setReservation.releaseKey, o.setReservation.releaseKey);
      assert.ok(!JSON.stringify(doc).includes(o.setReservation.releaseKey));
      doc.setReservation.releaseKey = "bad";
      assert.ok(doc.validateSync()?.errors["setReservation.releaseKey"]);
      await assert.rejects(orders.markOrderPaid(o._id, { cfPaymentId: "late" }), { statusCode: 503 });
      await assert.rejects(orders.nextPaymentAttempt(o._id), { statusCode: 503 });
      await assert.rejects(orders.reserveForOrder(o), { statusCode: 409 });
      await orders.savePaymentSession(o._id, { paymentSessionId: "bad", cfOrderId: o.orderNumber });
      assert.equal(await orders.releaseReservation(o._id), false);
      assert.equal(await orders.releaseExpiredReservations(), 0);
      await orders.markOrderFailed(o._id);
      assert.deepEqual(await f.read(), o);
      await expire();
      await closed(f);
      await assert.rejects(orders.nextPaymentAttempt(o._id), { statusCode: 503 });
      await orders.savePaymentSession(o._id, { paymentSessionId: "stale", cfOrderId: o.orderNumber });
      assert.equal((await f.read()).paymentSessionId, "");
      await orders.markOrderPaid(o._id, { cfPaymentId: "late" });
      assert.equal((await f.read()).refundRequired, true);
      assert.equal((await f.read()).paymentStatus, "paid");
      assert.equal((await f.product()).stock, 28);
      assert.equal((await f.moves()).length, 1);
    });

    it("unused hold - changed key, debit, items or version blocks replay", async () => {
      const f = await fixture();
      const pending = await pause(f, "claim");
      const debit = await Move.collection.findOne({ product: f.a });
      for (const [field, changed, orig] of [
        ["setReservation.releaseKey", "a".repeat(64), pending.setReservation.releaseKey],
        ["setReservation.cycleId", id(), pending.setReservation.cycleId],
        ["items.0.setSizes.0.size", "XL", "M"], ["totalAmount", 101, 100],
      ]) {
        await f.edit({ [field]: changed });
        await expire();
        assert.equal((await f.product()).stock, 20);
        await f.edit({ [field]: orig });
      }
      await Move.collection.updateOne({ _id: debit._id }, { $set: { sku: "other" } });
      await expire();
      assert.equal((await f.product()).stock, 20);
      await Move.collection.updateOne({ _id: debit._id }, { $set: { sku: debit.sku } });
      await Product.collection.updateOne({ _id: f.a }, { $inc: { stockVersion: 2 } });
      await expire();
      assert.deepEqual(await f.read(), pending);
      assert.equal((await f.product()).stock, 20);
      assert.equal((await f.moves()).length, 0);
    });

    it("unused hold - a second product changes after the first credit", async () => {
      const f = await fixture("multi"), c = Product.collection;
      await hook(c, "updateOne", async (write, hit, q, u) => {
        if (f.b.equals(q._id) && u.$set?.["stockReceipt.movementId"] && hit() === 1) {
          await c.updateOne({ _id: f.b }, { $set: { "setConfigs.0.sizes.0.size": "XL" } });
        }
        return write();
      });
      const first = await f.product();
      assert.equal(first.stock, 28);
      assert.equal((await f.product(f.b)).stock, 20);
      assert.equal((await f.moves()).length, 1);
      assert.equal((await f.moves(f.b)).length, 0);
      await expire();
      assert.equal((await f.read()).setStockReserved, true);
      await c.updateOne({ _id: f.b }, { $set: { "setConfigs.0.sizes.0.size": "M" } });
      await expire();
      await closed(f);
      assert.deepEqual(await f.product(), first);
      assert.equal((await f.product(f.b)).stock, 28);
      assert.equal((await f.moves(f.b)).length, 1);
    });

    it("unused hold - losing a movement after receipt clearance cannot credit twice", async () => {
      const f = await fixture();
      await hook(Order.collection, "updateOne", async (write, hit, q, u) => {
        if (u.$unset?.["setReservation.releaseKey"]) { hit(); throw Error("TEST_CLOSE"); }
        return write();
      });
      assert.equal((await f.product()).stockReceipt, undefined);
      const [m] = await f.moves();
      await Move.collection.deleteOne({ _id: m._id });
      await expire();
      assert.equal((await f.product()).stock, 28);
      assert.equal((await f.product()).stockVersion, 2);
      assert.equal((await f.read()).setStockReserved, true);
      assert.equal((await f.moves()).length, 0);
    });

    it("unused hold - lost final reply does not reapply cancellation", async () => {
      const f = await fixture();
      const count = await hook(Order.collection, "updateOne", async (write, hit, q, u) => {
        const result = await write();
        if (result.modifiedCount && u.$unset?.["setReservation.releaseKey"]) {
          hit();
          throw Error("TEST_CLOSE_REPLY");
        }
        return result;
      });
      assert.equal(count, 1);
      await closed(f);
    });

    it("unused hold - a changed second version leaves the completed first credit alone", async () => {
      const f = await fixture("multi"), c = Product.collection;
      await hook(c, "updateOne", async (write, hit, q, u) => {
        if (f.b.equals(q._id) && u.$set?.["stockReceipt.movementId"] && hit() === 1)
          await c.updateOne({ _id: f.b }, { $inc: { stockVersion: 1 } });
        return write();
      });
      const first = await f.product();
      assert.equal(first.stock, 28);
      assert.equal((await f.moves()).length, 1);
      await expire();
      assert.deepEqual(await f.product(), first);
      assert.equal((await f.read()).setStockReserved, true);
      assert.equal((await f.product(f.b)).stock, 20);
      assert.equal((await f.moves(f.b)).length, 0);
    });

    it("unused hold - does not erase a mismatched product receipt or repeat its credit", async () => {
      const f = await fixture();
      const pending = await pause(f);
      await Product.collection.updateOne({ _id: f.a }, { $set: { "stockReceipt.movementId": id() } });
      const p = await f.product();
      assert.equal(p.stock, 28);
      await expire();
      assert.deepEqual(await f.read(), pending);
      assert.deepEqual(await f.product(), p);
      assert.equal((await f.moves()).length, 0);
    });

    it("unused hold - lost lease after credit preserves a successor", async () => {
      const f = await fixture(), owner = { _id: "catalogue-import", owner: "successor" };
      await hook(Product.collection, "updateOne", async (write, hit, q, u) => {
        const r = await write();
        if (r.modifiedCount && u.$set?.["stockReceipt.movementId"]) {
          hit();
          await locks.updateOne({ _id: owner._id }, { $set: { owner: owner.owner } });
        }
        return r;
      });
      assert.ok(await locks.findOne(owner));
      assert.equal((await f.moves()).length, 0);
      assert.ok((await f.product()).stockReceipt);
      await locks.deleteOne(owner);
      await expire();
      await closed(f);
    });
  });
}
