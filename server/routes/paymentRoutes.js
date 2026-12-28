// FILE: server/routes/paymentRoutes.js

import express from "express";
import rateLimit from "express-rate-limit";
import {
  createSession,
  verifyPayment,
  refundStatus, resolveRefund,
  handleWebhook,
  getPaymentConfig,
} from "../controllers/paymentController.js";
import { auditIdentity, requireAdmin, requireAuth } from "../utils/authUtils.js";

const router = express.Router();
router.use((_req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  res.vary("Authorization");
  next();
});

// Public: tells the browser which Cashfree mode the SERVER uses (no secrets).
router.get("/config", getPaymentConfig);

// Customer-initiated, must be logged in.
router.post("/session/:orderId", requireAuth, createSession);
router.get("/verify/:orderId", requireAuth, verifyPayment);

router.post("/refunds/:orderId/resolve", requireAdmin, rateLimit({
  windowMs:60000, max:8, keyGenerator:req=>auditIdentity(req.authUser),
}), resolveRefund);

router.get("/refunds/:orderId", requireAuth, rateLimit({
  windowMs:60_000, max:12, standardHeaders:true, legacyHeaders:false,
  keyGenerator:req=>auditIdentity(req.authUser),
}), refundStatus);

// Called by Cashfree's servers — NOT behind requireAuth; authenticity is the
// x-webhook-signature check inside handleWebhook.
router.post("/webhook", handleWebhook);

export default router;
