// FILE: server/controllers/zohoController.js
// Admin-only endpoints behind the "Sync from Zoho" button in the admin panel.

import { syncStockFromZoho, getZohoStatus } from "../services/zohoSyncService.js";
import { testConnection, getMissingZohoEnv } from "../services/zohoService.js";
import mongoose from "mongoose";
import Order from "../models/Order.js";

const fail = (res, error) =>
  res.status(error.statusCode || 500).json({ success: false, message: error.message });

// GET /api/zoho/status  -> is it on, last sync results, pending order pushes
export const zohoStatus = async (req, res) => {
  try {
    res.json({ success: true, missingEnv: getMissingZohoEnv(), ...(await getZohoStatus()) });
  } catch (error) {
    fail(res, error);
  }
};

// POST /api/zoho/test  -> checks login + organisation id
export const zohoTest = async (req, res) => {
  try {
    res.json({ success: true, ...(await testConnection()) });
  } catch (error) {
    fail(res, error);
  }
};

// POST /api/zoho/sync  -> pull stock from Zoho right now (waits until done)
export const zohoSyncNow = async (req, res) => {
  try {
    const result = await syncStockFromZoho({
      trigger: "manual",
      actor: req.authUser?.email || req.authUser?.id || "admin",
    });
    res.json({ success: true, ...result });
  } catch (error) {
    fail(res, error);
  }
};


// POST /api/zoho/orders/:id/resolve-review   body: { applied: true|false }
export const zohoResolveReview = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) return res.status(404).json({ success: false, message: "Order not found." });
    if (typeof req.body?.applied !== "boolean") {
      return res.status(400).json({ success: false, message: "applied must be true or false." });
    }
    const set = req.body.applied
      ? { zohoPushed: true, zohoNeedsReview: false, zohoPushError: "" }
      : { zohoNeedsReview: false };
    const order = await Order.findOneAndUpdate({ _id: id, zohoNeedsReview: true }, { $set: set }, { new: true })
      .select("orderNumber zohoPushed zohoNeedsReview")
      .lean();
    if (!order) return res.status(404).json({ success: false, message: "No order waiting for Zoho review with that id." });
    res.json({ success: true, order });
  } catch (error) {
    fail(res, error);
  }
};