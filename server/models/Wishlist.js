// FILE: server/models/Wishlist.js
import mongoose from "mongoose";

// One document per customer; the unique userId index makes it impossible to have two lists.
const wishlistSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, unique: true },
    products: [
      {
        product: { type: mongoose.Schema.Types.ObjectId, ref: "Product", required: true },
        addedAt: { type: Date, default: Date.now },
        _id: false,
      },
    ],
  },
  { timestamps: true },
);

export default mongoose.model("Wishlist", wishlistSchema);