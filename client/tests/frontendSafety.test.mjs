// Run from client with Node 24. Axios never talks to a service in these tests.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { activeRole, loginTarget, tokenStorage } from "../src/lib/tokenStorage.js";
import { canResizePublicImage, productPhotos } from "../src/lib/imageUrl.js";

// Resolve the same extensionless import as Next in this Node-only test process.
const hook = registerHooks({ resolve(spec, ctx, next) {
  return next(spec === "./tokenStorage" && ctx.parentURL?.endsWith("/src/lib/api.js")
    ? "./tokenStorage.js" : spec, ctx);
}});
const { default: axios } = await import("axios");
const { default: api, registerSignInRouter, fetchUnreadCount } = await import("../src/lib/api.js");
hook.deregister();

const original = axios.defaults.adapter;
const priorWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
const priorSession = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
const jwt = id => "mock." + Buffer.from(JSON.stringify({id, role:"customer", sessionId:id})).toString("base64url") + ".test";
const memory = () => ({
  getItem(k) { return this[k] ?? null; },
  setItem(k,v) { this[k] = String(v); },
  removeItem(k) { delete this[k]; },
});
let detach;
afterEach(() => {
  detach?.();
  axios.defaults.adapter = original;
  api.defaults.adapter = original;
  for (const [key, descriptor] of [["window", priorWindow], ["sessionStorage", priorSession]]) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete globalThis[key];
  }
});

function session(path, search = "") {
  const log = { routes:[], hard:[], ended:0, reloads:0, refreshes:0 };
  const tab = memory();
  const browser = new EventTarget();
  browser.localStorage = memory();
  browser.sessionStorage = tab;
  browser.location = { pathname:path, search, replace:url=>log.hard.push(url), reload:()=>log.reloads++ };
  browser.addEventListener("sanwariyas:session-ended", () => log.ended++);
  for (const [key, value] of [["window",browser], ["sessionStorage",tab]])
    Object.defineProperty(globalThis,key,{value,configurable:true});
  tokenStorage.set(jwt("A"));
  browser.localStorage.setItem("sanwariyas_cart","synthetic");
  detach = registerSignInRouter(url=>log.routes.push(url));
  const deny = config => Promise.reject({config,response:{status:401,data:{},headers:{}}});
  api.defaults.adapter = deny;
  axios.defaults.adapter = config => { log.refreshes++; return deny(config); };
  return log;
}
const expire = () => assert.rejects(fetchUnreadCount(jwt("A")));
const id = "a".repeat(24);
test("expiry clears the session and returns only to the matching checkout", async () => {
  const log=session("/checkout","?shippingQuote="+id+"&redirect=https://other.invalid/");
  await expire();
  assert.equal(log.ended,1);
  assert.equal(window.localStorage.getItem("sanwariyas_cart"), null);
  assert.equal(tokenStorage.get(),null);
  assert.deepEqual(log.routes,["/login?mode=signin&redirect="+encodeURIComponent("/checkout?shippingQuote="+id)]);
  assert.deepEqual(log.hard,[]);
});
test("login expiry cannot loop",async()=>{
  const log=session("/login");
  await expire();
  assert.deepEqual(log.routes,[]);
  assert.equal(log.reloads,0);
});
test("the emailed secret never enters a login URL",async()=>{
  const log=session("/order-view/private-legacy-value");
  await expire();
  assert.equal(log.reloads,1);
  assert.deepEqual(log.routes,[]);
});
test("return to order summary excludes payment return flags",async()=>{
  const log=session("/my-orders/"+id,"?view=summary&payment=return");
  await expire();
  assert.deepEqual(log.routes,["/login?mode=signin&redirect="+encodeURIComponent("/my-orders/"+id+"?view=summary")]);
});
test("a stale unauthorized response cannot clear a newer session",async()=>{
  const log=session("/cart");
  tokenStorage.set(jwt("B"));
  assert.equal(log.ended,1); // Changing account intentionally cleared A.
  await expire();
  assert.equal(log.refreshes,0);
  assert.equal(log.ended,1);
  assert.equal(tokenStorage.get(),jwt("B"));
});
test("transient refresh failure keeps the current session",async()=>{
  const log=session("/checkout");
  axios.defaults.adapter=async()=>{throw Error("mock offline");};
  await expire();
  assert.equal(tokenStorage.get(),jwt("A"));
  assert.deepEqual(log.routes,[]);
});
test("aborting a previous notification read cannot trigger logout",async()=>{
  const log=session("/checkout");
  const controller=new AbortController();
  controller.abort();
  await assert.rejects(fetchUnreadCount(jwt("A"),controller.signal));
  assert.equal(log.refreshes,0);
  assert.equal(log.ended,0);
});
test("unmounted router uses the local fallback once",async()=>{
  const log=session("/checkout","?buynow=1");
  detach();
  await expire();
  assert.deepEqual(log.hard,["/login?mode=signin&redirect="+encodeURIComponent("/checkout?buynow=1")]);
  assert.equal(log.routes.length,0);
});
test("concurrent expiry coalesces refresh and redirect",async()=>{
  const log=session("/my-orders");
  await Promise.all([expire(),expire()]);
  assert.equal(log.refreshes,1);
  assert.equal(log.routes.length,1);
});
test("external and encoded return destinations stay outside the allowlist",()=>{
  for (const path of ["//other.invalid","https://other.invalid","/products/%2f","/\\evil","javascript:void(0)"])
    assert.equal(loginTarget(path,"customer"),"/");
});
test("only public image paths qualify for resizing",()=>{
  const base="https://images.sanwariyas.com/products/a.webp";
  assert.equal(canResizePublicImage(base),true);
  for (const url of [base+"?signature=synthetic",base+"#fragment","blob:example","/uploads/private.png",
    "https://other.invalid/products/a.jpg","https://images.sanwariyas.com/private/a.jpg","data:image/png;base64,AA"])
    assert.equal(canResizePublicImage(url),false);
});
test("selected colour and alternate photo order survive the renderer change",()=>{
  const p={image:"/a.jpg", images:["/b.jpg","/c.jpg"],colourImages:[
    {colour:"Red",images:["/a.jpg","/b.jpg"]},{colour:"Gold",images:["/c.jpg"]}]};
  assert.deepEqual(productPhotos(p,"red"),["/a.jpg","/b.jpg"]);
  assert.deepEqual(productPhotos(p,"Gold"),["/c.jpg"]);
});

test("S2 never queues or replays credential, OTP or payment writes",async()=>{
  for(const path of ["/auth/login","/auth/verify-otp","/payments/session/x"]){
    let attempts=0;
    api.defaults.adapter=config=>{
      attempts++;
      return Promise.reject({config,response:{status:429,data:{},headers:{"retry-after":"9999"}}});
    };
    await assert.rejects(api.post(path,{}),e=>e.retryAfterSeconds===900);
    assert.equal(attempts,1);
  }
});

test("M4 return paths are role- and parameter-specific",async()=>{
 const {orderSignIn}=await import("../src/lib/tokenStorage.js");
 for (const p of ["/dashboard","/my-inquiries","/checkout?replace="+id,"/my-orders/"+id+"?payment=return"])
   assert.equal(loginTarget(p,"customer"),p);
 for(const p of ["//invalid.com","/dashboard?next=https://invalid.com","/checkout?replace=..","/my-orders/"+id+"?payment=return%26x"])
   assert.equal(loginTarget(p,"customer"),"/");
 assert.equal(orderSignIn("/my-orders/"+id,"?payment=return"),"/login?mode=signin&redirect="+encodeURIComponent("/my-orders/"+id+"?payment=return"));
});

test("cached sessions allow customer and admin only and never route disabled staff", () => {
  for (const role of ["admin", "customer"]) assert.equal(activeRole(role), true);
  for (const role of ["staff", "unknown", null, undefined]) assert.equal(activeRole(role), false);
  assert.equal(loginTarget("/operations-center", "staff"), null);
  assert.equal(loginTarget("/cart", "staff"), null);
  assert.equal(loginTarget("", "admin"), "/operations-center");
  assert.equal(loginTarget("/cart", "customer"), "/cart");
});
