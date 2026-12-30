// Batch C. No application startup, provider traffic or real customer records.
import { beforeAll, afterAll, describe, expect, it, vi } from "vitest";
import express from "express";
import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { MongoMemoryServer, MongoMemoryReplSet } from "mongodb-memory-server";
import { createAccessToken } from "../utils/authUtils.js";
import User from "../models/User.js";
import Product from "../models/Product.js";
import Order from "../models/Order.js";
import orders from "../routes/orderRoutes.js";
import payments from "../routes/paymentRoutes.js";
import shipping from "../routes/shippingRoutes.js";
import { markOrderPaid } from "../services/orderService.js";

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
let phoneCounter=7000000000;
const user = async (role) => {
  const _id = oid(), sessionId = randomUUID(), email = _id+"@example.test";
  await User.collection.insertOne({_id,email,phone:"91"+String(++phoneCounter),role,currentSessionId:sessionId,isActive:true});
  return {_id,token:createAccessToken({id:String(_id),email,role,sessionId})};
};
for (const replica of [false,true]) describe(replica ? "replica set" : "standalone", () => {
  let db,host,base,owner,other,admin,staff,serial=0;
  beforeAll(async () => {
    expect(process.env.NODE_ENV).toBe("test");
    expect(mongoose.connection.readyState).toBe(0);
    Object.assign(process.env,{ AUTH_SECRET:randomUUID(),CASHFREE_ENV:"SANDBOX",
      CASHFREE_APP_ID:"test_fixture",CASHFREE_SECRET_KEY:"cfsk_ma_test_fixture",
      CASHFREE_INTERNATIONAL_ENABLED:"false", GST_DEFAULT_HSN:"6211", GST_DEFAULT_RATE:"5", ZOHO_ENABLED:"false" });
    db = replica ? await MongoMemoryReplSet.create({replSet:{count:1,ip:"127.0.0.1"}})
      : await MongoMemoryServer.create({instance:{ip:"127.0.0.1"}});
    const uri=db.getUri("sanwariyas_recovery_test_"+oid());
    expect(uri).toMatch(/^mongodb:\/\/127\.0\.0\.1:/);
    await mongoose.connect(uri);
    [owner,other,admin,staff]=await Promise.all(["customer","customer","admin","staff"].map(user));
    await Promise.all(Object.values(mongoose.models).map(m=>m.init()));
    const app=express();
    app.set("trust proxy",1);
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
  it("allows a checked admin confirmation after rejection without overwriting amount approval",async()=>{
    const confirmedAt=new Date(),confirmedBy=String(admin._id);
    const f=await fixture({confirmedAt,confirmedBy,review:{revision:1,amount:1000},
      cancellation:{state:"rejected",requestedAt:new Date()}});
    expect((await f.act(owner)).code).toBe(409);
    expect((await f.move(staff,"confirmed")).code).toBe(403);
    expect((await f.move(admin,"confirmed")).code).toBe(200);
    expect(await f.read()).toMatchObject({confirmedAt,confirmedBy,status:"confirmed"});
    const stale=await fixture({confirmedAt,confirmedBy,review:{revision:1,amount:900}});
    expect((await stale.move(admin,"confirmed")).code).toBe(409);
  });
  function evidence(order_id,cf_payment_id,amount=1000) {
    cf.paid.mockResolvedValue({data:[{cf_payment_id,order_id,payment_amount:1000,payment_currency:"INR",payment_status:"SUCCESS"}]});
    cf.read.mockResolvedValue({data:[{cf_payment_id,order_id,cf_refund_id:"ref",refund_amount:amount,refund_currency:"INR",refund_status:"SUCCESS"}]});
  }
  for(const issue of ["","unresolved discrepancy"]) it("refund reconciles only a duplicate flag "+issue,async()=>{
    const f=await fixture({paymentIssue:issue,status:"confirmed"});
    await markOrderPaid(f.row._id,{cfPaymentId:"p2"});
    expect((await f.move(admin,"processing")).code).toBe(409);
    evidence(f.row.orderNumber,"p2");
    const resolve=()=>call("/payments/refunds/"+f.row._id+"/resolve",admin,{references:["ref"]});
    expect((await resolve()).code).toBe(200);
    expect((await resolve()).code).toBe(409);
    const row=await f.read();
    expect(row).toMatchObject({duplicatePaymentIds:["p2"],refundRequired:false,paymentIssue:issue});
    expect(row.refundHistory).toHaveLength(1);
    expect((await f.move(admin,"processing")).code).toBe(issue?409:200);
  });
  it("dispatch return permits tracking and delivery, requires a full original refund",async()=>{
    const f=await fixture({status:"shipped"});
    expect((await f.act(admin,"support")).code).toBe(200);
    expect((await f.move(admin,"delivered")).code).toBe(409);
    expect((await f.act(admin,"approve")).code).toBe(200);
    expect((await call(f.path+"/status",admin,{awbNumber:"ABC"},"PATCH")).code).toBe(200);
    expect((await f.move(admin,"delivered")).code).toBe(200);
    expect((await f.move(admin,"processing")).code).toBe(409);
    const resolve=()=>call("/payments/refunds/"+f.row._id+"/resolve",admin,{references:["ref"]});
    evidence(f.row.orderNumber,"p1",999);
    expect((await resolve()).code).toBe(409);
    evidence(f.row.orderNumber,"p1");
    expect((await resolve()).code).toBe(200);
    expect((await resolve()).code).toBe(409);
    expect(await f.read()).toMatchObject({status:"delivered",awbNumber:"ABC",stockRestored:false,refundRequired:false});
  });
  it("blocks a short payment window before reserving an attempt",async()=>{
    const x=await submit();
    expect((await x.amount(admin,x.accept)).code).toBe(200);
    await Order.updateOne({_id:x.row._id},{$set:{"review.pieceUntil":new Date(Date.now()+290000)}});
    cf.create.mockClear();
    expect((await x.pay({revision:1,amount:5618})).code).toBe(409);
    expect(cf.create).not.toHaveBeenCalled();
    expect((await Order.findById(x.row._id)).paymentAttempt).toBe(0);
  });
  it("restricts shortage repair, ignores submitted quantities and serializes the last line",async()=>{
    const f=await fixture(),key="pieces:0:"+f.row.items[0].product;
    await Order.updateOne({_id:f.row._id},{$set:{stockShortLines:[key]}});
    const resolve=who=>call(f.path+"/shortage",who,{line:key,pieces:1});
    for(const who of [staff,owner]) expect((await resolve(who)).code).toBe(403);
    expect((await f.move(admin,"confirmed")).code).toBe(409);
    const results=await Promise.all(Array.from({length:5},()=>resolve(admin)));
    expect(results.filter(r=>r.code===200),JSON.stringify(results)).toHaveLength(1);
    expect(await f.stock()).toBe(10);
    expect((await f.read()).stockShortLines).toEqual([]);
    expect((await f.move(admin,"confirmed")).code).toBe(200);
  });
  it("order help enforces ownership, admin roles, plain text, search and isolated private notes",async()=>{
    const {default:Inquiry}=await import("../models/OrderInquiry.js");
    await Inquiry.init();
    const f=await fixture(),base="/orders/support",url=base+"/"+f.row._id;
    const body={subject:"Broken seal",category:"product",message:"Please help",requestId:randomUUID()};
    expect((await call(url,null)).code).toBe(401);
    expect((await call(url,other,body)).code).toBe(404);
    expect((await call(url,owner,{...body,message:"<script>"})).code).toBe(400);
    const tab={...body,requestId:randomUUID()};
    const many=await Promise.all([call(url,owner,body),call(url,owner,tab)]);
    expect(many.map(r=>r.code).sort()).toEqual([201,409]);
    const item=many.find(r=>r.code===201).data.item;
    expect(item).toMatchObject({order:String(f.row._id),orderNumber:f.row.orderNumber,status:"open"});
    expect((await call(url,other)).code).toBe(404);
    expect((await call(base,staff)).code).toBe(403);
    const patch=(who,delta)=>call(url+"/"+item._id,who,{requestId:randomUUID(),...delta},"PATCH");
    const note={kind:"note",text:"INTERNAL",version:0,requestId:randomUUID()};
    for(const who of [staff,owner]) expect((await patch(who,note)).code).toBe(403);
    expect((await patch(admin,note)).code).toBe(200);
    expect((await patch(admin,{...note,version:1})).code).toBe(409);
    expect((await patch(admin,{kind:"reply",text:"Received",version:1})).code).toBe(200);
    expect((await patch(admin,{kind:"status",status:"resolved",version:2})).code).toBe(200);
    const customer=await call(url,owner);
    expect(customer.data.items[0]).toMatchObject({replies:[{text:"Received"}],status:"resolved"});
    expect(JSON.stringify(customer.data)).not.toMatch(/notes|INTERNAL|actor|fingerprint/);
    const list=await call(base+"?q="+f.row.orderNumber+"&status=resolved",admin);
    expect(list.data.items[0].notes[0].text).toBe("INTERNAL");
    expect((await call(url,owner,body)).code).toBe(409);
    expect((await call(url,owner,tab)).code).toBe(409);
    expect((await call(base+"?page=0",admin)).code).toBe(400);
    expect((await f.read()).status).toBe("pending");
  });

  it("allows another network a paced attempt without reopening the abusive pair",async()=>{
    const identifier=owner._id+"@example.test";
    const login=async ip=>(await fetch(base+"/login",{method:"POST",headers:{
      "Content-Type":"application/json","X-Forwarded-For":ip},body:JSON.stringify({identifier})})).status;
    for(let i=0;i<10;i++) expect(await login("192.0.2.1")).toBe(401);
    expect(await login("192.0.2.1")).toBe(429);
    expect(await login("192.0.2.2")).toBe(401);
    expect(await login("192.0.2.3")).toBe(429);
    expect(await login("192.0.2.1")).toBe(429);
  });
  it("rejects forged push hosts, credentials, private DNS results and alternate ports",async()=>{
    const {validEndpoint,publicAddress}=await import("../utils/browserPush.js");
    for(const value of ["https://fcm.googleapis.com/fcm/send/id:123",
        "https://updates.push.services.mozilla.com/wpush/v2/test-1","https://web.push.apple.com/abc_DEF",
        "https://wns2-pn1p.notify.windows.com/w/?token=ABC%2B12"])
      expect(validEndpoint(value)).toBe(true);
    for(const value of ["https://127.0.0.1/a","https://push.example/a",
      "https://fcm.googleapis.com.example.test/fcm/send/id","https://fcm.googleapis.com:444/fcm/send/id",
      "https://x@web.push.apple.com/id","https://web.push.apple.com/id#x","https://web.push.apple.com/../id"])
      expect(validEndpoint(value)).toBe(false);
    for(const address of ["127.0.0.1","169.254.169.254","::1","fc00::2","::ffff:127.0.0.1"])
      expect(publicAddress({address,family:address.includes(":")?6:4})).toBe(false);
  });
  it("enforces order, quote, hold and provider deadlines together",async()=>{
    const {enoughTime}=await import("../services/paymentService.js");
    const near=new Date(Date.now()+301000),later=new Date(Date.now()+1200000);
    const o={review:{dueAt:later,pieceUntil:later},setStockReserved:true,setReservedUntil:later};
    expect(enoughTime(o,later,later.toISOString())).toBe(true);
    expect(enoughTime(o,later,near.toISOString())).toBe(false);
    expect(enoughTime(o,near)).toBe(false);
    expect(enoughTime({...o,setReservedUntil:near})).toBe(false);
    expect(enoughTime({...o,setReservedUntil:null})).toBe(false);
    expect(enoughTime({...o,review:{dueAt:near}})).toBe(false);
  });

  it("final batch preserves a losing request key when the winning inquiry closes",async()=>{
    const {default:I}=await import("../models/OrderInquiry.js");
    const f=await fixture(),url="/orders/support/"+f.row._id;
    const body={subject:"Package",category:"delivery",message:"Please check",requestId:randomUUID()};
    const first=await call(url,owner,body);
    expect(first.code).toBe(201);
    const id=new mongoose.Types.ObjectId(first.data.item._id);
    const tab={...body,requestId:randomUUID()};
    const original=I.updateOne;
    let changed=false;
    I.updateOne=async function(query,...args){
      if(query.fingerprint && !changed){
        changed=true;
        await I.collection.updateOne({_id:id},{$set:{status:"resolved"},$inc:{__v:1}});
      }
      return original.call(this,query,...args);
    };
    try{expect((await call(url,owner,tab)).code).toBe(409);}
    finally {I.updateOne=original;}
    expect(changed).toBe(true);
    expect((await call(url,owner,tab)).code).toBe(409);
    expect(await I.countDocuments({order:f.row._id})).toBe(1);
    expect((await call(url,owner,{...body,requestId:randomUUID()})).code).toBe(201);
  });
  it("final batch rejects a replay while the losing key is still being linked",async()=>{
    const {default:I}=await import("../models/OrderInquiry.js");
    const who=await user("customer"),f=await fixture({userId:who._id}),url="/orders/support/"+f.row._id;
    const body={subject:"Parcel",category:"other",message:"Delivery",requestId:randomUUID()};
    const first=await call(url,who,body);
    expect(first.code).toBe(201);
    const id=new mongoose.Types.ObjectId(first.data.item._id);
    const tab={...body,requestId:randomUUID()};
    const original=I.updateOne;
    let overlap;
    I.updateOne=async function(query,...args){
      if(query.fingerprint && overlap===undefined){
        overlap=null;
        await I.collection.updateOne({_id:id},{$set:{status:"closed"},$inc:{__v:1}});
        overlap=await call(url,who,tab);
      }
      return original.call(this,query,...args);
    };
    try{expect((await call(url,who,tab)).code).toBe(409);}
    finally {I.updateOne=original;}
    expect(overlap?.code).toBe(409);
    expect((await call(url,who,tab)).code).toBe(409);
    expect(await I.countDocuments({order:f.row._id})).toBe(1);
    expect((await I.collection.findOne({_id:id})).requestKeys).toHaveLength(2);
  });
  it("final batch protects a delayed retry when the inline alias list is full",async()=>{
    const {default:I}=await import("../models/OrderInquiry.js");
    const who=await user("customer"),f=await fixture({userId:who._id}),url="/orders/support/"+f.row._id;
    const body={subject:"Parcel",category:"other",message:"Receipt",requestId:randomUUID()};
    const saved=await call(url,who,body);
    expect(saved.code).toBe(201);
    const _id=new mongoose.Types.ObjectId(saved.data.item._id);
    await I.collection.updateOne({_id},{$push:{requestKeys:{$each:Array.from({length:99},()=>String(oid()))}}});
    const tab={...body,requestId:randomUUID()};
    expect((await call(url,who,tab)).code).toBe(409);
    await I.collection.updateOne({_id},{$set:{status:"closed"}});
    expect((await call(url,who,tab)).code).toBe(409);
    expect((await I.collection.findOne({_id})).requestKeys).toHaveLength(100);
    expect(await I.countDocuments({order:f.row._id})).toBe(1);
  });
  it("final batch blocks an old status version and a repeated admin reply ID",async()=>{
    const who=await user("customer"),f=await fixture({userId:who._id}),url="/orders/support/"+f.row._id;
    const {data:{item}}=await call(url,who,{subject:"Order",message:"Help",category:"other",requestId:randomUUID()});
    const patch=b=>call(url+"/"+item._id,admin,b,"PATCH");
    const reply={kind:"reply",text:"Received",version:0,requestId:randomUUID()};
    expect((await patch(reply)).code).toBe(200);
    expect((await patch({...reply,version:1})).code).toBe(409);
    const action={kind:"status",status:"closed",version:1,requestId:randomUUID()};
    expect((await patch(action)).code).toBe(200);
    expect((await patch({...action,requestId:randomUUID(),status:"in_progress"})).code).toBe(409);
    const check=(await call(url,who)).data.items[0];
    expect(check.status).toBe("closed");
    expect(check.replies).toHaveLength(1);
  });
  for(const extra of [""," Zoho adjustment was already pushed - reverse it manually in Zoho."])
    it("final batch removes only the completed refund instruction"+extra,async()=>{
      const issue="Stock restored. REFUND REQUIRED: order was cancelled after payment - refund in Cashfree dashboard."+extra;
      const f=await fixture({status:"cancelled",stockRestored:true,paymentIssue:issue,refundRequired:true});
      // These cases must not spend the eight-per-minute budget of the earlier refund tests.
      const reviewer=await user("admin");
      const resolve=()=>call("/payments/refunds/"+f.row._id+"/resolve",reviewer,{references:["ref"]});
      evidence(f.row.orderNumber,"p1",999);
      expect((await resolve()).code).toBe(409);
      expect((await f.read()).paymentIssue).toBe(issue);
      evidence(f.row.orderNumber,"p1");
      expect((await resolve()).code).toBe(200);
      const row=await f.read();
      expect(row.refundRequired).toBe(false);
      expect(row.refundHistory[0].priorIssue).toBe(issue);
      expect(row.paymentIssue).toBe(extra.trim());
    });
  it("final batch throttled requests do not count as password failures for a fresh pair",async()=>{
    const identifier=randomUUID()+"@example.test";
    const login=async ip=>(await fetch(base+"/login",{method:"POST",headers:{
      "Content-Type":"application/json","X-Forwarded-For":ip},body:JSON.stringify({identifier})})).status;
    for(let i=0;i<10;i++) expect(await login("192.0.2.11")).toBe(401);
    expect(await login("192.0.2.12")).toBe(401);
    for(let i=0;i<10;i++) expect(await login("192.0.2.13")).toBe(429);
    const {loginKey}=await import("../middlewares/authLimits.js");
    const key=await loginKey({body:{identifier}});
    const limits=mongoose.connection.collection("ratelimits");
    await limits.updateOne({_id:"login-paced:"+key},{$set:{expiresAt:new Date(0)}});
    expect(await login("192.0.2.13")).toBe(401);
    expect(await login("192.0.2.11")).toBe(429);
    // The limiter releases rejected requests on the response finish event.
    // Observe completion before closing the local MongoDB connection.
    await vi.waitFor(async()=>{
      expect((await limits.findOne({_id:"login-pair:"+key+":192.0.2.11"})).hits).toBe(10);
      expect((await limits.findOne({_id:"login-pair:"+key+":192.0.2.13"})).hits).toBe(1);
    });
  });
  it("final batch reads a legacy resolution without leaking history or changing the order",async()=>{
    const issue="REFUND REQUIRED: order was cancelled after payment — refund in Cashfree dashboard.";
    const f=await fixture({status:"cancelled",stockRestored:true,paymentIssue:issue,
      refundRequired:false,duplicatePaymentIds:[]});
    const history={order:f.row.orderNumber,actor:"admin",action:"refund.resolved",priorIssue:issue,
      extraPayments:[],at:new Date(),verified:[{amount:1000,reference:"ref",status:"SUCCESS",currency:"INR"}]};
    await Order.collection.updateOne({_id:f.row._id},{$set:{refundHistory:[history]}});
    const result=await call(f.path,admin);
    expect(result.code).toBe(200);
    expect(result.data.order.paymentIssue).toBe("");
    expect(result.data.order.refundHistory).toBeUndefined();
    expect((await f.read()).paymentIssue).toBe(issue);
    await Order.collection.updateOne({_id:f.row._id},{$set:{"refundHistory.0.verified.0.amount":999}});
    expect((await call(f.path,admin)).data.order.paymentIssue).toBe(issue);
  });
});
