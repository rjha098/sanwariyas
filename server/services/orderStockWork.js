// The order owns the intent before the first debit. An applied product receipt
// stays locked until its immutable movement has been acknowledged. Retrying
// uses the same movement IDs, including separate IDs for compensation.
import mongoose from "mongoose";
import Product from "../models/Product.js";
import Order from "../models/Order.js";
import StockMovement from "../models/StockMovement.js";
import { changeOrderSets } from "./setInventoryService.js";

const oid = () => new mongoose.Types.ObjectId();
const durable = { writeConcern: { w: "majority", j: true } };
const isSet = i => !!(i.setId && i.colour);
const same = (a,b) => a != null && String(a) === String(b);
const pending = () => Object.assign(new Error("Inventory recovery pending."), {statusCode:503});
const check = value => { if (!value) throw pending(); };
const conflict = () => Object.assign(new Error("Stock changed. Refresh and retry."), {statusCode:409});
const serial = new Map();
async function queue(key, task) {
  const next = (serial.get(key) || Promise.resolve()).then(task, task);
  serial.set(key, next);
  try { return await next; }
  finally { if (serial.get(key) === next) serial.delete(key); }
}

export function stockPlan(row, kind) {
  const sale = kind === "sale";
  return {
    id: oid(), kind, until:new Date(sale ? 0 : Date.now()+120000),
    lines: row.items.flatMap((item,index) =>
      (sale ? isSet(item) && row.setStockReserved : !isSet(item)) ? [] :
        [{ index, movementId:oid(), ...(sale ? {} : { reverseId:oid() }) }]),
  };
}

async function atomic(task) {
  if (["ReplicaSetWithPrimary","Sharded"].includes(Order.db.getClient().topology?.description?.type))
    return Order.db.transaction(task,{...durable,readPreference:"primary",readConcern:{level:"snapshot"}});
  return task(null);
}

function balance(p, item) {
  if (!isSet(item)) return p?.stock;
  return p?.setConfigs?.find(s=>s.setId===item.setId)?.colours
    ?.find(c=>c.colour===item.colour)?.availableSets;
}
const productFields = "name sku stock setConfigs +stockVersion +stockReceipt";
async function lineWork(row, line, owner, session, action) {
  const job = row.stockWork, item = row.items[line.index];
  const sets = isSet(item), unit = sets ? "sets" : "pieces";
  const amount = sets ? item.sets : item.pieces;
  const credit = action === "credit", sale = job.kind === "sale" || job.kind === "shortage";
  const id = credit ? line.reverseId : line.movementId;
  const change = credit ? amount : -amount;
  const type = credit ? "order_release" : sale ? "order_sale" : "order_reserve";
  const note = credit ? "Hold released ("+row.orderNumber+")" :
    (sale ? "Order " : "Held for ") + row.orderNumber;
  const options = session ? {session} : durable;
  check(Number.isSafeInteger(amount) && amount > 0);
  if (!item.product && sale) return "short";
  check(item.product && id);
  for (let tries=0;tries<16;tries++) {
    // Snapshot the version first. A delayed writer must still own the order
    // and match this version after a competing recovery releases the product.
    const p = await Product.findById(item.product).select(productFields).session(session).read("primary").lean();
    check(await Order.exists(owner).session(session));
    const prior = await StockMovement.findById(id).session(session).lean();
    let receipt = p?.stockReceipt;
    const ours = same(receipt?.movementId,id);
    if (prior) {
      check(same(prior.product,item.product) && prior.type===type && prior.change===change &&
        prior.unit===unit && prior.note===note && prior.setId===(item.setId||"") &&
        prior.colour===(item.colour||"") && prior.before+change===prior.after);
      if (!ours) return prior;
    }
    if (!ours && action==="probe") {
      // Fence a late standalone write after a lost reply. The old version
      // can never match again after the decision to abandon this line.
      if (p && !receipt && !session && balance(p,item)>=amount) {
        const fence = await Product.updateOne({_id:p._id,stockReceipt:{$exists:false},
          stockVersion:p.stockVersion ?? {$exists:false}},{$inc:{stockVersion:1}},durable);
        if (!fence.matchedCount) continue;
      }
      return null;
    }
    if (receipt && !ours) {
      if (session) throw pending();
      await new Promise(resolve=>setTimeout(resolve, 5+tries*4));
      continue;
    }
    if (!receipt) {
      const before = balance(p,item);
      if (!sets && p && before == null && !p.setConfigs?.length) return "untracked";
      if (!p || !Number.isSafeInteger(before) || before+change<0 || (!sets && p.setConfigs?.length)) {
        if (sale) return "short";
        throw conflict();
      }
      // An outstanding paid line must not consume a different buyer's piece hold.
      // Prior movement or receipt recovery above never makes a second debit.
      if(job.kind==="shortage" && !sets) {
        const [held]=await Order.aggregate([
          {$match:{_id:{$ne:row._id},"items.product":item.product,$or:[
            {status:"pending",paymentStatus:{$in:["pending","failed"]},"review.pieceUntil":{$gt:new Date()}},
            {paymentStatus:"paid","review.checkoutId":{$exists:true},stockDeducted:false}]}},
          {$unwind:"$items"},{$match:{"items.product":item.product}},
          {$group:{_id:null,quantity:{$sum:"$items.pieces"}}},
        ]).session(session);
        const reserved=held?.quantity??0;
        check(Number.isSafeInteger(reserved)&&reserved>=0);
        if(before-amount<reserved) return "short";
        await line.guard();
      }
      const version = p.stockVersion ?? 0;
      check(Number.isSafeInteger(version) && version>=0 && Number.isSafeInteger(version+1)
        && Number.isSafeInteger(before+change));
      const guard = {stockVersion:p.stockVersion ?? {$exists:false}};
      receipt = {recoveryId:job.id,movementId:id,version:version+1,type,unit,
        before,after:before+change,appliedAt:new Date()};
      const written = sets ? await changeOrderSets(item,credit?1:-1,{guard,receipt,options})
        : await Product.findOneAndUpdate({_id:p._id,...guard,stock:before,
          stockReceipt:{$exists:false},"setConfigs.0":{$exists:false},
          $expr:{$and:[{$isNumber:"$stock"},{$or:[{$eq:[{$type:"$setConfigs"},"missing"]},
            {$eq:["$setConfigs",{$literal:[]}]}]}]}},
          {$inc:{stock:change,stockVersion:1},$set:{stockReceipt:receipt}},options);
      if (!written) continue;
    } else {
      check(same(receipt.recoveryId,job.id) && receipt.unit===unit && receipt.type===type &&
        receipt.version===p.stockVersion && receipt.after===balance(p,item) &&
        receipt.before+change===receipt.after && (!prior || prior.after===receipt.after));
    }
    const movement = {product:p._id,sku:p.sku,productName:p.name,type,unit,actor:"system",
      setId:item.setId||"",colour:item.colour||"",change,note,
      before:receipt.before,after:receipt.after,createdAt:receipt.appliedAt};
    if (!prior) await StockMovement.updateOne({_id:id},{$setOnInsert:movement},{...options,upsert:true});
    const released = await Product.updateOne({_id:p._id,stockVersion:receipt.version,
      "stockReceipt.movementId":id,"stockReceipt.recoveryId":job.id},
      {$unset:{stockReceipt:1}},options);
    check(released.matchedCount===1);
    return movement;
  }
  throw pending();
}

const oneLine = (row,line,owner,session,action) =>
  queue("item:"+row.items[line.index].product,()=>lineWork(row,line,owner,session,action));

export async function finishSale(id, shortId) {
  return queue("sale:"+id, async()=>{
    const token=oid();
    const row=await Order.findOneAndUpdate({_id:id,paymentStatus:"paid",status:{$ne:"cancelled"},
      stockRestored:{$ne:true},stockDeducted:{$ne:true},stockRecoveryId:{$exists:false},
      "stockWork.kind":"sale","stockWork.until":{$lte:new Date()}},
      {$set:{"stockWork.token":token,"stockWork.until":new Date(Date.now()+120000)}},
      {new:true,...durable}).select("+stockWork").lean();
    if (!row) return null;
    const owner={_id:id,"stockWork.token":token,"stockWork.id":row.stockWork.id,
      paymentStatus:"paid",status:{$ne:"cancelled"}, stockDeducted:{$ne:true},stockRestored:{$ne:true}};
    try {
      return await atomic(async session=>{
        const moves=[], shorts=[],alerts=[];
        for (const line of row.stockWork.lines) {
          const m=await oneLine(row,line,owner,session,"debit");
          if (m==="short") {
            const item=row.items[line.index];
            shorts.push(shortId(item,line.index));
            alerts.push('insufficient stock for "' + item.name + '" at payment time');
          } else if (m!=="untracked") moves.push(m);
        }
        const note = "STOCK ALERT: "+alerts.join("; ")+" — please review.";
        // Leave a recoverable finalization marker until invoice and approval
        // processing have also observed this durable debit.
        const fields={stockDeducted:true,"stockWork.done":true,"stockWork.until":new Date(0)};
        const update = alerts.length ? [{$set:{...fields,stockShortLines:{$literal:shorts},
          adminNotes:{$concat:[{$ifNull:["$adminNotes",""]}," | ",{$literal:note}]}}}]
          : {$set:{...fields,stockShortLines:shorts}};
        const closed=await Order.updateOne(owner,update,{...(session?{session}:durable),updatePipeline:true});
        check(closed.modifiedCount===1);
        return {moves};
      });
    } catch(e) {
      await Order.updateOne(owner,{$set:{"stockWork.until":new Date(0)}},durable).catch(()=>{});
      throw e;
    }
  });
}

// The intent pins one outstanding line. A restart reuses its movement ID.
export async function finishShortage(id) {
  return queue("sale:"+id, async()=>{
    const token=oid();
    const eligible={_id:id,stockDeducted:true,stockRestored:false,paymentStatus:"paid",
      status:{$in:["pending","confirmed","processing"]},"stockWork.kind":"shortage"};
    const row=await Order.findOneAndUpdate({...eligible,"stockWork.until":{$lte:new Date()}},
      {$set:{"stockWork.token":token,"stockWork.until":new Date(Date.now()+120000)}},
      {new:true,...durable}).select("+stockWork").lean();
    if (!row) throw conflict();
    const {id:job,key,actor,lines:[line]}=row.stockWork;
    const owner={...eligible,"stockWork.token":token,"stockWork.id":job,stockShortLines:key};
    let lease;
    try {
      if(!isSet(row.items[line.index])) {
        lease=await (await import("./importGuard.js")).reserveImport("review-pieces");
        line.guard=lease.guard;
      }
      return await atomic(async session=>{
        const move=await oneLine(row,line,owner,session,"debit");
        const applied=move!=="short" && move!=="untracked";
        const done=await Order.updateOne(owner,{$unset:{stockWork:1},
          ...(applied?{$pull:{stockShortLines:key}}:{}),
          $push:{issueHistory:{actor,at:new Date(),key,action:applied?"shortage.debited":"shortage.unavailable",
            movementId:applied?line.movementId:null}}},session?{session}:durable);
        check(done.modifiedCount===1);
        return applied?move:null;
      });
    } catch(error) {
      await Order.updateOne(owner,{$set:{"stockWork.until":new Date(0)}},durable).catch(()=>{});
      throw error;
    } finally {await lease?.release();}
  });
}

// Only a private, unpaid, still-pinned draft can be withdrawn. A published
// order no longer matches this predicate, even if the publish reply was lost.
export async function unwindHold(id, pin, abandoned=false) {
  const token=oid();
  const row=await Order.findOneAndUpdate({_id:id,stockRecoveryId:pin,"stockWork.id":pin,
    "stockWork.kind":{$in:["fresh","renew"]},status:"pending",paidAt:null,
    paymentStatus:{$ne:"paid"},setStockReserved:false,
    ...(abandoned?{"stockWork.until":{$lte:new Date()}}:{})},
    {$set:{"stockWork.undo":true,"stockWork.token":token,"stockWork.until":new Date(Date.now()+120000)}},
    {new:true,...durable}).select("+stockWork").lean();
  if (!row) return null;
  const owner={_id:id,stockRecoveryId:pin,"stockWork.token":token,"stockWork.id":pin,
    paymentStatus:{$ne:"paid"},status:"pending",paidAt:null,setStockReserved:false};
  await atomic(async session=>{
    const options=session?{session}:durable;
    for (const line of row.stockWork.lines) {
      if (await oneLine(row,line,owner,session,"probe"))
        await oneLine(row,line,owner,session,"credit");
    }
    if (row.stockWork.kind==="fresh") {
      const removed=await Order.deleteOne(owner,options);
      check(removed.deletedCount===1);
    } else {
      const reset=await Order.updateOne(owner,{$unset:{stockRecoveryId:1,stockWork:1}},options);
      check(reset.modifiedCount===1);
    }
  });
  return row;
}

export async function publishHold(id,pin,hold) {
  const owner={_id:id,stockRecoveryId:pin,"stockWork.id":pin,"stockWork.undo":{$ne:true},
    status:"pending",paymentStatus:{$ne:"paid"},paidAt:null,setStockReserved:false};
  return atomic(async session=>{
    const row=await Order.findOne(owner).select("+stockWork").session(session).lean();
    check(row);
    const moves=[];
    for(const line of row.stockWork.lines) moves.push(await oneLine(row,line,owner,session,"debit"));
    const result=await Order.updateOne(owner,{$set:{...hold,setStockReserved:true},
      $unset:{stockRecoveryId:1,stockWork:1}},session?{session}:durable);
    check(result.modifiedCount===1);
    return moves;
  });
}
