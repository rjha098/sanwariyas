// FILE: client/src/app/operations-center/orders/[id]/page.js
"use client";

import { formatPhone } from "@/utils/formatPhone";

import { useEffect, useState } from "react";
import { useRouter, useParams } from "next/navigation";
import { useAuth } from "@/hooks/useAuth";
import {
  fetchOrderById,
  updateAdminOrderStatus,
  downloadInvoicePdf,
} from "@/lib/api";
import TaxSummary from "@/components/orders/TaxSummary";
import { getImageUrl } from "@/lib/imageUrl";
import Toast from "@/components/ui/Toast";

const STATUS_OPTIONS = [
  "pending",
  "confirmed",
  "processing",
  "shipped",
  "delivered",
  "cancelled",
];
// Must match STATUS_TRANSITIONS in server/services/orderService.js.
const NEXT_STATUS = {
  pending: ["confirmed", "cancelled"],
  confirmed: ["processing", "shipped", "cancelled"],
  processing: ["shipped", "cancelled"],
  shipped: ["delivered"],
  delivered: [],
  cancelled: [],
};
// Universal Courier Logic Retained
export const COURIER_PARTNERS = [
  "DTDC",
  "Delhivery",
  "BlueDart",
  "XpressBees",
  "Ecom Express",
  "Shadowfax",
  "Trackon",
  "India Post",
  "Shree Maruti",
  "Amazon Shipping",
  "Ekart Logistics",
  "Safexpress",
  "Tirupati Courier",
  "Gati",
  "Other",
];

export const generateTrackingLink = (courier, awb) => {
  if (!awb) return "#";
  const map = {
    DTDC: `https://www.dtdc.in/tracking/tracking_results.asp?trackType=awb&trackNo=${awb}`,
    Delhivery: `https://www.delhivery.com/tracking?id=${awb}`,
    BlueDart: `https://www.bluedart.com/tracking`,
    XpressBees: `https://www.xpressbees.com/track?awb=${awb}`,
    "Ecom Express": `https://ecomexpress.in/tracking/?awb=${awb}`,
    Shadowfax: `https://track.shadowfax.in/track?awb=${awb}`,
    Trackon: `https://trackon.in/Tracking/MultipleTracking?awb=${awb}`,
    "India Post": `https://www.indiapost.gov.in/_layouts/15/dop.portal.tracking/trackconsignment.aspx`,
    "Shree Maruti": `https://www.shreemaruti.com/track-your-shipment?awb=${awb}`,
  };
  return (
    map[courier] || `https://www.google.com/search?q=${courier}+tracking+${awb}`
  );
};

export default function AdminOrderDetailPage() {
  const { token, isAdmin } = useAuth();
  const router = useRouter();
  const params = useParams();

  const [order, setOrder] = useState(null);
  const [loading, setLoading] = useState(true);
  const [newStatus, setNewStatus] = useState("");
  const [awbNumber, setAwbNumber] = useState("");
  const [courierPartner, setCourierPartner] = useState("DTDC");
  const [saving, setSaving] = useState(false);
  const [downloadingInvoice, setDownloadingInvoice] = useState(false);
  const [toast, setToast] = useState({
    isVisible: false,
    message: "",
    type: "success",
  });

  const showToast = (message, type = "success") =>
    setToast({ isVisible: true, message, type });
  const hideToast = () => setToast((t) => ({ ...t, isVisible: false }));

  const handleDownloadInvoice = async () => {
    if (downloadingInvoice || !order) return;
    setDownloadingInvoice(true);
    try {
      const blob = await downloadInvoicePdf(token, order._id);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `Invoice-${String(order.taxInvoiceNumber || order.invoiceNumber || order.orderNumber).replace(/[^A-Za-z0-9._-]/g, "_")}.pdf`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch (err) {
      let message = "Could not download the invoice.";
      try {
        const text = await err.response?.data?.text?.();
        if (text) message = JSON.parse(text).message || message;
      } catch {
        /* keep the default message */
      }
      showToast(message, "error");
    } finally {
      setDownloadingInvoice(false);
    }
  };

  const loadOrder = () => {
    if (!token || !params.id) return;
    fetchOrderById(token, params.id)
      .then((data) => {
        setOrder(data.order);
        setNewStatus(data.order.status);
        setAwbNumber(data.order.awbNumber || "");
        setCourierPartner(data.order.courierPartner || "DTDC");
      })
      .catch(() => showToast("Failed to load order.", "error"))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadOrder();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, params.id]);

  const handleUpdateStatus = async () => {
    setSaving(true);
    try {
      await updateAdminOrderStatus(token, params.id, {
        ...(newStatus !== order.status ? { status: newStatus } : {}),
        ...(order.status !== "pending" ? { awbNumber: awbNumber.trim(), courierPartner } : {}),
      });
      showToast(order.status === "pending" && newStatus === "confirmed" ? "Order confirmed." : "Details saved.", "success");
      loadOrder();
    } catch (err) {
      showToast(
        err.response?.data?.message || "Failed to update tracking.",
        "error",
      );
    } finally {
      setSaving(false);
    }
  };

  if (loading)
    return (
      <p className="font-sans text-xs text-brand-mud p-8">Loading order...</p>
    );
  if (!order)
    return (
      <p className="font-sans text-xs text-red-600 p-8">Order not found.</p>
    );

  const trackingLink = generateTrackingLink(courierPartner, order.awbNumber);

  return (
    <div className="max-w-3xl mx-auto p-6">
      <Toast
        isVisible={toast.isVisible}
        message={toast.message}
        type={toast.type}
        onClose={hideToast}
      />

      <button
        onClick={() => router.push("/operations-center/orders")}
        className="mb-6 font-sans text-[10px] tracking-widest uppercase text-brand-mud hover:text-brand-coffee border-b border-brand-mud pb-1 transition-colors"
      >
        ← Back to Orders
      </button>

      <h1 className="font-display text-2xl text-brand-african mb-1">
        {order.orderNumber}
      </h1>

      <p className="font-sans text-xs text-brand-mud mb-2">
        Buyer: {order.buyerName} <br />
        Email: {order.buyerEmail || "N/A"} <br />
        Phone: {order.buyerPhone ? formatPhone(order.buyerPhone) : "N/A"}{" "}
        {order.buyerCompany && (
          <>
            <br />
            Company: {order.buyerCompany}
          </>
        )}
      </p>

      <div className="mb-6">
        <span
          className={`inline-flex px-3 py-1 rounded-full text-[11px] font-semibold uppercase border ${
            order.paymentStatus === "paid"
              ? "bg-green-100 text-green-700 border-green-300"
              : order.paymentStatus === "failed"
                ? "bg-red-100 text-red-700 border-red-300"
                : "bg-amber-100 text-amber-700 border-amber-300"
          }`}
        >
          Payment: {order.paymentStatus || "pending"}
        </span>

        {(order.refundRequired ||
          order.paymentIssue ||
          order.zohoNeedsReview) && (
          <div className="mt-3 rounded-lg border border-red-300 bg-red-50 p-3">
            {order.refundRequired && (
              <p className="font-sans text-xs font-semibold text-red-700">
                ⚠ REFUND REQUIRED — refund this payment from the Cashfree
                dashboard.
              </p>
            )}
            {order.paymentIssue && (
              <p className="font-sans text-xs text-red-700 mt-1">
                {order.paymentIssue}
              </p>
            )}
            {order.zohoNeedsReview && (
              <p className="font-sans text-xs text-red-700 mt-1">
                Zoho stock push needs a manual check (the call timed out; Zoho
                may already have applied it).
              </p>
            )}
          </div>
        )}
        {order.paymentStatus !== "paid" && (
          <p className="font-sans text-[11px] text-red-600 mt-2">
            ⚠ This order has not been paid for yet. Confirm payment before
            dispatching.
          </p>
        )}
      </div>

      {order.shippingAddress && (
        <div className="bg-white border border-brand-lightgold/40 rounded-xl p-6 mb-6">
          <h2 className="font-sans text-[11px] uppercase tracking-widest text-brand-mud mb-2">
            Ship To
          </h2>
          <p className="font-sans text-sm text-brand-african leading-relaxed">
            {order.shippingAddress.addressLine1}
            {order.shippingAddress.addressLine2 &&
              `, ${order.shippingAddress.addressLine2}`}
            <br />
            {order.shippingAddress.city}, {order.shippingAddress.state} -{" "}
            {order.shippingAddress.pincode}
            {order.shippingAddress.country && (
              <>, {order.shippingAddress.country}</>
            )}
            {order.shippingAddress.alternatePhone && (
              <>
                <br />
                Alt. Phone:{" "}
                {formatPhone(order.shippingAddress.alternatePhone, {
                  assumeIndia: true,
                })}
              </>
            )}
          </p>
        </div>
      )}
      <div className="bg-white border border-brand-lightgold/40 rounded-xl p-6 mb-6">
        <h2 className="font-sans text-[11px] uppercase tracking-widest text-brand-mud mb-4">
          Items
        </h2>
        <div className="divide-y divide-brand-lightgold/20">
          {order.items.map((item, idx) => (
            <div
              key={idx}
              className="py-3 flex justify-between items-center gap-3"
            >
              <div className="flex items-center gap-3">
                {/* eslint-disable-next-line @next/next/no-img-element */}

                <img
                  src={getImageUrl(item.image)}
                  alt={item.name}
                  className="w-12 h-12 object-cover rounded-md border border-brand-lightgold/40 flex-shrink-0 bg-brand-cream"
                />
                <div>
                  <p className="font-sans text-sm text-brand-african">
                    {item.name}
                    {item.colour ? ` — ${item.colour}` : ""}
                  </p>
                  {item.setId && item.setSizes?.length > 0 && (
                    <p className="font-sans text-xs text-brand-mud">
                      Set {item.setId}:{" "}
                      {item.setSizes
                        .map((z) => `${z.size} ${z.qty * item.sets}`)
                        .join(" · ")}
                    </p>
                  )}
                  <p className="font-sans text-xs text-brand-mud">
                    {item.pieces} pieces ({item.sets} sets)
                    {item.hsnCode ? ` · HSN ${item.hsnCode}` : ""}
                    {typeof item.gstRate === "number"
                      ? ` · GST ${item.gstRate}%`
                      : ""}
                  </p>
                </div>
              </div>
              <p className="font-sans text-sm font-bold text-brand-african">
                ₹{item.subtotal.toLocaleString("en-IN")}
              </p>
            </div>
          ))}
        </div>
        <div className="pt-2 mt-2 border-t border-brand-lightgold/40 text-brand-african">
          <TaxSummary tax={order.tax} showExport />
          {order.taxInvoiceNumber && (
            <p className="font-sans text-xs opacity-70 pb-1">
              Tax invoice: {order.taxInvoiceNumber}
            </p>
          )}
          {order.paymentStatus === "paid" ? (
            <button
              type="button"
              onClick={handleDownloadInvoice}
              disabled={downloadingInvoice}
              className="font-sans text-[10px] tracking-widest uppercase border border-current/40 px-3 py-2 rounded-md hover:bg-black/5 disabled:opacity-50 mb-2"
            >
              {downloadingInvoice
                ? "Preparing PDF..."
                : "Download Tax Invoice (PDF)"}
            </button>
          ) : (
            <p className="font-sans text-xs opacity-70 pb-1">
              Invoice is available once payment is confirmed.
            </p>
          )}
        </div>
        <div className="flex justify-between pt-4 border-t border-brand-lightgold/40">
          <p className="font-sans text-xs uppercase tracking-widest text-brand-mud">
            Total ({order.totalPieces} pcs)
          </p>
          <p className="font-display text-xl text-brand-african">
            ₹{order.totalAmount.toLocaleString("en-IN")}
          </p>
        </div>
      </div>

      <div className="bg-white border border-brand-lightgold/40 rounded-xl p-6 mb-6">
        <h2 className="font-sans text-[11px] uppercase tracking-widest text-brand-mud mb-4">
          {order.status === "pending" && order.paymentStatus === "paid" ? "Paid · Awaiting admin confirmation" : "Dispatch & Tracking Details"}
        </h2>
        <div className="flex flex-col sm:flex-row gap-3">
          <select
            value={newStatus}
            onChange={(e) => setNewStatus(e.target.value)}
            className="border border-brand-lightgold/60 px-3 py-2 text-sm rounded-md"
          >
            {[order.status, ...(NEXT_STATUS[order.status] || [])]
              .filter((s) => s !== "confirmed" || order.status === s ||
                (isAdmin && order.stockDeducted && !order.stockRestored && order.stockShortLines?.length === 0 &&
                  !order.refundRequired && !order.paymentIssue))
              .filter(
                (s) =>
                  order.paymentStatus === "paid" ||
                  s === order.status ||
                  s === "cancelled",
              )
              .map((s) => (
                <option key={s} value={s}>
                  {s === "confirmed" && order.status === "pending" ? "Confirm paid order" : s}
                </option>
              ))}
          </select>
          <select
            disabled={order.status === "pending"}
            value={courierPartner}
            onChange={(e) => setCourierPartner(e.target.value)}
            className="border border-brand-lightgold/60 px-3 py-2 text-sm rounded-md"
          >
            {COURIER_PARTNERS.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <input
            type="text"
            disabled={order.status === "pending"}
            value={awbNumber}
            onChange={(e) => setAwbNumber(e.target.value)}
            placeholder="Enter Tracking / AWB Number..."
            className="flex-1 border border-brand-lightgold/60 px-3 py-2 text-sm rounded-md"
          />
          <button
            onClick={handleUpdateStatus}
            disabled={saving || (order.status === "pending" && newStatus === "pending")}
            className="bg-brand-coffee text-white px-5 py-2 font-sans text-xs uppercase tracking-widest rounded-md hover:bg-brand-african disabled:opacity-50"
          >
            {saving ? "Saving..." : order.status === "pending" && newStatus === "confirmed" ? "Confirm order" : "Save Details"}
          </button>
        </div>

        {order.awbNumber && (
          <div className="mt-4 p-4 bg-brand-cream/30 border border-brand-lightgold/50 rounded-lg flex items-center justify-between">
            <p className="font-sans text-xs text-brand-mud truncate mr-4">
              <span className="font-bold text-brand-coffee">
                {order.courierPartner} Tracking Link:
              </span>
              <br />
              {trackingLink}
            </p>
            <button
              onClick={() => {
                navigator.clipboard.writeText(
                  `Your order has been dispatched. Track it here: ${trackingLink}`,
                );
                showToast("Copied to clipboard for WhatsApp!", "success");
              }}
              className="flex-shrink-0 bg-brand-lightgold/30 text-brand-coffee px-3 py-1.5 rounded text-[10px] font-bold uppercase tracking-widest hover:bg-brand-lightgold/50"
            >
              Copy Link
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
