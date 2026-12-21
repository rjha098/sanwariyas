// FILE: server/services/orderAccessService.js
import crypto from "crypto";
import OrderAccessToken from "../models/OrderAccessToken.js";
import { removePrintedPrice } from "../utils/pageLabel.js";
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

const maskPhone = (phone) => {
  const digits = String(phone || "").replace(/\D/g, "");
  return digits.length > 4
    ? `${"•".repeat(Math.max(0, digits.length - 4))}${digits.slice(-4)}`
    : "";
};

// What a link holder may see. Payment status always comes from the database (set only by the
// server-verified payment flow); opening this link never marks anything as paid.
export const viewOrderByToken = async (token, viewer) => {
  if (typeof token !== "string" || token.length < 20 || token.length > 100)
    return null;
  const record = await OrderAccessToken.findOne({
    tokenHash: hash(token),
    expiresAt: { $gt: new Date() },
  }).lean();
  if (!record) return null;
  const order = await Order.findById(record.order).lean();
  if (!order) return null;
  const monetary = viewer?.role === "admin" ||
    Boolean(viewer?.id && order.userId && String(order.userId) === String(viewer.id));
  const tax = order.tax || {};
  const productSubtotal = (order.items || []).reduce(
    (sum, i) => sum + (i.subtotal || 0),
    0,
  );
  return {
    orderNumber: order.orderNumber,
    orderDate: order.createdAt,
    status: order.status,
    paymentStatus: order.paymentStatus,
    paidAt: order.paidAt || null,
    linkExpiresAt: record.expiresAt,
    items: (order.items || []).map((i) => ({
      name: monetary ? i.name : removePrintedPrice(i.name),
      colour: i.colour || "",
      setId: i.setId || "",
      sets: i.sets,
      piecesPerSet: i.piecesPerSet || null,
      pieces: i.pieces,
      setSizes: i.setSizes || [],
      ...(monetary ? { pricePerPiece: i.pricePerPiece, subtotal: i.subtotal } : {}),
    })),
    totals: monetary ? {
      totalSets: order.totalSets,
      totalPieces: order.totalPieces,
      productSubtotal: Math.round(productSubtotal * 100) / 100,
      shipping: order.shipping?.charge || 0,
      gst: tax.totalTax || 0,
      roundOff: tax.roundOff || 0,
      totalAmount: order.totalAmount,
    } : null,
    shipping: {
      method: order.shipping?.method || "none",
      estimatedDays: order.shipping?.estimatedDays || "",
      name: order.shippingAddress?.fullName || order.buyerName,
      addressLine1: order.shippingAddress?.addressLine1 || "",
      addressLine2: order.shippingAddress?.addressLine2 || "",
      city: order.shippingAddress?.city || "",
      state: order.shippingAddress?.state || "",
      pincode: order.shippingAddress?.pincode || "",
      country: order.shippingAddress?.country || "India",
      phone: maskPhone(order.buyerPhone),
      courierPartner: order.courierPartner || "",
      awbNumber: order.awbNumber || "",
    },
    payment: {
      status: order.paymentStatus,
      ...(monetary ? { amount: order.totalAmount } : {}),
      reference: order.cfPaymentId
        ? `••••${String(order.cfPaymentId).slice(-4)}`
        : "",
    },
    customerGstin: order.customerGst?.gstin || "URP",
  };
};
