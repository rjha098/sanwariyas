// No provider traffic. Every integration request is handled by a synthetic transport.
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import Product from "../models/Product.js";
import Order from "../models/Order.js";
import Run from "../models/ZohoSyncRun.js";
import { clearTokenCache, listAllItems } from "../services/zohoService.js";
import { syncStockFromZoho, retryFailedOrderPushes, pushOrderToZoho } from "../services/zohoSyncService.js";
import { zohoResolveReview } from "../controllers/zohoController.js";

let mongo, posts, list, send, configs;
const id = () => new mongoose.Types.ObjectId();
const confirmed = () => Response.json({code:0,inventory_adjustment:{inventory_adjustment_id:"adjust-1"}});
const read = _id => Order.collection.findOne({_id});
async function sale(extra={},linked=true){
  const p=id(), sku=String(p).toUpperCase(), o=id();
  await Product.collection.insertOne({_id:p,sku,slug:String(p),stock:17,zohoItemId:linked?"item-"+p:""});
  await Order.collection.insertOne({_id:o,invoiceNumber:"inv-"+o,orderNumber:"fixture-"+o,paymentStatus:"paid",paidAt:new Date(1000),
    stockDeducted:true,status:"confirmed",items:[{product:p,sku,pieces:10}],...extra});
  return {sku,p,o};
}
beforeAll(async()=>{
  mongo=await MongoMemoryServer.create({instance:{ip:"127.0.0.1"}});
  vi.stubGlobal("fetch",async(url,options)=>{
    const {pathname}=new URL(url);
    configs.push(options);
    if (pathname==="/oauth/v2/token") return Response.json({access_token:"test-only"});
    if (pathname.endsWith("/items")) return list();
    if (pathname.endsWith("/inventoryadjustments")) {
      posts.push(JSON.parse(options.body));
      return send();
    }
    throw Error("Unexpected integration request");
  });
  for (const k of ["CLIENT_ID","CLIENT_SECRET","REFRESH_TOKEN","ORGANIZATION_ID"]) vi.stubEnv("ZOHO_"+k,"local");
  for (const k of ["ENABLED","STOCK_MASTER","ALLOW_PUSH_IN_SANDBOX","PUSH_ORDERS"]) vi.stubEnv("ZOHO_"+k,"true");
  vi.stubEnv("ZOHO_STOCK_FIELD","available_stock");
});
beforeEach(async()=>{
  await mongoose.disconnect();
  await mongoose.connect(mongo.getUri("zoho_test_"+id()));
  await Promise.all([Product.init(),Order.init()]);
  clearTokenCache();
  configs=[];
  posts=[];
  send=confirmed;
  list=()=>Response.json({code:0,items:[]});
});
afterAll(async()=>{
  clearTokenCache();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await mongoose.disconnect();
  await mongo?.stop();
});
it("claims an eligible sale once, with a confirmed ID and no redirect following",async()=>{
  const {o,p}=await sale();
  const result=await Promise.all([pushOrderToZoho(o),pushOrderToZoho(o)]);
  expect(result.filter(r=>r.pushed)).toHaveLength(1);
  expect(posts).toHaveLength(1);
  expect(posts[0].line_items).toMatchObject([{item_id:"item-"+p,quantity_adjusted:-10}]);
  expect(await read(o)).toMatchObject({zohoPushed:true,zohoAdjustmentId:"adjust-1"});
  expect(configs.every(c=>c.redirect==="error" && c.signal)).toBe(true);
});
it.each([{paymentStatus:"pending"},{stockDeducted:false},{stockRestored:true},{status:"cancelled"}])(
  "skips ineligible orders %o",async extra=>{
    const {o}=await sale(extra);
    expect(await pushOrderToZoho(o)).toMatchObject({skipped:true});
    expect(posts).toHaveLength(0);
  });
it("holds an unlinked tracked SKU and retries only when the complete order can be sent",async()=>{
  const {o,sku}=await sale({},false);
  expect((await pushOrderToZoho(o)).pushed).toBe(false);
  expect(posts).toHaveLength(0);
  list=()=>Response.json({code:0,items:[{sku,item_id:"found"}]});
  expect(await retryFailedOrderPushes()).toBe(1);
  expect(posts).toHaveLength(1);
  expect(await read(o)).toMatchObject({zohoPushed:true});
});
it.each([
  ["unreadable reply",()=>new Response("{")],
  ["missing adjustment",()=>Response.json({code:0})],
  ["upstream outage",()=>new Response("unavailable",{status:503})],
  ["dropped response",()=>{throw Error("disconnected");}],
])("holds %s for review and never replays it",async(label,response)=>{
  const {o}=await sale();
  send=response;
  expect((await pushOrderToZoho(o)).pushed).toBe(false);
  expect(await read(o)).toMatchObject({zohoNeedsReview:true,zohoPushLockedAt:null});
  expect((await pushOrderToZoho(o)).skipped).toBe(true);
  expect(posts).toHaveLength(1);
});
it("requires review after a lost acknowledgement in the local database",async()=>{
  const {o}=await sale();
  send=()=>{
    vi.spyOn(Order,"updateOne").mockRejectedValueOnce(Error("database reply lost"));
    return confirmed();
  };
  try {
    await pushOrderToZoho(o);
    expect(await read(o)).toMatchObject({zohoNeedsReview:true});
    await retryFailedOrderPushes();
    expect(posts).toHaveLength(1);
  } finally { vi.restoreAllMocks(); }
});
it("quarantines an interrupted claim until an admin confirms it was not applied",async()=>{
  const {o}=await sale({zohoPushLockedAt:new Date(1)});
  await pushOrderToZoho(o);
  expect(posts).toHaveLength(0);
  expect(await read(o)).toMatchObject({zohoNeedsReview:true,zohoPushLockedAt:null});
  const res={status(){return this;},json:vi.fn()};
  await zohoResolveReview({params:{id:String(o)},body:{applied:false}},res);
  expect(res.json).toHaveBeenCalledWith(expect.objectContaining({success:true}));
  expect(await retryFailedOrderPushes()).toBe(1);
  expect(posts).toHaveLength(1);
});
it("does not overwrite stock while a sale is awaiting review",async()=>{
  const {sku,p}=await sale({zohoNeedsReview:true,zohoPushError:"uncertain"});
  list=()=>Response.json({code:0,items:[{sku,item_id:"item-"+p,available_stock:37}]});
  await syncStockFromZoho();
  expect((await Product.collection.findOne({_id:p})).stock).toBe(17);
  expect(posts).toHaveLength(0);
});
it("ignores an old stock listing when a pending sale finishes during the fetch",async()=>{
  const {sku,p,o}=await sale({zohoPushLockedAt:new Date()});
  list=async()=>{
    await Order.collection.updateOne({_id:o},{$set:{zohoPushLockedAt:null,zohoPushed:true}});
    return Response.json({code:0,items:[{sku,item_id:"item-"+p,available_stock:41}]});
  };
  await syncStockFromZoho();
  expect((await Product.collection.findOne({_id:p})).stock).toBe(17);
});
it("rejects missing item data and incomplete pagination",async()=>{
  list=()=>Response.json({code:0});
  await expect(listAllItems()).rejects.toThrow();
  list=()=>Response.json({code:0,items:[],page_context:{has_more_page:true}});
  await expect(listAllItems()).rejects.toThrow();
});
it("releases the sync flag after a transient database startup failure",async()=>{
  vi.spyOn(Run,"create").mockRejectedValueOnce(Error("temporary failure"));
  try {
    await expect(syncStockFromZoho()).rejects.toThrow("temporary failure");
    await expect(syncStockFromZoho()).resolves.toMatchObject({zohoItems:0});
  } finally {vi.restoreAllMocks();}
});
it("leaves an untracked item unpushed without creating a fake adjustment",async()=>{
  const {o,p}=await sale();
  await Product.collection.updateOne({_id:p},{$set:{stock:null}});
  expect((await pushOrderToZoho(o)).skipped).toBe(true);
  expect((await read(o)).zohoPushed).not.toBe(true);
  expect((await read(o)).zohoPushLockedAt).toBeNull();
  expect(posts).toHaveLength(0);
});
it("does not submit after cancellation during the SKU lookup",async()=>{
  const {o,sku}=await sale({},false);
  list=async()=>{
    await Order.collection.updateOne({_id:o},{$set:{status:"cancelled",stockRestored:true}});
    return Response.json({code:0,items:[{sku,item_id:"found"}]});
  };
  expect((await pushOrderToZoho(o)).pushed).toBe(false);
  expect(posts).toHaveLength(0);
});
it("requires review after a cancellation overlaps an acknowledged remote adjustment",async()=>{
  const {o}=await sale();
  send=async()=>{
    await Order.collection.updateOne({_id:o},{$set:{status:"cancelled",stockRestored:true}});
    return confirmed();
  };
  await pushOrderToZoho(o);
  expect(await read(o)).toMatchObject({zohoNeedsReview:true,zohoAdjustmentId:"adjust-1"});
  expect(posts).toHaveLength(1);
});
it("rejects duplicate SKU data before any local link or stock changes",async()=>{
  const {p,sku}=await sale();
  list=()=>Response.json({code:0,items:[1,2].map(item_id=>({sku,item_id,available_stock:44}))});
  await expect(syncStockFromZoho()).rejects.toThrow(/Duplicate SKU/);
  expect(await Product.collection.findOne({_id:p})).toMatchObject({stock:17,zohoItemId:"item-"+p});
});
it("allows a definitive rejection to retry and keeps the next acknowledgement",async()=>{
  const {o}=await sale();
  send=()=>Response.json({code:17},{status:400});
  expect((await pushOrderToZoho(o)).pushed).toBe(false);
  send=confirmed;
  expect(await retryFailedOrderPushes()).toBe(1);
  expect((await read(o)).zohoAdjustmentId).toBe("adjust-1");
  expect(await retryFailedOrderPushes()).toBe(0);
  expect(posts).toHaveLength(2);
});
