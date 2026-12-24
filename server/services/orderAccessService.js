// FILE: server/services/orderAccessService.js
import crypto from "crypto";
import OrderAccessToken from "../models/OrderAccessToken.js";
import Order from "../models/Order.js";

const LINK_DAYS =
  Number(process.env.ORDER_LINK_DAYS) > 0
    ? Number(process.env.ORDER_LINK_DAYS)
    : 14;
const hash = (token) =>
  crypto.createHash("sha256").update(String(token)).digest("hex");
const clientUrl = () =>
  (process.env.CLIENT_URL || "http://localhost:3000").replace(/\/+$/, "");

// Creates a new expiring link for an order. The raw token exists only in the email.
export const issueOrderLink = async (orderId) => {
  const token = crypto.randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + LINK_DAYS * 24 * 60 * 60 * 1000);
  await OrderAccessToken.create({
    tokenHash: hash(token),
    order: orderId,
    expiresAt,
  });
  return { url: `${clientUrl()}/order-view/${token}`, expiresAt };
};

// Old links locate orders only. No sign-in authority or private data.
export const viewOrderByToken = async (token, viewer) => {
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  if (viewer?.role !== "admin" && !(viewer?.role === "customer" && viewer.id)) return null;
  const record = await OrderAccessToken.findOne({
    tokenHash: hash(token),
    expiresAt: { $gt: new Date() },
  }).select("order").lean();
  if (!record) return null;
  return Order.exists({
    _id: record.order,
    ...(viewer.role === "customer" ? { userId: viewer.id } : {}),
  });
};
