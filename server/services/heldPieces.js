import Order from "../models/Order.js";

// Set quantities already reflect reservations. Only legacy pieces use soft holds.
export async function heldPieces(ids, exceptOrder) {
  if (!ids.length) return new Map();
  const held=await Order.aggregate([
    {$match:{...(exceptOrder ? {_id:{$ne:exceptOrder}} : {}),"items.product":{$in:ids},
      $or:[{status:"pending",paymentStatus:{$in:["pending","failed"]},"review.pieceUntil":{$gt:new Date()}},
        {paymentStatus:"paid","review.checkoutId":{$exists:true},$or:[{stockDeducted:false},{stockShortLines:{$exists:false}}]}]}},
    {$unwind:"$items"},{$match:{"items.product":{$in:ids}}},
    {$group:{_id:"$items.product",pieces:{$sum:"$items.pieces"}}},
  ]).read("primary");
  return new Map(held.map(row=>[String(row._id),row.pieces]));
}
