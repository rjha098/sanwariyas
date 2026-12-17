// server/tests/paymentFailureReplay.test.js
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHmac } from "node:crypto";
import { promisify } from "node:util";
import mongoose from "mongoose";
import { MongoMemoryServer, MongoMemoryReplSet } from "mongodb-memory-server";
import Order from "../models/Order.js";
import Product from "../models/Product.js";
import Movement from "../models/StockMovement.js";

// Node's runner also works on Windows installations missing Vite.
const api = process.env.VITEST
  ? await import("vitest")
  : await import("node:test");
const { describe, it, beforeAll = api.before, afterAll = api.after } = api;

const config = {
  NODE_ENV: "test",
  CASHFREE_ENV: "SANDBOX",
  CASHFREE_APP_ID: "file24-test",
  CASHFREE_SECRET_KEY: "cfsk_ma_file24_dummy",
  SET_RESERVATION_MINUTES: "30",
};
const id = () => new mongoose.Types.ObjectId();
let orders, handleWebhook;
let serial = 24000;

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

// A different process handles the first delivery. Kill it at the point
// the controller would acknowledge success, leaving MongoDB running.
async function loseAck(uri, event) {
  assert.ok(uri.startsWith("mongodb://127.0.0.1:"));
  const worker = `
    import mongoose from "mongoose";
    import { handleWebhook } from "./controllers/paymentController.js";
    await mongoose.connect(process.env.TEST_URI, { autoIndex: false, autoCreate: false });
    const res = {
      code: 200,
      status(code) { this.code = code; return this; },
      json(body) { if (this.code === 200 && body?.success === true) process.exit(73); },
    };
    await handleWebhook(JSON.parse(process.env.TEST_EVENT), res);
    process.exit(2);
  `;
  const env = { ...config, TEST_URI: uri, TEST_EVENT: JSON.stringify(event) };
  for (const k of ["SystemRoot", "TEMP", "TMP", "PATH", "HOME", "USERPROFILE"])
    if (process.env[k]) env[k] = process.env[k];
  await assert.rejects(
    promisify(execFile)(
      process.execPath,
      ["--input-type=module", "-e", worker],
      {
        cwd: new URL("../", import.meta.url),
        env,
        timeout: 25000,
        windowsHide: true,
      },
    ),
    { code: 73 },
  );
}

async function fixture() {
  const number = "ORD-" + ++serial;
  const product = id(),
    userId = id(),
    key = { _id: id() };
  const sizes = [{ size: "M", qty: 4 }];
  await Product.collection.insertOne({
    _id: product,
    sku: number,
    slug: number,
    name: number,
    stock: 28,
    setConfigs: [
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
    totalSets: 2,
    totalPieces: 8,
    items: [
      {
        product,
        setId: "A",
        colour: "Red",
        sets: 2,
        piecesPerSet: 4,
        pieces: 8,
        setSizes: sizes,
      },
    ],
  });
  const f = {
    number,
    product,
    userId,
    firstId: serial * 10,
    read: () => Order.collection.findOne(key),
    edit: (fields) => Order.collection.updateOne(key, { $set: fields }),
    hold: async () =>
      orders.reserveForOrder(await Order.findById(key._id).lean()),
  };
  await f.hold();
  await check(f, true, 0);
  return f;
}

// Read persisted balances, reservation flags and the complete movement history.
async function check(f, held, releases) {
  const [o, p, moves] = await Promise.all([
    f.read(),
    Product.collection.findOne({ _id: f.product }),
    Movement.collection
      .find({ product: f.product })
      .sort({ createdAt: 1, _id: 1 })
      .toArray(),
  ]);
  const colours = Object.fromEntries(
    p.setConfigs[0].colours.map((c) => [c.colour, c.availableSets]),
  );
  const state = {
    held: o.setStockReserved,
    ...colours,
    stock: p.stock,
    releases: moves.filter((m) => m.type === "order_release").length,
  };
  assert.deepEqual(
    state,
    {
      held,
      Red: held ? 3 : 5,
      Blue: 2,
      stock: held ? 20 : 28,
      releases,
    },
    "Persisted stock " + JSON.stringify(state),
  );
  if (held)
    assert.ok(
      o.setReservedUntil instanceof Date && +o.setReservedUntil > Date.now(),
    );
  else assert.ok(o.setReservedUntil == null);
  assert.equal(o.stockRestored, false);
  assert.equal(moves.length, 2 * releases + Number(held));
  for (const [i, m] of moves.entries()) {
    const reserve = i % 2 === 0;
    assert.deepEqual(
      [m.type, m.setId, m.colour, m.unit, m.before, m.after, m.change],
      reserve
        ? ["order_reserve", "A", "Red", "sets", 5, 3, -2]
        : ["order_release", "A", "Red", "sets", 3, 5, 2],
    );
  }
  return {
    expiry: o.setReservedUntil?.getTime(),
    status: o.status,
    payment: o.paymentStatus,
    paidAt: o.paidAt?.getTime(),
    deducted: o.stockDeducted,
    order: o.cfOrderId,
    attempt: o.paymentAttempt,
    session: o.paymentSessionId,
    history: moves.map((m) => [String(m._id), m.note]),
  };
}

async function renew(f, event, deliver = send) {
  await deliver(event);
  assert.equal((await check(f, false, 1)).payment, "failed");
  await f.hold();
  const renewed = await check(f, true, 1);
  assert.equal(renewed.order, f.number);
  return renewed;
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
        uri = server.getUri();
        assert.ok(uri.startsWith("mongodb://127.0.0.1:"));
        await mongoose.connect(uri);
        connected = true;
        const hello = await mongoose.connection.db
          .admin()
          .command({ hello: 1 });
        assert.equal(Boolean(hello.setName), replica);
        await Promise.all([Order.init(), Product.init(), Movement.init()]);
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

    it("control - concurrent failures on the first hold release once", async () => {
      const f = await fixture(),
        event = failure(f);
      await Promise.all([send(event), send(event), send(event)]);
      const released = await check(f, false, 1);
      assert.equal(released.payment, "failed");
      await send(event);
      assert.deepEqual(await check(f, false, 1), released);
    });

    it("control - a new payment ID on the same order releases the new hold once", async () => {
      const f = await fixture();
      await renew(f, failure(f));
      const next = failure(f, "FAILED", f.firstId + 1);
      await send(next);
      const released = await check(f, false, 2);
      assert.equal(released.payment, "failed");
      await send(next);
      assert.deepEqual(await check(f, false, 2), released);
    });

    it("control - a tampered body cannot release stock", async () => {
      const f = await fixture(),
        event = failure(f);
      const before = await check(f, true, 0);
      await send({ ...event, rawBody: event.rawBody + " " }, 400);
      assert.deepEqual(await check(f, true, 0), before);
    });

    it("control - a previous order ID cannot release the new attempt", async () => {
      const f = await fixture(),
        event = failure(f);
      await renew(f, event);
      await f.edit({
        cfOrderId: f.number + "-R2",
        paymentAttempt: 2,
        paymentSessionId: "session-2",
      });
      const before = await check(f, true, 1);
      await send(event);
      assert.deepEqual(await check(f, true, 1), before);
    });

    it("control - a late failure cannot downgrade a paid order", async () => {
      const f = await fixture(),
        event = failure(f);
      await f.edit({
        paymentStatus: "paid",
        paidAt: new Date(),
        stockDeducted: true,
      });
      const paid = await check(f, true, 0);
      await send(event);
      assert.deepEqual(await check(f, true, 0), paid);
    });

    it("control - a signed drop without optional payment details releases once", async () => {
      const f = await fixture(),
        event = failure(f, "USER_DROPPED", null);
      await send(event);
      const before = await check(f, false, 1);
      assert.equal(before.payment, "failed");
      await send(event);
      assert.deepEqual(await check(f, false, 1), before);
    });

    // These are ordinary assertions. A failure here must stay visible until fixed.
    for (const kind of ["FAILED", "USER_DROPPED"]) {
      it(
        "X01 - identical " + kind + " delivery preserves the renewed hold",
        async () => {
          const f = await fixture(),
            event = failure(f, kind);
          const before = await renew(f, event);
          await send(event);
          assert.deepEqual(await check(f, true, 1), before);
        },
      );
    }

    it("X01 - a duplicate drop without a payment ID cannot release a later hold", async () => {
      const f = await fixture(),
        event = failure(f, "USER_DROPPED", null);
      const before = await renew(f, event);
      await send(event);
      assert.deepEqual(await check(f, true, 1), before);
    });

    for (const kind of ["USER_DROPPED", "FAILED"]) {
      it("X01 no-ID - changed " + kind + " cannot release a renewed hold", async () => {
        const f = await fixture(), first = failure(f, kind, null);
        await new Promise(resolve => setTimeout(resolve, 5));
        const before = await renew(f, first);
        const row = await f.read();
        const data = JSON.parse(first.rawBody);
        // Different bytes with the old event time are stale.
        await send(sign(JSON.stringify(data, null, 1)));
        data.event_time = new Date().toISOString();
        assert.ok(Date.parse(data.event_time) >= +row.setReservation.startedAt);
        const changed = sign(JSON.stringify(data));
        assert.notEqual(first.rawBody, changed.rawBody);
        await Promise.all([send(changed, 500), send(changed, 500), send(first)]);
        assert.deepEqual(await check(f, true, 1), before);
        assert.deepEqual(await f.read(), row);
        // A distinct identified failure is still eligible.
        const next = failure(f, "FAILED", f.firstId + 1);
        await send(next);
        await send(next);
        await check(f, false, 2);
      });
    }

    it("X01 no-ID - a failure cannot lose its identifier after renewal", async () => {
      const f = await fixture();
      await renew(f, failure(f));
      await f.edit({ paymentSessionId: "session-2" });
      const before = await check(f, true, 1);
      await send(failure(f, "USER_DROPPED", null), 500);
      assert.deepEqual(await check(f, true, 1), before);
    });

    it("X01 no-ID - expiry and re-hold without receipts require review", async () => {
      const f = await fixture();
      await f.edit({ setReservedUntil: new Date(0) });
      assert.equal(await orders.releaseExpiredReservations(), 1);
      await f.hold();
      const before = await check(f, true, 1), row = await f.read();
      assert.equal(row.paymentFailureReceipts?.length ?? 0, 0);
      await send(failure(f, "USER_DROPPED", null), 500);
      assert.deepEqual(await check(f, true, 1), before);
      assert.deepEqual(await f.read(), row);
    });

    it("X01 - concurrent retries after a session change preserve the new hold", async () => {
      const f = await fixture(),
        event = failure(f);
      await renew(f, event);
      await f.edit({ paymentSessionId: "session-2" });
      const before = await check(f, true, 1);
      await Promise.all([send(event), send(event), send(event)]);
      assert.deepEqual(await check(f, true, 1), before);
    });

    it("X01 - a new signature for the old payment is still a retry", async () => {
      const f = await fixture(),
        event = failure(f);
      const before = await renew(f, event);
      const retry = sign(
        event.rawBody,
        String(Number(event.headers["x-webhook-timestamp"]) + 1),
      );
      await send(retry);
      assert.deepEqual(await check(f, true, 1), before);
    });

    it("X01 - replay after worker exit before acknowledgement preserves the new hold", async () => {
      const f = await fixture(),
        event = failure(f);
      const before = await renew(f, event, (e) => loseAck(uri, e));
      await send(event);
      assert.deepEqual(await check(f, true, 1), before);
    }, 35000);

    it("X01 - a delayed first failure cannot release a replacement hold after expiry", async () => {
      const f = await fixture(),
        old = failure(f);
      const expires = new Date(Date.now() + 2);
      await f.edit({ setReservedUntil: expires });
      await new Promise((resolve) => setTimeout(resolve, 12));
      assert.equal(await orders.releaseExpiredReservations(), 1);
      await check(f, false, 1);
      await f.hold();
      const before = await check(f, true, 1);
      await send(old);
      assert.deepEqual(await check(f, true, 1), before);
    });
  });
}
