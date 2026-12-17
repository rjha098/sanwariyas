// server/tests/stockRecoveryReturns.test.js
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";
import { MongoMemoryServer, MongoMemoryReplSet } from "mongodb-memory-server";
import Order from "../models/Order.js";
import StockMovement from "../models/StockMovement.js";
import StockRecovery from "../models/StockRecovery.js";
import { openStockJournal } from "../services/stockRecoveryJournal.js";
import { linkStockRecovery } from "../services/stockRecoveryLink.js";
import { clear } from "node:console";

const vitest = !!process.env.VITEST;
const t = vitest ? await import("vitest") : await import("node:test");
const id = () => new mongoose.Types.ObjectId();
const unsafe = { code: "STOCK_LINK_UNSAFE" };
const lost = { code: "STOCK_LEASE_LOST" };
const cwd = fileURLToPath(new URL("../", import.meta.url));

// The worker leaves two linked returns unfinished on the same temporary DB.
const worker = `
  import mongoose from "mongoose";
  import "./models/Order.js";
  import { openStockJournal } from "./services/stockRecoveryJournal.js";
  import { linkStockRecovery } from "./services/stockRecoveryLink.js";
  const [uri, ...ids] = process.argv.slice(1);
  await mongoose.connect(uri, { autoIndex: false, autoCreate: false });
  const journal = await openStockJournal();
  for (const id of ids) await linkStockRecovery(await journal.claim(id));
  process.exit(0);
`;

for (const replica of [false, true]) {
  t.describe(replica ? "replica set" : "standalone", () => {
    let mongo, db, orders, M, R, journal;
    const link = (job) => linkStockRecovery(job, R);
    const order = (o) => orders.findOne({ _id: o._id });
    const job = (ref) => R.collection.findOne({ _id: ref._id });
    const edit = (o, fields) =>
      orders.updateOne({ _id: o._id }, { $set: fields });

    async function start() {
      mongo = replica
        ? await MongoMemoryReplSet.create({ replSet: { count: 1 } })
        : await MongoMemoryServer.create();
      db = await mongoose.createConnection(mongo.getUri()).asPromise();
      assert.equal(
        !!(await db.db.admin().command({ hello: 1 })).setName,
        replica,
      );
      const O = db.model("Order", Order.schema);
      M = db.model("StockMovement", StockMovement.schema);
      R = db.model("StockRecovery", StockRecovery.schema);
      await Promise.all([O.init(), M.init(), R.init()]);
      orders = O.collection;
      journal = await openStockJournal(R);
    }

    async function stop() {
      try {
        await db?.close();
      } finally {
        await mongo?.stop();
      }
    }

    if (vitest) {
      t.beforeAll(start, 120000);
      t.afterAll(stop, 30000);
    } else {
      t.before(start, { timeout: 120000 });
      t.after(stop, { timeout: 30000 });
    }

    // Seed completed debits. No Product writes or application connection.
    async function seed(paid = false, skipOnly = false) {
      const n = String(id());
      const o = {
        _id: id(),
        orderNumber: "O-" + n,
        invoiceNumber: "I-" + n,
        status: paid ? "cancelled" : "pending",
        paymentStatus: paid ? "paid" : "failed",
        paidAt: paid ? new Date() : null,
        stockDeducted: paid,
        stockRestored: false,
        stockShortLines: [],
        setStockReserved: !skipOnly,
        items: [],
      };
      const expected = [];
      async function debit(type, items) {
        const hold = type === "order_reserve";
        const j = {
          _id: id(),
          orderId: o._id,
          orderNumber: o.orderNumber,
          type,
          note: type + " " + n,
          actor: "system",
          cycleId: id(),
          previousId: o.stockRecoveryId ?? null,
          lines: [],
          status: "done",
          completedAt: new Date(),
          nextAttemptAt: new Date(0),
        };
        if (hold) j.expectedExpiry = o.setReservedUntil = new Date(1000);
        for (const { skip, ...item } of items) {
          o.items.push(item);
          const quantity = hold ? item.sets : item.pieces;
          const line = {
            product: item.product,
            movementId: id(),
            quantity,
            unit: hold ? "sets" : "pieces",
            setId: item.setId ?? "",
            colour: item.colour ?? "",
          };
          if (hold) line.piecesPerSet = item.piecesPerSet;
          j.lines.push(line);
          if (skip) {
            Object.assign(line, { phase: "skipped", skipReason: "untracked" });
            continue;
          }
          Object.assign(line, { phase: "done", appliedVersion: 1 });
          await M.create({
            _id: line.movementId,
            product: item.product,
            type,
            note: j.note,
            actor: j.actor,
            unit: line.unit,
            setId: line.setId,
            colour: line.colour,
            before: 40,
            after: 40 - quantity,
            change: -quantity,
          });
          expected.push([
            String(line.movementId),
            String(item.product),
            line.unit,
            quantity,
            line.setId,
            line.colour,
            line.piecesPerSet,
          ]);
        }
        await R.collection.insertOne(j);
        o.stockRecoveryId = j._id;
      }
      const product = id();
      if (!skipOnly)
        await debit(
          "order_reserve",
          ["Red", "Blue"].map((colour, i) => ({
            product,
            setId: "S1",
            colour,
            piecesPerSet: 4,
            sets: 2 + i,
            pieces: 8 + 4 * i,
          })),
        );
      if (paid)
        await debit("order_sale", [
          ...(skipOnly ? [] : [{ product: id(), pieces: 10 }]),
          { product: id(), pieces: 15, skip: true },
        ]);
      await orders.insertOne(o);
      const begin = (why = paid ? "Order cancelled" : "Payment failed") =>
        journal.beginReturn(o, why);
      return { o, expected, begin };
    }

    t.it(
      "matches two colours and paid pieces to their own deductions",
      async () => {
        const { begin, expected } = await seed(true);
        const j = await link(await journal.claim((await begin())._id));
        assert.equal(j.type, "order_cancel");
        const actual = j.lines.map((l) => [
          String(l.sourceMovementId),
          String(l.product),
          l.unit,
          l.quantity,
          l.setId,
          l.colour,
          l.piecesPerSet,
        ]);
        assert.deepEqual(actual.sort(), expected.sort());
      },
    );

    t.it("creates no return for an entirely untracked sale", async () => {
      const { begin, o } = await seed(true, true);
      assert.equal(await begin(), null);
      assert.equal(await R.countDocuments({ orderId: o._id }), 1);
      assert.deepEqual(await order(o), o);
    });

    t.it("deduplicates competing expiry and failure requests", async () => {
      const { begin, o } = await seed();
      const [a, b] = await Promise.all([begin(), begin("Hold expired")]);
      assert.deepEqual(a, b);
      const first = await job(a);
      const owners = await Promise.all([
        journal.claim(a._id),
        journal.claim(b._id),
      ]);
      assert.equal(owners.filter(Boolean).length, 1);
      const again = await begin("Hold released");
      assert.deepEqual(again, a);
      assert.deepEqual(await job(a), owners.find(Boolean));
      assert.deepEqual((await job(a)).lines, first.lines);
      assert.equal(
        await R.countDocuments({ orderId: o._id, type: "order_release" }),
        1,
      );
    });

    t.it("rejects inconsistent debit history before journaling", async () => {
      const { begin, o, expected } = await seed();
      await M.updateOne({ _id: expected[0][0] }, { $set: { change: -99 } });
      await assert.rejects(begin(), { code: "STOCK_DEBIT_MISMATCH" });
      assert.equal(await R.countDocuments({ orderId: o._id }), 1);
      assert.deepEqual(await order(o), o);
    });

    t.it("rejects a stale snapshot before queueing", async () => {
      const { begin, o } = await seed();
      await edit(o, { setReservedUntil: new Date(2000) });
      await assert.rejects(begin(), { code: "STOCK_ORDER_CHANGED" });
      assert.equal(await R.countDocuments({ orderId: o._id }), 1);
    });

    t.it("refuses a renewed hold after linking", async () => {
      const { begin, o } = await seed();
      const j = await link(await journal.claim((await begin())._id));
      await edit(o, { setReservedUntil: new Date(2000) });
      const before = await order(o);
      await assert.rejects(link(j), unsafe);
      assert.deepEqual(await order(o), before);
      assert.deepEqual(await job(j), j);
    });

    t.it(
      "preserves partial progress and rejects premature final flags",
      async () => {
        const { begin, o } = await seed(true);
        const j = await link(await journal.claim((await begin())._id));
        const before = await order(o);
        await R.collection.updateOne(
          { _id: j._id },
          {
            $set: { "lines.0.phase": "recorded", "lines.0.appliedVersion": 2 },
            $inc: { __v: 1 },
          },
        );
        const fresh = await job(j);
        await assert.rejects(link(j), lost);
        assert.deepEqual(await link(fresh), fresh);
        assert.deepEqual(await order(o), before);
        await edit(o, { stockRestored: true });
        await assert.rejects(link(fresh), unsafe);
        assert.deepEqual(await job(j), fresh);
      },
    );

    async function restart() {
      const a = await seed(),
        b = await seed();
      const refs = await Promise.all([a.begin(), b.begin()]);
      const history = () => M.find().sort({ _id: 1 }).lean();
      const original = await history();
      await promisify(execFile)(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          worker,
          mongo.getUri(db.name),
          ...refs.map((r) => String(r._id)),
        ],
        { cwd, timeout: 20000 },
      );
      const old = await Promise.all(refs.map(job));
      for (const j of old) {
        assert.ok(j.leaseToken);
        assert.equal(await journal.claim(j._id), null);
      }
      await edit(a.o, {
        paymentStatus: "paid",
        paidAt: new Date(),
        stockDeducted: true,
      });
      const paid = await order(a.o),
        eligible = await order(b.o);
      assert.ok(paid.stockRecoveryId.equals(refs[0]._id));
      assert.ok(eligible.stockRecoveryId.equals(refs[1]._id));
      for (const [i, j] of old.entries()) {
        const end = Date.now() + 45000;
        let next;
        while (!next && Date.now() < end) {
          next = await journal.claim(j._id);
          if (!next) await wait(250);
        }
        assert.ok(
          next && next.__v > j.__v && !next.leaseToken.equals(j.leaseToken),
        );
        assert.deepEqual(next.lines, j.lines);
        await assert.rejects(link(j), lost);
        if (i === 0) await assert.rejects(link(next), unsafe);
        else assert.deepEqual(await link(next), next);
        assert.deepEqual(await job(j), next);
      }
      assert.deepEqual(await order(a.o), paid);
      assert.deepEqual(await order(b.o), eligible);
      assert.deepEqual(await history(), original);
    }

    const title =
      "after worker exit, rejects a late payment release and resumes its peer";
    if (vitest) t.it(title, restart, 100000);
    else t.it(title, { timeout: 100000 }, restart);
  });
}
