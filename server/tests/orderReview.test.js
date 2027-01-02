// Batch C. No application startup, provider traffic or real customer records.
import { beforeAll, afterAll, describe, expect, it, vi } from "vitest";
import * as rolePolicy from "../config/staffAccess.js";
import { onTestFinished } from "vitest";
import express from "express";
import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { MongoMemoryServer, MongoMemoryReplSet } from "mongodb-memory-server";
import { createAccessToken } from "../utils/authUtils.js";
import User from "../models/User.js";
import Product from "../models/Product.js";
import Order from "../models/Order.js";
import Audit from "../models/AuditLog.js";
import orders from "../routes/orderRoutes.js";
import payments from "../routes/paymentRoutes.js";
import shipping from "../routes/shippingRoutes.js";
import { checkDeliverable } from "../utils/internationalRules.js";
import { customerOrder, customerOrderError, createOrder, markOrderPaid } from "../services/orderService.js";

const cf = vi.hoisted(() => ({ read:vi.fn(), paid:vi.fn(), create:vi.fn() }));
vi.mock("cashfree-pg", () => ({
  CFEnvironment: { SANDBOX:"SANDBOX", PRODUCTION:"PRODUCTION" },
  Cashfree: class {
    PGOrderFetchRefunds=cf.read;
    PGOrderFetchPayments=cf.paid;
    PGCreateOrder=cf.create;
  },
}));
const oid = () => new mongoose.Types.ObjectId();
const user = async (role) => {
  const _id = oid(), sessionId = randomUUID(), email = _id+"@example.test";
  await User.collection.insertOne({_id,email,role,currentSessionId:sessionId,isActive:true});
  return {_id,token:createAccessToken({id:String(_id),email,role,sessionId})};
};
for (const replica of [false,true]) describe(replica ? "replica set" : "standalone", () => {
  let db,host,base,owner,other,admin,staff,serial=0;
  beforeAll(async () => {
    expect(process.env.NODE_ENV).toBe("test");
    expect(mongoose.connection.readyState).toBe(0);
    Object.assign(process.env,{ AUTH_SECRET:randomUUID(),CASHFREE_ENV:"SANDBOX",
      CASHFREE_APP_ID:"test_fixture",CASHFREE_SECRET_KEY:"cfsk_ma_test_fixture",
      CASHFREE_INTERNATIONAL_ENABLED:"true", GST_DEFAULT_HSN:"6211", GST_DEFAULT_RATE:"5", ZOHO_ENABLED:"false" });
    db = replica ? await MongoMemoryReplSet.create({replSet:{count:1,ip:"127.0.0.1"}})
      : await MongoMemoryServer.create({instance:{ip:"127.0.0.1"}});
    const uri=db.getUri("sanwariyas_recovery_test_"+oid());
    expect(uri).toMatch(/^mongodb:\/\/127\.0\.0\.1:/);
    await mongoose.connect(uri);
    [owner,other,admin,staff]=await Promise.all(["customer","customer","admin","staff"].map(user));
    const app=express();
    app.use(express.json());
    const {loginFailures,authNetwork}=await import("../middlewares/authLimits.js");
    app.post("/login",authNetwork,loginFailures,(_req,res)=>res.status(401).json({}));
    app.use("/orders",orders);
    app.use("/payments",payments);
    app.use("/shipping",shipping);
    await new Promise(resolve=>{host=app.listen(0,"127.0.0.1",resolve);});
    base="http://127.0.0.1:"+host.address().port;
  });
  afterAll(async()=>{
    if (host) await new Promise(resolve=>host.close(resolve));
    await mongoose.disconnect();
    await db?.stop();
    vi.clearAllMocks();
  });
  async function call(path,who,body,method=body?"POST":"GET") {
    const r=await fetch(base+path,{method,headers:{"Content-Type":"application/json",
      ...(who ? {Authorization:"Bearer "+who.token}:{})},body:JSON.stringify(body)});
    return {code:r.status,data:await r.json(),cache:r.headers.get("cache-control")};
  }
  async function fixture(extra={}) {
    const _id=oid(), product=oid(), orderNumber="ORD-"+(90000+(++serial));
    await Product.collection.insertOne({_id:product,name:"Fabric",sku:orderNumber,slug:orderNumber,
      stock:20,price:100,isAvailable:true,setConfigs:[]});
    const row={_id,orderNumber,invoiceNumber:"QA-"+orderNumber,userId:owner._id,status:"pending",paymentStatus:"paid",
      createdAt:new Date(),updatedAt:new Date(),paidAt:new Date(),stockDeducted:true,
      stockShortLines:[],setStockReserved:false,stockRestored:false,refundRequired:false,
      totalAmount:1000,items:[{product,name:"Fabric",sku:"ORIGINAL",pieces:10,pricePerPiece:100,
        subtotal:1000,unitWeightGrams:201}],paymentAttempt:1,cfOrderId:orderNumber,cfPaymentId:"p1",
      paymentSessionId:"do-not-send",adminNotes:"internal",zohoAdjustmentId:"hidden",
      shippingAddress:{country:"India",city:"Jaipur"},shipping:{charge:0,rateKey:"private"},
      tax:{currency:"INR",treatment:"domestic",customerCountry:"India",taxableAmount:1000,totalTax:0,roundOff:0},
      ...extra};
    await Order.collection.insertOne(row);
    const path="/orders/"+_id;
    return {row,path,read:()=>Order.collection.findOne({_id}),
      stock:async()=>(await Product.collection.findOne({_id:product})).stock,
      act:(who,action="request",reason="Changed plans",stage=row.status)=>
        call(path+"/cancellation",who,{action,reason,stage}),
      move:(who,status)=>call(path+"/status",who,{status},"PATCH")};
  }
  const address={addressLine1:"10 Road",city:"Jaipur",state:"Rajasthan",pincode:"302001",country:"India"};
  async function submit(stock=30,extra={}) {
    await User.collection.updateOne({_id:owner._id},{$set:{phone:"919876543210"}});
    const sku="FLOW-"+(++serial);
    const p=await Product.create({sku,name:"Fabric",slug:sku.toLowerCase(),price:500,stock,weightGrams:350,
      gstRate:5,hsnCode:"6211",image:"/x.jpg",description:"Fabric"});
    const payload={checkoutId:randomUUID(),buyerName:"QA",shippingAddress:address,items:[{productId:p.id,pieces:10}],...extra};
    const reply=await call("/orders",owner,payload);
    expect(reply.code,JSON.stringify(reply.data)).toBe(201);
    const row=reply.data.order;
    const amount=(who,body)=>call("/orders/"+row._id+"/amount",who,body);
    const pay=(body)=>call("/payments/session/"+row._id,owner,body);
    const preview={action:"preview",charge:350,actualKg:3.5,note:"Courier verified",revision:0};
    const accept={...preview,action:"confirm",totalAmount:5618};
    return {p,row,payload,amount,pay,preview,accept};
  }
  it("persists unique padded numbers across concurrent submissions and accepts exact legacy references",async()=>{
    const {isOrderNumber}=await import("../utils/validators.js");
    const {getOrderByCfOrderId}=await import("../services/orderService.js");
    const {default:Counter}=await import("../models/Counter.js");
    for(const invalid of ["00000","1234","000001",12345,"00001-R1","12345 ", "ORD-1.5"]) expect(isOrderNumber(invalid)).toBe(false);
    const old=await fixture();
    const created=await Promise.all(Array.from({length:5},()=>submit()));
    const numbers=created.map(({row})=>row.orderNumber).sort();
    expect(numbers).toEqual(["00001","00002","00003","00004","00005"]);
    expect((await Counter.findById("orderId")).seq).toBe(5);
    for(const {row} of [...created,old]){
      const path="/orders/"+row._id;
      expect((await call(path,owner)).data.order.orderNumber).toBe(row.orderNumber);
      expect((await call(path,admin)).data.order.orderNumber).toBe(row.orderNumber);
      expect(String((await getOrderByCfOrderId(row.orderNumber+"-R2"))._id)).toBe(String(row._id));
    }
    expect(await getOrderByCfOrderId("1")).toBeNull();
    expect((await submit()).row.orderNumber).toBe("00006");
    await Counter.updateOne({_id:"orderId"},{$set:{seq:99999}});
    expect((await submit()).row.orderNumber).toBe("100000");
  });
  it("unpaid submission, authorized GST review, locked payment, concurrent approval and settlement",async()=>{
    cf.create.mockReset().mockImplementation(async data=>({data:{...data,order_status:"ACTIVE",payment_session_id:"mock-session"}}));
    const {p,row,payload,amount,pay,preview,accept}=await submit();
    const path="/orders/"+row._id;
    expect(row.review).toMatchObject({revision:0,canPay:false});
    expect((await call("/orders",owner,payload)).data.order._id).toBe(row._id);
    expect((await call("/orders",owner,{...payload,items:[{productId:p.id,pieces:20}]})).code).toBe(409);
    expect((await pay({revision:0,amount:row.totalAmount})).code).toBe(409);
    expect(cf.create).not.toHaveBeenCalled();
    for(const role of [owner,staff]) expect((await amount(role,preview)).code).toBe(403);
    const priced=await amount(admin,preview);
    expect(priced.code,JSON.stringify(priced.data)).toBe(200);
    expect(priced.data).toMatchObject({charge:350,gst:267.5,totalAmount:5618});
    expect((await amount(admin,{...accept,totalAmount:1})).code).toBe(409);
    const attempts=await Promise.all([amount(admin,accept),amount(admin,accept)]);
    expect(attempts.map(r=>r.code).sort(),JSON.stringify(attempts)).toEqual([200,409]);
    expect((await call(path+"/status",admin,{status:"shipped"},"PATCH")).code).toBe(409);
    expect((await call(path+"/cancellation",owner,{action:"request",stage:"pending",reason:"Cancel"})).code).toBe(409);
    const detail=(await call(path,owner)).data.order;
    expect(detail.review).toMatchObject({canPay:true,approved:true,revision:1,amount:5618});
    expect(JSON.stringify(detail)).not.toMatch(/approvedBy|signature|pieceUntil|sessionKey|history/);
    expect(detail.tax.shippingAmount).toBe(350);
    expect((await pay({revision:1,amount:100})).code).toBe(409);
    const paid=await pay({revision:1,amount:5618});
    expect(paid.code,JSON.stringify(paid.data)).toBe(200);
    expect(cf.create).toHaveBeenCalledTimes(1);
    expect(cf.create.mock.calls[0][0].order_amount).toBe(5618);
    expect(+new Date(cf.create.mock.calls[0][0].order_expiry_time)).toBeLessThan(Date.now()+1800000);
    expect((await amount(admin,{...accept,revision:1})).code).toBe(409);
    await markOrderPaid(row._id,{cfPaymentId:"verified",cfOrderId:row.orderNumber});
    await markOrderPaid(row._id,{cfPaymentId:"verified",cfOrderId:row.orderNumber});
    expect((await call(path,owner)).data.order).toMatchObject({paymentStatus:"paid",status:"confirmed",totalAmount:5618});
    expect((await Product.findById(p._id)).stock).toBe(20);
    expect(await mongoose.model("Notification").countDocuments({recipientId:owner._id,relatedOrderId:row._id})).toBe(3);
  });
  it("reserves piece capacity once across competing orders and refuses shortages or expired payment",async()=>{
    const {p,row,payload,amount,accept,pay}=await submit(10);
    const otherOrder=await call("/orders",owner,{...payload,checkoutId:randomUUID(),newPurchase:true});
    expect(otherOrder.code).toBe(201);
    const second="/orders/"+otherOrder.data.order._id+"/amount";
    await Product.updateOne({_id:p._id},{$set:{stock:2}});
    expect((await amount(admin,accept)).code).toBeGreaterThanOrEqual(400);
    await Product.updateOne({_id:p._id},{$set:{stock:10}});
    const result=await amount(admin,accept);
    expect(result.code,JSON.stringify(result.data)).toBe(200);
    expect((await call(second,admin,accept)).code).toBe(409);
    await Order.updateOne({_id:row._id},{$set:{"review.pieceUntil":new Date(0),"review.dueAt":new Date(0)}});
    expect((await pay({revision:1,amount:5618})).code).toBe(409);
    expect((await call(second,admin,accept)).code).toBe(200);
    const {expireStaleUnpaidOrders}=await import("../services/orderService.js");
    await expireStaleUnpaidOrders(48);
    await expireStaleUnpaidOrders(48);
    expect(await mongoose.model("Notification").countDocuments({
      recipientId:owner._id,relatedOrderId:row._id,title:/unpaid order expired/
    })).toBe(1);
    expect((await Order.findById(row._id)).status).toBe("cancelled");
  });
  it("revises shipping before payment, rejects stale acceptance and preserves linked replacement history",async()=>{
    const {row,payload,amount,pay,accept}=await submit();
    expect((await amount(admin,accept)).code).toBe(200);
    expect((await amount(admin,{...accept,revision:1,charge:200,totalAmount:5460})).code).toBe(200);
    expect((await pay({revision:1,amount:5618})).code).toBe(409);
    expect((await call("/orders/"+row._id,admin)).data.order.review.history).toHaveLength(2);
    const next={...payload,checkoutId:randomUUID(),replaces:row._id};
    expect((await call("/orders",owner,next)).code).toBe(409);
    for (const action of ["support","approve"]) expect((await call("/orders/"+row._id+"/cancellation",admin,
      {action,stage:"pending",reason:"Changed quantity"})).code).toBe(200);
    expect((await call("/orders",owner,next)).data.order.review.replaces).toBe(row._id);
    expect((await Order.findById(row._id)).totalAmount).toBe(5460);
  });
  it("opts one state into weight estimates, rounds slabs and never assumes missing product weights",async()=>{
    const {resolveShipping,updateRate}=await import("../services/shippingService.js");
    const Rate=mongoose.model("ShippingRate"), Settings=mongoose.model("ShippingSettings");
    await Settings.updateOne({_id:"default"},{$set:{enabled:true}},{upsert:true});
    const rate=await Rate.create({scope:"india",name:"Rajasthan",key:"rajasthan",mode:"rate",perPieceCharge:20,active:true});
    const items=[{pieces:4,sets:1,piecesPerSet:4,unitWeightGrams:250},{pieces:5,sets:1,piecesPerSet:5,unitWeightGrams:500}];
    try {
      expect((await resolveShipping({items,address})).charge).toBe(180);
      await updateRate(rate._id,{byWeight:true,perKgCharge:100,incrementKg:.5,mode:"rate"},"test");
      expect((await resolveShipping({items,address})).charge).toBe(350);
      items[0].unitWeightGrams=251;
      expect((await resolveShipping({items,address})).charge).toBe(400);
      items[0].unitWeightGrams=0;
      expect(await resolveShipping({items,address})).toMatchObject({estimateUnavailable:true,requiresQuote:true,method:"none"});
    } finally {await Rate.deleteOne({_id:rate._id});await Settings.deleteOne({_id:"default"});}
  });
  it("rejects unauthenticated, wrong-owner, empty, oversized and forged requests",async()=>{
    const f=await fixture();
    expect((await f.act(null)).code).toBe(401);
    expect((await f.act(other)).code).toBe(404);
    for (const value of ["  ","x".repeat(501),{}]) expect((await f.act(owner,"request",value)).code).toBe(400);
    expect((await f.act(owner,"approve")).code).toBe(403);
    expect((await f.move(owner,"cancelled")).code).toBe(403);
    expect((await f.move(staff,"cancelled")).code).toBe(403);
    expect((await f.read()).cancellation).toBeUndefined();
  });
  it("one request holds confirmation, limits staff access and supports a reasoned rejection",async()=>{
    // Preserve the original staff-enabled scenario in this test only.
    const future = vi.spyOn(rolePolicy, "staffAccessEnabled").mockReturnValue(true);
    onTestFinished(() => future.mockRestore());
    const f=await fixture();
    const results=await Promise.all([f.act(owner),f.act(owner)]);
    expect(results.map(r=>r.code).sort()).toEqual([200,409]);
    expect((await f.move(admin,"confirmed")).code).toBe(409);
    expect((await f.move(admin,"cancelled")).code).toBe(409);
    expect((await f.act(staff,"reject")).code).toBe(403);
    expect((await f.act(admin,"reject","   ")).code).toBe(400);
    expect((await call(f.path,staff)).data.order.cancellation).toEqual({state:"requested"});
    expect((await call("/orders?status=requests",admin)).data.orders.some(o=>o._id===String(f.row._id))).toBe(true);
    expect((await call(f.path,admin)).data.order.cancellation.reason).toBe("Changed plans");
    expect((await f.act(admin,"reject","Reviewed by admin")).code).toBe(200);
    expect((await f.act(owner)).code).toBe(409);
    const detail=(await call(f.path,owner)).data.order;
    expect(detail.cancellation.state).toBe("rejected");
    expect(detail.cancellation.decisionReason).toBeUndefined();
    expect((await f.move(admin,"confirmed")).code).toBe(200);
    expect((await f.move(staff,"processing")).code).toBe(200);
    expect(await f.stock()).toBe(20);
    expect(await Audit.countDocuments({entityId:String(f.row._id),action:"order.cancellation.reject"})).toBe(1);
  });
  it("blocks dispatch and tracking when financial or stock clearance changes after confirmation",async()=>{
    for (const hold of [{refundRequired:true},{paymentIssue:"review"},{stockRestored:true},
        {stockShortLines:["SKU"]},{stockDeducted:false}]) {
      const f=await fixture({status:"confirmed",...hold});
      expect((await f.move(admin,"shipped")).code).toBe(409);
      expect((await call(f.path+"/status",admin,{awbNumber:"new-ref"},"PATCH")).code).toBe(409);
      expect((await f.read()).status).toBe("confirmed");
      expect((await f.read()).awbNumber).toBeUndefined();
    }
    const f=await fixture({status:"confirmed"});
    for (const next of ["processing","shipped","delivered"])
      expect((await f.move(admin,next)).code).toBe(200);
  });
  it("a damaged approval deadline never advertises payment or reaches the gateway",async()=>{
    const {row,pay,amount,accept}=await submit();
    expect((await amount(admin,accept)).code).toBe(200);
    await Order.collection.updateOne({_id:new mongoose.Types.ObjectId(row._id)},{$unset:{"review.dueAt":1}});
    expect((await call("/orders/"+row._id,owner)).data.order.review.canPay).toBe(false);
    const count=cf.create.mock.calls.length;
    expect((await pay({revision:1,amount:5618})).code).toBe(409);
    expect(cf.create.mock.calls).toHaveLength(count);
  });
  it("two admins approving a paid order restore stock once and flag manual refund only",async()=>{
    const f=await fixture();
    await f.act(owner);
    const answers=await Promise.all([f.act(admin,"approve"),f.act(admin,"approve")]);
    expect(answers.map(x=>x.code).sort()).toEqual([200,409]);
    expect(await f.read()).toMatchObject({status:"cancelled",refundRequired:true,stockRestored:true,
      cancellation:{state:"approved",decidedBy:String(admin._id)}});
    expect(await f.stock()).toBe(30);
    expect(cf.read).not.toHaveBeenCalled();
    expect(cf.create).not.toHaveBeenCalled();
  });
  it("a request and confirmation cannot both win",async()=>{
    const f=await fixture();
    const results=await Promise.all([f.act(owner),f.move(admin,"confirmed")]);
    expect(results.map(r=>r.code).sort()).toEqual([200,409]);
    const row=await f.read();
    expect(row.status==="confirmed").toBe(!row.cancellation);
  });
  it("concurrent rejection and approval settle only once",async()=>{
    const f=await fixture();
    await f.act(owner);
    const answers=await Promise.all([f.act(admin,"reject"),f.act(admin,"approve")]);
    expect(answers.map(r=>r.code).sort()).toEqual([200,409]);
    const row=await f.read();
    expect(row.cancellation.state==="approved").toBe(row.status==="cancelled");
    expect(await f.stock()).toBe(row.status==="cancelled"?30:20);
  });
  it("unpaid review blocks payment and does not refund or credit stock",async()=>{
    const f=await fixture({paymentStatus:"pending",stockDeducted:false,paidAt:null,cfPaymentId:""});
    await f.act(owner);
    expect((await call("/payments/session/"+f.row._id,owner,{})).code).toBe(409);
    expect((await f.act(admin,"approve")).code).toBe(200);
    expect(await f.read()).toMatchObject({status:"cancelled",refundRequired:false,stockRestored:false});
    expect(await f.stock()).toBe(20);
  });
  it("after confirmation only admins can record a support case, and staff cannot dispatch it",async()=>{
    // Preserve the original staff-enabled scenario in this test only.
    const future = vi.spyOn(rolePolicy, "staffAccessEnabled").mockReturnValue(true);
    onTestFinished(() => future.mockRestore());
    const f=await fixture({status:"processing"});
    expect((await f.act(owner)).code).toBe(409);
    expect((await f.act(owner,"support")).code).toBe(403);
    expect((await f.act(admin,"support")).code).toBe(200);
    expect((await f.move(staff,"shipped")).code).toBe(409);
    expect((await f.act(admin,"approve")).code).toBe(200);
    expect((await f.read()).status).toBe("cancelled");
  });
  it("preserves a settled payment during review and returns its debited stock once",async()=>{
    const f=await fixture({paymentStatus:"pending",paidAt:null,stockDeducted:false,cfPaymentId:"",paymentSessionId:""});
    expect((await f.act(owner)).code).toBe(200);
    await markOrderPaid(f.row._id,{cfPaymentId:"arrived"});
    expect(await f.stock()).toBe(10);
    expect((await f.read()).cancellation.state).toBe("requested");
    process.env.STOCK_RECOVERY_TEST_ENABLED="1";
    try {
      const r=await f.act(admin,"approve");
      expect(r.code,r.data.message).toBe(200);
      expect((await f.act(admin,"approve")).code).toBe(409);
      expect(await f.stock()).toBe(20);
      expect(await f.read()).toMatchObject({status:"cancelled",refundRequired:true,stockRestored:true,
        paymentStatus:"paid",cfPaymentId:"arrived",cancellation:{state:"approved"}});
    } finally { delete process.env.STOCK_RECOVERY_TEST_ENABLED; }
  });
  it("approved unpaid set request uses the existing local hold journal once",async()=>{
    const p=await Product.create({name:"Set dress",slug:"set-dress",sku:"SET1",price:500,description:"Item",image:"x",gstRate:5,hsnCode:"6211",
      setConfigs:[{setId:"A",piecesPerSet:5,sizes:[{size:"L",qty:5}],colours:[{colour:"Blue",availableSets:10}]}]});
    const row=await createOrder(owner._id,{name:"Test",email:"owner@example.test",phone:"919876543210"},
      [{productId:String(p._id),setId:"A",colour:"Blue",sets:3}],
      {addressLine1:"10 Road",city:"Jaipur",state:"Rajasthan",pincode:"302001",country:"India"});
    const stock=async()=>(await Product.findById(p._id)).setConfigs[0].colours[0].availableSets;
    expect(await stock()).toBe(7);
    const route="/orders/"+row._id+"/cancellation";
    const act=(who,action)=>call(route,who,{stage:"pending",reason:"Wrong design",action});
    expect((await act(owner,"request")).code).toBe(200);
    process.env.STOCK_RECOVERY_TEST_ENABLED="1";
    try {
      const r=await act(admin,"approve");
      expect(r.code,r.data.message).toBe(200);
      expect((await act(admin,"approve")).code).toBe(409);
      expect(await stock()).toBe(10);
      expect(await Order.collection.findOne({_id:row._id})).toMatchObject({status:"cancelled",
        setStockReserved:false,refundRequired:false,cancellation:{state:"approved"}});
    } finally {delete process.env.STOCK_RECOVERY_TEST_ENABLED;}
  });
  it("keeps earlier decisions private and rejects stale or unauthorized return approvals",async()=>{
    const f=await fixture();
    expect((await f.move(admin,"cancelled")).code).toBe(409);
    await f.act(owner);
    await f.act(admin,"reject","First review");
    const previous=(await f.read()).cancellation;
    await Order.collection.updateOne({_id:f.row._id},{$set:{status:"delivered"}});
    const submit=(who,action,requestTime)=>call(f.path+"/cancellation",who,
      {stage:"delivered",action,reason:"Return",requestTime});
    const first=previous.requestedAt.toISOString();
    for(const role of [staff,owner]) expect((await submit(role,"support",first)).code).toBe(403);
    const cases=await Promise.all([submit(admin,"support",first),submit(admin,"support",first)]);
    expect(cases.map(c=>c.code).sort()).toEqual([200,409]);
    const current=(await f.read()).cancellation.requestedAt.toISOString();
    expect((await submit(admin,"approve",first)).code).toBe(409);
    expect((await submit(owner,"approve",current)).code).toBe(403);
    expect((await submit(admin,"approve",current)).code).toBe(200);
    expect((await submit(admin,"approve",current)).code).toBe(409);
    expect((await f.read()).cancellation.history).toEqual([previous]);
    expect((await call(f.path,owner)).data.order.cancellation.history).toBeUndefined();
    expect(await f.stock()).toBe(20);
  });
  it("post-dispatch decisions preserve shipment and inventory history",async()=>{
    for(const status of ["shipped","delivered"]) {
      const f=await fixture({status});
      expect((await f.act(owner)).code).toBe(409);
      expect((await f.act(admin,"support")).code).toBe(200);
      expect((await f.act(admin,"approve")).code).toBe(200);
      expect(await f.read()).toMatchObject({status,refundRequired:true,stockRestored:false,cancellation:{state:"approved"}});
      expect(await f.stock()).toBe(20);
    }
  });
  it("order list, detail, payment and snapshots exclude operational and nested private fields",async()=>{
    const f=await fixture({paymentIssue:"sensitive",duplicatePaymentIds:["do-not-send"]});
    await f.act(owner);
    for(const url of [f.path,"/orders/my-orders","/payments/verify/"+f.row._id]) {
      const r=await call(url,owner);
      expect(r.code).toBe(200);
      expect(r.cache).toContain("no-store");
      const o=r.data.order||r.data.orders.find(x=>x._id===String(f.row._id));
      expect(o.cancellation.state).toBe("requested");
      expect(o.items[0].sku).toBe("ORIGINAL");
      expect(JSON.stringify(o)).not.toMatch(/stockDeducted|stockShort|paymentIssue|unitWeight|zoho|paymentSession|adminNotes|duplicatePayment|rateKey|do-not-send|requestedBy/);
    }
    expect(customerOrder(f.row).needsPaymentCheck).toBe(true);
    expect((await call(f.path,other)).code).toBe(404);
  });
  it("exact inventory and provider exceptions are hidden from shipping and order errors",async()=>{
    for (const text of ["only 52 sets available","Available: 654 pieces","private provider reply"])
      expect(customerOrderError(new Error(text),"Try again")).not.toMatch(/52|654|private/);
    const f=await fixture();
    const addressId=oid();
    await User.collection.updateOne({_id:owner._id},{$set:{addresses:[{_id:addressId,addressLine1:"Main Road 20",state:"Rajasthan",country:"India",pincode:"302001",city:"Jaipur"}]}});
    const r=await call("/shipping/quotes",owner,{shippingAddressId:String(addressId),items:[{productId:String(f.row.items[0].product),pieces:50}]});
    expect(r.data.message).toMatch(/quantity is no longer available/);
    expect(r.cache).toContain("no-store");
  });
  it("rejects contradictory tax destinations and restricted regions before a session",async()=>{
    const f=await fixture({paymentStatus:"pending",stockDeducted:false,cfPaymentId:"",
      tax:{customerCountry:"Canada",currency:"INR",treatment:"export_lut"}});
    expect((await call("/payments/session/"+f.row._id,owner,{})).code).toBe(409);
    for (const country of ["Belarus","Cuba","Iran","Sudan","Syria","Russia","Iraq","Pakistan","Afghanistan","constructor","__proto__",""])
      expect(checkDeliverable(country).error).toBeTruthy();
    expect(cf.create).not.toHaveBeenCalled();
  });
  it("returns scoped provider evidence and deduplicates repeated refund rows without writing",async()=>{
    const f=await fixture({refundRequired:true,duplicatePaymentIds:["p2"]});
    const url="/payments/refunds/"+f.row._id;
    for (const [actor,status] of [[other,404],[staff,403],[null,401]])
      expect((await call(url,actor)).code).toBe(status);
    expect(cf.read).not.toHaveBeenCalled();
    const order_id=f.row.orderNumber;
    const p={cf_payment_id:"p1",order_id,payment_amount:1000,payment_currency:"INR",payment_status:"SUCCESS"};
    const r={cf_payment_id:"p1",order_id,cf_refund_id:"ref1",refund_amount:200,refund_currency:"INR",refund_status:"SUCCESS",refund_note:"secret"};
    cf.paid.mockResolvedValue({data:[p,{...p,cf_payment_id:"p2"}]});
    cf.read.mockResolvedValue({data:[r,r,{...r,cf_refund_id:"ref2",cf_payment_id:"p2",refund_status:"PENDING"}]});
    const before=await f.read();
    for(const who of [owner,admin]){
      const res=await call(url,who);
      expect(res.code).toBe(200);
      expect(res.data.refunds).toEqual([{amount:200,currency:"INR",status:"SUCCESS"},{amount:200,currency:"INR",status:"PENDING"}]);
      expect(res.cache).toContain("no-store");
    }
    expect(await f.read()).toEqual(before);
  });
  it("conflicting, excessive and mismatched refund evidence never reports success",async()=>{
    const f=await fixture({refundRequired:true});
    const url="/payments/refunds/"+f.row._id;
    const order_id=f.row.orderNumber;
    const r={cf_payment_id:"p1",order_id,cf_refund_id:"ref1",refund_amount:700,refund_currency:"INR",refund_status:"SUCCESS"};
    cf.paid.mockResolvedValue({data:[{cf_payment_id:"p1",order_id,payment_amount:1000,payment_currency:"INR",payment_status:"SUCCESS"}]});
    for (const conflict of [{order_id:"ORD-999"},{cf_payment_id:"p9"},{refund_currency:"USD"},{refund_status:"unknown"},{refund_amount:800},{cf_refund_id:"ref2"}]) {
      cf.read.mockResolvedValue({data:[r,{...r,...conflict}]});
      const res=await call(url,owner);
      expect(res.code).toBe(503);
      expect(res.data.refunds).toBeUndefined();
    }
    cf.read.mockResolvedValue({data:[]});
    expect((await call(url,owner)).data.refunds).toEqual([]);
  });
  it("S1 env audit identity survives preview, confirmation and a cancellation decision",async()=>{
    const {setAdminSession}=await import("../utils/authUtils.js");
    const email="admin@example.invalid",sessionId=randomUUID();
    process.env.ADMIN_EMAIL=email;
    await setAdminSession(email,sessionId);
    const env={token:createAccessToken({id:null,email,sessionId,role:"admin"})};
    const x=await submit();
    expect((await x.amount(env,x.preview)).code).toBe(200);
    expect((await x.amount(env,x.accept)).code).toBe(200);
    const saved=await Order.collection.findOne({_id:new mongoose.Types.ObjectId(x.row._id)});
    expect(saved.confirmedBy).toMatch(/^env-admin-/);
    expect(saved.review.history[0].approvedBy).toBe(saved.confirmedBy);
    const f=await fixture();
    await f.act(owner);
    expect((await f.act(env,"reject")).code).toBe(200);
    expect((await f.read()).cancellation.decidedBy).toBe(saved.confirmedBy);
    await setAdminSession(email,randomUUID());
    expect((await x.amount(env,x.preview)).code).toBe(401);
  });
  it("S2 same network isolates account budgets, returns first 429",async()=>{
    for(let i=0;i<10;i++) expect((await call("/login",null,{identifier:"a@example.invalid"})).code).toBe(401);
    const limit=await call("/login",null,{identifier:"A@example.invalid"});
    expect(limit.code).toBe(429);
    expect(limit.data.retryAfterSeconds).toBeGreaterThan(0);
    for(const identifier of ["b@example.invalid","admin"]) expect((await call("/login",null,{identifier})).code).toBe(401);
  });
  it("H3 L6 ordinary recovery survives a failed movement write and racing retries",async()=>{
    const {finishRestoration}=await import("../services/orderService.js");
    const {default:Movement}=await import("../models/StockMovement.js");
    const f=await fixture({paymentIssue:"Existing discrepancy"});
    await f.act(owner);
    const stub=vi.spyOn(Movement,"updateOne").mockRejectedValueOnce(Error("simulated outage"));
    try {expect((await f.act(admin,"approve")).code).toBe(500);} finally {stub.mockRestore();}
    const row=await f.read();
    expect(row.stockRestored).toBe(false);
    expect(row.paymentIssue).toContain("Existing discrepancy");
    expect(row.issueHistory[0].actor).toBe(String(admin._id));
    expect(await f.stock()).toBe(replica?20:30);
    await Promise.allSettled([finishRestoration(row._id),finishRestoration(row._id)]);
    await finishRestoration(row._id);
    expect((await f.read()).stockRestored).toBe(true);
    expect(await f.stock()).toBe(30);
    expect(await Movement.countDocuments({product:f.row.items[0].product})).toBe(1);
  });
  it("L5 preserves successful transition and retries the same notification once",async()=>{
    const {retryOrderEffects}=await import("../services/orderService.js");
    const {default:Notice}=await import("../models/Notification.js");
    const f=await fixture({status:"confirmed"});
    const stub=vi.spyOn(Notice,"create").mockRejectedValueOnce(Error("simulated outage"));
    try{expect((await f.move(admin,"processing")).code).toBe(200);}finally{stub.mockRestore();}
    expect((await f.read()).status).toBe("processing");
    await Promise.all([retryOrderEffects(),retryOrderEffects()]);
    expect(await Notice.countDocuments({relatedOrderId:f.row._id})).toBe(1);
    expect((await f.read()).statusOutbox).toHaveLength(0);
  });
  it("M3 needs admin and matching completed refunds, closes once",async()=>{
    const f=await fixture({refundRequired:true,status:"cancelled",duplicatePaymentIds:[]});
    const url="/payments/refunds/"+f.row._id+"/resolve",order_id=f.row.orderNumber;
    const r={cf_payment_id:"p1",order_id,cf_refund_id:"ref",refund_amount:1000,refund_currency:"INR",refund_status:"SUCCESS"};
    const body={references:["ref"]};
    cf.paid.mockResolvedValue({data:[{cf_payment_id:"p1",order_id,payment_amount:1000,payment_currency:"INR",payment_status:"SUCCESS"}]});
    for(const who of [staff,owner]) expect((await call(url,who,body)).code).toBe(403);
    for(const delta of [{refund_amount:500},{refund_status:"FAILED"},{refund_status:"PENDING"},{cf_refund_id:"other"},{order_id:"ORD-999"},{refund_currency:"EUR"}]){
      cf.read.mockResolvedValue({data:[{...r,...delta}]});
      expect((await call(url,admin,body)).code).toBe(409);
      expect((await f.read()).refundRequired).toBe(true);
    }
    cf.read.mockResolvedValue({data:[r]});
    expect((await call(url,admin,body)).code).toBe(200);
    expect((await call(url,admin,body)).code).toBe(409);
    expect((await f.read()).refundHistory).toHaveLength(1);
  });

  it("locks actual quote, GST and payment to the approved parcel and admin revision", async () => {
    const settings=mongoose.model("ShippingSettings"), Rate=mongoose.model("ShippingRate");
    const id=oid(), sku="Q-"+(++serial);
    await User.collection.updateOne({_id:owner._id},{$set:{phone:"919876543210",addresses:[{...address,_id:id}]}});
    const p=await Product.create({sku,name:"Fabric",slug:sku.toLowerCase(),price:500,stock:30,
      gstRate:5,hsnCode:"6211",image:"/x.jpg",description:"Fabric"});
    const body={buyerName:"QA",shippingAddressId:String(id),checkoutId:randomUUID(),items:[{productId:p.id,pieces:10}]};
    const put=patch=>call("/shipping/admin/settings",admin,patch,"PUT");
    cf.create.mockReset().mockImplementation(async data=>({data:{...data,order_status:"ACTIVE",payment_session_id:"mock-session"}}));
    try {
      await settings.collection.insertOne({_id:"default",enabled:false,defaultPieceWeightGrams:999,slabKg:2,quoteValidityDays:7});
      expect((await put({internationalEnabled:true})).data.settings).toEqual({enabled:false,internationalEnabled:true});
      expect((await put({enabled:true})).data.settings).toEqual({enabled:true,internationalEnabled:true});
      expect((await put({internationalEnabled:false})).data.settings).toEqual({enabled:true,internationalEnabled:false});
      expect((await settings.collection.findOne({_id:"default"})).defaultPieceWeightGrams).toBe(999);
      const rate=await Rate.create({scope:"india",key:"rajasthan",name:"Rajasthan",active:true,
        mode:"rate",perPieceCharge:0,currency:"INR",incrementKg:1,perKgCharge:120});
      const initial=await call("/orders/quote",owner,body);
      expect(initial.data.quote).toMatchObject({totalAmount:null,shipping:{requiresQuote:true,totalWeightKg:0}});
      expect((await call("/orders",owner,body)).code).toBe(409);
      const req=await call("/shipping/quotes",owner,body);
      const q=req.data.quote;
      expect(q,JSON.stringify(req.data)).toMatchObject({status:"requested",totalWeightKg:0});
      const send=await call("/shipping/admin/quotes/"+q._id+"/respond",admin,{
        revision:q.revision,actualKg:5,perKgCharge:60,validDays:2,estimatedDays:"3 days",adminNote:"Tracked delivery"});
      const offer=send.data.quote;
      expect(offer,JSON.stringify(send.data)).toMatchObject({amountInr:300,adminNote:"Tracked delivery"});
      const approved={...body,shippingQuoteId:q._id};
      expect((await call("/orders",owner,approved)).code).toBe(409);
      expect((await call("/shipping/quotes/"+q._id+"/approve",owner,{revision:offer.revision})).code).toBe(200);
      await Rate.updateOne({_id:rate._id},{$set:{perPieceCharge:10}});
      const quote=await call("/orders/quote",owner,approved);
      expect(quote.data.quote).toMatchObject({totalAmount:5565,gstAmount:265,
        shipping:{method:"quote",charge:300,calculation:{actualKg:5,perKgCharge:60}}});
      const reply=await call("/orders",owner,approved);
      expect(reply.code,JSON.stringify(reply.data)).toBe(201);
      const row=reply.data.order;
      expect(row).toMatchObject({totalAmount:5565,review:{revision:0,canPay:false},tax:{shippingAmount:300}});
      expect((await call("/orders",owner,{...body,checkoutId:randomUUID()})).code).toBe(409);
      const pay=(revision,amount)=>call("/payments/session/"+row._id,owner,{revision,amount});
      const confirm=patch=>call("/orders/"+row._id+"/amount",admin,{action:"confirm",actualKg:5,
        charge:300,revision:0,totalAmount:5565,note:"Weighed and checked",...patch});
      expect((await pay(0,5565)).code).toBe(409);
      expect((await confirm({actualKg:4})).code).toBe(409);
      expect((await confirm({charge:200})).code).toBe(409);
      const confirmed=await confirm({});
      expect(confirmed.code,JSON.stringify(confirmed.data)).toBe(200);
      expect((await pay(0,5565)).code).toBe(409);
      expect((await pay(1,5250)).code).toBe(409);
      expect(cf.create).not.toHaveBeenCalled();
      const session=await pay(1,5565);
      expect(session.code,JSON.stringify(session.data)).toBe(200);
      expect(cf.create).toHaveBeenCalledTimes(1);
      expect(cf.create.mock.calls[0][0].order_amount).toBe(5565);
      expect((await Product.findById(p._id)).stock).toBe(30);
    } finally {
      await Rate.deleteOne({scope:"india",key:"rajasthan"});
      await settings.deleteOne({_id:"default"});
    }
  });

  it("a live automatic rate still needs manual confirmation before a payment session",async()=>{
    const Settings=mongoose.model("ShippingSettings"), Rate=mongoose.model("ShippingRate");
    await Settings.create({_id:"default",enabled:true});
    const rate=await Rate.create({scope:"india",name:"Rajasthan",key:"rajasthan",mode:"rate",perPieceCharge:20,active:true});
    cf.create.mockReset();
    try {
      const {pay,row,payload,amount,accept}=await submit();
      expect(row).toMatchObject({totalAmount:5460,tax:{shippingAmount:200},review:{canPay:false,revision:0}});
      expect((await pay({revision:0,amount:5460})).code).toBe(409);
      expect((await amount(admin,{...accept,charge:200,totalAmount:5460})).code).toBe(200);
      expect((await pay({revision:1,amount:5250})).code).toBe(409);
      expect(cf.create).not.toHaveBeenCalled();
      const addressId=oid();
      await User.collection.updateOne({_id:owner._id},{$set:{addresses:[{_id:addressId,...address}]}});
      expect((await call("/shipping/quotes",owner,{...payload,shippingAddressId:String(addressId)})).code).toBe(409);
    } finally {
      await Rate.deleteOne({_id:rate._id});
      await Settings.deleteOne({_id:"default"});
    }
  });

});
