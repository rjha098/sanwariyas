import test from "node:test";
import assert from "node:assert/strict";
import {registerHooks} from "node:module";
const hook=registerHooks({resolve(n,c,next){
  return next(n.startsWith("@/lib/")?"./"+n.split("/").pop()+".js":n,c);
}});
const {buyNowVersion,consumeBuyNow,saveBuyNow,cartRevision,markCartOrder,markBuyNowOrder,mayClearCart,isBuyNowOrder,clearBuyNowOrderMark}
  = await import("../src/lib/buyNow.js");
hook.deregister();

test("a delayed Buy Now return never consumes an identical ordinary cart",()=>{
  const records=new Map();
  let revision="first";
  globalThis.window={sessionStorage:{setItem:(k,v)=>records.set(k,v),getItem:k=>records.get(k),removeItem:k=>records.delete(k)},
    localStorage:{getItem:()=>JSON.stringify({owner:"buyer",revision})}};
  try {
    markCartOrder("normal",cartRevision("buyer"));
    markBuyNowOrder("A");
    markBuyNowOrder("B");
    assert.equal(isBuyNowOrder("A"),true);
    assert.equal(mayClearCart("A","buyer"),false);
    assert.equal(mayClearCart("unknown","buyer"),false);
    assert.equal(mayClearCart("normal","buyer"),true);
    assert.equal(mayClearCart("normal","other"),false);
    revision="recreated";
    assert.equal(mayClearCart("normal","buyer"),false);
    markCartOrder("C",cartRevision("buyer"));
    clearBuyNowOrderMark();
    assert.equal(mayClearCart("C","buyer"),false);
  } finally {delete globalThis.window;}
});

test("a delayed checkout cannot consume a superseding Buy Now draft",()=>{
  const records=new Map();
  globalThis.window={sessionStorage:{setItem:(k,v)=>records.set(k,v),getItem:k=>records.get(k),removeItem:k=>records.delete(k)}};
  try {
    saveBuyNow({name:"Old"});
    const old=buyNowVersion();
    saveBuyNow({name:"New"});
    consumeBuyNow(old);
    assert.equal(JSON.parse(buyNowVersion()).item.name,"New");
    consumeBuyNow(buyNowVersion());
    assert.equal(buyNowVersion(),"");
  } finally {delete globalThis.window;}
});
