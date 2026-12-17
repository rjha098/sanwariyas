// server/tests/stockRecoveryJournalLink.test.js
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import mongoose from "mongoose";
import { MongoMemoryReplSet, MongoMemoryServer } from "mongodb-memory-server";
import { afterAll, beforeAll, beforeEach, describe, it } from "vitest";
import Order from "../models/Order.js";
import StockRecovery from "../models/StockRecovery.js";
import { openStockJournal } from "../services/stockRecoveryJournal.js";
import { linkStockRecovery } from "../services/stockRecoveryLink.js";

const id = () => new mongoose.Types.ObjectId();
const run = promisify(execFile);
const cwd = fileURLToPath(new URL("../", import.meta.url));
const lost = { code: "STOCK_LEASE_LOST" };
const conflict = { code: "STOCK_RECOVERY_CONFLICT" };

// Exit the child without releasing either lease. The database stays alive.
const worker = `
  import mongoose from "mongoose";
  import "./models/Order.js";
  import { openStockJournal } from "./services/stockRecoveryJournal.js";
  import { linkStockRecovery } from "./services/stockRecoveryLink.js";
  const [uri, before, after] = process.argv.slice(1);
  await mongoose.connect(uri, { autoIndex: false, autoCreate: false });
  const journal = await openStockJournal();
  if (!await journal.claim(before)) throw Error("First claim failed");
  await linkStockRecovery(await journal.claim(after));
  process.exit(0);
`;

for (const replica of [false, true]) {
  describe(replica ? "replica set" : "standalone", () => {
    let mongo, root, db, orders, R, journal;
    let serial = 0;

    beforeAll(async () => {
      mongo = replica
        ? await MongoMemoryReplSet.create({ replSet: { count: 1 } })
        : await MongoMemoryServer.create();
      root = await mongoose.createConnection(mongo.getUri()).asPromise();
      const hello = await root.db.admin().command({ hello: 1 });
      assert.equal(Boolean(hello.setName), replica);
    }, 120000);

    beforeEach(async () => {
      db = root.useDb("link_" + id());
      const O = db.model("Order", Order.schema);
      R = db.model("StockRecovery", StockRecovery.schema);
      await Promise.all([O.init(), R.init()]);
      orders = O.collection;
      journal = await openStockJournal(R);
    }, 30000);

    afterAll(async () => {
      try { await root?.close(); }
      finally { await mongo?.stop(); }
    }, 30000);

    async function fixture(size = 0) {
      const product = id();
      const orderNumber = "ORD-" + ++serial;
      const set = { setId: "S1", colour: "Red", piecesPerSet: size };
      const order = {
        _id: id(), orderNumber, invoiceNumber: "INV-" + serial,
        status: size ? "pending" : "confirmed",
        paymentStatus: size ? "pending" : "paid",
        paidAt: size ? null : new Date(), paymentAttempt: 0,
        stockDeducted: false, stockRestored: false,
        setStockReserved: false, stockShortLines: [],
        items: [size ? { product, ...set, sets: 2, pieces: 2 * size }
          : { product, pieces: 10 }],
      };
      await orders.insertOne(order);
      const plan = {
        orderId: order._id, orderNumber, cycleId: id(), actor: "system",
        type: size ? "order_reserve" : "order_sale",
        note: (size ? "Held for " : "Order ") + orderNumber,
        expectedExpiry: size ? new Date(Date.now() + 600000) : undefined,
        lines: [size ? { product, ...set, unit: "sets", quantity: 2 }
          : { product, unit: "pieces", quantity: 10 }],
      };
      return { order, plan, get: () => orders.findOne({ _id: order._id }) };
    }

    const link = (job) => linkStockRecovery(job, R);

    async function claim(plan) {
      const ref = await journal.begin(plan);
      const job = await journal.claim(ref._id);
      assert.ok(job);
      return job;
    }

    for (const size of [0, 4, 5]) {
      it(size ? "links " + size + "-piece sets" : "links a paid piece sale", async () => {
        const { order, plan, get } = await fixture(size);
        const job = await claim(plan);
        const linked = await link(job);
        assert.deepEqual(linked, job);
        const saved = await get();
        assert.ok(saved.updatedAt instanceof Date);
        assert.deepEqual(saved, {
          ...order, updatedAt: saved.updatedAt, stockRecoveryId: job._id,
        });
        await link(job);
        assert.deepEqual(await get(), saved);
      });
    }

    it("deduplicates submissions and grants one concurrent lease", async () => {
      const { plan } = await fixture();
      const refs = await Promise.all([journal.begin(plan), journal.begin(plan)]);
      assert.deepEqual(refs[0], refs[1]);
      const attempts = await Promise.all([journal.claimNext(), journal.claim(refs[0]._id)]);
      const owners = attempts.filter(Boolean);
      assert.equal(owners.length, 1);
      await link(owners[0]);
      const replay = await journal.begin(plan);
      assert.deepEqual(Object.keys(replay).sort(), ["_id", "status"]);
      assert.equal(await R.countDocuments(), 1);
      await assert.rejects(journal.begin({
        ...plan, lines: [{ ...plan.lines[0], quantity: 11 }],
      }), conflict);
    });

    it("rejects an old version and a parked lease", async () => {
      const { plan, get, order } = await fixture();
      const first = await claim(plan);
      const fresh = await journal.renew(first);
      await assert.rejects(link(first), lost);
      await journal.review(fresh, "TEST_REVIEW");
      await assert.rejects(link(fresh), lost);
      assert.equal(await journal.claimNext(), null);
      assert.deepEqual(await get(), order);
    });

    it("binds retry to the original movement ID", async () => {
      const { plan } = await fixture(4);
      const first = await claim(plan);
      await journal.retry(first, "TEST_RETRY", 1);
      await assert.rejects(link(first), lost);
      await wait(20);
      const fresh = await journal.claimNext();
      assert.ok(fresh && !fresh.leaseToken.equals(first.leaseToken));
      const linked = await link(fresh);
      assert.ok(linked.lines[0].movementId.equals(first.lines[0].movementId));
    });

    it("rejects incorrect set quantities before linking", async () => {
      const { plan, get, order } = await fixture(5);
      plan.lines[0].quantity++;
      await assert.rejects(link(await claim(plan)), { code: "STOCK_LINK_UNSAFE" });
      assert.deepEqual(await get(), order);
    });

    it("keeps a competing order link intact", async () => {
      const { plan, get, order } = await fixture();
      const job = await claim(plan);
      const other = id();
      await orders.updateOne({ _id: order._id }, { $set: { stockRecoveryId: other } });
      await assert.rejects(link(job), { code: "STOCK_ORDER_CHANGED" });
      assert.ok((await get()).stockRecoveryId.equals(other));
    });

    // Seed a completed debit. This fixture does not apply inventory changes.
    async function debit(size) {
      const f = await fixture(size);
      const job = await link(await claim(f.plan));
      const saved = await R.findById(job._id);
      saved.lines[0].phase = "done";
      saved.lines[0].appliedVersion = 1;
      saved.status = "done";
      saved.completedAt = new Date();
      saved.leaseToken = undefined;
      await saved.save();
      const flags = size
        ? { setStockReserved: true, setReservedUntil: f.plan.expectedExpiry,
            paymentStatus: "failed" }
        : { stockDeducted: true, status: "cancelled" };
      await orders.updateOne({ _id: f.order._id }, { $set: flags });
      const credit = {
        ...f.plan, previousId: job._id,
        type: size ? "order_release" : "order_cancel",
        note: size ? "Payment failed (" + f.plan.orderNumber + ")"
          : "Order " + f.plan.orderNumber + " cancelled",
        actor: size ? "system" : "admin",
        lines: [{ ...f.plan.lines[0], sourceMovementId: job.lines[0].movementId }],
      };
      return { ...f, credit };
    }

    for (const size of [0, 5]) {
      it(size ? "links a failed payment release" : "links a paid cancellation", async () => {
        const { credit, get } = await debit(size);
        const before = await get();
        const job = await claim(credit);
        await link(job);
        const after = await get();
        assert.deepEqual(after, {
          ...before, updatedAt: after.updatedAt, stockRecoveryId: job._id,
        });
        const replay = await journal.begin(credit);
        assert.ok(replay._id.equals(job._id));
        assert.equal(await journal.claim(replay._id), null);
        assert.equal(await R.countDocuments(), 2);
      });
    }

    it("rejects a release after the hold was renewed", async () => {
      const { credit, get } = await debit(4);
      const job = await claim(credit);
      await orders.updateOne({ _id: credit.orderId }, {
        $set: { setReservedUntil: new Date(+credit.expectedExpiry + 60000) },
      });
      const before = await get();
      await assert.rejects(link(job), { code: "STOCK_LINK_UNSAFE" });
      assert.deepEqual(await get(), before);
    });

    it("refuses a second job using the same source movement", async () => {
      const { credit } = await debit(0);
      await journal.begin(credit);
      await assert.rejects(journal.begin({
        ...credit, orderId: id(), orderNumber: "ORD-9999", cycleId: id(),
      }), conflict);
      assert.equal(await R.countDocuments(), 2);
    });

    it("recovers both sides of a worker exit after real lease expiry", async () => {
      const a = await fixture();
      const b = await fixture(4);
      const first = await journal.begin(a.plan);
      const second = await journal.begin(b.plan);
      await run(process.execPath, [
        "--input-type=module", "-e", worker, mongo.getUri(db.name),
        String(first._id), String(second._id),
      ], { cwd, timeout: 20000 });

      assert.deepEqual(await a.get(), a.order);
      const linked = await b.get();
      assert.ok(linked.stockRecoveryId.equals(second._id));
      assert.equal(await journal.claimNext(), null);
      const old = await R.find().lean();
      assert.equal(old.length, 2);

      for (const job of old) {
        const end = Date.now() + 45000;
        let next;
        while (!next && Date.now() < end) {
          next = await journal.claim(job._id);
          if (!next) await wait(250);
        }
        assert.ok(next && next.__v > job.__v);
        assert.ok(!next.leaseToken.equals(job.leaseToken));
        await assert.rejects(link(job), lost);
        const resumed = await link(next);
        assert.ok(resumed.lines[0].movementId.equals(job.lines[0].movementId));
      }
      assert.ok((await a.get()).stockRecoveryId.equals(first._id));
      assert.deepEqual(await b.get(), linked);
      assert.equal(await R.countDocuments(), 2);
    }, 100000);
  });
}