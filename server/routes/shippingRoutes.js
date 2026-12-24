// FILE: server/routes/shippingRoutes.js
import express from "express";
import rateLimit from "express-rate-limit";
import { requireAdmin, requireAuth } from "../utils/authUtils.js";
import {
  getSettings,
  putSettings,
  getRates,
  putRate,
  getQuotesAdmin,
  respondQuote,
  requestQuote,
  getQuote,
  decide,
} from "../controllers/shippingController.js";

const router = express.Router();
router.use((_req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  res.vary("Authorization");
  next();
});

// Admin
router.get("/admin/settings", requireAdmin, getSettings);
router.put("/admin/settings", requireAdmin, putSettings);
router.get("/admin/rates", requireAdmin, getRates);
router.put("/admin/rates/:id", requireAdmin, putRate);
router.get("/admin/quotes", requireAdmin, getQuotesAdmin);
router.post("/admin/quotes/:id/respond", requireAdmin, respondQuote);

// Customer (every query is scoped to the signed-in customer's own quotes)
const quoteLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
});
router.post("/quotes", requireAuth, quoteLimiter, requestQuote);
router.get("/quotes/:id", requireAuth, getQuote);
router.post("/quotes/:id/approve", requireAuth, decide(true));
router.post("/quotes/:id/reject", requireAuth, decide(false));

export default router;
