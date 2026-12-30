// Synthetic fixtures only. No application boot, live Google, SMTP or vendor calls.
import { beforeAll, afterAll, describe, it, expect, vi } from "vitest";
import * as rolePolicy from "../config/staffAccess.js";
import { onTestFinished } from "vitest";
import { randomUUID } from "node:crypto";
import express from "express";
import cookieParser from "cookie-parser";
import mongoose from "mongoose";
import { MongoMemoryServer, MongoMemoryReplSet } from "mongodb-memory-server";
import auth from "../routes/authRoutes.js";
import User from "../models/User.js";
import Audit from "../models/AuditLog.js";
import Otp from "../models/OtpGuard.js";
import Push from "../models/PushSubscription.js";
import Wishlist from "../models/Wishlist.js";
import OrderInquiry from "../models/OrderInquiry.js";
import Inquiry from "../models/Inquiry.js";
import Order from "../models/Order.js";
import Link from "../models/OrderAccessToken.js";
import Quote from "../models/ShippingQuote.js";
import Notice from "../models/Notification.js";
import { createAccessToken, createRefreshToken, requireAuth } from "../utils/authUtils.js";
import { guardKey } from "../utils/otpGuard.js";
import { sweepAccounts, startAccountCleanup } from "../services/accountClosure.js";

const mock = vi.hoisted(() => ({ mail: vi.fn(), verify: vi.fn() }));
vi.mock("resend", () => ({ Resend: class { emails = { send: mock.mail }; } }));
vi.mock("google-auth-library", () => ({ OAuth2Client: class { verifyIdToken = mock.verify; } }));
const id = () => new mongoose.Types.ObjectId();
const days = 30 * 86400000;
const credential = { credential: "synthetic-google-token-only" };
let seq = 0;
const phone = () => "919876" + String(++seq).padStart(6, "0");
const identity = (email, sub, more = {}) => mock.verify.mockResolvedValue({
  getPayload: () => ({ email, sub, email_verified: true, exp: Math.ceil(Date.now()/1000) + 300, ...more }),
});

for (const replica of [false, true]) describe(replica ? "replica" : "standalone", () => {
  let mongo, server, base, admin, staff, db;
  const mail = new Map();
  async function seed(role = "customer", extra = {}) {
    const _id = id(), sessionId = randomUUID(), email = _id + "@example.test";
    const user = await User.create({ _id, email, phone: phone(), name: "Test Buyer", role,
      currentSessionId: sessionId, isVerified: true, googleId: randomUUID(), ...extra });
    const actor = { id: String(_id), email: user.email, sessionId, role };
    return { ...actor, _id, sub: user.googleId, token: createAccessToken(actor), cookie: createRefreshToken(actor) };
  }
  async function call(path, who, data, method = data ? "POST" : "GET") {
    const res = await fetch(base + path, { method, redirect: "error",
      headers: { "Content-Type": "application/json", ...(who?.token ? { Authorization: "Bearer " + who.token } : {}),
        ...(who?.cookie ? { Cookie: "refreshToken=" + who.cookie } : {}) },
      body: JSON.stringify(data) });
    return { status: res.status, cookie: res.headers.get("set-cookie"), data: res.status === 404 ? {} : await res.json() };
  }
  async function close(who) {
    const { status, data } = await call("/delete-account/code", who, {});
    expect(status, data.message).toBe(200);
    const res = await call("/delete-account", who, { code: mail.get(who.email), confirm: true }, "DELETE");
    expect(res.status, res.data.message).toBe(200);
    return res;
  }
  async function age(who) {
    // Only the disposable fixture advances into the past. Real audit rows stay immutable.
    expect(mongoose.connection.db).toBe(db);
    const user = await User.findById(who.id);
    const _id = new mongoose.Types.ObjectId(user.currentSessionId.split(":")[1]);
    const dueAt = new Date(Date.now() - 1);
    await Audit.collection.updateOne({ _id }, { $set: { meta: { dueAt, requestedAt: new Date(+dueAt - days) } } });
  }
  beforeAll(async () => {
    expect(process.env.NODE_ENV).toBe("test");
    expect(mongoose.connection.readyState).toBe(0);
    for (const [k,v] of Object.entries({ AUTH_SECRET: randomUUID(), GOOGLE_CLIENT_ID: "test-client",
      ADMIN_EMAIL: "owner@example.test", RESEND_API_KEY: "mock-only", ACCOUNT_CLEANUP_TEST_ENABLED: "1" }))
      vi.stubEnv(k, v);
    mock.mail.mockImplementation(async ({ to, html }) => {
      const code = html.match(/>(\d{6})</)?.[1];
      if (code) mail.set(to, code);
      return {};
    });
    mongo = replica ? await MongoMemoryReplSet.create({ replSet: { ip: "127.0.0.1", count: 1 } })
      : await MongoMemoryServer.create({ instance: { ip: "127.0.0.1" } });
    const uri = mongo.getUri("sanwariyas_closure_test_" + id());
    expect(uri).toMatch(/^mongodb:\/\/127\.0\.0\.1:/);
    await mongoose.connect(uri);
    db = mongoose.connection.db;
    await Promise.all([User, Otp, Order, Audit, Push, Wishlist, Inquiry, Quote, Notice, Link].map(m => m.createIndexes()));
    const app = express();
    app.use(express.json(), cookieParser());
    app.use((await import("../middlewares/hide500Details.js")).hide500Details);
    app.use("/inquiry",(await import("../routes/inquiryRoutes.js")).default);
    app.get("/error/:orderId",(req,res)=>res.status(500).json({message:"private",error:"private"}));
    app.use(auth);
    app.post("/order-check", requireAuth, (_req, res) => res.json({ ok: true }));
    server = await new Promise(resolve => {
      const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
    });
    base = "http://127.0.0.1:" + server.address().port;
    admin = await seed("admin");
    staff = await seed("staff");
  });
  afterAll(async () => {
    try {
      if (server) await new Promise(resolve => server.close(resolve));
      if (db && mongoose.connection.db === db) await mongoose.disconnect();
    } finally { await mongo?.stop(); vi.unstubAllEnvs(); vi.restoreAllMocks(); }
  });

  it("M5 verifies email once, M6 accepts complete numbers and denies ambiguous or suffix matches",async()=>{
    const service=await import("../services/authService.js");
    const email=id()+"@example.test",password="Synthetic-test!24",number=phone();
    await service.signupCustomer({name:"Test Buyer",email,password,phone:number});
    const row=await User.findOne({email});
    const link=mock.mail.mock.calls.at(-1)[0].html.match(/#verify=([a-f0-9]{64})/)[1];
    expect(row.isVerified).toBe(false);
    expect(row.verifyToken).not.toBe(link);
    expect((await call("/login",null,{identifier:email,password})).data.token).toBeUndefined();
    expect((await call("/verify-email",null,{token:link})).status).toBe(200);
    expect((await call("/verify-email",null,{token:link})).status).toBe(400);
    expect((await service.loginUser("+91 "+number.slice(2),password)).id).toBe(row.id);
    await expect(service.loginUser(number.slice(-6),password)).rejects.toMatchObject({statusCode:401});
    await seed("customer",{phone:number.slice(2)});
    await expect(service.loginUser(number,password)).rejects.toMatchObject({statusCode:401});
  });
  it("M7 persists opaque admin codes and consumes them only once under contention",async()=>{
    const {initiateAdminLogin,verifyAdminOtp}=await import("../services/authService.js");
    const email=process.env.ADMIN_EMAIL,key=guardKey("admin-login",email);
    await initiateAdminLogin(email);
    const code=mail.get(email);
    const row=await Otp.findOne({key});
    expect(row.codeHash).toHaveLength(64);
    expect(row.codeHash).not.toBe(code);
    await expect(initiateAdminLogin(email)).rejects.toMatchObject({statusCode:429});
    const results=await Promise.allSettled([verifyAdminOtp(email,code),verifyAdminOtp(email,code)]);
    expect(results.filter(x=>x.status==="fulfilled")).toHaveLength(1);
    expect((await Otp.findOne({key})).codeHash).toBeNull();
    await expect(verifyAdminOtp(email,code)).rejects.toMatchObject({statusCode:400});
    await Otp.updateOne({key},{$set:{lastSentAt:new Date(0)}});
    await initiateAdminLogin(email);
    await Otp.updateOne({key},{$set:{codeExpiry:new Date(0)}});
    await expect(verifyAdminOtp(email,mail.get(email))).rejects.toMatchObject({statusCode:400});
    await Otp.updateOne({key},{$set:{attempts:4}});
    await expect(verifyAdminOtp(email,"000000")).rejects.toMatchObject({statusCode:429});
  });
  it("M8 limits multipart parsing and M9 excludes URLs, credentials and raw errors",async()=>{
    const log=vi.spyOn(console,"error").mockImplementation(()=>{});
    try{
      const privateId=String(id());
      const res=await call("/error/"+privateId+"?token=private");
      expect(JSON.stringify(res.data)).not.toContain("private");
      const report=log.mock.calls.at(-1)[0];
      expect(report).not.toContain(privateId);
      expect(report).not.toContain("private");
      expect(JSON.parse(report)).toMatchObject({method:"GET",route:"/error/:orderId",operation:"response"});
      for(let i=1;i<=9;i++){
        const form=new FormData();form.append("invalid","test");
        const reply=await fetch(base+"/inquiry",{method:"POST",body:form});
        expect(reply.status).toBe(i===9?429:400);
      }
    } finally {log.mockRestore();}
  });

  it("rejects malformed, expired, unverified and unavailable Google credentials without leaking details", async () => {
    expect((await call("/google", null, { credential: {} })).status).toBe(400);
    identity("unverified@example.test", "bad", { email_verified: false });
    expect((await call("/google", null, credential)).status).toBe(400);
    identity("expired@example.test", "bad", { exp: 1 });
    expect((await call("/google", null, credential)).data.message).toMatch(/expired/);
    mock.verify.mockRejectedValueOnce(Object.assign(new Error("private provider diagnostic"), { code: "ETIMEDOUT" }));
    const result = await call("/google", null, credential);
    expect(result.status).toBe(503);
    expect(JSON.stringify(result)).not.toContain("private provider");
    expect(mock.verify).toHaveBeenCalledWith({ audience: "test-client", idToken: credential.credential });
  });
  it("retains the verified subject and rotates sessions on repeated Google logins", async () => {
    const u = await seed();
    identity(u.email.toUpperCase(), u.sub);
    const a = await call("/google", null, credential);
    expect(a.data.user.id).toBe(u.id);
    expect(a.cookie).toMatch(/HttpOnly/i);
    expect(a.cookie).toMatch(/Max-Age=604800(?:;|$)/i);
    const cookie = a.cookie.split(";")[0].split("=")[1];
    expect((await call("/session", { cookie })).data.user.id).toBe(u.id);
    const b = await call("/google", null, credential);
    expect(b.data.user.id).toBe(u.id);
    expect((await call("/session", { cookie })).status).toBe(401);
    expect((await call("/me", { token: b.data.token })).data.user).not.toHaveProperty("googleId");
  });
  it("requires password proof for a mixed-case email collision and returns the link challenge", async () => {
    const password = "Example-only!729";
    const u = await seed("customer", { password, googleId: undefined });
    identity(u.email.toUpperCase(), "linked-subject");
    const prompt = await call("/google", null, credential);
    expect(prompt.status).toBe(409);
    expect(prompt.data.code).toBe("GOOGLE_LINK_REQUIRED");
    const { linkToken } = prompt.data;
    expect((await call("/google/link-existing", null, { linkToken, password: "invalid" })).status).toBe(400);
    expect((await User.findById(u.id)).googleId).toBeUndefined();
    const result = await call("/google/link-existing", null, { linkToken, password });
    expect(result.data.user.id).toBe(u.id);
    expect((await call("/login", null, { identifier: u.email, password })).data.user.id).toBe(u.id);
    expect((await call("/google", null, credential)).data.user.id).toBe(u.id);
  });
  it("prevents identity replacement and handles concurrent account linking", async () => {
    const u = await seed("customer", { password: "Synthetic-password123", googleId: undefined });
    mock.verify.mockImplementation(async ({ idToken }) => ({ getPayload: () => ({
      sub: idToken, email: u.email, exp: Math.ceil(Date.now()/1000)+300, email_verified: true }) }));
    const attempts = await Promise.all([randomUUID(), randomUUID()].map(credential => call("/google/link", u, { credential })));
    expect(attempts.map(r => r.status).sort()).toEqual([200,409]);
    const sub = (await User.findById(u.id)).googleId;
    expect((await call("/google/link", u, { credential: randomUUID() })).status).toBe(409);
    expect((await User.findById(u.id)).googleId).toBe(sub);
  });
  it("preserves one new customer under concurrent Google profile submission", async () => {
    const email = "signup@example.test";
    identity(email, "new-subject");
    const { data } = await call("/google", null, credential);
    expect(data.needsProfile).toBe(true);
    const body = { signupToken: data.signupToken, name: "Test Buyer", phone: phone(), countryCode: "91",
      company: "Example Textiles", country: "India" };
    expect((await call("/google/complete", null, { ...body, phone: "12" })).data.errors.phone).toBeTruthy();
    const results = await Promise.all([1,2].map(() => call("/google/complete", null, body)));
    expect(results.map(r => r.status).sort(), JSON.stringify(results.map(r => r.data.message))).toEqual([201,409]);
    expect(await User.countDocuments({ email })).toBe(1);
    expect((await call("/google", null, credential)).status).toBe(200);
  });
  it("rejects staff, disabled accounts and ambiguous legacy email matches", async () => {
    const disabled = await seed("customer", { isActive: false });
    for (const u of [admin, staff, disabled]) {
      identity(u.email, u.sub);
      expect((await call("/google", null, credential)).status).toBe(403);
    }
    const u = await seed();
    await User.collection.insertOne({ email: u.email.toUpperCase(), phone: phone(), isActive: true, role: "customer" });
    identity(u.email, randomUUID());
    expect((await call("/google", null, credential)).status).toBe(409);
    const unknown = await call("/recovery/start", null, { email: randomUUID()+"@example.test" });
    for (const who of [disabled,admin,staff,u]) {
      const reply = await call("/recovery/start", null, {email:who.email});
      expect(reply).toEqual(unknown);
      expect(mail.has(who.email)).toBe(false);
    }
  });
  it("restricts deletion, enforces confirmation, cooldown and failed attempt limits", async () => {
    const u = await seed();
    expect((await call("/delete-account/code", staff, {})).status).toBe(403);
    expect((await call("/delete-account/code", null, {})).status).toBe(401);
    expect((await call("/delete-account/code", u, {})).status).toBe(200);
    expect((await call("/delete-account/code", u, {})).status).toBe(429);
    const code = mail.get(u.email);
    expect((await call("/delete-account", u, { code }, "DELETE")).status).toBe(400);
    for (let i = 0; i < 5; i++)
      expect((await call("/delete-account", u, { code: "000000", confirm: true }, "DELETE")).status).toBe(i===4 ? 429 : 400);
    expect((await call("/delete-account", u, { code, confirm: true }, "DELETE")).status).toBe(429);
    expect((await User.findById(u.id)).isActive).toBe(true);
  });
  it("rejects old deletion codes after session changes or delivery failure", async () => {
    const u = await seed();
    await call("/delete-account/code", u, {});
    identity(u.email, u.sub);
    const { data } = await call("/google", null, credential);
    expect((await call("/delete-account", data, { code: mail.get(u.email), confirm: true }, "DELETE")).status).toBe(400);
    const other = await seed();
    mock.mail.mockResolvedValueOnce({ error: { message: "not delivered" } });
    expect((await call("/delete-account/code", other, {})).status).toBe(503);
    expect((await Otp.findOne({ key: guardKey("delete", other.id) })).codeHash).toBeNull();
  });
  it("revokes cookies, bearer access, password grants, Google, push and old order links immediately", async () => {
    const u = await seed("customer", { resetTokenHash: "fixture", password: "Sample-only!12" });
    const order = id();
    await Order.collection.insertOne({ _id: order, userId: u._id, orderNumber: randomUUID(), invoiceNumber: randomUUID() });
    await Push.collection.insertOne({ userId: u._id, endpoint: randomUUID() });
    await Link.create({ order, tokenHash: randomUUID(), expiresAt: new Date(Date.now()+60000) });
    const { cookie, data } = await close(u);
    expect(cookie).toMatch(/refreshToken=;/);
    const log = await Audit.findOne({ action: "account.deletion.requested", entityId: u.id });
    expect(Date.parse(data.dueAt) - log.meta.requestedAt).toBe(days);
    expect(await Push.countDocuments({ userId: u._id })).toBe(0);
    expect(await Link.countDocuments({ order })).toBe(0);
    expect((await User.findById(u.id)).resetTokenHash).toBeNull();
    expect((await call("/order-check", u, {})).status).toBe(401);
    expect((await call("/session", u)).status).toBe(401);
    expect((await call("/login", null, { identifier: u.email, password: "Sample-only!12" })).status).toBe(401);
    identity(u.email, u.sub);
    expect((await call("/google", null, credential)).status).toBe(403);
  });
  async function challenge(u, extra={}) {
    mail.delete(u.email);
    const result=await call("/recovery/start", null, {email:u.email, ...extra});
    expect(result.status).toBe(200);
    expect(result.data.dueAt).toBeUndefined();
    await vi.waitFor(()=>expect(mail.get(u.email)).toMatch(/^\d{6}$/));
    return {email:u.email,code:mail.get(u.email)};
  }
  it("restores only once via registered email without admin, then requires fresh login", async () => {
    const u = await seed();
    await close(u);
    const body = { email: u.email };
    const proof=await challenge(u,{to:admin.email, role:"admin"});
    expect((await call("/recovery/start", null, body)).status).toBe(429);
    expect((await call("/recovery/restore", admin, body)).status).toBe(404);
    const result = await Promise.all([1,2].map(()=>call("/recovery/verify",null,proof)));
    expect(result.map(x=>x.status).sort()).toEqual([200,400]);
    expect(result.find(x=>x.status===200).cookie).toBeNull();
    expect((await call("/recovery/verify",null,proof)).status).toBe(400);
    expect((await call("/session",u)).data.user).toBeFalsy();
    expect((await call("/me", u)).status).toBe(401);
    identity(u.email, u.sub);
    expect((await call("/google", null, credential)).data.user.id).toBe(u.id);
    const logs = await Audit.find({ entityId: u.id }).lean();
    expect(logs.filter(r => r.action === "account.recovery.restored")).toHaveLength(1);
    expect(JSON.stringify(logs)).not.toContain(u.email);
  });
  it("refuses unverified email, changed ownership, stale challenges and locked recovery",async()=>{
    const u=await seed(), other=await seed();
    await close(u);
    await close(other);
    await User.updateOne({_id:other._id},{$set:{isVerified:false}});
    mail.delete(other.email);
    expect((await call("/recovery/start",null,{email:other.email})).status).toBe(200);
    const proof=await challenge(u);
    expect(mail.has(other.email)).toBe(false);
    expect((await call("/recovery/verify",null,{email:other.email,code:proof.code})).status).toBe(400);
    await User.updateOne({_id:u._id},{$set:{isVerified:false}});
    expect((await call("/recovery/verify",null,proof)).status).toBe(409);
    expect((await User.findById(u.id)).isActive).toBe(false);
    const locked=await seed();
    await close(locked);
    const valid=await challenge(locked);
    for(let i=1;i<=5;i++)
      expect((await call("/recovery/verify",null,{email:locked.email,code:"000000"})).status).toBe(i===5?429:400);
    expect((await call("/recovery/verify",null,valid)).status).toBe(429);
    expect((await User.findById(locked.id)).isActive).toBe(false);
  });
  it("rejects expired recovery codes and stale verification links", async () => {
    const u = await seed("customer", { verifyToken: "legacy", verifyExpiry: new Date(Date.now() + 60000) });
    await close(u);
    expect((await call("/verify-email?token=legacy")).status).toBe(400);
    await challenge(u);
    await Otp.updateOne({ key: guardKey("recover", u.email) }, { $set: { codeExpiry: new Date(0) } });
    expect((await call("/recovery/verify", null, { email: u.email, code: mail.get(u.email) })).status).toBe(400);
    expect((await call("/recovery/restore", admin, { email: u.email })).status).toBe(404);
    expect((await User.findById(u.id)).isActive).toBe(false);
  });
  it("blocks cleanup unless explicitly enabled on the isolated test connection", async () => {
    process.env.ACCOUNT_CLEANUP_TEST_ENABLED = "0";
    try { await expect(sweepAccounts()).rejects.toThrow(/isolated/); }
    finally { process.env.ACCOUNT_CLEANUP_TEST_ENABLED = "1"; }
    expect(await sweepAccounts()).toBe(0);
  });
  it("prevents late recovery and retains orders, unresolved work, shared files and guest data", async () => {
    const u = await seed("customer", { addresses: [{ addressLine1: "Sample Lane", city: "Jaipur", state: "Rajasthan", pincode: "302001" }] });
    const userId = u._id, body = { email: u.email };
    const order = { _id: id(), orderNumber: randomUUID(), invoiceNumber: randomUUID(), userId, status: "pending", totalAmount: 812, paymentStatus: "paid" };
    await Order.collection.insertOne(order);
    await Wishlist.collection.insertOne({ userId });
    await Notice.collection.insertOne({ recipientId: userId });
    await Quote.collection.insertMany([{ userId, status: "expired" }, { userId, orderId: order._id, status: "used" }]);
    await Inquiry.collection.insertMany([{ userId, status: "Closed" }, { userId, status: "pending" },
      { userId, status: "Closed", sampleImages: ["synthetic.png"] }, { email: u.email, status: "Closed" }]);
    await close(u);
    expect(await sweepAccounts()).toBe(0);
    const proof=await challenge(u);
    await age(u);
    expect((await call("/recovery/verify", null, proof)).status).toBe(409);
    const runs = await Promise.all([sweepAccounts(), sweepAccounts()]);
    expect(runs.sort()).toEqual([0,1]);
    expect(await sweepAccounts()).toBe(0);
    const after = await User.findById(userId).lean();
    expect(after).toMatchObject({ name:"Deleted User", isActive:false, addresses:[], currentSessionId:null });
    expect(after.googleId).toBeUndefined();
    expect(after.email).not.toBe(u.email);
    expect(await Order.collection.findOne({ _id: order._id })).toEqual(order);
    expect(await Wishlist.exists({ userId })).toBeNull();
    expect(await Notice.exists({ recipientId: userId })).toBeNull();
    expect(await Quote.countDocuments({ userId })).toBe(1);
    expect(await Inquiry.countDocuments({ userId })).toBe(2);
    expect(await Inquiry.exists({ email: u.email, userId: null })).toBeTruthy();
    expect((await Audit.findOne({ entityId: u.id, action: "account.retention.review" })).meta.inquiriesOrFiles).toBe(true);
  });
  for (const [label, general, support] of [
    ["neither", false, false], ["ordinary only", true, false],
    ["closed support only", false, true], ["both", true, true],
  ]) it("retention audit covers " + label + " without exposing messages", async () => {
    const u = await seed(), userId = u._id;
    const order = { _id: id(), userId, status: "delivered", orderNumber: randomUUID(),
      invoiceNumber: randomUUID(), paymentStatus: "paid", totalAmount: 500 };
    await Order.collection.insertOne(order);
    const thread = await OrderInquiry.create({
      customer: support ? userId : id(), order: order._id, orderNumber: order.orderNumber,
      category: "other", status: "closed", subject: "Private subject", message: "Private support message",
      fingerprint: randomUUID(), requestKeys: [randomUUID()],
    });
    if (general) await Inquiry.collection.insertOne({ userId, status: "Closed", sampleImages: ["private.png"] });
    await close(u);
    await age(u);
    try {
      process.env.ACCOUNT_ANONYMIZATION_MODE = "apply";
      process.env.ACCOUNT_ANONYMIZATION_DB = User.db.name;
      await sweepAccounts();
      const rows = await Audit.find({ entityId: u.id, action: "account.retention.review" }).lean();
      expect(rows).toHaveLength(1);
      expect(rows[0].meta).toEqual({
        request: expect.any(String), retainedOrders: true, retainedQuotes: false,
        inquiriesOrFiles: general || support, retainedGeneralInquiries: general, retainedOrderInquiries: support,
      });
      expect(await OrderInquiry.findById(thread._id).lean()).toMatchObject({
        status: "closed", customer: thread.customer, message: "Private support message",
      });
      expect(await Inquiry.countDocuments({ userId })).toBe(general ? 1 : 0);
      expect(await User.findById(userId).lean()).toMatchObject({ name: "Deleted User" });
    } finally {
      delete process.env.ACCOUNT_ANONYMIZATION_MODE;
      delete process.env.ACCOUNT_ANONYMIZATION_DB;
    }
  });

  it("open and in-progress support hold retirement until resolution", async () => {
    const u = await seed();
    const thread = await OrderInquiry.create({
      customer: u._id, order: id(), orderNumber: randomUUID(), category: "other",
      status: "open", subject: "Test", message: "Synthetic question",
      fingerprint: randomUUID(), requestKeys: [randomUUID()],
    });
    await close(u);
    await age(u);
    const review = { entityId: u.id, action: "account.retention.review" };
    try {
      process.env.ACCOUNT_ANONYMIZATION_MODE = "apply";
      process.env.ACCOUNT_ANONYMIZATION_DB = User.db.name;
      for (const status of ["open", "in_progress"]) {
        await OrderInquiry.updateOne({ _id: thread._id }, { $set: { status } });
        await sweepAccounts();
        expect((await User.findById(u._id)).email).toBe(u.email);
        expect(await Audit.exists(review)).toBeNull();
      }
      await OrderInquiry.updateOne({ _id: thread._id }, { $set: { status: "resolved" } });
      await sweepAccounts();
      expect((await Audit.findOne(review)).meta).toMatchObject({ inquiriesOrFiles: true, retainedOrderInquiries: true });
    } finally {
      delete process.env.ACCOUNT_ANONYMIZATION_MODE;
      delete process.env.ACCOUNT_ANONYMIZATION_DB;
    }
  });

  it("retries a crashed claim automatically, never starting a duplicate while leased", async () => {
    const u = await seed();
    await close(u);
    await age(u);
    vi.spyOn(Wishlist, "deleteMany").mockRejectedValueOnce(new Error("synthetic interruption"));
    await expect(sweepAccounts()).rejects.toThrow(/retry/);
    vi.restoreAllMocks();
    expect(await sweepAccounts()).toBe(0);
    const user = await User.findById(u.id);
    const expired = user.currentSessionId.replace(/:\d+:/, ":1:");
    await User.updateOne({ _id: u._id }, { $set: { currentSessionId: expired } });
    const stop = startAccountCleanup();
    try {
      await vi.waitFor(async () => expect((await User.findById(u.id)).name).toBe("Deleted User"), { timeout: 5000 });
    } finally { stop(); }
  });
  it("dry-run is read-only and apply needs the exact DB, a due claim and no open case",async()=>{
    const u=await seed();
    await close(u);
    await age(u);
    const before=await User.findById(u._id).lean();
    try{
      process.env.ACCOUNT_ANONYMIZATION_MODE="dry-run";
      expect(await sweepAccounts()).toBeGreaterThanOrEqual(1);
      expect(await User.findById(u._id).lean()).toEqual(before);
      process.env.ACCOUNT_ANONYMIZATION_MODE="apply";
      await expect(sweepAccounts()).rejects.toThrow(/disabled/);
      process.env.ACCOUNT_ANONYMIZATION_DB=User.db.name;
      await Inquiry.collection.insertOne({userId:u._id,status:"pending"});
      await sweepAccounts();
      expect((await User.findById(u._id)).email).toBe(before.email);
      await Inquiry.deleteOne({userId:u._id});
      await sweepAccounts();
      expect((await User.findById(u._id)).name).toBe("Deleted User");
    } finally {delete process.env.ACCOUNT_ANONYMIZATION_MODE;delete process.env.ACCOUNT_ANONYMIZATION_DB;}
  });

  for(const scenario of ["unpaid","review","refunded"]) it("final batch retirement after "+scenario+" with no open work",async()=>{
    const u=await seed();
    await close(u);
    await age(u);
    const orderNumber=randomUUID(),userId=u._id;
    const paid=scenario==="refunded";
    const paymentIssue=paid?"REFUND REQUIRED: order was cancelled after payment — refund in Cashfree dashboard.":
      scenario==="unpaid"?"Auto-cancelled: unpaid after 48h.":"Auto-cancelled: review or payment deadline passed.";
    const row={_id:id(),userId,orderNumber,status:"cancelled",invoiceNumber:randomUUID(),paymentIssue,
      totalAmount:1000,paymentStatus:paid?"paid":"failed",refundRequired:false,
      stockDeducted:paid,stockRestored:paid,setStockReserved:false,duplicatePaymentIds:[],
      ...(paid?{cfPaymentId:"p1",refundHistory:[{verified:[{status:"SUCCESS",reference:"verified",currency:"INR",amount:1000}],
        action:"refund.resolved",order:orderNumber,at:new Date(),actor:"admin",extraPayments:[],priorIssue:paymentIssue}]}:{})};
    await Order.collection.insertOne(row);
    try {
      process.env.ACCOUNT_ANONYMIZATION_MODE="apply";
      process.env.ACCOUNT_ANONYMIZATION_DB=User.db.name;
      for(const changes of [{refundRequired:true},{setStockReserved:true},{paymentIssue:paymentIssue+" Review pending."},
          paid?{"refundHistory.0.verified.0.amount":999}:{cfPaymentId:"unexpected"}]){
        await Order.collection.updateOne({_id:row._id},{$set:changes});
        await sweepAccounts();
        expect((await User.findById(userId)).name).not.toBe("Deleted User");
        await Order.collection.replaceOne({_id:row._id},row);
      }
      await sweepAccounts();
      expect((await User.findById(userId)).name).toBe("Deleted User");
      expect(await Order.collection.findOne({_id:row._id})).toEqual(row);
    } finally {delete process.env.ACCOUNT_ANONYMIZATION_DB;delete process.env.ACCOUNT_ANONYMIZATION_MODE;}
  });

  it("session check rejects both token paths after logout",async()=>{
    const who=await seed();
    expect((await call("/order-check",who,{})).status).toBe(200);
    expect((await call("/logout",who,{})).status).toBe(200);
    expect((await call("/order-check",{token:who.token},{})).status).toBe(401);
    expect((await call("/session",{cookie:who.cookie})).status).toBe(401);
  });
  it("session check does not charge missing or consumed challenges against a new code",async()=>{
    // Preserve the original staff-enabled scenario in this test only.
    const future = vi.spyOn(rolePolicy, "staffAccessEnabled").mockReturnValue(true);
    onTestFinished(() => future.mockRestore());
    const {initiateAdminLogin,verifyAdminOtp}=await import("../services/authService.js");
    const {email}=await seed("staff"),key=guardKey("admin-login",email);
    await expect(verifyAdminOtp(email,"000000")).rejects.toMatchObject({statusCode:400});
    expect((await Otp.findOne({key}))?.attempts??0).toBe(0);
    await initiateAdminLogin(email);
    const code=mail.get(email);
    await verifyAdminOtp(email,code);
    await expect(verifyAdminOtp(email,code)).rejects.toMatchObject({statusCode:400});
    expect((await Otp.findOne({key})).attempts).toBe(0);
  });
  it("session check keeps an expired challenge from locking the next send",async()=>{
    // Preserve the original staff-enabled scenario in this test only.
    const future = vi.spyOn(rolePolicy, "staffAccessEnabled").mockReturnValue(true);
    onTestFinished(() => future.mockRestore());
    const {initiateAdminLogin,verifyAdminOtp}=await import("../services/authService.js");
    const {email}=await seed("staff"),key=guardKey("admin-login",email);
    await initiateAdminLogin(email);
    await Otp.updateOne({key},{$set:{attempts:4,codeExpiry:new Date(0),lastSentAt:new Date(0)}});
    await expect(verifyAdminOtp(email,mail.get(email))).rejects.toMatchObject({statusCode:429});
    await expect(initiateAdminLogin(email)).resolves.toBeTruthy();
    await expect(verifyAdminOtp(email,mail.get(email))).resolves.toMatchObject({role:"staff"});
  });
  it("session check enforces the failed-attempt limit for an active code",async()=>{
    // Preserve the original staff-enabled scenario in this test only.
    const future = vi.spyOn(rolePolicy, "staffAccessEnabled").mockReturnValue(true);
    onTestFinished(() => future.mockRestore());
    const {initiateAdminLogin,verifyAdminOtp}=await import("../services/authService.js");
    const {email}=await seed("staff"),key=guardKey("admin-login",email);
    await initiateAdminLogin(email);
    await Otp.updateOne({key},{$set:{attempts:4}});
    const code=mail.get(email);
    await expect(verifyAdminOtp(email,code==="000000"?"000001":"000000")).rejects.toMatchObject({statusCode:429});
    await expect(verifyAdminOtp(email,code)).rejects.toMatchObject({statusCode:429});
    await expect(initiateAdminLogin(email)).rejects.toMatchObject({statusCode:429});
  });
});
