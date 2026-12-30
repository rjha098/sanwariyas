import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import express from "express";
import cookieParser from "cookie-parser";
import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import { MongoMemoryServer, MongoMemoryReplSet } from "mongodb-memory-server";
import * as policy from "../config/staffAccess.js";
import { initiateAdminLogin } from "../services/authService.js";
import User from "../models/User.js";
import Order from "../models/Order.js";
import Push from "../models/PushSubscription.js";
import auth from "../routes/authRoutes.js";
import orders from "../routes/orderRoutes.js";
import { createAccessToken, createRefreshToken } from "../utils/authUtils.js";
import { sendPushToUser, sendPushToAdmins } from "../utils/pushService.js";
import { isAdminCurrentlyOnline } from "../controllers/authController.js";

const doubles = vi.hoisted(() => ({ mail: vi.fn(async () => ({})), push: vi.fn() }));
vi.mock("resend", () => ({ Resend: class { emails = { send: doubles.mail }; } }));
vi.mock("web-push", () => ({ default: { setVapidDetails() {}, sendNotification: doubles.push } }));

for (const replica of [false,true]) describe(replica ? "release roles replica" : "release roles standalone", () => {
  let db, host, base, staff, owner, other, admin, invoice;
  const password = randomUUID();
  const id = () => new mongoose.Types.ObjectId();
  let phone=9000000100;
  async function account(role) {
    const _id=new mongoose.Types.ObjectId("ab"+String(id()).slice(2)), sessionId=randomUUID(), email=_id+"@example.test";
    await User.collection.insertOne({_id,role,email,currentSessionId:sessionId,isActive:true,isVerified:true,
      name:"Test Operator",phone:String(++phone),password:await bcrypt.hash(password,4),
      lastActiveAt:role==="staff" ? new Date() : new Date(0)});
    const payload={role,id:String(_id),email,sessionId};
    return {...payload,_id,token:createAccessToken(payload),refresh:createRefreshToken(payload)};
  }
  function call(path, actor, data, method=data?"POST":"GET") {
    return fetch(base+path,{method, headers:{"Content-Type":"application/json",
      ...(actor?{Authorization:"Bearer "+actor.token}:{}),
      ...(path==="/auth/session"?{Cookie:"refreshToken="+actor.refresh}:{})},
      body:data?JSON.stringify(data):undefined});
  }
  beforeAll(async()=>{
    expect(process.env.NODE_ENV).toBe("test");
    expect(mongoose.connection.readyState).toBe(0);
    for (const key of ["AUTH_SECRET","VAPID_PUBLIC_KEY","VAPID_PRIVATE_KEY","RESEND_API_KEY"]) vi.stubEnv(key,randomUUID());
    db=replica ? await MongoMemoryReplSet.create({replSet:{count:1,ip:"127.0.0.1"}})
      : await MongoMemoryServer.create({instance:{ip:"127.0.0.1"}});
    const uri=db.getUri("local_access");
    expect(uri).toMatch(/^mongodb:\/\/127\.0\.0\.1:/);
    await mongoose.connect(uri);
    [staff,owner,other,admin]=await Promise.all(["staff","customer","customer","admin"].map(account));
    const _id=id();
    await Order.collection.insertOne({_id,userId:owner._id,paymentStatus:"paid",status:"confirmed",
      orderNumber:"ORD-TEST",invoiceNumber:"INV-TEST",createdAt:new Date(),items:[],
      customerName:"Sample",subtotal:250,shippingCost:0,totalAmount:250});
    invoice="/orders/"+_id+"/invoice";
    const app=express();
    app.use(express.json(),cookieParser());
    app.use("/auth",auth);
    app.use("/orders",orders);
    await new Promise(resolve=>{host=app.listen(0,"127.0.0.1",resolve);});
    base="http://127.0.0.1:"+host.address().port;
  });
  afterAll(async()=>{
    if(host) await new Promise(resolve=>host.close(resolve));
    if(db) { await mongoose.disconnect(); await db.stop(); }
    vi.unstubAllEnvs();
  });
  it("blocks staff sign-in before any OTP delivery",async()=>{
    doubles.mail.mockClear();
    const response=await call("/auth/login",null,{identifier:staff.email,password});
    expect(response.status).toBe(401);
    expect(doubles.mail).not.toHaveBeenCalled();
  });
  it("rejects staff challenges and password recovery without sending any code",async()=>{
    doubles.mail.mockClear();
    await expect(initiateAdminLogin(staff.email)).rejects.toMatchObject({statusCode:403});
    const reset=await call("/auth/forgot-password",null,{identifier:staff.email});
    expect(reset.status).toBe(200);
    expect((await User.findById(staff.id).lean()).resetOtpHash ?? null).toBeNull();
    expect(doubles.mail).not.toHaveBeenCalled();
  });
  it("never grants invoices through the future staff role",async()=>{
    const future=vi.spyOn(policy,"staffAccessEnabled").mockReturnValue(true);
    try {
      expect((await call("/auth/me",staff)).status).toBe(200);
      expect((await call(invoice,staff)).status).toBe(403);
    } finally { future.mockRestore(); }
    expect(policy.staffAccessEnabled()).toBe(false);
  });
  it("refuses previously issued staff access and refresh cookies",async()=>{
    for (const path of ["/auth/me","/orders/","/auth/staff"]) expect((await call(path,staff)).status).toBe(403);
    const renewal=await call("/auth/session",staff);
    expect(renewal.status).toBe(401);
    expect((await renewal.json()).token).toBeUndefined();
    expect((await call("/auth/session",owner)).status).toBe(200);
    expect((await call("/auth/session",admin)).status).toBe(200);
  });
  it("blocks staff download before reading a protected invoice",async()=>{
    const read=vi.spyOn(Order,"findOne");
    try {
      expect((await call(invoice,staff)).status).toBe(403);
      expect(read).not.toHaveBeenCalled();
    } finally { read.mockRestore(); }
  });
  it("serves a private PDF to admin and owner only",async()=>{
    expect((await call(invoice)).status).toBe(401);
    expect((await call(invoice,other)).status).toBe(404);
    for (const actor of [owner,admin]) {
      const response=await call(invoice,actor);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("application/pdf");
      expect(response.headers.get("cache-control")).toContain("no-store");
      expect(Buffer.from(await response.arrayBuffer()).subarray(0,5).toString()).toBe("%PDF-");
    }
  });
  it("rejects new staff accounts and reactivation while disabled",async()=>{
    expect((await call("/auth/staff",admin,{})).status).toBe(403);
    expect((await call("/auth/staff/"+staff.id,admin,{isActive:true},"PATCH")).status).toBe(403);
  });
  it("requires Boolean status before changing a staff or admin account",async()=>{
    const disabled=await account("staff"), actor=await account("admin");
    await User.updateOne({_id:disabled._id},{$set:{isActive:false}});
    const statuses=[];
    for(const value of ["true",1,null]) {
      statuses.push((await call("/auth/staff/"+disabled.id,actor,{isActive:value},"PATCH")).status);
    }
    statuses.push((await call("/auth/staff/"+actor.id,actor,{isActive:"false"},"PATCH")).status);
    expect(statuses).toEqual([400,400,400,400]);
    expect((await User.findById(disabled.id)).isActive).toBe(false);
    expect((await User.findById(actor.id)).isActive).toBe(true);
    expect((await call("/auth/staff/"+disabled.id,actor,{isActive:false},"PATCH")).status).toBe(200);
    expect((await User.findById(disabled.id)).currentSessionId).toBeNull();
  });
  it("keeps the current admin active for equivalent account IDs",async()=>{
    const actor=await account("admin"), second=await account("admin");
    const update=await call("/auth/staff/"+actor.id.toUpperCase(),actor,{isActive:false},"PATCH");
    const remove=await call("/auth/staff/"+second.id.toUpperCase(),second,undefined,"DELETE");
    expect([update.status,remove.status]).toEqual([400,400]);
    for (const u of [actor,second]) expect(await User.exists({_id:u._id,isActive:true})).toBeTruthy();
  });
  it("excludes staff presence and direct and team push without removing accounts",async()=>{
    doubles.push.mockClear();
    for (const person of [staff,admin]) await Push.collection.insertOne({
      userId:person._id,role:person.role,sessionId:person.sessionId,endpoint:"https://fcm.googleapis.com/fcm/send/"+person.id,
      keys:{p256dh:"test",auth:"test"}});
    expect((await sendPushToUser(staff._id,{title:"QA"})).sent).toBe(0);
    expect((await sendPushToAdmins({title:"QA"})).sent).toBe(1);
    expect(doubles.push).toHaveBeenCalledTimes(1);
    expect(doubles.push.mock.calls[0][0].endpoint.endsWith(admin.id)).toBe(true);
    expect(await isAdminCurrentlyOnline()).toBe(false);
    expect(await User.exists({_id:staff._id,isActive:true})).toBeTruthy();
    expect(await Push.countDocuments({userId:staff._id})).toBe(1);
  });
});
