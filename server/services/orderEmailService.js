// FILE: server/services/orderEmailService.js
import { Resend } from "resend";
import User from "../models/User.js";

const esc = (v) =>
  String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
const money = (n) =>
  `₹${Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// Only the configured storefront may receive links. Never trust a request Host.
function orderUrl(id, admin) {
  if (!/^[a-f0-9]{24}$/.test(String(id))) throw Error("Missing order ID");
  const origin = process.env.CLIENT_URL?.trim();
  if (!origin || !/^https?:\/\/[^\/?#\\\s@]+\/*$/i.test(origin))
    throw Error("Set CLIENT_URL to a storefront origin");
  const url = new URL(origin);
  const local = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (local ? process.env.NODE_ENV === "production" : url.protocol !== "https:")
    throw Error("Invalid storefront origin");
  const route = admin ? "/operations-center/orders/" + id + "?from=email"
    : "/my-orders/" + id + "?view=summary";
  return new URL(route, url.origin).href;
}

const action = (url, label) => `
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:22px 0 12px">
    <tr><td align="center">
      <table role="presentation" cellpadding="0" cellspacing="0"><tr>
        <td bgcolor="#7A3D2A" align="center" style="border-radius:8px;mso-padding-alt:14px 20px">
          <a href="${esc(url)}" style="display:inline-block;padding:14px 20px;font:bold 16px/22px Arial,sans-serif;color:#ffffff;text-decoration:none">${label}</a>
        </td>
      </tr></table>
    </td></tr>
  </table>
  <p style="color:#76543E;font:13px/20px Arial,sans-serif">If the button does not work, copy this address into your browser.<br>
    <a href="${esc(url)}" style="color:#7A3D2A;word-break:break-all">${esc(url)}</a>
  </p>`;

export const buildConfirmationEmail = (order) => {
  const url = orderUrl(order._id, false);
  const rows = (order.items || [])
    .map((i) => {
      const detail = i.setId
        ? `${esc(i.sets)} set${i.sets === 1 ? "" : "s"} × ${esc(i.piecesPerSet)} pcs = ${esc(i.pieces)} pcs${i.setSizes?.length ? `<br><span style="color:#76543E">Sizes: ${i.setSizes.map((s) => `${esc(s.size)} ${s.qty * i.sets}`).join(" · ")}</span>` : ""}`
        : `${esc(i.pieces)} pieces`;
      return `<tr><td style="padding:8px 0;border-bottom:1px solid #eee">${esc(i.name)}${i.colour ? ` — ${esc(i.colour)}` : ""}<br><span style="color:#555">${detail}</span></td><td style="padding:8px 0;border-bottom:1px solid #eee;text-align:right">${money(i.subtotal)}</td></tr>`;
    })
    .join("");
  const shipCharge = order.shipping?.charge || 0;
  const subject = `Payment received for SANWARIYAS order ${order.orderNumber}`;
  const html = `
  <div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#392A21">
    <h2 style="color:#7A3D2A;margin-bottom:4px">Thank you for your order</h2>
    <p style="margin-top:0">Hello ${esc(order.buyerName)}, we have received your payment for order <strong>${esc(order.orderNumber)}</strong>.</p>
    ${order.status === "pending" ? "<p>Your payment is complete. Your order is awaiting admin confirmation.</p>" : ""}
    <table style="width:100%;border-collapse:collapse;font-size:14px">${rows}</table>
    <p style="font-size:14px;line-height:1.7">
      Product total: ${money((order.items || []).reduce((s, i) => s + (i.subtotal || 0), 0))}<br>
      ${shipCharge > 0 ? `Shipping: ${money(shipCharge)}<br>` : ""}
      GST: ${money(order.tax?.totalTax)}<br>
      <strong>Total paid: ${money(order.totalAmount)}</strong>
    </p>
    ${action(url, "View Your Order")}
    <p style="font-size:13px;color:#76543E;line-height:1.6">
      Sign in with your purchasing account to see delivery details, payment status and your invoice in My Orders. Please keep this email private.
    </p>
  </div>`;
  return { subject, html, text: subject + "\n\nView Your Order\n" + url };
};

function adminConfirmation(order) {
  const url = orderUrl(order._id, true);
  const subject = `🧾 Paid Order ${order.orderNumber} — ${order.totalPieces} pcs`;
  const html = `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;padding:16px;color:#392A21">
    <h2 style="color:#7A3D2A">New Paid Wholesale Order</h2>
    <p><strong>Order #</strong> ${esc(order.orderNumber)}</p>
    <p><strong>Invoice #</strong> ${esc(order.tax?.treatment ? order.taxInvoiceNumber || "-" : order.invoiceNumber)}</p>
    <p><strong>Buyer</strong> ${esc(order.buyerName)} (${esc(order.buyerEmail)})</p>
    <p><strong>Total Pieces</strong> ${esc(order.totalPieces)} (${esc(order.totalSets)} sets)</p>
    <p><strong>Total Amount</strong> ${money(order.totalAmount)}</p>
    ${action(url, "Open Order in Admin Panel")}
    <p>Sign in as an administrator to review this order in SANWARIYAS.</p>
  </div>`;
  return { subject, html, text: subject + "\n\nOpen Order in Admin Panel\n" + url };
}

// The existing settlement claim gates delivery. Each audience has a stable retry key.
export async function sendOrderConfirmationEmail(order, audience = "customer", update) {
  const admin = audience === "admin";
  if (!process.env.RESEND_API_KEY || (!update && order?.paymentStatus !== "paid")) return { sent: false };
  try {
    const to = (admin ? process.env.ADMIN_EMAIL : order.buyerEmail)?.trim().toLowerCase();
    if (!to || !/^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/.test(to)) return { sent: false };
    if (!admin && (!order.userId || !await User.exists({
      _id: order.userId, role: "customer", isActive: true, email: to,
    }))) return { sent: false };
    const resend = new Resend(process.env.RESEND_API_KEY);
    const mail = {
      from: process.env.RESEND_FROM_EMAIL || (admin
        ? "Sanwariyas System <onboarding@resend.dev>" : "Sanwariyas <onboarding@resend.dev>"),
      to,
      ...(update ? {
        subject:"SANWARIYAS · "+order.orderNumber+" · "+update.title,
        text:update.title+"\n"+orderUrl(order._id,admin),
        html:"<p>"+esc(update.title)+"</p>"+action(orderUrl(order._id,admin),"Open order"),
      } : admin ? adminConfirmation(order) : buildConfirmationEmail(order)),
    };
    const options = { idempotencyKey: update?.key || (admin ? "admin-confirmation/" : "confirmation/") + order._id };
    for (let attempt = 0; attempt < 2; attempt++) {
      const reply = await resend.emails.send(mail, options).catch(() => null);
      if (!reply?.error && (reply?.data?.id || reply?.id)) return { sent: true };
      if (reply?.error?.statusCode && reply.error.statusCode < 500) break;
    }
  } catch {
    console.error("[email] order confirmation unavailable", audience);
  }
  return { sent: false };
}
