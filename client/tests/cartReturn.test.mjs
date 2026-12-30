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

import {checkedCart,availability} from "../src/lib/cartCheck.mjs";
import {readFileSync} from "node:fs";
test("checkout never requests a separate purchase, even from a saved binding",()=>{
  const page=readFileSync(new URL("../src/app/checkout/page.js",import.meta.url),"utf8");
  assert.doesNotMatch(page,/newPurchase|start a separate purchase/i);
  assert.match(page,/shippingAddressId: selectedAddressId, checkoutId/);
  assert.match(page,/placeOrder\(token, payload\)/);
});
test("cart checks require every line and variant in the same sequence",()=>{
  const items=[{productId:"one",lineKey:"blue"},{productId:"one",lineKey:"red"}];
  const lines=items.map(l=>({...l,status:"ok",messages:[],current:{price:100}}));
  const good={success:true,lines};
  assert.equal(checkedCart(good,items),good);
  for(const broken of [null,{success:true,lines:lines.map(l=>({...l,messages:undefined}))},{success:false,lines},...[[],lines.slice(1),[...lines].reverse(),
    [lines[0],lines[0]],[lines[0],{...lines[1],status:"unknown"}]].map(lines=>({success:true,lines}))])
    assert.throws(()=>checkedCart(broken,items));
});
test("stock feedback respects holds and never offers extras on a changed line",()=>{
  assert.match(availability({status:"ok",current:{canAddMore:false}}),/No more sets/);
  assert.match(availability({status:"ok",current:{canAddMore:true}}),/can add more/);
  assert.equal(availability({status:"changed",current:{canAddMore:true}}),"Review changes");
  assert.equal(availability({status:"unavailable"}),"Unavailable");
});
