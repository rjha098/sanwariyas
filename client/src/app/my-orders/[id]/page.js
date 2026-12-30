// FILE: client/src/app/my-orders/[id]/page.js
"use client";
import NextImage from "next/image";
import Link from "next/link";
import OrderSummary from "@/components/orders/OrderSummary";
import { orderSignIn } from "@/lib/tokenStorage";
import OrderInquiries from "@/components/orders/OrderInquiries";
import OrderReview from "@/components/orders/OrderReview";
import { formatPhone } from "@/utils/formatPhone";

import { useEffect, useRef, useState, Suspense } from "react";
import { useRouter, useParams, useSearchParams } from "next/navigation";
import { useAuth } from "@/hooks/useAuth";
import { useCart } from "@/hooks/useCart";
import { mayClearCart } from "@/lib/buyNow";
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
  const { isAuthenticated, authChecking, isCustomer, user } = useAuth();
  const { id } = useParams();
  const search = useSearchParams();
  const router = useRouter();
  const valid = /^[a-f0-9]{24}$/.test(id);
  useEffect(() => {
    if (valid && !authChecking && !isAuthenticated)
      router.replace(orderSignIn("/my-orders/" + id, search));
  }, [authChecking, isAuthenticated, router, id, search, valid]);
  if (!valid || (isAuthenticated && !isCustomer))
    return (
      <main className="sw-page pt-36 text-center">
        Order unavailable for this account.
      </main>
    );
  if (authChecking || !isAuthenticated)
    return <main className="sw-page pt-36 text-center">Checking session…</main>;
  return <OrderDetail key={[id, user?.id || user?._id].join("/")} />;
}

function OrderDetail() {
  const { token, user } = useAuth();
  const { loadItems, clearCart, hydrated, items: currentCart } = useCart();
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

  const summary = searchParams.get("view") === "summary";
  const [readVersion, setReadVersion] = useState(0);
  const [syncError, setSyncError] = useState("");

  const [payError,setPayError]=useState("");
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
        if (!data.success || data.order?._id !== params.id || data.order.paymentStatus!==data.paymentStatus)
          throw Error("Unconfirmed payment");
        setPayError("");
        setOrder((last) =>
          data.order.cancellation || !last?.cancellation
            ? data.order
            : { ...data.order, cancellation: last.cancellation },
        );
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
      } catch (err) {
        if (!cancelled) {
          setUncertain(true);
          const missing=err.response?.data?.code==="PAYMENT_LOOKUP_MISSING";
          setPayError(missing ? "We could not find this payment at the provider. Do not pay again. Contact support." :
            "We could not confirm the payment. Do not pay again while the status is unknown.");
        }
      }
      if (!cancelled) setVerifyingPayment(false);
    };

    // Cancel the first read if Strict Mode remounts or the identity changes.
    timer = setTimeout(() => {
      setError("");
      setSyncError("");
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
            (returningFromPayment || refresh || saved.needsPaymentCheck)
          ) {
            void poll();
          } else {
            setUncertain(false);
            setVerifyingPayment(false);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setOrder(null);
            setError("Order unavailable. Check your account or try again.");
            setVerifyingPayment(false);
            setLoading(false);
          }
        });
    },0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [token, params.id, returningFromPayment, refresh]);

  // Passive refresh never starts a payment, polls a provider or updates an order.
  // Dispose pending reads on account, order, token or payment transitions.
  useEffect(() => {
    if (!token || verifyingPayment || retryingPayment || loading || error)
      return;
    let current = true;
    let inFlight = false;
    const sync = async () => {
      if (document.hidden || inFlight) return;
      inFlight = true;
      try {
        const { order: saved } = await fetchOrderById(token, params.id);
        if (!current) return;
        if (saved?._id !== params.id) throw Error("Order unavailable");
        setSyncError("");
        setOrder(saved);
      } catch (err) {
        if (!current) return;
        if ([401, 403, 404].includes(err.response?.status)) {
          setOrder(null);
          setError("Order unavailable. Check your account or try again.");
        } else {
          setSyncError(
            "Could not update this order. Showing the last saved details.",
          );
        }
      } finally {
        inFlight = false;
      }
    };
    if (readVersion) void sync();
    window.addEventListener("focus", sync);
    window.addEventListener("pageshow", sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
      current = false;
      window.removeEventListener("focus", sync);
      window.removeEventListener("pageshow", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [
    token,
    params.id,
    verifyingPayment,
    retryingPayment,
    loading,
    error,
    readVersion,
    refresh,
  ]);

  function switchView(showSummary) {
    if (summary === showSummary) return;
    const query = new URLSearchParams();
    if (returningFromPayment) query.set("payment", "return");
    if (showSummary) query.set("view", "summary");
    router.replace(
      "/my-orders/" + params.id + (query.size ? "?" + query : ""),
      { scroll: false },
    );
    setReadVersion((n) => n + 1);
  }

  // A repeat read of a paid Buy Now order must not empty the normal cart.
  const handledReturn = useRef(false);
  const paidReturn =
    hydrated &&
    order?._id === params.id &&
    order.paymentStatus === "paid" &&
    order.status !== "cancelled";
  useEffect(() => {
    if (!paidReturn || handledReturn.current === params.id) return;
    // A delayed payment must never erase a different cart.
    const lines = (items) =>
      JSON.stringify(
        items
          .map((i) =>
            JSON.stringify([
              String(i.productId || i.product?._id || i.product),
              i.setId || "",
              i.colour || "",
              i.setId ? i.sets : i.pieces,
            ]),
          )
          .sort(),
      );
    if (
      mayClearCart(params.id, user?.id || user?._id) &&
      lines(currentCart) === lines(order.items)
    ) {
      if (clearCart()) handledReturn.current = params.id;
    }
  }, [paidReturn, params.id, clearCart, currentCart, order, user]);

  const [pay, setPay] = useState(null);

  const handleRetryPayment = async () => {
    if (
      !order ||
      (!order.review?.approved || !order.review.canPay) ||
      retryingPayment ||
      syncError ||
      uncertain ||
      order.cancellation?.state === "requested" ||
      verifyingPayment ||
      order.status === "cancelled"
    )
      return;
    setRetryingPayment(true);
    setPayError("");
    let started=false;
    try {
      const { paymentSessionId, requiresRedirect } = await createPaymentSession(
        token,
        order._id,
        order.review,
      );
      started=true;
      setPay({ status: "opening" });
      const final = await runPaymentFlow({
        token,
        orderId: order._id,
        paymentSessionId,
        requiresRedirect,
        onUpdate: setPay,
      });

      if (final === "paid" || final === "cancelled") {
        setPay(null);
        setVerifyingPayment(true);
        setRefresh((n) => n + 1);
      } else if (final === "pending") setUncertain(true);
    } catch (err) {
      setPay(null);
      const code=err.response?.status;
      if(!started && code>=400 && code<500 && code!==408) {
        setPayError(err.response.data?.message || "Payment could not start. Review your latest order total.");
        if(code===409) setReadVersion(n=>n+1);
      } else setUncertain(true);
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

  if (loading) {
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
          <Link className="sw-btn sw-btn--outline ml-3" href="/my-orders">
            My Orders
          </Link>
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
        <meta name="robots" content="noindex, nofollow" />
        <div className="mo-wrap sw-page-enter [overflow-wrap:anywhere]">
          <button
            onClick={() => router.push("/dashboard")}
            className="mo-back print:hidden"
          >
            ← Back to Dashboard
          </button>

          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <h1 className="sw-heading sw-heading--lg">{order.orderNumber}</h1>
            <div className="flex flex-wrap gap-2 print:hidden">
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

          <div
            role="group"
            aria-label="Order view"
            className="flex flex-wrap items-center gap-2 mb-5 print:hidden"
          >
            {["Order details", "Email summary"].map((label, i) => (
              <button
                type="button"
                key={label}
                aria-pressed={summary === Boolean(i)}
                onClick={() => switchView(Boolean(i))}
                className={`sw-btn sw-btn--sm ${summary === Boolean(i) ? "sw-btn--primary" : "sw-btn--outline"}`}
              >
                {label}
              </button>
            ))}
            <button
              type="button"
              className="sw-btn sw-btn--outline sw-btn--sm"
              disabled={verifyingPayment || retryingPayment}
              onClick={() => setReadVersion((n) => n + 1)}
            >
              Refresh order
            </button>
          </div>
          {syncError && (
            <p role="alert" className="sw-alert sw-alert--error mb-4">
              {syncError}
            </p>
          )}
          <OrderInquiries key={order._id} order={order._id} token={token}/>
          <OrderReview
            key={order._id + (order.cancellation?.state || "") + order.status}
            order={order}
            token={token}
            busy={verifyingPayment || retryingPayment || Boolean(syncError)}
            refresh={() => setReadVersion((n) => n + 1)}
          />
          {order.paymentStatus === "paid" &&
            order.cfPaymentCurrency &&
            order.cfPaymentCurrency !== "INR" &&
            Number(order.cfPaymentAmount) > 0 && (
              <p className="mb-4 text-sm">
                Payment received in {order.cfPaymentCurrency} ·{" "}
                {order.cfPaymentAmount}
              </p>
            )}
          {order.shipping?.method === "quote" && (
            <section
              className="sw-card p-5 mb-5 text-sm"
              aria-label="Shipping quote"
            >
              <h2 className="sw-eyebrow mb-2">Shipping quote</h2>
              {order.shipping.quoteCurrency &&
                Number(order.shipping.quoteAmount) > 0 && (
                  <span>
                    {order.shipping.quoteCurrency} {order.shipping.quoteAmount}{" "}
                    ·{" "}
                  </span>
                )}
              Shipping charge ₹
              {Number(order.shipping.charge || 0).toLocaleString("en-IN")}
              {order.shipping.chargeableKg > 0 &&
                ` · ${order.shipping.chargeableKg} kg chargeable`}
              {order.shipping.estimatedDays &&
                ` · ${order.shipping.estimatedDays}`}
            </section>
          )}

          {verifyingPayment && (
            <div className="sw-card p-6 mb-6 text-center">
              <p className="font-sans text-sm text-brand-coffee">
                Confirming your payment with Cashfree — this only takes a
                moment...
              </p>
            </div>
          )}

          {order.review &&
            order.paymentStatus !== "paid" &&
            order.status !== "cancelled" && (
              <section className="sw-card p-5 mb-5" aria-label="Order review">
                <h2 className="font-semibold">
                  {order.review.expired
                    ? "Window closed · Contact support"
                    : order.review.approved
                      ? "Confirmed · Payment pending"
                      : "Awaiting admin confirmation"}
                </h2>
                <p>
                  {order.review.approved
                    ? "Final shipping ₹" +
                      order.shipping.charge +
                      " · Total payable ₹" +
                      order.totalAmount
                    : (order.review.estimate == null
                        ? "Shipping estimate unavailable"
                        : "Estimated shipping ₹" + order.review.estimate) +
                      ". No payment is due yet."}
                </p>
                {order.review.approved && (
                  <p>
                    Revision {order.review.revision} · {order.review.actualKg}{" "}
                    kg · {order.review.note}
                  </p>
                )}
                {order.review.replaces && (
                  <Link
                    href={"/my-orders/" + order.review.replaces}
                    className="underline"
                  >
                    View original order
                  </Link>
                )}
                <p>
                  {order.review.approved ? "Payment" : "Review"} deadline ·{" "}
                  {new Date(order.review.dueAt).toLocaleString("en-IN")}
                </p>
              </section>
            )}
          {!order.review &&
            order.paymentStatus !== "paid" &&
            order.status !== "cancelled" && (
              <p className="mb-4 text-sm capitalize">
                Order status · {order.status} · Payment {order.paymentStatus}
              </p>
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
                This order was cancelled. No further payment is due.
                {order.review && (
                  <>
                    {" "}
                    For item changes, update your cart first, then{" "}
                    <Link
                      className="underline"
                      href={"/checkout?replace=" + order._id}
                    >
                      submit the updated cart as a replacement
                    </Link>
                    .
                  </>
                )}
              </p>
            </div>
          )}

          {payError && order.paymentStatus!=="paid" && <p className="sw-card p-4" role="alert">{payError}</p>}
          {!verifyingPayment &&
            uncertain &&
            order.status !== "cancelled" &&
            order.paymentStatus !== "paid" && (
              <div role="status" className="sw-card p-6 mb-6">
                Payment confirmation is pending. Check the status before you continue.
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
            (order.review?.approved && order.review.canPay) &&
            order.cancellation?.state !== "requested" &&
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
                  disabled={retryingPayment || !!syncError}
                  className="sw-btn sw-btn--primary"
                >
                  {retryingPayment
                    ? "Starting..."
                    : order.review
                      ? "Pay Now · ₹" +
                        order.totalAmount.toLocaleString("en-IN")
                      : "Pay Now"}
                </button>
              </div>
            )}

          {!summary && order.shippingAddress && (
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
                  Tracking details will appear here once dispatched.
                </p>
              </div>
            ))}

          {summary ? (
            <OrderSummary order={order} />
          ) : (
            <div className="sw-card p-6 mb-6" aria-label="Order invoice">
              <h2 className="sw-eyebrow mb-4">Invoice</h2>
              <div className="divide-y divide-brand-lightgold/30">
                {order.items.map((item, idx) => (
                  <div
                    key={idx}
                    className="py-3 flex justify-between items-center gap-3"
                  >
                    <div className="flex items-center gap-3">
                      <NextImage
                        width={48}
                        height={48}
                        unoptimized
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
                  {order.review && !order.review.approved
                    ? "Estimated total"
                    : order.tax
                      ? "Total payable (incl. GST)"
                      : "Total"}
                </p>
                <p className="font-display text-2xl text-brand-african">
                  ₹{order.totalAmount.toLocaleString("en-IN")}
                </p>
              </div>
            </div>
          )}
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
