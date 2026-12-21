// FILE: client/src/app/my-orders/[id]/page.js
"use client";
import { formatPhone } from "@/utils/formatPhone";

import { useEffect, useState, Suspense } from "react";
import { useRouter, useParams, useSearchParams } from "next/navigation";
import { useAuth } from "@/hooks/useAuth";
import { useCart } from "@/hooks/useCart";
import { isBuyNowOrder, clearBuyNowOrderMark } from "@/lib/buyNow";
import {
  fetchOrderById,
  verifyPayment,
  createPaymentSession,
  downloadInvoicePdf,
} from "@/lib/api";
import { useToast } from "@/hooks/useToast";
import { runPaymentFlow } from "@/lib/payFlow";
import PaymentModal from "@/components/payment/PaymentModal";
// import Navbar from "@/components/layout/Navbar";
import Footer from "@/components/layout/Footer";
import { getImageUrl } from "@/lib/imageUrl";
import TaxSummary from "@/components/orders/TaxSummary";
import "../shop-orders.css";

const generateTrackingLink = (courier, awb) => {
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

function MyOrderDetailPageInner() {
  const { token, isAuthenticated, authChecking } = useAuth();
  const { loadItems, clearCart } = useCart();
  const toast = useToast();
  const [downloadingInvoice, setDownloadingInvoice] = useState(false);
  const router = useRouter();
  const params = useParams();
  const searchParams = useSearchParams();
  const returningFromPayment = searchParams.get("payment") === "return";

  const [order, setOrder] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [verifyingPayment, setVerifyingPayment] =
    useState(returningFromPayment);
  const [retryingPayment, setRetryingPayment] = useState(false);

  useEffect(() => {
    if (!authChecking && !isAuthenticated) {
      router.replace("/login");
    }
  }, [authChecking, isAuthenticated, router]);

  const [uncertain, setUncertain] = useState(false);
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    if (!token || !params.id) return;
    let cancelled = false;
    let timer;
    const poll = async (attempt = 0) => {
      try {
        const data = await verifyPayment(token, params.id);
        if (cancelled) return;
        if (!data.success || data.order?._id !== params.id)
          throw Error("Unconfirmed payment");
        setOrder(data.order);
        if (
          data.order.status !== "cancelled" &&
          data.paymentStatus === "pending" &&
          returningFromPayment &&
          attempt < 4
        ) {
          timer = setTimeout(() => poll(attempt + 1), 2000);
          return;
        }
        const settled =
          data.paymentStatus === data.order.paymentStatus &&
          ["paid", "failed"].includes(data.paymentStatus);
        setUncertain(!settled && data.canResume !== true);
      } catch {
        if (!cancelled) setUncertain(true);
      }
      if (!cancelled) setVerifyingPayment(false);
    };

    // Read the saved order first. A slow initial read cannot overwrite a later payment.
    setVerifyingPayment(true);
    fetchOrderById(token, params.id)
      .then(({ order: saved }) => {
        if (cancelled) return;
        if (saved?._id !== params.id) throw Error("Wrong order");
        setOrder(saved);
        setLoading(false);
        if (
          saved.paymentStatus !== "paid" &&
          (returningFromPayment ||
            refresh ||
            saved.cfOrderId ||
            saved.paymentAttempt ||
            saved.paymentIssue)
        ) {
          void poll();
        } else {
          setUncertain(false);
          setVerifyingPayment(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setError("Failed to load order.");
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [token, params.id, returningFromPayment, refresh]);

  // Cart is emptied only once payment is CONFIRMED.
  useEffect(() => {
    if (
      returningFromPayment &&
      order?._id === params.id &&
      order.paymentStatus === "paid" &&
      order.status !== "cancelled"
    ) {
      if (isBuyNowOrder(order._id)) {
        // Buy Now order: the customer's normal cart must stay untouched.
        clearBuyNowOrderMark();
      } else {
        clearCart();
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    returningFromPayment,
    params.id,
    order?._id,
    order?.paymentStatus,
    order?.status,
  ]);

  const [pay, setPay] = useState(null);

  const handleRetryPayment = async () => {
    if (
      !order ||
      retryingPayment ||
      uncertain ||
      verifyingPayment ||
      order.status === "cancelled"
    )
      return;
    setRetryingPayment(true);
    try {
      const { paymentSessionId } = await createPaymentSession(token, order._id);
      setPay({ status: "opening" });
      const final = await runPaymentFlow({
        token,
        orderId: order._id,
        paymentSessionId,
        onUpdate: setPay,
      });
      if (final === "paid" || final === "cancelled") {
        setPay(null);
        setVerifyingPayment(true);
        setRefresh((n) => n + 1);
      } else if (final === "pending") setUncertain(true);
    } catch (err) {
      setPay(null);
      setUncertain(true);
      if (err.response?.data?.paymentStatus === "paid")
        setRefresh((n) => n + 1);
    } finally {
      setRetryingPayment(false);
    }
  };

  // Real PDF generated by the server from the saved order (works the same on mobile/desktop).
  const handleDownloadInvoice = async () => {
    if (downloadingInvoice || !order) return;
    setDownloadingInvoice(true);
    try {
      const blob = await downloadInvoicePdf(token, params.id);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `Invoice-${String(order.taxInvoiceNumber || order.invoiceNumber || order.orderNumber).replace(/[^A-Za-z0-9._-]/g, "_")}.pdf`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch (err) {
      let message = "Could not download the invoice. Please try again.";
      try {
        // Error bodies arrive as a Blob when responseType is "blob".
        const text = await err.response?.data?.text?.();
        if (text) message = JSON.parse(text).message || message;
      } catch {
        /* keep the default message */
      }
      toast.error(message);
    } finally {
      setDownloadingInvoice(false);
    }
  };

  const handleReorder = () => {
    if (!order) return;
    // Set lines are re-added as set lines; the server re-checks colour, stock and price.
    const cartItems = order.items.map((i) =>
      i.setId
        ? {
            lineKey: `${i.product}|${i.setId}|${String(i.colour).trim().toLowerCase()}`,
            productId: i.product,
            name: i.name,
            slug: "",
            image: i.image,
            price: i.pricePerPiece,
            setId: i.setId,
            colour: i.colour,
            sets: i.sets,
            piecesPerSet: i.piecesPerSet,
            sizes: i.setSizes || [],
            pieces: i.pieces,
          }
        : {
            productId: i.product,
            name: i.name,
            slug: "",
            image: i.image,
            price: i.pricePerPiece,
            pieces: i.pieces,
          },
    );
    loadItems(cartItems);
    router.push("/cart");
  };

  if (authChecking || loading) {
    return (
      <>
        <div className="mo-loading" aria-busy="true">
          <div className="sw-spinner" aria-hidden="true" />
          <p>Loading...</p>
        </div>
        <Footer />
      </>
    );
  }

  if (error || !order) {
    return (
      <>
        <div className="min-h-screen bg-brand-cream flex items-center justify-center px-4">
          <p className="font-sans text-sm text-red-600">
            {error || "Order not found."}
          </p>
        </div>
        <Footer />
      </>
    );
  }

  return (
    <>
      <PaymentModal
        state={pay}
        orderId={order?._id}
        onClose={() => setPay(null)}
        onRetry={handleRetryPayment}
      />
      <main className="sw-page pt-32 pb-20 px-4 print:pt-4">
        <div className="mo-wrap sw-page-enter">
          <button
            onClick={() => router.push("/dashboard")}
            className="mo-back print:hidden"
          >
            ← Back to Dashboard
          </button>

          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <h1 className="sw-heading sw-heading--lg">{order.orderNumber}</h1>
            <div className="flex gap-2 print:hidden">
              {order.paymentStatus === "paid" && (
                <button
                  type="button"
                  onClick={handleDownloadInvoice}
                  disabled={downloadingInvoice}
                  className="sw-btn sw-btn--outline sw-btn--sm"
                >
                  {downloadingInvoice
                    ? "Preparing PDF..."
                    : "Download Invoice (PDF)"}
                </button>
              )}
              {order.status !== "cancelled" && (
                <button
                  onClick={handleReorder}
                  className="sw-btn sw-btn--primary sw-btn--sm"
                >
                  Reorder
                </button>
              )}
            </div>
          </div>

          {verifyingPayment && (
            <div className="sw-card p-6 mb-6 text-center">
              <p className="font-sans text-sm text-brand-coffee">
                Confirming your payment with Cashfree — this only takes a
                moment...
              </p>
            </div>
          )}

          {!verifyingPayment && order.paymentStatus === "paid" && (
            <div className="sw-alert sw-alert--success mb-6 flex items-center justify-between">
              <p className="font-sans text-sm font-medium">
                {order.status === "cancelled"
                  ? "Payment received for a cancelled order. Contact support about the refund."
                  : order.status === "pending"
                    ? "Awaiting admin confirmation. Payment received"
                    : "Order " + order.status + ". Payment received"}
                {order.paidAt &&
                  ` on ${new Date(order.paidAt).toLocaleDateString("en-IN")}`}
                .
              </p>
            </div>
          )}

          {order.status === "cancelled" && order.paymentStatus !== "paid" && (
            <div className="sw-alert sw-alert--error mb-6 print:hidden">
              <p className="font-sans text-sm text-red-700">
                This order was cancelled, so it can no longer be paid. You can
                use “Reorder” to place it again.
              </p>
            </div>
          )}

          {!verifyingPayment &&
            uncertain &&
            order.status !== "cancelled" &&
            order.paymentStatus !== "paid" && (
              <div role="status" className="sw-card p-6 mb-6">
                Payment confirmation is pending. Check the status before paying
                again.
                <button
                  type="button"
                  className="sw-btn sw-btn--outline"
                  onClick={() => {
                    setVerifyingPayment(true);
                    setRefresh((n) => n + 1);
                  }}
                >
                  Check payment status
                </button>
              </div>
            )}
          {!verifyingPayment &&
            !uncertain &&
            order.status !== "cancelled" &&
            (order.paymentStatus === "pending" ||
              order.paymentStatus === "failed") && (
              <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 mb-6 flex flex-col sm:flex-row items-center justify-between gap-3 print:hidden">
                <p className="font-sans text-sm text-amber-800">
                  {order.paymentStatus === "failed"
                    ? "Payment failed or was cancelled. Your order is on hold until payment is completed."
                    : "Payment not completed yet. Your order will not be processed until payment is received."}
                </p>
                <button
                  onClick={handleRetryPayment}
                  disabled={retryingPayment}
                  className="sw-btn sw-btn--primary"
                >
                  {retryingPayment ? "Starting..." : "Pay Now"}
                </button>
              </div>
            )}

          {order.shippingAddress && (
            <div className="sw-card p-6 mb-6">
              <p className="sw-eyebrow mb-2">Shipping To</p>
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

          {order.status !== "cancelled" &&
            (order.awbNumber ? (
              <div className="sw-card p-6 mb-6 flex flex-col sm:flex-row items-center justify-between gap-4">
                <div>
                  <p className="sw-eyebrow mb-1">
                    Tracking Number ({order.courierPartner})
                  </p>
                  <p className="font-display text-2xl text-brand-african">
                    {order.awbNumber}
                  </p>
                </div>

                <a
                  href={generateTrackingLink(
                    order.courierPartner,
                    order.awbNumber,
                  )}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="sw-btn sw-btn--primary"
                >
                  Track on {order.courierPartner}
                </a>
              </div>
            ) : (
              <div className="sw-card p-6 mb-6 flex items-center justify-center">
                <p className="font-sans text-sm text-brand-coffee text-center">
                  Your order is currently being processed. Tracking details will
                  appear here once dispatched.
                </p>
              </div>
            ))}

          <div className="sw-card p-6 mb-6">
            <h2 className="sw-eyebrow mb-4">Invoice</h2>
            <div className="divide-y divide-brand-lightgold/30">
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
                      <p className="font-sans text-xs text-brand-coffee">
                        {item.setId
                          ? `${item.sets} set${item.sets === 1 ? "" : "s"} · ${item.pieces} pieces`
                          : `${item.pieces} pieces`}{" "}
                        @ ₹{item.pricePerPiece.toLocaleString("en-IN")}
                      </p>
                      {item.setId && item.setSizes?.length > 0 && (
                        <p className="font-sans text-xs text-brand-coffee">
                          {item.setSizes
                            .map((z) => `${z.size} ${z.qty * item.sets}`)
                            .join(" · ")}
                        </p>
                      )}
                    </div>
                  </div>
                  <p className="font-sans text-sm font-bold text-brand-african">
                    ₹{item.subtotal.toLocaleString("en-IN")}
                  </p>
                </div>
              ))}
            </div>
            <div className="pt-2 mt-2 border-t border-brand-lightgold/40 text-brand-african">
              {order.taxInvoiceNumber && (
                <p className="font-sans text-xs text-brand-coffee pb-2">
                  Tax invoice no: {order.taxInvoiceNumber}
                </p>
              )}
              {Number(order.shipping?.charge) > 0 && (
                <div className="font-sans text-[13px] flex justify-between pb-2">
                  <span className="opacity-70">
                    Shipping
                    {order.shipping.estimatedDays
                      ? ` (${order.shipping.estimatedDays})`
                      : ""}
                  </span>
                  <span>
                    ₹{Number(order.shipping.charge).toLocaleString("en-IN")}
                  </span>
                </div>
              )}
              <TaxSummary tax={order.tax} />
              <p className="font-sans text-xs text-brand-coffee pt-1">
                GSTIN on invoice:{" "}
                {order.customerGst?.gstin || "URP (unregistered)"}
              </p>
            </div>
            <div className="flex justify-between items-center pt-4 border-t border-brand-lightgold/40">
              <p className="font-sans text-xs uppercase tracking-widest text-brand-coffee">
                {order.tax ? "Total payable (incl. GST)" : "Total"}
              </p>
              <p className="font-display text-2xl text-brand-african">
                ₹{order.totalAmount.toLocaleString("en-IN")}
              </p>
            </div>
          </div>
        </div>
      </main>
      <Footer />
    </>
  );
}

export default function MyOrderDetailPage() {
  return (
    <Suspense fallback={null}>
      <MyOrderDetailPageInner />
    </Suspense>
  );
}
