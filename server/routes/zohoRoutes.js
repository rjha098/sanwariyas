// FILE: server/routes/zohoRoutes.js
import express from "express";
import { zohoStatus, zohoTest, zohoSyncNow, zohoResolveReview } from "../controllers/zohoController.js";
import { requireAdmin } from "../utils/authUtils.js";

const router = express.Router();

router.get("/status", requireAdmin, zohoStatus);
router.post("/test", requireAdmin, zohoTest);
router.post("/sync", requireAdmin, zohoSyncNow);
router.post("/orders/:id/resolve-review", requireAdmin, zohoResolveReview);

export default router;