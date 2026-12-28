// Local fixtures only. Never use the application's upload root or a remote database.
import { beforeAll, afterAll, it, expect, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import express from "express";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { S3Client } from "@aws-sdk/client-s3";
import sharp from "sharp";
import Blog from "../models/Blog.js";
import Lookbook from "../models/Lookbook.js";
import Catalogue from "../models/LookbookCatalogue.js";

const fixture = vi.hoisted(() => ({}));
vi.mock("../utils/localImages.js", async original => {
  const api = await original();
  return { ...api, images: api.localImages(fixture.root) };
});
vi.mock("../services/lookbookPdfService.js", async original => ({
  ...await original(), removeCatalogueAssets: vi.fn(async () => {}),
}));

let temp, db, http, url, auth, images, jpg;
const remote = [];
const objects = new Map();
const item = (image, fields = {}) =>
  Lookbook.create({ title: "Sample", category: "Sample", image, ...fields });
const file = (area, name) => path.join(fixture.root, area, name);
const write = (area, name) => fs.writeFileSync(file(area, name), "fixture", {flag:"wx"});
const publicUrl = "https://assets.example.invalid";

beforeAll(async () => {
  expect(process.env.NODE_ENV).toBe("test");
  expect(mongoose.connection.readyState).toBe(0);
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "sw-images-"));
  fixture.root = path.join(temp, "uploads");
  ({ images } = await import("../utils/localImages.js"));
  for (const area of ["lookbook", "blogs"]) images.folder(area, true);
  vi.stubEnv("AUTH_SECRET", randomUUID());
  vi.stubEnv("ADMIN_EMAIL", "admin@example.invalid");
  vi.stubEnv("R2_PUBLIC_URL", publicUrl);
  for (const key of ["ACCOUNT_ID","ACCESS_KEY_ID","SECRET_ACCESS_KEY","BUCKET","PRIVATE_BUCKET"])
    vi.stubEnv("R2_" + key, "test-" + key);
  vi.spyOn(S3Client.prototype, "send").mockImplementation(async command => {
    const {Key,Body} = command.input;
    if (command.constructor.name === "PutObjectCommand") {
      expect(command.input).toMatchObject({Bucket:"test-BUCKET",IfNoneMatch:"*"});
      objects.set(Key,Body);
      return {};
    }
    if (command.constructor.name === "HeadObjectCommand")
      return {ContentLength:objects.get(Key)?.length};
    expect(command.constructor.name).toBe("DeleteObjectsCommand");
    const { Bucket, Delete } = command.input;
    for (const row of Delete.Objects) {
      if (row.Key.startsWith("lookbooks/")) remote.push([Bucket, row.Key]);
      objects.delete(row.Key);
    }
    return {};
  });
  db = await MongoMemoryServer.create({instance:{ip:"127.0.0.1"}});
  const uri = db.getUri("security_fixture");
  expect(uri).toMatch(/^mongodb:\/\/127\.0\.0\.1:/);
  await mongoose.connect(uri);
  const { setAdminSession, createAccessToken } = await import("../utils/authUtils.js");
  const email = process.env.ADMIN_EMAIL, sessionId = randomUUID();
  await setAdminSession(email, sessionId);
  auth = {Authorization:"Bearer " + createAccessToken({role:"admin",email,sessionId})};
  const app = express();
  app.use(express.json());
  app.use("/api/blogs", (await import("../routes/blogRoutes.js")).default);
  app.use("/api/lookbook", (await import("../routes/lookbookRoutes.js")).default);
  await new Promise(resolve => { http = app.listen(0,"127.0.0.1",resolve); });
  url = "http://127.0.0.1:" + http.address().port + "/api/";
  jpg = await sharp({create:{width:8,height:8,channels:3,background:"red"}}).jpeg().toBuffer();
});
afterAll(async () => {
  if (http) await new Promise(resolve => http.close(resolve));
  await mongoose.disconnect();
  await db?.stop();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  if (temp) fs.rmSync(temp, {recursive:true,force:true});
});

async function api(route, method = "GET", body, admin = true) {
  const multipart = body instanceof FormData;
  const res = await fetch(url + route, {
    method, headers: { ...(admin ? auth : {}), ...(!multipart && body && {"Content-Type":"application/json"}) },
    body: multipart ? body : JSON.stringify(body),
  });
  return {status: res.status, ...await res.json()};
}

it("limits cleanup to one local regular image in the correct store", () => {
  write("blogs","keep.jpg");
  write("lookbook","old-1.JPEG");
  write("lookbook","keep.txt");
  for (const value of [
    undefined, null, "", 1, "pending-crop", "/uploads/blogs/keep.jpg",
    "/uploads/lookbook/../blogs/keep.jpg", "/uploads/lookbook/..\\blogs\\keep.jpg",
    "/uploads/lookbook/%2e%2e%2fblogs%2fkeep.jpg", "/uploads/lookbook/keep.txt",
    "/uploads/lookbook/sub/image.jpg", "//uploads/lookbook/old-1.JPEG",
    "/uploads/lookbook/old-1.JPEG?x", "/uploads/lookbook/old-1.JPEG:stream.jpg",
    file("lookbook","old-1.JPEG"), publicUrl + "/uploads/lookbook/old-1.JPEG",
  ]) expect(images.remove("lookbook", value)).toBe(false);
  expect(fs.readFileSync(file("blogs","keep.jpg"),"utf8")).toBe("fixture");
  expect(images.remove("lookbook","uploads/lookbook/old-1.JPEG")).toBe(true);
  expect(images.remove("lookbook","uploads/lookbook/old-1.JPEG")).toBe(false);
  expect(fs.existsSync(file("lookbook","keep.txt"))).toBe(true);
});

it("rejects links or Windows junctions at the uploads root and category directory", async () => {
  const { localImages } = await import("../utils/localImages.js");
  write("blogs","junction.jpg");
  const alias = path.join(temp,"alias");
  fs.symlinkSync(fixture.root,alias,"junction");
  const alternate = path.join(temp,"alternate");
  fs.mkdirSync(alternate);
  fs.symlinkSync(path.join(fixture.root,"blogs"),path.join(alternate,"blogs"),"junction");
  for (const root of [alias,alternate]) {
    const store = localImages(root);
    expect(store.remove("blogs","/uploads/blogs/junction.jpg")).toBe(false);
    expect(() => store.folder("blogs",true)).toThrow();
  }
  expect(fs.existsSync(file("blogs","junction.jpg"))).toBe(true);
});

it("preserves linked or non-regular leaf entries", () => {
  write("blogs","source.png");
  const target = file("blogs","source.png");
  const alias = file("blogs","linked.png");
  // Junctions require no Developer Mode on Windows.
  if (process.platform === "win32") fs.symlinkSync(images.folder("lookbook"),alias,"junction");
  else fs.symlinkSync(target,alias,"file");
  fs.linkSync(target,file("blogs","second.png"));
  fs.mkdirSync(file("blogs","folder.png"));
  for (const name of ["linked.png","second.png","folder.png"]) {
    expect(images.remove("blogs","/uploads/blogs/"+name)).toBe(false);
    expect(fs.existsSync(file("blogs",name))).toBe(true);
  }
  expect(fs.readFileSync(target,"utf8")).toBe("fixture");
});

it("protects foreign files on admin single and mixed bulk deletion and rejects guests", async () => {
  write("blogs","foreign.jpg");
  write("lookbook","ok.webp");
  const a = await item("/uploads/blogs/foreign.jpg");
  const b = await item("/uploads/lookbook/ok.webp");
  const c = await item("/uploads/lookbook/../blogs/foreign.jpg");
  const route = "lookbook/"+a.id;
  expect((await api(route,"DELETE",undefined,false)).status).toBe(401);
  expect((await api(route,"DELETE")).status).toBe(200);
  expect((await api("lookbook/bulk-delete","POST",{ids:[b.id,c.id]})).status).toBe(200);
  expect(fs.existsSync(file("blogs","foreign.jpg"))).toBe(true);
  expect(fs.existsSync(file("lookbook","ok.webp"))).toBe(false);
});

it("keeps multipart lookbook replacement and invalid upload cleanup in their own folder", async () => {
  write("lookbook","prior.jpg");
  const row = await item("/uploads/lookbook/prior.jpg");
  const form = new FormData();
  form.set("image",new Blob([jpg],{type:"image/jpeg"}),"sample.jpg");
  const result = await api("lookbook/"+row.id+"?tag=blogs","PATCH",form);
  expect(result.status).toBe(200);
  expect(fs.existsSync(file("lookbook","prior.jpg"))).toBe(false);
  expect(result.item.image.startsWith(publicUrl+"/lookbook/")).toBe(true);
  expect(objects.get(result.item.image.slice(publicUrl.length+1))).toEqual(jpg);
  expect(fs.existsSync(file("lookbook",path.basename(result.item.image)))).toBe(false);
  const before = fs.readdirSync(images.folder("lookbook"));
  form.set("image",new Blob(["invalid"],{type:"image/jpeg"}),"sample.jpg");
  expect((await api("lookbook/"+row.id,"PATCH",form)).status).toBe(400);
  expect(fs.readdirSync(images.folder("lookbook"))).toEqual(before);
});

it("rolls back failed uploads without writing to disk", async () => {
  const before = fs.readdirSync(images.folder("lookbook"));
  const initial = [...objects.keys()];
  const body = new FormData();
  body.set("image", new Blob([jpg], {type:"image/jpeg"}), "fixture.jpg");
  expect((await api("lookbook/", "POST", body)).status).toBe(400);
  expect([...objects.keys()]).toEqual(initial);
  expect(fs.readdirSync(images.folder("lookbook"))).toEqual(before);
});

it("never handles catalogue URLs as local uploads and retains scoped public/private R2 deletes", async () => {
  const id = new mongoose.Types.ObjectId();
  const page = "lookbooks/pages/"+id+"/one.webp", pdf = "lookbooks/originals/"+id+"/book.pdf";
  const preview = "lookbooks/previews/"+id+"/one.webp";
  await Catalogue.collection.insertOne({_id:id,storageProvider:"r2",pdfObjectKey:pdf,status:"ready"});
  const row = await item(publicUrl+"/"+page,{catalogueId:id,sourceAssets:{full:preview}});
  const legacyRow = await item(publicUrl+"/unmanaged.jpg");
  expect((await api("lookbook/"+legacyRow.id,"DELETE")).status).toBe(200);
  expect((await api("lookbook/"+row.id,"DELETE")).status).toBe(400);
  expect((await api("lookbook/bulk-delete","POST",{ids:[row.id]})).status).toBe(400);
  expect(remote).toEqual([]);
  expect(await api("lookbook/catalogues/"+id,"DELETE")).toMatchObject({status:200,cleanupPending:false});
  expect(remote.sort()).toEqual([["test-BUCKET",page],["test-PRIVATE_BUCKET",pdf],["test-PRIVATE_BUCKET",preview]].sort());
});

const supported = '<h2>Heading</h2><p class="lead"><strong>Bold</strong> &amp; <em>italic</em></p>'+
  '<ul><li>One</li></ul><figure><img src="/uploads/blogs/a.png" alt="photo" /><figcaption>Caption</figcaption></figure>'+
  '<a href="https://example.invalid/page" rel="noopener noreferrer">Read</a>';
const legacy = supported+'<p style="color:red" onclick="void 0"><mark>Text</mark></p><script type="text/plain">discard</script>';
const expected = supported+"<p>Text</p>";

it("cleans legacy drafts, editor, publication response and public reads without mutating stored HTML", async () => {
  const blog = await Blog.create({title:"Old",slug:"old",content:legacy,status:"draft"});
  expect((await api("blogs/old","GET",undefined,false)).status).toBe(404);
  expect((await api("blogs/old?preview=true","GET",undefined,false)).status).toBe(401);
  expect((await api("blogs/old?preview=true")).data.content).toBe(expected);
  expect((await api("blogs/admin/list?id="+blog.id)).data[0].content).toBe(expected);
  const edit = await api("blogs/"+blog.id,"PUT",{status:"published"});
  expect(edit.data.content).toBe(expected);
  expect((await api("blogs/old","GET",undefined,false)).data.content).toBe(expected);
  expect((await Blog.findById(blog.id)).content).toBe(legacy);
  for (const route of ["blogs/","blogs/admin/list"])
    expect((await api(route)).data.every(row => !Object.hasOwn(row,"content"))).toBe(true);
});

it("retains the same formatting policy on new and edited content", async () => {
  const payload = {title:"New",content:legacy,status:"published"};
  expect((await api("blogs/","POST",payload,false)).status).toBe(401);
  const row = (await api("blogs/","POST",payload)).data;
  expect(row.content).toBe(expected);
  const update = await api("blogs/"+row._id,"PUT",{content:legacy+"<pre>ok</pre>"});
  expect(update.data.content).toBe(expected+"<pre>ok</pre>");
  expect((await Blog.findById(row._id)).content).toBe(update.data.content);
});

it("keeps prior media after rejected edits and confines both image and banner cleanup", async () => {
  write("blogs","old.jpg");
  write("lookbook","other.jpg");
  const blog = await Blog.create({title:"Photos",slug:"photos",content:legacy,featuredImage:"/uploads/blogs/old.jpg",bannerImage:"/uploads/lookbook/other.jpg"});
  const route = "blogs/"+blog.id;
  const form = new FormData();
  for (const field of ["image","bannerImage"]) form.set(field,new Blob([jpg],{type:"image/jpeg"}),"file.jpg");
  form.set("title","x".repeat(201));
  expect((await api(route,"PUT",form)).status).toBe(400);
  expect(fs.existsSync(file("blogs","old.jpg"))).toBe(true);
  form.set("title","Replaced");
  const result = await api(route,"PUT",form);
  expect(result.status).toBe(200);
  expect(result.data.content).toBe(expected);
  expect(fs.existsSync(file("blogs","old.jpg"))).toBe(false);
  const names = [result.data.featuredImage,result.data.bannerImage].map(v=>v.slice(publicUrl.length+1));
  expect(new Set(names).size).toBe(2);
  for (const name of names) {
    expect(name.startsWith("blogs/")).toBe(true);
    expect(objects.get(name)).toEqual(jpg);
    expect(fs.existsSync(file("blogs",path.basename(name)))).toBe(false);
  }
  expect((await api(route,"DELETE")).status).toBe(200);
  for (const name of names) expect(objects.has(name)).toBe(false);
  const bad = await Blog.create({title:"Unsafe",slug:"unsafe",content:"Text",bannerImage:"/uploads/lookbook/other.jpg"});
  expect((await api("blogs/"+bad.id,"DELETE")).status).toBe(200);
  expect(fs.existsSync(file("lookbook","other.jpg"))).toBe(true);
});
