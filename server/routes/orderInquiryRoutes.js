import express from "express";
import rateLimit from "express-rate-limit";
import {createHash} from "node:crypto";
import {requireAuth,requireAdmin,auditIdentity} from "../utils/authUtils.js";
import {MongoRateLimitStore} from "../utils/mongoRateLimitStore.js";
import Order from "../models/Order.js";
import Inquiry,{categories,states} from "../models/OrderInquiry.js";

const router=express.Router();
const limit=(prefix,max)=>rateLimit({windowMs:900000,max,standardHeaders:true,legacyHeaders:false,
  keyGenerator:req=>auditIdentity(req.authUser),store:new MongoRateLimitStore({prefix}),
  message:{success:false,message:"Too many requests. Please try again later."}});
const submit=limit("order-help",12),manage=limit("manage-order-help",120);
const digest=values=>createHash("sha256").update(JSON.stringify(values)).digest("hex");
const oid=s=>typeof s==="string" && /^[a-f\d]{24}$/i.test(s);
const uuid=s=>typeof s==="string" && /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i.test(s);
const clean=(s,max)=>typeof s==="string" && s.length<=max && !/[\x00-\x08\x0b-\x1f\x7f<>]/.test(s)?s.trim():"";
const fail=(res,status=400)=>res.status(status).json({success:false,message:({
  400:"Check the fields and use plain text.",403:"Access denied.",404:"Order or inquiry not found.",
  409:"This inquiry changed or is already open. Refresh and check your messages.",
  503:"Order support is temporarily unavailable. Refresh before retrying.",
})[status]});
const handle=fn=>async(req,res)=>{
  try{return await fn(req,res);}catch(e){return fail(res,e.code===11000?409:503);}
};
const view=(i,admin)=>({
  _id:i._id,order:i.order,orderNumber:i.orderNumber,category:i.category,subject:i.subject,message:i.message,
  status:i.status,createdAt:i.createdAt,updatedAt:i.updatedAt,
  replies:i.replies.map(({text,at})=>({text,at})),
  ...(admin?{notes:i.notes||[],version:i.__v}:{}),
});
async function orderFor(req) {
  if(!oid(req.params.order)) return null;
  const {role,id}=req.authUser;
  if(role!=="admin" && !(role==="customer" && oid(String(id)))) return null;
  return Order.findOne({_id:req.params.order,...(role==="admin"?{}:{userId:id}),
    "stockWork.kind":{$ne:"fresh"}}).select("userId orderNumber").lean();
}
const listing=handle(async(req,res)=>{
  const admin=req.authUser.role==="admin";
  const {page="1",status="",q=""}=req.query;
  if(typeof page!=="string" || !/^[1-9]\d{0,4}$/.test(page) || (status!=="" && !states.includes(status)) ||
    typeof q!=="string" || q.length>80 || (q && !admin)) return fail(res);
  const where=status?{status}:{};
  if(req.params.order) {
    const order=await orderFor(req);
    if(!order) return fail(res,404);
    where.order=order._id;
    if(!admin) where.customer=order.userId;
  } else if(!admin) return fail(res,403);
  if(q.trim()) {
    const match=new RegExp(RegExp.escape(q.trim()),"i");
    where.$or=[{orderNumber:match},{subject:match},...(oid(q)?[{order:q}]:[])];
  }
  const rows=await Inquiry.find(where).select(admin?"+notes":"-notes").sort({updatedAt:-1,_id:-1})
    .skip((Number(page)-1)*10).limit(11).maxTimeMS(3000).lean();
  return res.json({success:true,more:rows.length>10,items:rows.slice(0,10).map(i=>view(i,admin))});
});
router.get("/",requireAdmin,listing);
router.get("/:order",requireAuth,listing);
router.post("/:order",requireAuth,submit,handle(async(req,res)=>{
  if(req.authUser.role!=="customer") return fail(res,403);
  const order=await orderFor(req);
  if(!order) return fail(res,404);
  const {category,requestId}=req.body||{};
  const subject=clean(req.body?.subject,120),message=clean(req.body?.message,2000);
  if(!uuid(requestId)||!categories.includes(category)||!subject||subject.includes("\n")||!message) return fail(res);
  const scope=[order.userId,order._id];
  const _id=digest([...scope,requestId]).slice(0,24);
  const fingerprint=digest([...scope,category,...[subject,message].map(s=>s.toLowerCase().replace(/\s+/g," "))]);
  // Claim the scoped request key before competing on the open fingerprint.
  // A replay during closure must not slip in before the loser saves its key.
  const keys=Inquiry.db.collection("orderinquiryretrykeys");
  const writeConcern={w:"majority",j:true};
  const claim=await keys.insertOne({_id,startedAt:new Date()},{writeConcern});
  if(!claim.acknowledged) return fail(res,503);
  let record,release=false;
  try {
    record=await Inquiry.create({_id,order:order._id,customer:order.userId,requestKeys:[_id],
        orderNumber:order.orderNumber,category,subject,message,fingerprint});
    release=true;
  } catch(error) {
    if(error.code!==11000) {
      release=true;
      throw error;
    }
    if(await Inquiry.exists({requestKeys:_id})) {
      release=true;
      return fail(res,409);
    }
    const winner=await Inquiry.findOne({fingerprint}).sort({createdAt:-1,_id:-1}).select("_id").lean();
    if(!winner) return fail(res,503);
    const saved=await Inquiry.updateOne({_id:winner._id,fingerprint,"requestKeys.99":{$exists:false}},
      {$addToSet:{requestKeys:_id}},{timestamps:false,writeConcern});
    if(saved.matchedCount===1) release=true;
    else {
      // Keep an overflow receipt when all 100 inline slots are used.
      const receipt=await keys.updateOne({_id},{$set:{inquiry:winner._id}},{writeConcern});
      if(receipt.matchedCount!==1) return fail(res,503);
    }
    return fail(res,409);
  } finally {
    if(release) await keys.deleteOne({_id},{writeConcern});
  }
  return res.status(201).json({success:true,item:view(record,false)});
}));
router.patch("/:order/:id",requireAdmin,manage,handle(async(req,res)=>{
  const actor=auditIdentity(req.authUser),order=await orderFor(req);
  if(!actor||!order||!oid(req.params.id)) return fail(res,404);
  const {requestId,status,kind,version}=req.body||{};
  if(!Number.isSafeInteger(version)||version<0||!uuid(requestId)||!["reply","note","status"].includes(kind)) return fail(res);
  const update={$set:{lastActor:actor},$push:{actions:requestId},$inc:{__v:1}};
  if(kind==="status"){
    if(!states.includes(status)) return fail(res);
    update.$set.status=status;
  } else {
    const text=clean(req.body.text,2000);
    if(!text) return fail(res);
    update.$push[kind==="note"?"notes":"replies"]={text,actor,at:new Date()};
  }
  const changed=await Inquiry.findOneAndUpdate({_id:req.params.id,order:order._id,
    __v:version,actions:{$ne:requestId},"actions.499":{$exists:false},
    ...(kind==="reply"?{status:{$ne:"closed"}}:{})},update,
    {returnDocument:"after",runValidators:true,writeConcern:{w:"majority",j:true}}).select("+notes").lean();
  if(!changed) return fail(res,409);
  return res.json({success:true,item:view(changed,true)});
}));
export default router;
