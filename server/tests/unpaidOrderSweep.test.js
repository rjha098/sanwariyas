// server/tests/unpaidOrderSweep.test.js
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { MongoMemoryServer, MongoMemoryReplSet } from "mongodb-memory-server";
import { Cashfree } from "cashfree-pg";
import Order from "../models/Order.js";
import Product from "../models/Product.js";
import Move from "../models/StockMovement.js";
import Notification from "../models/Notification.js";

const api = process.env.VITEST ? await import("vitest") : await import("node:test");
const { describe, it, beforeAll = api.before, afterAll = api.after, beforeEach } = api;
const id = () => new mongoose.Types.ObjectId();
const old = new Date("2021-01-01T00:00:00Z");
const config = {
  NODE_ENV: "test", CASHFREE_ENV: "SANDBOX", CASHFREE_APP_ID: "sweep-test",
  CASHFREE_SECRET_KEY: "cfsk_ma_test_sweep", ZOHO_ENABLED: "false",
};
let seq = 470000;
const buyers = new Map();

function row(extra = {}) {
  const number = "ORD-" + ++seq;
  const userId = id();
  buyers.set(number, String(userId));
  return {
    _id: id(), userId, orderNumber: number, invoiceNumber: "INV-" + seq,
    taxInvoiceNumber: "TEST-" + seq, status: "pending", paymentStatus: "pending",
    totalAmount: 100, items: [{ product: id(), pieces: 5, name: "test" }],
    createdAt: old, updatedAt: old, cfOrderId: number, paymentAttempt: 1,
    paymentSessionId: "s1", cfPaymentId: "", paidAt: null, setStockReserved: false,
    stockDeducted: false, stockRestored: false, stockShortLines: [],
    paymentIssue: "", refundRequired: false, duplicatePaymentIds: [], ...extra,
  };
}
const fresh = { cfOrderId: "", paymentSessionId: "", paymentAttempt: 0 };
const read = o => Order.collection.findOne({ _id: o._id });
const edit = (o, fields) => Order.collection.updateOne({ _id: o._id }, { $set: fields });
const reply = (key, status = "EXPIRED") => ({
  order_id: key, order_status: status, order_amount: "100.00", order_currency: "INR",
  customer_details: { customer_id: buyers.get(key.replace(/-R\d+$/, "")) },
});
async function product(o) {
  const _id = o.items[0].product;
  await Product.collection.insertOne({ _id, name: "test", slug: o.orderNumber,
    sku: o.orderNumber, stock: 20, stockVersion: 3 });
  return () => Product.collection.findOne({ _id });
}

for (const replica of [false, true]) {
  describe(replica ? "replica set" : "standalone", () => {
    let server, client, expire, poll, fetch, calls, original, originalList, payments;
    const saved = new Map();
    const dbName = "sweep_test_" + id();
    beforeAll(async () => {
      assert.equal(mongoose.connection.readyState, 0);
      for (const k of new Set([...Object.keys(config), ...Object.keys(process.env)])) {
        if (!Object.hasOwn(config, k) &&
            !/^(CASHFREE_|ZOHO_|VAPID_|RESEND_|MONGO_URI$|MONGODB_URI$)/i.test(k)) continue;
        saved.set(k, process.env[k]);
        delete process.env[k];
      }
      Object.assign(process.env, config);
      originalList = Cashfree.prototype.PGOrderFetchPayments;
      assert.equal(typeof originalList, "function");
      Cashfree.prototype.PGOrderFetchPayments = async key => ({ data: payments.get(key) ?? [] });
      original = Cashfree.prototype.PGFetchOrder;
      assert.equal(typeof original, "function");
      Cashfree.prototype.PGFetchOrder = async key => {
        calls.push(key);
        const data = await fetch(key);
        if (data?.order_status === "PAID" && !payments.has(key))
          payments.set(key, [{ order_id: key, cf_payment_id: "pay-" + key,
            payment_status: "SUCCESS", payment_currency: "INR", payment_amount: 100 }]);
        return { data };
      };
      ({ expireStaleUnpaidOrders: expire, reconcilePendingPayments: poll } =
        await import("../services/orderService.js"));
      server = replica ? await MongoMemoryReplSet.create({ replSet: { count: 1 } })
        : await MongoMemoryServer.create();
      const uri = server.getUri(dbName);
      assert.ok(uri.startsWith("mongodb://127.0.0.1:"));
      await mongoose.connect(uri);
      client = mongoose.connection.getClient();
      const hello = await mongoose.connection.db.admin().command({ hello: 1 });
      assert.equal(Boolean(hello.setName), replica);
      await Promise.all([Order.init(), Product.init(), Move.init(), Notification.init()]);
    }, api.beforeAll ? 90000 : { timeout: 90000 });
    afterAll(async () => {
      try {
        if (client && client === mongoose.connection.getClient()) await mongoose.disconnect();
      } finally {
        if (originalList) Cashfree.prototype.PGOrderFetchPayments = originalList;
        if (original) Cashfree.prototype.PGFetchOrder = original;
        for (const [k, v] of saved) {
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        }
        await server?.stop();
      }
    }, api.afterAll ? 45000 : { timeout: 45000 });
    beforeEach(async () => {
      assert.ok(client && client === mongoose.connection.getClient());
      assert.equal(mongoose.connection.name, dbName);
      assert.equal(mongoose.connection.host, "127.0.0.1");
      await Order.collection.deleteMany({});
      calls = [];
      payments = new Map();
      fetch = key => reply(key);
    });

    it("X04 defers a legacy cancellation request before and during expiry", async () => {
      const cancellation = { state: "requested", requestedAt: old };
      const queued = row({ ...fresh, cancellation });
      const arriving = row();
      await Order.collection.insertMany([queued, arriving]);
      fetch = async key => {
        await edit(arriving, { cancellation });
        return reply(key);
      };
      assert.equal(await expire(), 0);
      for (const item of [queued, arriving])
        assert.deepEqual(await read(item), { ...item, cancellation });
      await edit(queued, { "cancellation.state": "rejected" });
      assert.equal(await expire(), 1);
      assert.equal((await read(queued)).status, "cancelled");
      assert.equal((await read(arriving)).status, "pending");
    });

    it("X04 skips an open payment handoff and rechecks the deadline at write time", async () => {
      const future = new Date(Date.now() + 3600000);
      const busy = { dueAt: old, sessionKey: "test-owner", sessionUntil: future };
      const locked = row({ ...fresh, review: busy });
      const racing = row({ review: { dueAt: old } });
      const extended = row({ review: { dueAt: old } });
      const futureReview = row({ ...fresh, review: { dueAt: future } });
      await Order.collection.insertMany([locked, racing, extended, futureReview]);
      fetch = async key => {
        if (key === racing.cfOrderId) await edit(racing, { review: busy });
        if (key === extended.cfOrderId) await edit(extended, { "review.dueAt": future });
        return reply(key);
      };
      assert.equal(await expire(), 0);
      for (const item of [locked, racing, extended, futureReview])
        assert.equal((await read(item)).status, "pending");
      await edit(locked, { "review.sessionUntil": old });
      assert.equal(await expire(), 1);
      assert.equal((await read(locked)).status, "cancelled");
    });

    it("X04 never cancels an unchecked 501st order and advances past blocked rows", async () => {
      const list = Array.from({ length: 501 }, () => row());
      await Order.collection.insertMany(list);
      const last = list.at(-1);
      fetch = key => reply(key, key === last.cfOrderId ? "TERMINATED" : "ACTIVE");
      assert.equal(await expire(), 0);
      assert.equal(new Set(calls).size, 500);
      assert.ok(!calls.includes(last.cfOrderId));
      assert.equal((await read(last)).status, "pending");
      calls = [];
      assert.equal(await expire(), 1);
      assert.ok(calls.includes(last.cfOrderId));
      assert.equal((await read(last)).status, "cancelled");
      assert.equal(await Order.countDocuments({ status: "pending" }), 500);
    }, api.beforeAll ? 30000 : { timeout: 30000 });

    it("X04 aborts a failed candidate read before writing", async () => {
      const o = row();
      await Order.collection.insertOne(o);
      const find = Order.collection.find;
      let failed = false;
      Order.collection.find = function (...args) {
        if (!failed) { failed = true; throw new Error("selection unavailable"); }
        return find.apply(this, args);
      };
      try {
        await assert.rejects(expire(), /selection unavailable/);
      } finally { Order.collection.find = find; }
      assert.deepEqual(await read(o), o);
    });

    it("X04 isolates total and partial provider outages", async () => {
      const a = row(), b = row({ paymentStatus: "failed" });
      await Order.collection.insertMany([a, b]);
      fetch = () => { throw new Error("offline"); };
      assert.equal(await expire(), 0);
      fetch = key => {
        if (key === a.cfOrderId) throw new Error("offline");
        return reply(key);
      };
      assert.equal(await expire(), 1);
      assert.deepEqual(await read(a), a);
      assert.equal((await read(b)).status, "cancelled");
      assert.equal(await expire(), 0);
    });

    it("X04 leaves unknown provider evidence and nonterminal orders alone", async () => {
      const cases = [null, {}, { order_status: "ACTIVE" }, { order_status: "FAILED" },
        { order_status: "TERMINATION_REQUESTED" }, { order_id: "ORD-0" },
        { order_currency: "USD" }, { order_amount: 101 }, { order_amount: undefined },
        { order_currency: null }, { customer_details: { customer_id: "other" } }];
      const list = cases.map(() => row());
      await Order.collection.insertMany(list);
      fetch = key => {
        const i = list.findIndex(o => o.cfOrderId === key);
        return i < 2 ? cases[i] : { ...reply(key), ...cases[i] };
      };
      assert.equal(await expire(), 0);
      for (const o of list) assert.deepEqual(await read(o), o);
    });

    it("X04 distinguishes never started checkout from a missing session or in-flight retry", async () => {
      const a = row(fresh), b = row({ ...fresh, paymentAttempt: 1 }),
        c = row({ ...fresh, paymentSessionId: "live" }), d = row({ paymentAttempt: 2 }),
        e = row({ ...fresh, createdAt: new Date() }), f = row(fresh);
      delete f.paymentAttempt;
      const g = row({ paymentAttempt: 2 });
      g.cfOrderId += "-R2";
      await Order.collection.insertMany([a, b, c, d, e, f, g]);
      assert.equal(await expire(0), 0);
      assert.equal(calls.length, 0);
      assert.equal(await expire(), 2);
      for (const o of [a, g]) assert.equal((await read(o)).status, "cancelled");
      for (const o of [b, c, d, e, f]) assert.deepEqual(await read(o), o);
    });

    it("X04 never clears active, expired, already cancelled or recovery-owned holds", async () => {
      const held = { setStockReserved: true, setReservedUntil: old,
        setReservation: { cycleId: id(), startedAt: old } };
      const list = [row(held), row({ ...held, setReservedUntil: new Date(Date.now() + 60000) }),
        row({ ...held, status: "cancelled" }), row({ stockRecoveryId: id() }),
        row({ paymentFailureReceipts: [{ state: "pending" }] }),
        row({ paymentFailureReceipts: null }), row({ paidAt: old }),
        row({ stockRestored: true }), row({ stockDeducted: true }),
        row({ paymentIssue: "review" }), row({ refundRequired: true })];
      await Order.collection.insertMany(list);
      const stock = await product(list[2]);
      const before = await stock(), count = await Move.countDocuments();
      assert.equal(await expire(), 0);
      for (const o of list) assert.deepEqual(await read(o), o);
      assert.deepEqual(await stock(), before);
      assert.equal(await Move.countDocuments(), count);
    });

    it("X04 requires a complete set return even when the hold flag was cleared", async () => {
      const o = row(), pid = o.items[0].product;
      Object.assign(o.items[0], { setId: "A", sets: 2, piecesPerSet: 4, pieces: 8, colour: "Red" });
      o.setReservation = { cycleId: id(), startedAt: old };
      const stock = await product(o);
      await Order.collection.insertOne(o);
      const m = { product: pid, unit: "sets", setId: "A", colour: "Red" };
      await Move.collection.insertOne({ ...m, type: "order_reserve", note: "Held for " + o.orderNumber,
        before: 5, change: -2, after: 3, createdAt: old });
      assert.equal(await expire(), 0);
      assert.deepEqual(await read(o), o);
      assert.equal((await stock()).stock, 20);
      // Synthetic evidence of an independently completed legacy return.
      await Product.collection.updateOne({ _id: pid }, { $set: { stock: 28 } });
      await Move.collection.insertOne({ ...m, type: "order_release",
        note: "Hold expired (" + o.orderNumber + ")", before: 3, change: 2, after: 5,
        createdAt: new Date(+old + 1000) });
      assert.equal(await expire(), 1);
      assert.equal((await stock()).stock, 28);
      assert.equal(await Move.countDocuments({ product: pid }), 2);
    });

    it("X04 stops at a lost write reply and retry counts only remaining work", async () => {
      const a = row(), b = row();
      await Order.collection.insertMany([a,b]);
      const update = Order.collection.updateOne;
      Order.collection.updateOne = async function (...args) {
        const result = await update.apply(this, args);
        if (result.modifiedCount) throw new Error("reply lost");
        return result;
      };
      try {
        await assert.rejects(expire(), /reply lost/);
      } finally { Order.collection.updateOne = update; }
      assert.equal(await Order.countDocuments({ status: "cancelled" }), 1);
      assert.equal(await expire(), 1);
      assert.equal(await expire(), 0);
    });

    it("X04 rechecks each snapshot against concurrent writes even without timestamp changes", async () => {
      const changes = [{ paymentStatus: "paid" }, { status: "processing" },
        { cfOrderId: "ORD-7-R3" }, { paymentAttempt: 3 }, { paymentSessionId: "s2" },
        { setStockReserved: true }, { setReservedUntil: new Date() }, { stockRecoveryId: id() },
        { totalAmount: 200 }, { paymentFailureReceipts: [{ state: "pending" }] },
        { userId: id() }, { items: [] }, { createdAt: new Date() }, { paymentIssue: "manual" }];
      const list = changes.map(() => row());
      await Order.collection.insertMany(list);
      fetch = async key => {
        const i = list.findIndex(o => o.cfOrderId === key);
        await edit(list[i], changes[i]);
        return reply(key);
      };
      assert.equal(await expire(), 0);
      for (const [i, o] of list.entries()) assert.deepEqual(await read(o), { ...o, ...changes[i] });
    });

    it("X04 concurrent sweeps report one cancellation and never reopen it", async () => {
      const o = row();
      await Order.collection.insertOne(o);
      const both = await Promise.all([expire(), expire()]);
      assert.equal(both[0] + both[1], 1);
      assert.equal((await read(o)).paymentIssue, "Auto-cancelled: unpaid after 48h.");
      assert.equal(await expire(), 0);
    });

    it("7D sweep defers a pending charge and a paid order without payment identity", async () => {
      const a = row(), b = row();
      await Order.collection.insertMany([a, b]);
      payments.set(a.cfOrderId, [{ order_id: a.cfOrderId, payment_status: "PENDING" }]);
      payments.set(b.cfOrderId, []);
      fetch = key => reply(key, key === b.cfOrderId ? "PAID" : "EXPIRED");
      assert.equal(await expire(), 0);
      for (const o of [a, b]) assert.deepEqual(await read(o), o);
    });

    it("X04 rejects cross-order and cross-buyer paid replies in both jobs", async () => {
      const a = row(), b = row();
      await Order.collection.insertMany([a,b]);
      fetch = key => ({ ...reply(key, "PAID"), ...(key === a.cfOrderId
        ? { order_id: "ORD-0" } : { customer_details: { customer_id: "other" } }) });
      const result = await poll();
      assert.equal(result.paid, 0);
      assert.equal(result.unverified.length, 2);
      assert.equal(await expire(), 0);
      assert.deepEqual(await read(a), a);
      assert.deepEqual(await read(b), b);
    });

    it("X04 flags a paid amount mismatch once and preserves the review", async () => {
      const o = row();
      await Order.collection.insertOne(o);
      fetch = key => ({ ...reply(key, "PAID"), order_amount: 99 });
      assert.equal((await poll()).unverified.length, 1);
      assert.equal(await expire(), 0);
      assert.match((await read(o)).paymentIssue, /amount\/currency/);
      assert.equal(await Notification.countDocuments({ relatedOrderId: o._id }), 1);
      fetch = key => reply(key);
      assert.equal(await expire(), 0);
    });

    it("X04 a changed owner, amount or cart cannot receive a stale success", async () => {
      const list = [row(), row(), row()];
      await Order.collection.insertMany(list);
      fetch = async key => {
        const o = list.find(r => r.cfOrderId === key);
        await edit(o, [{ userId: id() }, { totalAmount: 200 }, { items: [] }][list.indexOf(o)]);
        return reply(key, "PAID");
      };
      const result = await poll();
      assert.equal(result.paid, 0);
      assert.equal(result.unverified.length, list.length);
      for (const o of list) assert.equal((await read(o)).paymentStatus, "pending");
    });

    it("X04 paid polling and expiry share the existing one-time stock claim", async () => {
      const o = row(), stock = await product(o);
      await Order.collection.insertOne(o);
      fetch = key => ({ ...reply(key, "PAID"), customer_details: { customer_id: String(o.userId) } });
      const [, cancelled] = await Promise.all([poll(), expire()]);
      assert.equal(cancelled, 0);
      assert.equal((await read(o)).paymentStatus, "paid");
      assert.equal((await stock()).stock, 15);
      assert.equal(await Move.countDocuments({ product: o.items[0].product, type: "order_sale" }), 1);
      assert.equal(await expire(), 0);
    });

    it("X04 retains a verified older success without overwriting the newer provider ID", async () => {
      const o = row(), stock = await product(o);
      await Order.collection.insertOne(o);
      fetch = async key => {
        await edit(o, { cfOrderId: key + "-R2", paymentAttempt: 2, paymentSessionId: "s2" });
        return reply(key, "PAID");
      };
      assert.equal((await poll()).paid, 1);
      const result = await read(o);
      assert.equal(result.cfOrderId, o.cfOrderId + "-R2");
      assert.equal(result.paymentStatus, "paid");
      assert.equal((await stock()).stock, 15);
    });

    it("X04 a success after cancellation triggers the existing refund path without sale", async () => {
      const o = row(), stock = await product(o);
      await Order.collection.insertOne(o);
      fetch = async key => {
        await edit(o, { status: "cancelled" });
        return reply(key, "PAID");
      };
      assert.equal(await expire(), 0);
      const saved = await read(o);
      assert.ok(saved.refundRequired && saved.paymentStatus === "paid");
      assert.equal((await stock()).stock, 20);
      assert.equal(await Move.countDocuments({ product: o.items[0].product }), 0);
    });
  });
}
