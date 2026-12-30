import { beforeAll,afterAll,expect,it,vi } from "vitest";
import * as rolePolicy from "../config/staffAccess.js";
import { onTestFinished } from "vitest";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { S3Client } from "@aws-sdk/client-s3";
import sharp from "sharp";
import Inquiry from "../models/Inquiry.js";
import LookbookInquiry from "../models/LookbookInquiry.js";
import Blog from "../models/Blog.js";
import User from "../models/User.js";
import { legacyPublicImages, sampleHandler } from "../services/attachmentAccess.js";
import { retirePages, retirePhotos, storePhotos } from "../services/mediaStorage.js";
import { deleteByUrls } from "../services/r2Service.js";
import { createAccessToken, requireAuth, setAdminSession } from "../utils/authUtils.js";

const bucket = "fake-private", publicURL = "https://photos.example.invalid";
const objects = new Map();
let db,host,http,root,owner,other,admin,staff,photo,id,endpoint,key;
let puts = 0, reads = 0, failAt = 0, failures = 0, truncate = false, mismatch = false;
const photoFile = () => ({buffer:photo,extension:".png",mimetype:"image/png"});
const file = () => new Blob([photo],{type:"image/png"});
const call = (url,auth,body,method=body?"POST":"GET") => fetch(host+url,{
  method,headers:auth?{Authorization:"Bearer "+auth.token}:{},body,
});
function sample(message,count=1,blob=file()) {
  const form = new FormData();
  for (const [name,value] of Object.entries({name:"Fixture",companyName:"Example",
    country:"Canada",state:"Ontario",email:"customer@example.invalid",whatsapp:"14165550123",message}))
    form.set(name,value);
  for (let i=0;i<count;i++) form.append("sampleImages",blob,"original.png");
  return form;
}
beforeAll(async () => {
  expect(process.env.NODE_ENV).toBe("test");
  expect(mongoose.connection.readyState).toBe(0);
  root=fs.mkdtempSync(path.join(os.tmpdir(),"sw-uploads-"));
  for (const name of ["inquiries","blogs"]) fs.mkdirSync(path.join(root,name));
  photo=await sharp({create:{width:48,height:50,channels:3,background:"blue"}}).png().toBuffer();
  for (const [k,v] of Object.entries({
    R2_PUBLIC_URL:publicURL,R2_BUCKET:"fake-public",R2_PRIVATE_BUCKET:bucket,R2_ACCOUNT_ID:"example",
    R2_ACCESS_KEY_ID:"test",R2_SECRET_ACCESS_KEY:"fixture",AUTH_SECRET:randomUUID(),
    ADMIN_EMAIL:"admin@example.invalid",RESEND_API_KEY:"",
  })) vi.stubEnv(k,v);
  vi.spyOn(S3Client.prototype,"send").mockImplementation(async cmd=>{
    const {Key,Bucket,Body,Delete,CacheControl,IfNoneMatch}=cmd.input;
    const k=Bucket+"/"+Key;
    switch(cmd.constructor.name) {
      case "PutObjectCommand":
        expect(IfNoneMatch).toBe("*");
        expect(Bucket).toBe(Key.startsWith("inquiries/")?bucket:"fake-public");
        if(Bucket===bucket) expect(CacheControl).toBe("private, no-store");
        objects.set(k,Buffer.from(Body));
        if(++puts===failAt) throw Error("Lost upload reply");
        return {};
      case "HeadObjectCommand":return {ContentLength:objects.get(k).length+Number(mismatch)};
      case "GetObjectCommand":{
        reads++;
        const data=objects.get(k);
        return {ContentLength:data.length,Body:Readable.from([truncate?data.subarray(1):data])};
      }
      case "DeleteObjectsCommand":
        if(failures>0){failures--;return {Errors:[{Code:"Busy"}]};}
        for(const row of Delete.Objects)objects.delete(Bucket+"/"+row.Key);
        return {};
      default: throw Error("Unexpected storage operation");
    }
  });
  db=await MongoMemoryServer.create({instance:{ip:"127.0.0.1"}});
  const uri=db.getUri("media_test");
  expect(uri.startsWith("mongodb://127.0.0.1:")).toBe(true);
  await mongoose.connect(uri);
  async function person(role) {
    const _id=new mongoose.Types.ObjectId(),sessionId=randomUUID(),email=_id+"@example.invalid";
    await User.collection.insertOne({_id,email,role,currentSessionId:sessionId,isActive:true});
    return {id:String(_id),token:createAccessToken({id:String(_id),email,role,sessionId})};
  }
  owner=await person("customer");other=await person("customer");staff=await person("staff");
  const email=process.env.ADMIN_EMAIL,sessionId=randomUUID();
  await setAdminSession(email,sessionId);
  admin={token:createAccessToken({email,sessionId,role:"admin"})};
  const app=express();
  app.use(express.json());
  app.use("/uploads",legacyPublicImages(root));
  app.get("/legacy/:id/samples/:index",requireAuth,sampleHandler(root));
  app.use("/api/inquiry",(await import("../routes/inquiryRoutes.js")).default);
  app.use("/api/products",(await import("../routes/productRoutes.js")).default);
  await new Promise(resolve=>{http=app.listen(0,"127.0.0.1",resolve);});
  host="http://127.0.0.1:"+http.address().port;
});
afterAll(async()=>{
  if(http)await new Promise(resolve=>http.close(resolve));
  await mongoose.disconnect();await db?.stop();
  vi.restoreAllMocks();vi.unstubAllEnvs();
  if(root)fs.rmSync(root,{recursive:true,force:true});
});
it("writes originals to private R2 only, returns API paths and skips duplicate uploads",async()=>{
  const res=await call("/api/inquiry",owner,sample("Original",2));
  const out=await res.json();
  expect(res.status,out.message).toBe(201);
  id=out.inquiry._id;
  endpoint="/api/inquiry/"+id+"/samples/0";
  expect(out.inquiry.sampleImages[0]).toBe(endpoint);
  const row=await Inquiry.findById(id).lean();
  key=row.sampleImages[0];
  expect(key.startsWith("inquiries/"+id+"/")).toBe(true);
  expect(objects.get(bucket+"/"+key)).toEqual(photo);
  expect(objects.size).toBe(2);
  expect((await call("/api/inquiry",owner,sample("Original"))).status).toBe(201);
  expect(puts).toBe(2);
  for (const [route,actor] of [["/api/inquiry/my-inquiries",owner],["/api/inquiry/"+id,admin],["/api/inquiry",admin]]) {
    const result=await call(route,actor);
    expect(result.status).toBe(200);
    const json=await result.text();
    expect(json).toContain(endpoint);
    expect(json).not.toContain(key);
  }
});
it("blocks guest, staff, another account and invalid indexes before storage reads",async()=>{
  // Preserve the original staff-enabled scenario in this test only.
  const future = vi.spyOn(rolePolicy, "staffAccessEnabled").mockReturnValue(true);
  onTestFinished(() => future.mockRestore());
  expect((await call(endpoint)).status).toBe(401);
  for(const actor of [staff,other])expect((await call(endpoint,actor)).status).toBe(404);
  expect((await call(endpoint+"2",owner)).status).toBe(404);
  expect(reads).toBe(0);
});
it("allows only owner/admin, serves exact bytes privately and refuses truncated downloads",async()=>{
  for(const actor of [owner,admin]){
    const res=await call(endpoint,actor);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await res.arrayBuffer())).toEqual(photo);
  }
  truncate=true;
  expect((await call(endpoint,owner)).status).toBe(404);
  truncate=false;
});
it("protects local history and rejects links and out-of-scope stored paths",async()=>{
  const src=path.join(root,"inquiries","prior.png");
  fs.writeFileSync(src,photo);
  fs.writeFileSync(path.join(root,"blogs","public.png"),photo);
  const image="/uploads/inquiries/prior.png";
  for(const route of [image,"/uploads/%69nquiries/prior.png","/uploads/INQUIRIES/prior.png","/uploads/blogs%2f..%2finquiries/prior.png"])
    expect((await call(route)).status).toBe(404);
  expect((await call("/uploads/blogs/public.png")).status).toBe(200);
  const row=await Inquiry.collection.insertOne({sampleImages:[image,key],userId:new mongoose.Types.ObjectId(owner.id)});
  const url="/legacy/"+row.insertedId+"/samples/";
  expect((await call(url+"0",other)).status).toBe(404);
  expect(Buffer.from(await (await call(url+"0",owner)).arrayBuffer())).toEqual(photo);
  expect((await call(url+"1",owner)).status).toBe(404);
  fs.linkSync(src,path.join(root,"blogs","link.png"));
  expect((await call("/uploads/blogs/link.png")).status).toBe(404);
  expect((await call(url+"0",admin)).status).toBe(404);
  await Inquiry.collection.deleteOne({_id:row.insertedId});
});
it("compensates a lost second PUT and refuses a size mismatch without saving rows",async()=>{
  const before=[...objects.keys()];
  failAt=puts+2;
  expect((await call("/api/inquiry",owner,sample("Partial",2))).status).toBe(503);
  expect([...objects.keys()]).toEqual(before);
  expect(await Inquiry.exists({message:"Partial"})).toBeNull();
  mismatch=true;
  expect((await call("/api/inquiry",owner,sample("Mismatch"))).status).toBe(503);
  mismatch=false;
  expect([...objects.keys()]).toEqual(before);
});
it("has no public, local or shared-bucket fallback and preserves upload validation and limiter",async()=>{
  const before=puts;
  for(const invalid of ["","fake-public"]){
    vi.stubEnv("R2_PRIVATE_BUCKET",invalid);
    expect((await call("/api/inquiry",owner,sample("No credentials"))).status).toBe(503);
  }
  vi.stubEnv("R2_PRIVATE_BUCKET",bucket);
  expect((await call("/api/inquiry",owner,sample("Invalid",1,new Blob(["invalid"],{type:"image/png"})))).status).toBe(400);
  expect((await call("/api/inquiry",owner,sample("Too many",3))).status).toBe(400);
  expect((await call("/api/inquiry",owner,sample("Limited"))).status).toBe(429);
  expect(puts).toBe(before);
});
it("retries a per-key failure on admin deletion and revokes access immediately",async()=>{
  expect((await call("/api/inquiry/"+id,owner,null,"DELETE")).status).toBe(403);
  failures=1;
  expect((await call("/api/inquiry/"+id,admin,null,"DELETE")).status).toBe(200);
  expect(objects.size).toBe(0);
  expect((await call(endpoint,owner)).status).toBe(404);
});
it("preserves inline blog references and saved Lookbook inquiry snapshots",async()=>{
  const [blog]=await storePhotos("blogs",[photoFile()]);
  const record=await Blog.create({title:"Saved",slug:"saved",content:'<img src="'+blog+'" />'});
  await retirePhotos("blogs",[blog]);
  expect(objects.size).toBe(1);
  await Blog.deleteOne({_id:record._id});
  await retirePhotos("blogs",[blog]);
  expect(objects.size).toBe(0);
  const page="lookbooks/pages/"+id+"/preview.webp";
  const snapshot=await LookbookInquiry.collection.insertOne({items:[{image:publicURL+"/"+page}]});
  objects.set("fake-public/"+page,photo);
  await retirePages([page]);
  expect(objects.has("fake-public/"+page)).toBe(true);
  expect(await deleteByUrls([publicURL+"/"+page])).toBe(0);
  await LookbookInquiry.collection.deleteOne({_id:snapshot.insertedId});
  await retirePages([page]);
  expect(objects.has("fake-public/"+page)).toBe(false);
});
it("cleans temporary files and the first manual photo when the second fails validation",async()=>{
  const dir=path.resolve("storage/product-tmp");
  const before=fs.existsSync(dir)?fs.readdirSync(dir):[];
  const form=new FormData();
  form.set("image",file(),"photo.png");
  form.set("images",new Blob(["bad"],{type:"image/png"}),"invalid.png");
  const count=puts;
  expect((await call("/api/products",admin,form)).status).toBe(400);
  expect(puts).toBe(count+1);
  expect(objects.size).toBe(0);
  expect(fs.readdirSync(dir)).toEqual(before);
});

it("does not delete a shared private preview or detach a stale revision",async()=>{
  const {default:Lookbook}=await import("../models/Lookbook.js");
  const {detachApprovedPreviews}=await import("../services/mediaStorage.js");
  const catalogueId=new mongoose.Types.ObjectId();
  const source="lookbooks/previews/"+catalogueId+"/original.webp";
  const row={catalogueId,cropStatus:"approved",sourceAssets:{full:source,display:source,thumb:source}};
  const {insertedIds}=await Lookbook.collection.insertMany([{...row},{...row}]);
  const first={...row,_id:insertedIds[0]},second={...row,_id:insertedIds[1]};
  const object=bucket+"/"+source;
  objects.set(object,photo);
  await detachApprovedPreviews({...first,sourceAssets:{full:source+"old"}});
  expect((await Lookbook.findById(first._id).lean()).sourceAssets.full).toBe(source);
  await detachApprovedPreviews(first);
  expect(objects.has(object)).toBe(true);
  await detachApprovedPreviews(second);
  expect((await Lookbook.findById(second._id).lean()).sourceAssets.full).toBe("");
  expect(objects.has(object)).toBe(false);
});
it("reports exhausted deletes for reconciliation without exposing private storage keys",async()=>{
  const {retireSamples}=await import("../services/mediaStorage.js");
  const {default:AuditLog}=await import("../models/AuditLog.js");
  const [stored]=await storePhotos("inquiries",[photoFile()],id);
  failures=3;
  await retireSamples(id,[stored]);
  const log=await AuditLog.findOne({action:"storage.review",entityLabel:"asset cleanup"}).lean();
  expect(log.entityId).toMatch(/^[0-9a-f]{64}$/);
  expect(JSON.stringify(log)).not.toContain(stored);
  expect(objects.has(bucket+"/"+stored)).toBe(true);
  await retireSamples(id,[stored]);
  expect(objects.has(bucket+"/"+stored)).toBe(false);
});
it("keeps an existing processing file intact and removes a truncated R2 download",async()=>{
  const {downloadR2File}=await import("../services/r2Service.js");
  const destination=path.join(root,"fixture.webp");
  const source="lookbooks/previews/"+id+"/demo.webp";
  objects.set(bucket+"/"+source,photo);
  const get=()=>downloadR2File(source,destination,{privateObject:true});
  truncate=true;
  await expect(get()).rejects.toThrow(/length/);
  expect(fs.existsSync(destination)).toBe(false);
  truncate=false;
  await get();
  await expect(get()).rejects.toMatchObject({code:"EEXIST"});
  expect(fs.readFileSync(destination)).toEqual(photo);
  objects.delete(bucket+"/"+source);
});
