// FILE: client/src/app/operations-center/orders/[id]/page.js
"use client";

import NextImage from "next/image";
import OrderInquiries from "@/components/orders/OrderInquiries";
import OrderReview from "@/components/orders/OrderReview";
import { formatPhone } from "@/utils/formatPhone";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter, useParams, useSearchParams } from "next/navigation";
import { useAuth } from "@/hooks/useAuth";
import {
  reviewOrderAmount, fetchOrderById, resolveManualRefund, resolveStockLine,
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
  const { id } = useParams();
  const { user } = useAuth();
  const invited = useSearchParams().get("from") === "email";
  if (!/^[a-f0-9]{24}$/.test(id)) return <p>Order unavailable.</p>;
  return <AdminDetail key={[id, user?.id || user?._id, user?.role, invited].join("/")} invited={invited} />;
}

function AdminDetail({ invited }) {
  const { token, isAdmin } = useAuth();
  const router = useRouter();
  const params = useParams();

  const [refundBusy,setRefundBusy]=useState(false);
  const [refundRefs,setRefundRefs]=useState("");
  const [resolving,setResolving]=useState(false);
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

  const showToast = useCallback((message, type = "success") =>
    setToast({ isVisible: true, message, type }), []);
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

  const request = useRef(null);
  const loadOrder = useCallback(() => {
    if (!token || !params.id) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    return fetchOrderById(token, params.id, invited, signal)
      .then((data) => {
        if (signal.aborted) return;
        if (data.order?._id !== params.id) throw Error("Order unavailable");
        setOrder(data.order);
        setNewStatus(data.order.status);
        setAwbNumber(data.order.awbNumber || "");
        setCourierPartner(data.order.courierPartner || "DTDC");
      })
      .catch(() => { if (!signal.aborted) showToast("Failed to load order.", "error"); })
      .finally(() => { if (!signal.aborted) setLoading(false); });
  }, [token, params.id, invited, showToast]);

  useEffect(() => {
    const timer = setTimeout(loadOrder, 0);
    return () => { clearTimeout(timer); request.current?.abort(); };
  }, [loadOrder]);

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
                Refund review flagged. Check Cashfree for prior refunds before taking action.
              </p>
            )}
            {isAdmin && order.refundRequired && order.paymentStatus==="paid" && (
              <form className="my-3 space-y-2" onSubmit={async event=>{
                event.preventDefault();
                if (refundBusy) return;
                setRefundBusy(true);
                try {
                  await resolveManualRefund(token,order._id,refundRefs.trim().split(/[,\s]+/));
                  setRefundRefs("");
                  showToast("Cashfree confirmed the refund. Review resolved.");
                  loadOrder();
                } catch (err) {
                  showToast(err.response?.data?.message || "Refresh and verify the refund status.", "error");
                } finally { setRefundBusy(false); }
              }}>
                <label className="block text-sm">Cashfree refund IDs, separated by commas
                  <input className="sw-input" required value={refundRefs} autoComplete="off"
                    onChange={e=>setRefundRefs(e.target.value)} />
                </label>
                <p className="text-xs">Checks completed refunds only. No money will be sent.</p>
                <button className="underline font-semibold" disabled={refundBusy || !refundRefs.trim()}>
                  {refundBusy?"Verifying…":"Mark Refund Resolved"}
                </button>
              </form>
            )}
            {order.paymentIssue && (
              <p className="font-sans text-xs text-red-700 mt-1">
                {order.refundRequired ? "Review the original payment and any duplicates with an administrator." : order.paymentIssue}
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

      {order.stockShortLines?.length>0 && <section className="mb-5 rounded-xl border border-amber-500 p-4">
        <h2 className="font-semibold">Stock shortage · fulfilment on hold</h2>
        <p>Restock the outstanding items first. Each action deducts the full missing line once.</p>
        {order.stockShortLines.map((key,index)=>{
          const item=order.items.find((i,n)=>key===(i.setId && i.colour
            ? [i.product,i.setId,i.colour.toLowerCase()].join("|") : "pieces:"+n+":"+i.product));
          return <div key={key+index} className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <span>{item ? [item.name,item.sku,item.setId,item.colour,
              item.setId?item.sets+" sets":item.pieces+" pieces"].filter(Boolean).join(" · ") : "Manual review required · "+key}</span>
            {isAdmin && item && ["pending","confirmed","processing"].includes(order.status) &&
              <button type="button" className="underline disabled:opacity-50"
                disabled={resolving || !!order.paymentIssue || order.refundRequired || order.cancellation?.state==="requested"}
                onClick={async()=>{
                  if(resolving || !window.confirm("Deduct the full missing quantity for "+item.name+"?")) return;
                  setResolving(true);
                  try {await resolveStockLine(token,order._id,key);showToast("Stock deducted.","success");}
                  catch(e){showToast(e.response?.data?.message || "Check stock recovery before retrying.","error");}
                  finally {await loadOrder();setResolving(false);}
                }}>Resolve Shortage</button>}
          </div>;
        })}
      </section>}
      {isAdmin && <OrderInquiries key={order._id} order={order._id} token={token} admin/>}
      {isAdmin && order.review && order.paymentStatus!=="paid" && order.status==="pending" &&
        <AmountReview key={order._id+":"+order.review.revision} order={order} token={token} refresh={loadOrder} />}
      {isAdmin ? <OrderReview key={order._id + (order.cancellation?.state || "") + order.status}
        admin order={order} token={token} busy={saving} refresh={loadOrder} /> :
        order.cancellation && <p role="status" className="mb-5">Request {order.cancellation.state}</p>}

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

                <NextImage width={48} height={48} unoptimized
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
                    {item.pieces} pieces ({item.sets} sets) · ₹{item.pricePerPiece}/piece
                    {item.listPricePerPiece > item.pricePerPiece && " · Discount ₹"+((item.listPricePerPiece-item.pricePerPiece)*item.pieces).toFixed(2)}
                    {item.sku && " · "+item.sku}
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
        <fieldset disabled={order.cancellation?.state==="requested" ||
          (order.cancellation?.state==="approved" && !["shipped","delivered"].includes(order.status))}
          className="flex flex-col sm:flex-row items-center gap-3 disabled:opacity-60">
          <select
            value={newStatus}
            onChange={(e) => setNewStatus(e.target.value)}
            className="border border-brand-lightgold/60 px-3 py-2 text-sm rounded-md"
          >
            {[order.status, ...(NEXT_STATUS[order.status] || [])]
              .filter(s => s !== "cancelled" || order.status === s)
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
        </fieldset>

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

function AmountReview({order, token, refresh}) {
  const r = order.review;
  const quoted = order.shipping?.method === "quote";
  const [kg,setKg]=useState(String(order.shipping?.calculation?.actualKg || r.actualKg || ""));
  const [charge,setCharge]=useState(r.estimate == null && !r.revision ? "" : String(order.shipping?.charge ?? ""));
  const [note,setNote]=useState("");
  const [preview,setPreview]=useState(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const check=async confirm=>{
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const result=await reviewOrderAmount(token,order._id,{
        revision:r.revision,charge:Number(charge),actualKg:Number(kg),note,
        action:confirm?"confirm":"preview",totalAmount:preview?.totalAmount,
      });
      if (confirm) {setPreview(null); await refresh();}
      else setPreview(result);
    } catch(e) {
      setError(e.response?.data?.message || "Refresh this order before trying again.");
      setPreview(null);
    } finally {setBusy(false);}
  };
  return <section className="mb-6 rounded-xl border border-brand-lightgold bg-white p-5 text-sm leading-relaxed">
    <h2 className="font-semibold text-lg">{r.expired ? "Review window closed" : r.approved ?
      "Confirmed · Payment pending" : "Awaiting admin confirmation"}</h2>
    <p>Estimated shipping · {r.estimate == null ? "Weight unavailable" : "₹"+r.estimate}
      {" · "}{order.shipping?.totalWeightKg || "Unknown"} kg · Due {new Date(r.dueAt).toLocaleString("en-IN")}</p>
    {r.replaces && <p>Replacement for {r.replaces}</p>}
    {r.history?.map(h=><p key={h.revision}>Revision {h.revision} · {h.actualKg} kg · ₹{h.charge} shipping · ₹{h.amount} total · {h.note}</p>)}
    {r.canRevise && order.cancellation?.state!=="requested" ? <>
      <p className="my-2">Review every item below. For a rejection or changed items, record the reason under cancellations and approve the cancellation. The customer can submit an updated cart linked to this order.</p>
      {quoted && <p>Quoted shipping is locked. A changed parcel requires a fresh checkout and quote.</p>}
      <fieldset disabled={busy} onChange={()=>setPreview(null)} className="grid gap-3 sm:grid-cols-2">
        <label>Actual weight (kg)
          <input type="number" step=".001" min=".001" required readOnly={!!order.shipping?.calculation?.actualKg}
            value={kg} onChange={e=>setKg(e.target.value)} className="block w-full border p-2" />
        </label>
        <label>Final shipping (₹)
          <input type="number" min="0" step=".01" readOnly={quoted} required
            value={charge} onChange={e=>setCharge(e.target.value)} className="block w-full border p-2" />
        </label>
        <label className="sm:col-span-2">Note for customer · Explain any adjustment
          <input value={note} onChange={e=>setNote(e.target.value)} maxLength={350} required className="block w-full border p-2" />
        </label>
        {preview && <p role="status" className="sm:col-span-2">Stock and prices checked · Shipping ₹{preview.charge} · GST ₹{preview.gst} · Rounding ₹{preview.roundOff} · Total ₹{preview.totalAmount}</p>}
        <button type="button" className="rounded bg-brand-coffee p-3 text-white disabled:opacity-50"
          disabled={!note.trim() || !kg || !charge} onClick={()=>check(!!preview)}>
          {busy ? "Checking…" : preview ? "Confirm amount and notify customer" : "Check stock and preview GST"}
        </button>
      </fieldset>
    </> : <p>Changes locked. Resolve any active request or payment before further action.</p>}
    {error && <p className="mt-2 text-red-700" role="alert">{error}</p>}
  </section>;
}
