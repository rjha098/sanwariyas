// FILE: server/routes/paymentRoutes.js

import express from "express";
import {
  createSession,
  verifyPayment,
  handleWebhook,
  getPaymentConfig,
} from "../controllers/paymentController.js";
import { requireAuth } from "../utils/authUtils.js";

const router = express.Router();

// Public: tells the browser which Cashfree mode the SERVER uses (no secrets).
router.get("/config", getPaymentConfig);

// Customer-initiated, must be logged in.
router.post("/session/:orderId", requireAuth, createSession);
router.get("/verify/:orderId", requireAuth, verifyPayment);

// Called by Cashfree's servers — NOT behind requireAuth; authenticity is the
// x-webhook-signature check inside handleWebhook.
router.post("/webhook", handleWebhook);

export default router;
