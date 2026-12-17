// FILE: server/routes/wishlistRoutes.js
import express from "express";
import { requireAuth } from "../utils/authUtils.js";
import {
  getWishlist,
  getWishlistIds,
  addItem,
  removeItem,
} from "../controllers/wishlistController.js";

const router = express.Router();

router.get("/", requireAuth, getWishlist);
router.get("/ids", requireAuth, getWishlistIds);
router.post("/:productId", requireAuth, addItem);
router.delete("/:productId", requireAuth, removeItem);

export default router;
