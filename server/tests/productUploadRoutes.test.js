// Local HTTP, a disposable database and synthetic images. Both provider transports are mocked.
import { beforeAll, afterAll, afterEach, expect, it, vi } from "vitest";
import { S3Client } from "@aws-sdk/client-s3";
import { crc32 } from "node:zlib";
import { setTimeout as wait } from "node:timers/promises";
import express from "express";
import mongoose from "mongoose";
import ExcelJS from "exceljs";
import sharp from "sharp";
import { MongoMemoryServer } from "mongodb-memory-server";
import StockMovement from "../models/StockMovement.js";
import Product from "../models/Product.js";
import { clearTokenCache } from "../services/zohoService.js";

const originalFetch = globalThis.fetch;
const headers = ["sku","name","slug","description","price","category","stock","image"];
const data = (sku, qty = 31) => [sku,"Updated suit",sku.toLowerCase(),"Printed cotton suit",749,"Suits",qty,"photo.jpg"];
const csv = sku => [headers, data(sku)].map(r => r.join(",")).join("\n");
const old = "https://assets.invalid/products/prior.webp";
const puts = [], deletions = [];
let mongo, http, base, auth, zip, onUpload;

function photoZip(bytes) {
  const name = Buffer.from("photo.jpg");
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(33, 12);
  local.writeUInt32LE(crc32(bytes), 14);
  local.writeUInt32LE(bytes.length, 18);
  local.writeUInt32LE(bytes.length, 22);
  local.writeUInt16LE(name.length, 26);

  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  local.copy(central, 6, 4, 30);

  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + name.length, 12);
  end.writeUInt32LE(local.length + name.length + bytes.length, 16);
  return Buffer.concat([local, name, bytes, central, name, end]);
}

beforeAll(async () => {
  vi.stubEnv("AUTH_SECRET", "test-only-product-upload");
  vi.stubEnv("ADMIN_EMAIL", "admin@review.invalid");
  vi.stubEnv("ZOHO_ENABLED","false");
  vi.stubEnv("ZOHO_PUSH_ORDERS","false");
  for (const key of ["ACCOUNT_ID","ACCESS_KEY_ID","SECRET_ACCESS_KEY","BUCKET"])
    vi.stubEnv("R2_"+key,"local");
  vi.stubEnv("R2_PUBLIC_URL","https://assets.invalid");
  const sizes = new Map();
  vi.spyOn(S3Client.prototype,"send").mockImplementation(async cmd => {
    if (cmd.constructor.name === "PutObjectCommand") {
      puts.push(cmd.input.Key);
      sizes.set(cmd.input.Key,cmd.input.Body.length);
      await onUpload?.();
      return {};
    }
    if (cmd.constructor.name === "HeadObjectCommand") return {ContentLength:sizes.get(cmd.input.Key)};
    if (cmd.constructor.name === "DeleteObjectsCommand") {
      deletions.push(...cmd.input.Delete.Objects.map(o => o.Key));
      return { Deleted: cmd.input.Delete.Objects };
    }
    throw Error("Unexpected storage operation");
  });
  mongo = await MongoMemoryServer.create({instance:{ip:"127.0.0.1"}});
  await mongoose.connect(mongo.getUri("upload_test"));
  const {default: routes} = await import("../routes/productRoutes.js");
  const {setAdminSession,createAccessToken} = await import("../utils/authUtils.js");
  const email = process.env.ADMIN_EMAIL;
  await setAdminSession(email,"upload");
  auth = {Authorization:"Bearer "+createAccessToken({role:"admin",email,sessionId:"upload"})};
  const app = express();
  app.use("/api/products",routes);
  await new Promise(resolve => { http = app.listen(0,"127.0.0.1",resolve); });
  base = "http://127.0.0.1:"+http.address().port+"/api/products/bulk-import";
  zip = photoZip(await sharp({create:{width:60,height:90,channels:3,background:"red"}}).jpeg().toBuffer());
});
afterEach(() => {
  puts.length = deletions.length = 0;
  onUpload = undefined;
  vi.unstubAllGlobals();
  clearTokenCache();
  vi.stubEnv("ZOHO_ENABLED","false");
});
afterAll(async () => {
  if (http) await new Promise(resolve => http.close(resolve));
  await mongoose.disconnect();
  await mongo?.stop();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function seed(sku, gallery = false) {
  return Product.create({sku,slug:sku.toLowerCase(),name:"Original suit",description:"Printed cotton suit",
    category:"Suits",price:749,gstRate:5,hsnCode:"6211",stock:20,image:old,
    colourImages:gallery?[{colour:"Red",images:[old]}]:[]});
}
async function submit(bytes, ext="csv", dry=false, images=zip) {
  const body = new FormData();
  body.set("csv",new Blob([bytes]),"products."+ext);
  body.set("zip",new Blob([images]),"images.zip");
  body.set("dryRun",String(dry));
  const res = await originalFetch(base,{method:"POST",headers:auth,body});
  expect(res.status).toBe(202);
  return (await res.json()).jobId;
}
async function status(id) {
  const res = await originalFetch(base+"/jobs/"+id,{headers:auth});
  expect(res.status).toBe(200);
  return (await res.json()).job;
}
async function finish(id) {
  for(let i=0;i<600;i++) {
    const job = await status(id);
    if (["done","failed"].includes(job.status)) return job;
    await wait(40);
  }
  throw Error("Import timed out");
}
async function book(rows) {
  const wb = new ExcelJS.Workbook();
  wb.addWorksheet("Products").addRows(rows);
  return wb.xlsx.writeBuffer();
}
it("keeps template, upload and status admin-only",async()=>{
  for (const [url,method] of [["/template","GET"],["","POST"],["/jobs/example","GET"]])
    expect([401,403]).toContain((await originalFetch(base+url,{method})).status);
  const res=await originalFetch(base+"/template",{headers:auth});
  expect(res.status).toBe(200);
  expect(await res.text()).toMatch(/sku/i);
});
it("previews and imports an Excel product sheet including explicit zero stock",async()=>{
  const sku="UPLOADXLS";
  const bytes=await book([headers,data(sku,0)]);
  const preview=await finish(await submit(bytes,"xlsx",true));
  expect(preview,preview.error).toMatchObject({status:"done",summary:{valid:1,willCreate:1}});
  expect(puts).toHaveLength(0);
  expect(await Product.exists({sku})).toBeNull();
  const result=await finish(await submit(bytes,"xlsx"));
  expect(result.rows[0],result.rows[0]?.message).toMatchObject({status:"created"});
  expect(await Product.findOne({sku})).toMatchObject({stock:0});
});
it("rejects ambiguous, calculated and oversized product sheets before any upload",async()=>{
  for(const rows of [
    [[...headers,"qty"],[...data("DUP"),99]],
    [headers,data("CACHED",{formula:"1+1",result:4})],
    [headers,...Array.from({length:1001},(_,i)=>data("ITEM"+i))],
  ]) {
    const job = await finish(await submit(await book(rows),"xlsx"));
    expect(job.status).toBe("failed");
    expect(job.error).toMatch(/duplicate|formula|1000/i);
  }
  expect(puts).toHaveLength(0);
});
it("persists one movement across a retry and retains a colour-only image",async()=>{
  const sku="UPLOADCSV";
  const p=await seed(sku,true);
  for(const dry of [true,false,false]){
    const job=await finish(await submit(csv(sku),"csv",dry));
    expect(job.rows[0],job.rows[0]?.message).toMatchObject({status:dry?"will-update":"updated"});
  }
  expect(puts).toHaveLength(2);
  expect(deletions).toEqual([]);
  expect((await Product.findById(p._id)).image).toContain(puts[0]);
  expect(await StockMovement.find({sku}).lean()).toMatchObject([{before:20,after:31,change:11,type:"import"}]);
});
it("removes only the uncommitted upload after conversion to sets, with no movement",async()=>{
  const sku="CONVERT";
  const p=await seed(sku);
  onUpload=()=>Product.collection.updateOne({_id:p._id},{$set:{setConfigs:[{
    setId:"A",piecesPerSet:5,sizes:[{size:"M",qty:5}],colours:[{colour:"Red",availableSets:4}]
  }]}});
  const job=await finish(await submit(csv(sku)));
  expect(job.rows[0].status).toBe("failed");
  expect(puts).toHaveLength(1);
  expect(deletions).toEqual(puts);
  expect(await Product.findById(p._id)).toMatchObject({stock:20,image:old,setConfigs:[{piecesPerSet:5}]});
  expect(await StockMovement.countDocuments({sku})).toBe(0);
});
it("rejects a mismatched image checksum before publishing or changing stock",async()=>{
  const sku="BADZIP";
  await seed(sku);
  const damaged=Buffer.from(zip);
  damaged[damaged.length-22-9-46+16]^=1;
  const job=await finish(await submit(csv(sku),"csv",false,damaged));
  expect(job.rows[0].status).toBe("failed");
  expect(puts).toHaveLength(0);
  expect(await StockMovement.countDocuments({sku})).toBe(0);
});
it("ignores CSV stock under Zoho ownership and waits for the simulated pull",async()=>{
  const sku="MASTER";
  await seed(sku);
  const gate = Promise.withResolvers();
  let waiting=false;
  vi.stubGlobal("fetch",async url=>{
    const path = new URL(url).pathname;
    if (path==="/oauth/v2/token") return Response.json({access_token:"dummy"});
    if (!path.endsWith("/items")) throw Error("Unexpected integration request");
    waiting=true;
    await gate.promise;
    return Response.json({code:0,items:[{sku,item_id:"1234",available_stock:16}]});
  });
  for(const k of ["CLIENT_ID","CLIENT_SECRET","REFRESH_TOKEN","ORGANIZATION_ID"]) vi.stubEnv("ZOHO_"+k,"local");
  vi.stubEnv("ZOHO_ENABLED","true");
  vi.stubEnv("ZOHO_STOCK_MASTER","true");
  const id=await submit(csv(sku));
  let during, product;
  try {
    await vi.waitFor(()=>expect(waiting).toBe(true),{timeout:10000});
    during=await status(id);
    product=await Product.findOne({sku}).lean();
  } finally { gate.resolve(); }
  const job=await finish(id);
  expect(during.status).toBe("running");
  expect(product).toMatchObject({stock:20,name:"Updated suit"});
  expect(job.status).toBe("done");
  expect(job.summary.zohoSyncError).toBeUndefined();
  expect(await Product.findOne({sku})).toMatchObject({stock:16,zohoItemId:"1234"});
  expect(await StockMovement.find({sku}).lean()).toMatchObject([{before:20,after:16,type:"zoho_sync"}]);
});

it("starts a new Zoho-managed SKU at zero when the simulated pull fails",async()=>{
  vi.stubGlobal("fetch",async()=>new Response("unavailable",{status:503}));
  for (const k of ["CLIENT_ID","CLIENT_SECRET","REFRESH_TOKEN","ORGANIZATION_ID"]) vi.stubEnv("ZOHO_"+k,"local");
  vi.stubEnv("ZOHO_ENABLED","true");
  vi.stubEnv("ZOHO_STOCK_MASTER","true");
  const sku="NEWMASTER";
  const job=await finish(await submit(csv(sku)));
  expect(job.summary.zohoSyncError).toBeTruthy();
  expect((await Product.findOne({sku})).stock).toBe(0);
});
it("rejects two aliases for the same CSV stock field",async()=>{
  const body = headers.join(",")+",qty\n"+data("ALIAS").join(",")+",1";
  const job=await finish(await submit(body));
  expect(job.error).toMatch(/duplicate/i);
  expect(puts).toHaveLength(0);
});
