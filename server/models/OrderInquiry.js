import mongoose from "mongoose";

export const categories=["delivery","payment","product","cancellation","return","other"];
export const states=["open","in_progress","resolved","closed"];
const id=mongoose.Schema.Types.ObjectId;
const entry=new mongoose.Schema({
  text:{type:String,required:true,maxlength:2000},actor:{type:String,required:true},
  at:{type:Date,required:true},
},{_id:false});
const schema=new mongoose.Schema({
  order:{type:id,ref:"Order",required:true,immutable:true},
  orderNumber:{type:String,required:true,immutable:true},
  customer:{type:id,ref:"User",required:true,immutable:true},
  category:{type:String,enum:categories,required:true},
  subject:{type:String,required:true,maxlength:120},
  message:{type:String,required:true,maxlength:2000},
  status:{type:String,enum:states,default:"open"},
  replies:[entry],notes:{type:[entry],select:false,default:[]},
  fingerprint:{type:String,required:true,select:false},
  requestKeys:{type:[String],required:true,select:false},
  actions:{type:[String],select:false,default:[]},
  lastActor:{type:String,select:false},
},{timestamps:true});
schema.index({requestKeys:1},{unique:true});
schema.index({order:1,customer:1,updatedAt:-1,_id:-1});
schema.index({customer:1,status:1});
schema.index({status:1,updatedAt:-1,_id:-1});
schema.index({updatedAt:-1,_id:-1});
schema.index({orderNumber:1});
schema.index({fingerprint:1},{unique:true,partialFilterExpression:{status:{$in:["open","in_progress"]}}});
export default mongoose.model("OrderInquiry",schema);
