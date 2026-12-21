// FILE: server/services/orderEmailService.js
import { Resend } from "resend";
import { issueOrderLink } from "./orderAccessService.js";

const esc = (v) =>
  String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
const money = (n) =>
  `₹${Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export const buildConfirmationEmail = (order, link) => {
  const rows = (order.items || [])
    .map((i) => {
      const detail = i.setId
        ? `${i.sets} set${i.sets === 1 ? "" : "s"} × ${i.piecesPerSet} pcs = ${i.pieces} pcs${i.setSizes?.length ? `<br><span style="color:#76543E">Sizes: ${i.setSizes.map((s) => `${esc(s.size)} ${s.qty * i.sets}`).join(" · ")}</span>` : ""}`
        : `${i.pieces} pieces`;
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
    <p style="text-align:center;margin:24px 0">
      <a href="${esc(link.url)}" style="background:#7A3D2A;color:#fff;padding:12px 22px;border-radius:8px;text-decoration:none;display:inline-block">View my order</a>
    </p>
    <p style="font-size:12px;color:#76543E;line-height:1.6">
      The page shows your order, delivery details and the live payment status from our system. This private link works until ${esc(link.expiresAt.toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric" }))}. Do not share it. Opening it does not change your order.
    </p>
  </div>`;
  return { subject, html };
};

// Never throws: a failed email must not affect the payment that was just confirmed.
export const sendOrderConfirmationEmail = async (order) => {
  if (!process.env.RESEND_API_KEY || !order?.buyerEmail) return { sent: false };
  try {
    const link = await issueOrderLink(order._id);
    const { subject, html } = buildConfirmationEmail(order, link);
    const resend = new Resend(process.env.RESEND_API_KEY);
    const mail = {
      from:
        process.env.RESEND_FROM_EMAIL || "Sanwariyas <onboarding@resend.dev>",
      to: order.buyerEmail,
      subject,
      html,
    };
    const options = { idempotencyKey: "confirmation/" + order._id };
    for (let attempt = 0; attempt < 2; attempt++) {
      const reply = await resend.emails.send(mail, options).catch(() => null);
      if (!reply?.error && (reply?.data?.id || reply?.id)) return { sent: true };
      if (reply?.error?.statusCode && reply.error.statusCode < 500) break;
    }
    return { sent: false };
  } catch {
    console.error("[email] order confirmation failed");
    return { sent: false };
  }
};
