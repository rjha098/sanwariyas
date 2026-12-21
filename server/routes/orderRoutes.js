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
} from "../controllers/orderController.js";
import rateLimit from "express-rate-limit";
import { requireAuth, requireStaff, optionalAuth } from "../utils/authUtils.js";

const router = express.Router();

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

// Public, read-only, rate-limited. The long random token in the emailed link is the only key.
const viewLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
});
router.get("/view/:token", viewLimiter, optionalAuth, viewOrderByLink);
router.get("/my-orders", requireAuth, getMyOrders);

// Admin routes (must come before /:id to avoid path collision)
router.get("/analytics", requireStaff, getAnalytics);
router.get("/", requireStaff, getAllOrdersAdmin);
router.patch("/:id/status", requireStaff, updateOrderStatusAdmin);

// Shared (ownership-checked inside controller)
router.get("/:id/invoice", requireAuth, downloadInvoice);
router.get("/:id", requireAuth, getOrderDetail);

export default router;
