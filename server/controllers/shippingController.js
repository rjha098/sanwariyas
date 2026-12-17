// FILE: server/controllers/shippingController.js

import mongoose from "mongoose";
import * as shipping from "../services/shippingService.js";
import { logAudit } from "../services/auditService.js";
import User from "../models/User.js";
import Notification from "../models/Notification.js";
import ShippingQuote from "../models/ShippingQuote.js";
import { validateAddressInput } from "../utils/addressRules.js";
import { checkDeliverable } from "../utils/internationalRules.js";
import { buildOrderItemsForShipping } from "../services/orderService.js";

const respondError = (res, error) =>
  res
    .status(error.statusCode || 500)
    .json({ success: false, message: error.message || "Request failed." });

const wrap = (handler) => async (req, res) => {
  try {
    await handler(req, res);
  } catch (error) {
    respondError(res, error);
  }
};

const actorOf = (req) => req.authUser?.email || req.authUser?.id || "admin";

// ───────────── admin ─────────────

export const getSettings = wrap(async (req, res) => {
  res.json({ success: true, settings: await shipping.getSettings() });
});

export const putSettings = wrap(async (req, res) => {
  const { before, after } = await shipping.updateSettings(
    req.body || {},
    actorOf(req),
  );
  await logAudit({
    req,
    action: "shipping.settings_changed",
    entityType: "shipping_settings",
    entityId: "default",
    before,
    after,
  });
  res.json({ success: true, settings: after });
});

export const getRates = wrap(async (req, res) => {
  res.json({ success: true, ...(await shipping.listRates(req.query)) });
});

export const putRate = wrap(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id))
    return res
      .status(400)
      .json({ success: false, message: "Invalid rate id." });
  const { before, after } = await shipping.updateRate(
    req.params.id,
    req.body || {},
    actorOf(req),
  );
  await logAudit({
    req,
    action: "shipping.rate_changed",
    entityType: "shipping_rate",
    entityId: req.params.id,
    entityLabel: `${after.scope}: ${after.name}`,
    before: {
      mode: before.mode,
      active: before.active,
      perPieceCharge: before.perPieceCharge,
      baseCharge: before.baseCharge,
      baseWeightKg: before.baseWeightKg,
      perKgCharge: before.perKgCharge,
      estimatedDays: before.estimatedDays,
    },
    after: {
      mode: after.mode,
      active: after.active,
      perPieceCharge: after.perPieceCharge,
      baseCharge: after.baseCharge,
      baseWeightKg: after.baseWeightKg,
      perKgCharge: after.perKgCharge,
      estimatedDays: after.estimatedDays,
    },
  });
  res.json({ success: true, rate: after });
});

export const getQuotesAdmin = wrap(async (req, res) => {
  res.json({ success: true, ...(await shipping.listQuotesAdmin(req.query)) });
});

export const respondQuote = wrap(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id))
    return res
      .status(400)
      .json({ success: false, message: "Invalid quote id." });
  const { before, after } = await shipping.respondToQuote(
    req.params.id,
    req.body || {},
    actorOf(req),
  );
  await logAudit({
    req,
    action: "shipping.quote_priced",
    entityType: "shipping_quote",
    entityId: req.params.id,
    entityLabel: `${after.destination?.country || ""}`,
    before: {
      status: before.status,
      amount: before.amount,
      currency: before.currency,
    },
    after: {
      status: after.status,
      amount: after.amount,
      currency: after.currency,
      amountInr: after.amountInr,
      validUntil: after.validUntil,
    },
  });
  const owner = await ShippingQuote.findById(req.params.id)
    .select("userId")
    .lean();
  if (owner?.userId) {
    await Notification.create({
      recipientId: owner.userId,
      type: "system",
      title: "Your shipping quote is ready",
      message: `Shipping to ${after.destination?.country || "your address"}: ₹${after.amountInr}. Open checkout to approve it and pay.`,

      link: `/checkout?shippingQuote=${req.params.id}`,
    }).catch(() => {});
  }
  res.json({ success: true, quote: after });
});

// ───────────── customer ─────────────

const resolveAddress = async (req) => {
  const owner = await User.findById(req.authUser.id).select("addresses").lean();
  const saved = (owner?.addresses || []).find(
    (a) => String(a._id) === String(req.body?.shippingAddressId || ""),
  );
  if (!saved) {
    const error = new Error("Please choose a saved delivery address.");
    error.statusCode = 400;
    throw error;
  }
  const checked = validateAddressInput({
    addressLine1: saved.addressLine1,
    addressLine2: saved.addressLine2 || "",
    city: saved.city,
    state: saved.state,
    pincode: saved.pincode,
    country: saved.country || "India",
    alternatePhone: saved.alternatePhone || "",
  });
  if (checked.error) {
    const error = new Error(checked.error);
    error.statusCode = 400;
    throw error;
  }
  const delivery = checkDeliverable(checked.value.country);
  if (delivery.error) {
    const error = new Error(delivery.error);
    error.statusCode = 400;
    throw error;
  }
  return checked.value;
};

export const requestQuote = wrap(async (req, res) => {
  if (["admin", "staff"].includes(req.authUser.role)) {
    return res.status(403).json({
      success: false,
      message: "Admins or staff members cannot request quotes.",
    });
  }
  const address = await resolveAddress(req);
  const items = await buildOrderItemsForShipping(req.body?.items);
  const quote = await shipping.requestQuote({
    userId: req.authUser.id,

    items,
    address,
    shippingAddressId: req.body?.shippingAddressId,
    note: req.body?.note,
  });
  if (quote.created) {
    await Notification.create({
      isGlobalAdmin: true,
      type: "system",
      title: "Shipping quote requested",
      message: `${quote.destination.country}${quote.destination.state ? `, ${quote.destination.state}` : ""} — ${quote.totalPieces} pieces. Price it in Shipping > Quote requests.`,
      link: "/operations-center/shipping",
    }).catch(() => {});
  }
  const { created, ...publicView } = quote;
  res.status(201).json({ success: true, quote: publicView });
});

export const getQuote = wrap(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id))
    return res
      .status(400)
      .json({ success: false, message: "Invalid quote id." });
  res.json({
    success: true,
    quote: await shipping.getMyQuote({
      userId: req.authUser.id,
      quoteId: req.params.id,
    }),
  });
});

export const decide = (approve) =>
  wrap(async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id))
      return res
        .status(400)
        .json({ success: false, message: "Invalid quote id." });
    const quote = await shipping.decideQuote({
      userId: req.authUser.id,
      quoteId: req.params.id,
      revision: req.body?.revision,
      approve,
    });
    res.json({ success: true, quote });
  });
