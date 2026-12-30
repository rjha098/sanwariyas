import {describe,it,expect,beforeAll,afterAll} from "vitest";
import mongoose from "mongoose";
import {MongoMemoryServer,MongoMemoryReplSet} from "mongodb-memory-server";
import {randomUUID} from "node:crypto";
import Order from "../models/Order.js";
import Product from "../models/Product.js";
import Movement from "../models/StockMovement.js";
import {createOrder,markOrderPaid,retryOrderEffects,updateOrderStatus} from "../services/orderService.js";

const buyer={name:"Buyer",email:"qa@example.test",phone:""};
const address={addressLine1:"1 Rd",city:"Jaipur",state:"Rajasthan",pincode:"302001",country:"India"};
const oid=()=>new mongoose.Types.ObjectId();
const make=(sets=false)=>Product.create({name:"Fabric",slug:randomUUID(),sku:randomUUID(),
  description:"test",price:500,image:"x",gstRate:5,hsnCode:"6211",stock:sets?28:50,
  setConfigs:sets?[{setId:"A",piecesPerSet:4,sizes:[{size:"L",qty:4}],
    colours:[{colour:"Blue",availableSets:7}]}]:[]});
const pieces=p=>createOrder(oid(),buyer,[{productId:p.id,pieces:10}],address);
const sets=(user,ps)=>createOrder(user,buyer,ps.map(p=>({productId:p.id,setId:"A",colour:"Blue",sets:2})),
  address,{forReview:true,checkoutId:randomUUID()});
async function interrupt(collection,method,match,run,committed=true) {
  const saved=collection[method];
  let hit=false;
  collection[method]=async function(...args){
    if (hit || !match(args[1])) return saved.apply(this,args);
    hit=true;
    if(committed) await saved.apply(this,args);
    throw Error("test interrupted write");
  };
  try {await expect(run()).rejects.toThrow("test interrupted write");}
  finally {collection[method]=saved;}
  expect(hit).toBe(true);
}
for(const repl of [false,true]) describe(repl?"replica set":"standalone",()=>{
  let db;
  beforeAll(async()=>{
    process.env.GST_DEFAULT_HSN="6204";process.env.GST_DEFAULT_RATE="5";
    db=repl?await MongoMemoryReplSet.create({replSet:{count:1,ip:"127.0.0.1"}})
      :await MongoMemoryServer.create({instance:{ip:"127.0.0.1"}});
    await mongoose.connect(db.getUri("stock_work_test"));
    await Promise.all(Object.values(mongoose.models).map(m=>m.init()));
  });
  afterAll(async()=>{await mongoose.disconnect();await db.stop();});
  for(const fault of ["payment claim","product reply","movement reply","close reply"]) {
    it("resumes after a lost "+fault+" and cancels exactly once",async()=>{
      const p=await make(),o=await pieces(p);
      const pay=()=>markOrderPaid(o._id,{cfPaymentId:"test-1"});
      const target={
        "payment claim":[Order.collection,"findOneAndUpdate",u=>u.$set?.stockWork?.kind==="sale"],
        "product reply":[Product.collection,"findOneAndUpdate",u=>u.$inc?.stock===-10],
        "movement reply":[Movement.collection,"updateOne",u=>u.$setOnInsert?.type==="order_sale"],
        "close reply":[Order.collection,"updateOne",u=>u.$set?.stockDeducted===true],
      }[fault];
      await interrupt(...target,pay);
      await retryOrderEffects();
      const recovered=await Order.collection.findOne({_id:o._id});
      expect(recovered.stockDeducted).toBe(true);
      expect(recovered.taxInvoiceNumber).toBeTruthy();
      expect(recovered.stockWork).toBeUndefined();
      await Promise.all([pay(),pay(),pay()]);
      const row=await Order.collection.findOne({_id:o._id});
      expect(row).toMatchObject({stockDeducted:true,stockShortLines:[],paymentStatus:"paid"});
      expect(row.taxInvoiceNumber).toBeTruthy();
      expect(row.stockWork).toBeUndefined();
      expect(await Movement.countDocuments({product:p._id,type:"order_sale"})).toBe(1);
      const stock=await Product.collection.findOne({_id:p._id});
      expect(stock.stock).toBe(40);
      expect(stock.stockReceipt).toBeUndefined();
      await updateOrderStatus(o._id,{status:"cancelled"});
      await retryOrderEffects();
      expect((await Product.findById(p._id)).stock).toBe(50);
    });
  }
  for(const n of [1,2]) it("restores all holds after interruption on set line "+n,async()=>{
    const ps=[await make(true),await make(true)],user=oid();
    let index=0;
    await interrupt(Product.collection,"findOneAndUpdate",u=>Array.isArray(u)&&++index===n,
      ()=>sets(user,ps),n===1);
    await retryOrderEffects();
    expect(await Order.countDocuments({userId:user})).toBe(0);
    for(const p of ps) {
      const row=await Product.collection.findOne({_id:p._id});
      expect(row.stock).toBe(28);
      expect(row.setConfigs[0].colours[0].availableSets).toBe(7);
      expect(row.stockReceipt).toBeUndefined();
    }
  });
  it("recovers a pending rollback after its worker leaves",async()=>{
    const p=await make(true),user=oid();
    const original=Product.collection.findOneAndUpdate;
    Product.collection.findOneAndUpdate=async function(...args){
      if(!Array.isArray(args[1])) return original.apply(this,args);
      await original.apply(this,args);
      throw Error("interrupted");
    };
    try { await expect(sets(user,[p])).rejects.toThrow(); }
    finally {Product.collection.findOneAndUpdate=original;}
    const draft=await Order.collection.findOne({userId:user});
    if(!repl){
      expect(draft.stockWork.undo).toBe(true);
      await Order.updateOne({_id:draft._id},{$set:{"stockWork.until":new Date(0)}});
    }
    await retryOrderEffects();
    await retryOrderEffects();
    expect(await Order.countDocuments({userId:user})).toBe(0);
    expect((await Product.findById(p._id)).stock).toBe(28);
  });
  for(const action of ["failed","expiry","cancel"]) it("normal recovery after interrupted "+action,async()=>{
    expect(process.env.STOCK_RECOVERY_TEST_ENABLED).not.toBe("1");
    const {markOrderFailed,releaseExpiredReservations}=await import("../services/orderService.js");
    const p=await make(true),o=await sets(oid(),[p]);
    if(action==="expiry") await Order.updateOne({_id:o._id},{$set:{setReservedUntil:new Date(0)}});
    const run=()=>action==="failed"?markOrderFailed(o._id):action==="expiry"?releaseExpiredReservations():
      updateOrderStatus(o._id,{status:"cancelled"});
    await interrupt(Movement.collection,"updateOne",()=>true,run);
    await Promise.all([retryOrderEffects(),retryOrderEffects()]);
    await run();
    const saved=await Order.collection.findOne({_id:o._id});
    expect(saved.restoreJob).toBeUndefined();
    expect(saved.setStockReserved).toBe(false);
    expect((await Product.findById(p._id)).stock).toBe(28);
    expect(await Movement.countDocuments({product:p._id,type:"order_release"})).toBe(1);
  });
  it("resumes an interrupted shortage debit, then restores just once",async()=>{
    const {resolveShortage}=await import("../services/orderService.js");
    const p=await make(),o=await pieces(p);
    await Product.updateOne({_id:p._id},{$set:{stock:2}});
    await markOrderPaid(o._id,{cfPaymentId:"short-paid"});
    const row=await Order.findById(o._id);
    expect(row.stockShortLines).toHaveLength(1);
    const run=()=>resolveShortage(o._id,{role:"admin",id:String(oid())},row.stockShortLines[0]);
    await expect(run()).rejects.toMatchObject({statusCode:409});
    await Product.updateOne({_id:p._id},{$set:{stock:12}});
    await interrupt(Movement.collection,"updateOne",()=>true,run);
    await retryOrderEffects();
    await expect(run()).rejects.toMatchObject({statusCode:409});
    expect((await Product.findById(p._id)).stock).toBe(2);
    await updateOrderStatus(o._id,{status:"cancelled"});
    await retryOrderEffects();
    expect((await Product.findById(p._id)).stock).toBe(12);
  });
  it("does not resolve a shortage from a different customer’s unexpired piece hold",async()=>{
    const {resolveShortage}=await import("../services/orderService.js");
    const p=await make(),o=await pieces(p),other=await pieces(p);
    await Product.updateOne({_id:p._id},{$set:{stock:1}});
    await markOrderPaid(o._id,{cfPaymentId:"paid-short"});
    const key=(await Order.findById(o._id)).stockShortLines[0];
    await Product.updateOne({_id:p._id},{$set:{stock:12}});
    await Order.collection.updateOne({_id:other._id},{$set:{"review.pieceUntil":new Date(Date.now()+60000)}});
    const run=()=>resolveShortage(o._id,{role:"admin",id:String(oid())},key);
    await expect(run()).rejects.toMatchObject({statusCode:409});
    expect((await Product.findById(p._id)).stock).toBe(12);
    await Order.collection.updateOne({_id:other._id},{$set:{"review.pieceUntil":new Date(0)}});
    await run();
    expect((await Product.findById(p._id)).stock).toBe(2);
  });
  it("persists a single GST ticket after write failure and concurrent retry",async()=>{
    const {ensureTaxInvoiceNumber}=await import("../services/orderService.js");
    const {default:Counter}=await import("../models/Counter.js");
    const [a,b]=await Promise.all([pieces(await make()),pieces(await make())]);
    await Order.updateMany({_id:{$in:[a._id,b._id]}},{$set:{paymentStatus:"paid",paidAt:new Date()}});
    await interrupt(Order.collection,"updateOne",u=>!!u.$set?.taxInvoiceNumber,()=>ensureTaxInvoiceNumber(a._id),false);
    const ticket=(await Counter.collection.findOne({ticket:{$exists:true}})).ticket;
    await retryOrderEffects();
    const values=await Promise.all(Array.from({length:20},()=>ensureTaxInvoiceNumber(a._id)));
    expect([...new Set(values)]).toEqual([ticket.number]);
    const next=await ensureTaxInvoiceNumber(b._id);
    expect(Number(next.split("/").pop())).toBe(Number(ticket.number.split("/").pop())+1);
  });

  it("final batch flag off recovers a lost cancellation credit with competing retries",async()=>{
    expect(process.env.STOCK_RECOVERY_TEST_ENABLED).not.toBe("1");
    const p=await make(),o=await pieces(p);
    await markOrderPaid(o._id,{cfPaymentId:"verified-local"});
    expect((await Product.findById(p._id)).stock).toBe(40);
    await interrupt(Product.collection,"findOneAndUpdate",u=>u.$inc?.stock===10,
      ()=>updateOrderStatus(o._id,{status:"cancelled"}));
    await Promise.all([retryOrderEffects(),retryOrderEffects()]);
    await retryOrderEffects();
    const row=await Order.collection.findOne({_id:o._id});
    expect(row).toMatchObject({status:"cancelled",stockRestored:true,refundRequired:true});
    expect(row.restoreJob).toBeUndefined();
    expect((await Product.findById(p._id)).stock).toBe(50);
    expect(await Movement.countDocuments({product:p._id,type:"order_cancel"})).toBe(1);
  });
});
