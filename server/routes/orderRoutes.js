// FILE: server/routes/orderRoutes.js

import express from "express";
import {
  createOrder,
  getMyOrders,
  getOrderDetail,
  downloadInvoice,
  getAllOrdersAdmin,
  updateOrderStatusAdmin,
  getAnalytics,
  viewOrderByLink,
  cancellation, confirmAmount,
} from "../controllers/orderController.js";
import rateLimit from "express-rate-limit";
import { auditIdentity, requireAuth, requireStaff, requireAdmin } from "../utils/authUtils.js";

const router = express.Router();

router.use((_req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  res.vary("Authorization");
  next();
});

// Customer routes
router.post(
  "/quote",
  requireAuth,
  (req, _res, next) => {
    req.quoteOnly = true;
    next();
  },
  createOrder,
);
router.post("/", requireAuth, createOrder);

// Existing links still expire. Sign-in and ownership are required.
const viewLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
});
router.get("/view/:token", viewLimiter, requireAuth, viewOrderByLink);
router.get("/my-orders", requireAuth, getMyOrders);

router.post("/:id/cancellation", requireAuth, rateLimit({
  windowMs: 15 * 60 * 1000, max: 40, standardHeaders: true, legacyHeaders: false,
  keyGenerator: req => auditIdentity(req.authUser),
  message: { success:false, message:"Too many requests. Try again later." },
}), cancellation);

// Admin routes (must come before /:id to avoid path collision)
router.get("/analytics", requireStaff, getAnalytics);
router.get("/", requireStaff, getAllOrdersAdmin);
router.post("/:id/amount",requireAdmin,confirmAmount);
router.patch("/:id/status", requireStaff, updateOrderStatusAdmin);

// Shared (ownership-checked inside controller)
router.get("/:id/invoice", requireAuth, downloadInvoice);
// Only tighten access for an admin invitation. Normal staff fulfillment stays unchanged.
router.get("/:id", (req, res, next) =>
  (Object.hasOwn(req.query, "admin") ? requireAdmin : requireAuth)(req, res, next),
  getOrderDetail,
);

export default router;
