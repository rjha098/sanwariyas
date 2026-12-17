// File ->> Server/tests/setInventoryRoutes.test.js

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import express from "express";
import mongoose from "mongoose";
import ExcelJS from "exceljs";
import { MongoMemoryServer } from "mongodb-memory-server";

process.env.AUTH_SECRET = "test-secret-for-routes";

const { default: inventoryRoutes } =
  await import("../routes/inventoryRoutes.js");
const { default: Product } = await import("../models/Product.js");
const { createAccessToken } = await import("../utils/authUtils.js");

let mem;
let server;
let base;
const admin = () => ({
  Authorization: `Bearer ${createAccessToken({ role: "admin", email: "admin@x.com", sessionId: "s" })}`,
});
const customer = () => ({
  Authorization: `Bearer ${createAccessToken({ role: "customer", email: "c@x.com", id: "661000000000000000000003", sessionId: "s" })}`,
});

beforeAll(async () => {
  mem = await MongoMemoryServer.create();
  await mongoose.connect(mem.getUri("test"));
  process.env.ADMIN_EMAIL = "admin@x.com";
  const { setAdminSession } = await import("../utils/authUtils.js");
  await setAdminSession(process.env.ADMIN_EMAIL, "s");
  await mongoose.connection.db.collection("users").insertOne({
    _id: new mongoose.Types.ObjectId("661000000000000000000003"), role: "customer",
    email: "c@x.com", isActive: true, currentSessionId: "s",
  });
  const app = express();
  app.use(express.json());
  app.use("/api/inventory", inventoryRoutes);
  await new Promise((resolve) => {
    server = app.listen(0, "127.0.0.1", resolve);
  });
  base = `http://127.0.0.1:${server.address().port}/api/inventory`;
});
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
  await mem.stop();
});

const workbookBuffer = async (sku) => {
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
  s.addRow([sku, "A", "Pink", 20, ""]);
  s.addRow([sku, "A", "Black", 8, ""]);
  return Buffer.from(await wb.xlsx.writeBuffer());
};

const upload = (buffer, name, headers) => {
  const form = new FormData();
  form.append("file", new Blob([buffer]), name);
  return fetch(`${base}/sets/import/preview`, {
    method: "POST",
    headers,
    body: form,
  });
};

describe("set inventory routes", () => {
  it("rejects missing tokens and non-admin roles on every endpoint", async () => {
    const calls = [
      ["GET", "/sets"],
      ["GET", "/sets/template"],
      ["GET", "/sets/imports"],
      ["POST", "/sets/import/commit"],
      ["POST", "/sets/imports/abc/rollback"],
      ["PATCH", "/sets/abc/stock"],
      ["POST", "/sets/abc/colours"],
      ["DELETE", "/sets/abc/colours"],
      ["PATCH", "/sets/abc/settings"],
    ];
    for (const [method, path] of calls) {
      const anon = await fetch(base + path, {
        method,
        headers: { "Content-Type": "application/json" },
        body: method === "GET" ? undefined : "{}",
      });
      expect(anon.status, `${method} ${path} anonymous`).toBe(401);
      const cust = await fetch(base + path, {
        method,
        headers: { ...customer(), "Content-Type": "application/json" },
        body: method === "GET" ? undefined : "{}",
      });
      expect(cust.status, `${method} ${path} customer`).toBe(403);
    }
    expect((await upload(Buffer.from("x"), "a.xlsx", {})).status).toBe(401);
    expect((await upload(Buffer.from("x"), "a.xlsx", customer())).status).toBe(
      403,
    );
  });

  it("serves a template with both sheets to admins", async () => {
    const res = await fetch(`${base}/sets/template`, { headers: admin() });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("spreadsheetml");
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(await res.arrayBuffer()));
    expect(wb.worksheets.map((w) => w.name)).toEqual(
      expect.arrayContaining(["Set Composition", "Colour Stock"]),
    );
    expect(
      wb.getWorksheet("Colour Stock").getRow(1).values.slice(1, 5),
    ).toEqual(["SKU", "Set ID", "Colour", "Available Sets"]);
  });

  it("previews, commits, lists, adjusts stock and blocks the legacy stock editor", async () => {
    const product = await Product.create({
      name: "Route Kurti",
      slug: "route-kurti",
      sku: "RT-1",
      description: "d",
      price: 400,
      image: "x",
    });
    const bad = await upload(Buffer.from("not excel"), "x.xlsx", admin());
    expect(bad.status).toBe(400);

    const prev = await (
      await upload(await workbookBuffer("RT-1"), "stock.xlsx", admin())
    ).json();
    expect(prev.success).toBe(true);
    expect(prev.canCommit).toBe(true);

    const commit = await fetch(`${base}/sets/import/commit`, {
      method: "POST",
      headers: { ...admin(), "Content-Type": "application/json" },
      body: JSON.stringify({ previewId: prev.previewId }),
    });
    const committed = await commit.json();
    expect(commit.status).toBe(200);
    expect(committed.batchId).toBeTruthy();

    const list = await (
      await fetch(`${base}/sets?colour=black`, { headers: admin() })
    ).json();
    expect(
      list.products[0].sets[0].colours.find((c) => c.colour === "Black"),
    ).toMatchObject({ availableSets: 8, status: "low" });

    const adj = await fetch(`${base}/sets/${product._id}/stock`, {
      method: "PATCH",
      headers: { ...admin(), "Content-Type": "application/json" },
      body: JSON.stringify({
        setId: "A",
        colour: "Black",
        mode: "adjust",
        value: "-9",
      }),
    });
    expect(adj.status).toBe(409);

    const legacy = await fetch(`${base}/${product._id}`, {
      method: "PATCH",
      headers: { ...admin(), "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "set", value: 5 }),
    });
    expect(legacy.status).toBe(409);
    expect((await Product.findById(product._id)).stock).toBe(140);

    const other = await fetch(
      `${base}/sets/imports/${committed.batchId}/rollback`,
      { method: "POST", headers: admin() },
    );
    expect(other.status).toBe(200);
  });
});
