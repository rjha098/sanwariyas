// Read-only comparison of a customer's cart against current product data.
import { heldPieces } from "./heldPieces.js";
import Product from "../models/Product.js";
import {colourKey,findColour,findSet,hasSetConfigs,normaliseSetId,toWholeNumber,resolveSetLine} from "../utils/setRules.js";

const SIZE_KEY = sizes => sizes.map(s => String(s?.size)+":"+s?.qty).join("|");
const inr = n => "₹"+Number(n).toLocaleString("en-IN");
const tiers = rows => (Array.isArray(rows)?rows:[]).map(r=>[r?.minPieces,r?.discountPercent]);
export const syncCart = async lines => {
  if (!Array.isArray(lines) || lines.length>100 ||
      lines.some(l=>!l || typeof l.productId!=="string" || !/^[a-f0-9]{24}$/i.test(l.productId)))
    throw Object.assign(new Error("Invalid cart lines."), {statusCode:400});
  const products=await Product.find({_id:{$in:[...new Set(lines.map(l=>l.productId))]}})
    .select("name image price isAvailable bulkDiscountTiers setConfigs stock").lean();
  const byId=new Map(products.map(p=>[String(p._id),p]));
  const claims=await heldPieces(products.filter(p=>!hasSetConfigs(p) && p.stock!=null).map(p=>p._id));
  const keyOf=line=>JSON.stringify([line.productId.toLowerCase(),normaliseSetId(line.setId),colourKey(line.colour)]);
  const totals=new Map();
  for(const line of lines){
    const key=keyOf(line);
    totals.set(key,(totals.get(key)||0)+(toWholeNumber(line.setId?line.sets:line.pieces)||0));
  }
  const report=lines.map(line=>{
    const product=byId.get(line.productId.toLowerCase());
    const base={lineKey:line.lineKey||line.productId,productId:line.productId,
      name:typeof line.name==="string"?line.name:"",messages:[],status:"ok"};
    const flag=(message,status="changed")=>{
      base.messages.push(message);
      if(base.status!=="unavailable")base.status=status;
    };
    if(!product || product.isAvailable!==true){
      flag((base.name||"This product")+" is no longer available.","unavailable");
      return base;
    }
    base.name=product.name;
    const current={name:product.name,price:product.price,bulkDiscountTiers:product.bulkDiscountTiers||[],image:product.image};
    if(JSON.stringify(tiers(line.bulkDiscountTiers))!==JSON.stringify(tiers(current.bulkDiscountTiers)))
      flag(product.name+": bulk discounts changed. Review your subtotal.");
    const price=Number(line.price);
    if(Number.isFinite(price) && Math.abs(price-product.price)>0.001)
      flag(product.name+": price changed from "+inr(price)+" to "+inr(product.price)+" per piece.");
    if(hasSetConfigs(product)){
      const set=findSet(product,normaliseSetId(line.setId));
      if(!line.setId||!set){
        flag(product.name+": the selected set is no longer offered.","unavailable");
        return {...base,current};
      }
      const c=findColour(set,line.colour);
      if(!c){
        flag(product.name+": the colour "+line.colour+" is no longer offered.","unavailable");
        return {...base,current};
      }
      const requested=toWholeNumber(line.sets)||0;
      try{
        resolveSetLine(product,{setId:set.setId,colour:c.colour,sets:1},m=>new Error(m));
      }catch{
        flag(product.name+" ("+c.colour+") is currently unavailable.","unavailable");
        return base;
      }
      Object.assign(current,{colour:c.colour,setId:set.setId,piecesPerSet:set.piecesPerSet,
        sizes:set.sizes.map(({size,qty})=>({size,qty}))});
      const combined=totals.get(keyOf(line));
      current.canAddMore=combined<5000 && combined<c.availableSets;
      if(!requested||combined>5000||combined>c.availableSets){
        flag(product.name+" ("+c.colour+"): requested quantity unavailable. Adjust it or apply updates to reset this line to one set.");
        current.suggestedSets=1;
      }
      if(Array.isArray(line.sizes)&&line.sizes.length&&SIZE_KEY(line.sizes)!==SIZE_KEY(set.sizes))
        flag(product.name+": the size composition of the set changed. Please review it.");
      else if(Number(line.piecesPerSet)&&Number(line.piecesPerSet)!==set.piecesPerSet)
        flag(product.name+": pieces per set changed to "+set.piecesPerSet+".");
      return {...base,current};
    }
    const pieces=toWholeNumber(line.pieces)||0;
    const free=product.stock==null ? Infinity : product.stock-(claims.get(String(product._id))??0);
    if(line.setId||line.colour||(product.stock!=null&&(!Number.isSafeInteger(product.stock)||free<5))){
      flag(product.name+" is currently unavailable.","unavailable");
      return base;
    }
    const combined=totals.get(keyOf(line));
    const limit=Math.min(free,Number(process.env.MAX_PIECES_PER_LINE)||50000);
    current.canAddMore=combined+5<=limit;
    if(pieces<5||pieces%5||combined>limit){
      flag(product.name+": requested quantity unavailable. Adjust it or apply updates to reset this line to five pieces.");
      current.suggestedPieces=5;
    }
    return {...base,current};
  });
  return {lines:report,summary:{changed:report.filter(r=>r.status==="changed").length,
    unavailable:report.filter(r=>r.status==="unavailable").length,syncedAt:new Date().toISOString()}};
};
