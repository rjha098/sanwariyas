// Disposable standalone MongoDB, synthetic data and in-memory S3 transport only.
import { beforeAll, afterAll, beforeEach, expect, it, vi } from "vitest";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { S3Client } from "@aws-sdk/client-s3";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { initiateForgotPassword, verifyResetCode, resetUserPassword } from "../services/authService.js";
import User from "../models/User.js";
const emailSend = vi.hoisted(() => vi.fn());
vi.mock("resend", () => ({ Resend: class { emails = { send: emailSend }; } }));
import Guard from "../models/OtpGuard.js";
import { claimSend, countAttempt } from "../utils/otpGuard.js";
import {
  uploadVerifiedFile, deleteByUrls, deleteR2Keys, listLookbookR2Keys,
} from "../services/r2Service.js";

const host="https://storage.example.test";
const prefix="lookbooks/previews/"+"a".repeat(24)+"/";
const preview=prefix+"preview.webp", secret={privateObject:true};
let server, dir, file, mock, db;
const size=8;
beforeAll(async()=>{
  expect(process.env.NODE_ENV).toBe("test");
  expect(mongoose.connection.readyState).toBe(0);
  for(const [k,v] of Object.entries({ R2_BUCKET:"demo-public", R2_PRIVATE_BUCKET:"demo-private",
    R2_ACCOUNT_ID:"demo",R2_ACCESS_KEY_ID:"demo",R2_SECRET_ACCESS_KEY:"demo",R2_PUBLIC_URL:host }))
    vi.stubEnv(k,v);
  mock=vi.spyOn(S3Client.prototype,"send");
  dir=await mkdtemp(join(tmpdir(),"p8-check-"));
  file=join(dir,"object.bin");
  await writeFile(file,Buffer.alloc(size),{flag:"wx"});
  server=await MongoMemoryServer.create({instance:{ip:"127.0.0.1"}});
  const uri=server.getUri("p8_fixture_"+randomUUID().replaceAll("-",""));
  expect(uri).toMatch(/^mongodb:\/\/127\.0\.0\.1:\d+\/p8_fixture_[a-f0-9]{32}$/);
  await mongoose.connect(uri,{autoIndex:false,autoCreate:false});
  db=mongoose.connection.db;
  expect((await db.command({hello:1})).setName).toBeUndefined();
});
beforeEach(()=>{
  mock.mockReset().mockImplementation(async cmd=>{
    if(cmd.input.Body)for await (const _ of cmd.input.Body) { /* consume fixture */ }
    return {ContentLength:size};
  });
});
afterAll(async()=>{
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await mongoose.disconnect();
  await server?.stop();
  if(dir)await rm(dir,{force:true,recursive:true});
});

it("PART8 refuses OTP writes when a restore lacks the required unique index",async()=>{
  await Guard.createCollection();
  await expect(claimSend("fixture:absent")).rejects.toMatchObject({statusCode:503});
  await expect(countAttempt("fixture:absent")).rejects.toMatchObject({statusCode:503});
  expect(await Guard.countDocuments()).toBe(0);
});
it("PART8 rejects a partial unique index that does not cover every OTP key",async()=>{
  const name=await Guard.collection.createIndex({key:1},{name:"fixture_partial",unique:true,
    partialFilterExpression:{attempts:{$gt:1}}});
  try { await expect(claimSend("fixture:partial")).rejects.toMatchObject({statusCode:503}); }
  finally { await Guard.collection.dropIndex(name); }
});
it("PART8 allows one concurrent send after the declared indexes are available",async()=>{
  await Guard.createIndexes();
  const results=await Promise.allSettled([claimSend("fixture:active"),claimSend("fixture:active")]);
  expect(results.filter(r=>r.status==="fulfilled")).toHaveLength(1);
  expect(results.find(r=>r.status==="rejected").reason.statusCode).toBe(429);
  expect(await countAttempt("fixture:active")).toBe(1);
  expect(await Guard.countDocuments({key:"fixture:active"})).toBe(1);
});
it.each([["image/webp",preview],["application/pdf","lookbooks/pdf/source.pdf"]])(
  "PART8 keeps private %s objects out of shared caches",async(type,key)=>{
    const uploaded=await uploadVerifiedFile(key,file,type,secret);
    expect(uploaded.url).toBeNull();
    expect(mock.mock.calls[0][0].input).toMatchObject({
      Bucket:"demo-private",CacheControl:"private, no-store",IfNoneMatch:"*",Key:key,
    });
  });
it("PART8 sends one synthetic reset code, consumes the grant and revokes the session",async()=>{
  await Guard.createIndexes();
  vi.stubEnv("AUTH_SECRET",randomUUID());
  vi.stubEnv("RESEND_API_KEY","fixture-only");
  const email="reset@example.test";
  const mailbox=[];
  emailSend.mockImplementation(async note=>{mailbox.push(note);return {data:{id:"fixture"}}});
  await User.collection.insertOne({email,role:"customer",isActive:true,currentSessionId:"fixture"});
  const unknown=await initiateForgotPassword("absent@example.test");
  const known=await initiateForgotPassword(email);
  expect(known.message).toBe(unknown.message);
  await expect(initiateForgotPassword(email)).rejects.toMatchObject({statusCode:429});
  expect(mailbox).toHaveLength(1);
  expect(mailbox[0].to).toBe(email);
  const code=mailbox[0].html.match(/>(\d{6})</)?.[1];
  const {resetToken}=await verifyResetCode(email,code);
  await expect(verifyResetCode(email,code)).rejects.toThrow();
  const pwd=randomUUID()+"Ax4%";
  await expect(resetUserPassword(email,resetToken,pwd,pwd)).resolves.toBe(true);
  await expect(resetUserPassword(email,resetToken,pwd,pwd)).rejects.toThrow();
  expect(await User.collection.findOne({email})).toMatchObject({currentSessionId:null,resetTokenHash:null,resetOtpHash:null});
});
it("PART8 retains immutable caching on public WebP only",async()=>{
  const key="products/public.webp";
  expect((await uploadVerifiedFile(key,file)).url).toBe(host+"/"+key);
  expect(mock.mock.calls[0][0].input).toMatchObject({Bucket:"demo-public",CacheControl:"public, max-age=31536000, immutable"});
});
it("PART8 refuses a private upload to the public bucket",async()=>{
  vi.stubEnv("R2_PRIVATE_BUCKET","demo-public");
  try { await expect(uploadVerifiedFile(preview,file,"image/webp",secret)).rejects.toThrow(/different/); }
  finally { vi.stubEnv("R2_PRIVATE_BUCKET","demo-private"); }
  expect(mock).not.toHaveBeenCalled();
});
it("PART8 cleans only the new private key after a failed size check",async()=>{
  mock.mockImplementationOnce(async cmd=>{for await(const _ of cmd.input.Body){} return {};});
  mock.mockResolvedValueOnce({ContentLength:size-1});
  await expect(uploadVerifiedFile(preview,file,"image/webp",secret)).rejects.toThrow(/size/);
  expect(mock.mock.calls[2][0].input).toMatchObject({Bucket:"demo-private",Delete:{Objects:[{Key:preview}]}});
});
it("PART8 never reports an R2 per-key error as a successful deletion",async()=>{
  mock.mockResolvedValue({Errors:[{Key:"products/stale.webp",Code:"AccessDenied"}]});
  expect(await deleteByUrls([host+"/products/stale.webp"])).toBe(0);
  await expect(deleteR2Keys([preview],secret)).rejects.toThrow(/deleted/);
});
it("PART8 preserves shared and referenced order, quote and product photos",async()=>{
  const a=host+"/products/a.webp",b=host+"/products/b.webp",c=host+"/products/c.webp";
  await db.collection("products").insertOne({image:a});
  await db.collection("orders").insertOne({items:[{image:b}]});
  await db.collection("shippingquotes").insertOne({checkoutItems:[{image:c}]});
  const d=host+"/products/unused.webp";
  expect(await deleteByUrls([a,b,c,d,d,host+"/products/shared/f.webp","https://outside.example.test/x"])).toBe(1);
  expect(mock).toHaveBeenCalledTimes(1);
  expect(mock.mock.calls[0][0].input).toMatchObject({Bucket:"demo-public",Delete:{Objects:[{Key:"products/unused.webp"}]}});
});
it("PART8 scopes paginated preview listing and refuses an incomplete page",async()=>{
  await expect(listLookbookR2Keys("lookbooks/",secret)).rejects.toThrow(/Unsafe/);
  mock.mockResolvedValueOnce({IsTruncated:true});
  await expect(listLookbookR2Keys(prefix,secret)).rejects.toThrow(/Incomplete/);
  mock.mockResolvedValueOnce({Contents:[{Key:"unrelated"}],IsTruncated:true,NextContinuationToken:"next"});
  mock.mockResolvedValueOnce({Contents:[{Key:preview}]});
  expect(await listLookbookR2Keys(prefix,secret)).toEqual([preview]);
});
