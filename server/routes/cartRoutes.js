// FILE: server/routes/cartRoutes.js
import express from "express";
import { requireAuth } from "../utils/authUtils.js";
import { syncCart } from "../services/cartSyncService.js";

const router = express.Router();

// Reports what changed for each cart line. Read-only: nothing is saved or modified.
router.post("/sync", requireAuth, async (req, res) => {
  try {
    res.json({ success: true, ...(await syncCart(req.body?.items)) });
  } catch (error) {
    res.status(error.statusCode===400?400:500).json({success:false,message:"Could not refresh your cart. Review its items and try again."});
  }
});

export default router;