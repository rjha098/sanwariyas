//  FILE: client/src/app/checkout/page.js
"use client";

import { Suspense, useState, useEffect } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useAuth } from "@/hooks/useAuth";
import { useCart } from "@/hooks/useCart";
import { useToast } from "@/hooks/useToast";
import { getItemError } from "@/hooks/useCart";
import {
  cartMinError,
  cartPrices,
  lineKeyOf,
  toOrderItems,
  totalSetsOf,
} from "@/lib/setRules";
import { useProductPrices } from "@/hooks/useProductPrices";
import { loadBuyNow, clearBuyNow, markBuyNowOrder } from "@/lib/buyNow";

import {
  placeOrder,
  createPaymentSession,
  quoteOrder,
  getShippingQuote,
} from "@/lib/api";

import TaxSummary from "@/components/orders/TaxSummary";
import { runPaymentFlow } from "@/lib/payFlow";
import PaymentModal from "@/components/payment/PaymentModal";
import Toast from "@/components/ui/Toast";
import AddressSection from "@/components/checkout/AddressSection";
import ShippingQuoteBox from "@/components/checkout/ShippingQuoteBox";
import GstDetailsBox, {
  gstinFormatError,
} from "@/components/checkout/GstDetailsBox";
import "./shop-checkout.css";

export default function CheckoutPage() {
  return <Suspense fallback={<p>Loading checkout…</p>}><CheckoutRoute /></Suspense>;
}

function CheckoutRoute() {
  const params = useSearchParams();
  const { user } = useAuth();
  const resumeId = params.get("shippingQuote") || "";
  const mode = resumeId ? "quote" : params.get("buynow") === "1" ? "buynow" : "cart";
  return <Checkout key={JSON.stringify([user?.id, mode, resumeId])} mode={mode} resumeId={resumeId} />;
}

const keyFor = (address, lines) => JSON.stringify([address, toOrderItems(lines)]);

function Checkout({ mode, resumeId }) {
  const router = useRouter();
  const { token, user, isAuthenticated, authChecking } = useAuth();
  const toastCtx = useToast();
  const cart = useCart();

  const [binding, setBinding] = useState(null);
  const [resumeItems, setResumeItems] = useState([]);
  const [resumeLoaded, setResumeLoaded] = useState(false);
  const [resumeError, setResumeError] = useState("");
  const [buyNowItem, setBuyNowItem] = useState(null);
  const [buyNowLoaded, setBuyNowLoaded] = useState(false);

  useEffect(() => {
    if (mode !== "buynow" || authChecking || !isAuthenticated || buyNowLoaded) {
      return;
    }
    setBuyNowItem(loadBuyNow(user?.email || "")); // null if expired / invalid
    setBuyNowLoaded(true);
  }, [mode, authChecking, isAuthenticated, buyNowLoaded, user?.email]);

  const buyPricing = useProductPrices([mode === "buynow" && buyNowItem?.productId]);
  const items =
    mode === "quote"
      ? resumeItems
      : mode === "buynow"
        ? buyNowItem
          ? [{ ...buyNowItem, ...buyPricing.prices?.get(buyNowItem.productId) }]
          : []
        : cart.items;

  const estimated = cartPrices(items);
  // Minimum 2 sets in total + each line valid (stock saved with the line).
  // The server re-checks all of it.
  const totalSets = totalSetsOf(items);
  const minError = items.length > 0 ? cartMinError(totalSets) : "";
  const allQuantitiesValid =
    items.length > 0 && !minError && items.every((i) => !getItemError(i));

  const hydrated =
    cart.hydrated &&
    mode !== null &&
    (mode === "cart" || (mode === "quote" ? resumeLoaded : buyNowLoaded));

  const [placing, setPlacing] = useState(false);
  const [toast, setToast] = useState({
    isVisible: false,
    message: "",
    type: "success",
  });
  const showToast = (message, type = "success") =>
    setToast({ isVisible: true, message, type });
  const hideToast = () => setToast((t) => ({ ...t, isVisible: false }));

  // The customer must pick a saved address themselves — nothing is pre-selected.

  const [selectedAddressId, setSelectedAddressId] = useState(null);

  useEffect(() => {
    if (mode !== "quote" || !token || !resumeId) return;

    let cancelled = false;

    getShippingQuote(token, resumeId)
      .then(({ quote: q }) => {
        if (cancelled) return;

        if (
          !q?.checkoutItems?.length ||
          !q.shippingAddressId || (q.international && !q.checkoutId) ||
          !["requested", "quoted", "approved"].includes(q.status)
        ) {
          throw new Error(
            "This shipping quote cannot be resumed. Please request a new quote.",
          );
        }

        setBinding({
          key: keyFor(String(q.shippingAddressId), q.checkoutItems),
          id: q.checkoutId || crypto.randomUUID(),
          resume: q._id,
        });
        setResumeItems(q.checkoutItems);
        setSelectedAddressId(String(q.shippingAddressId));
      })
      .catch((error) => {
        if (!cancelled) {
          setResumeError(
            error.response?.data?.message ||
              error.message ||
              "Unable to load shipping quote.",
          );
        }
      })
      .finally(() => {
        if (!cancelled) setResumeLoaded(true);
      });

    return () => {
      cancelled = true;
    };
  }, [mode, token, resumeId]);

  const [preview, setPreview] = useState(null);
  const [quoteError, setQuoteError] = useState("");
  const [quoteLoading, setQuoteLoading] = useState(false);

  // Server-calculated GST breakdown for the selected address (nothing is saved).
  // Keep the identifier only while this address and cart are unchanged.
  // A notification deliberately restores one specific checkout.
  const cartKey = keyFor(selectedAddressId, items);
  const checkoutId = binding?.key === cartKey ? binding.id : "";
  useEffect(() => {
    if (!selectedAddressId) setBinding(null);
    else if (!checkoutId) setBinding({ key: cartKey, id: crypto.randomUUID() });
  }, [cartKey, checkoutId, selectedAddressId]);
  const quoteKey = JSON.stringify([cartKey, checkoutId]);
  const restart = () => {
    setBinding({ key: cartKey, id: crypto.randomUUID() });
    setApproval(null);
  };
  const [approval, setApproval] = useState(null);
  const shippingQuoteId = approval?.key === quoteKey ? approval.id : "";
  const [gst, setGst] = useState({
    enabled: false,
    gstin: "",
    legalName: "",
    registeredAddress: "",
  });
  const [quoteTick, setQuoteTick] = useState(0);
  const refreshQuote = () => setQuoteTick((n) => n + 1);

  const quote = preview?.key === quoteKey && preview.tick === quoteTick &&
    preview.id === shippingQuoteId && allQuantitiesValid ? preview.data : null;
  const displayItems = quote?.items ?? estimated.lines;
  const totalPieces = displayItems.reduce((n, i) => n + (Number(i.pieces) || 0), 0);
  const totalAmount = quote?.productSubtotal ?? estimated.subtotal;

  useEffect(() => {
    setQuoteError("");
    if (!token || !selectedAddressId || !checkoutId || !allQuantitiesValid) {
      setPreview(null);
      setQuoteLoading(false);
      return undefined;
    }
    let cancelled = false;
    setQuoteLoading(true);
    quoteOrder(token, {
      shippingAddressId: selectedAddressId, checkoutId,
      items: toOrderItems(items),
      ...(shippingQuoteId ? { shippingQuoteId } : {}),
    })
      .then((res) => {
        if (cancelled) return;
        if (binding?.resume && res.quote.shipping?.requiresQuote &&
            res.quote.shipping.quote?._id !== binding.resume) {
          setQuoteError("This shipping quote has changed. Start a new request.");
          setPreview(null);
          return;
        }
        setPreview({ key: quoteKey, tick: quoteTick, id: shippingQuoteId, data: res.quote });
        // An approved quote unlocks the price: ask again WITH it so the server includes it.
        const q = res.quote.shipping?.quote;
        if (
          res.quote.shipping?.requiresQuote &&
          q &&
          ["approved", "used"].includes(q.status)
        ) {
          setApproval({ key: quoteKey, id: q._id });
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setPreview(null);
          if (shippingQuoteId && [404, 409].includes(err.response?.status)) {
            setApproval(null);
            return;
          }
          setQuoteError(
            err.response?.data?.message ||
              "Could not calculate the final amount. Please try again.",
          );
        }
      })
      .finally(() => {
        if (!cancelled) setQuoteLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    token,
    selectedAddressId,
    quoteKey,
    allQuantitiesValid,
    shippingQuoteId,
    quoteTick,
  ]);

  useEffect(() => {
    if (mode !== null && !authChecking && !isAuthenticated) {
      const back =
        mode === "quote"
          ? encodeURIComponent(`/checkout?shippingQuote=${resumeId}`)
          : mode === "buynow"
            ? encodeURIComponent("/checkout?buynow=1")
            : "/checkout";

      router.replace(`/login?mode=signin&redirect=${back}`);
    }
  }, [mode, authChecking, isAuthenticated, router, resumeId]);

  useEffect(() => {
    if (hydrated && items.length === 0 && mode !== "quote") {
      if (mode === "buynow") {
        toastCtx.info(
          "Your Buy Now selection has expired. Please choose the product again.",
        );
        router.replace("/products");
      } else {
        router.replace("/cart");
      }
    }
  }, [hydrated, items.length, mode, router, toastCtx]);

  const [pay, setPay] = useState(null);
  const [payOrderId, setPayOrderId] = useState(null);

  // Opens the payment popup on this site; the payment is only called "paid" after the server confirms it.
  const startPayment = async (orderId) => {
    setPayOrderId(orderId);
    setPay({ status: "opening" });
    let paymentSessionId;
    try {
      ({ paymentSessionId } = await createPaymentSession(token, orderId));
    } catch (sessionError) {
      if (sessionError.response?.data?.paymentStatus === "paid") {
        router.replace(`/my-orders/${orderId}?payment=return`);
        return;
      }
      if (!sessionError.response || sessionError.response.status >= 500) {
        setPay({ status: "pending" });
        return;
      }
      setPay(null);
      showToast(
        sessionError.response?.data?.message ||
          "Could not start payment right now. Your order is saved — you can pay from My Orders.",
        "error",
      );
      router.push(`/my-orders/${orderId}`);
      return;
    }
    try {
      const final = await runPaymentFlow({
        token,
        orderId,
        paymentSessionId,
        onUpdate: setPay,
      });
      if (final === "paid") router.push(`/my-orders/${orderId}?payment=return`);
    } catch {
      setPay(null);
      showToast(
        "Could not open the payment page. Your order is saved — you can pay from My Orders.",
        "error",
      );
      router.push(`/my-orders/${orderId}`);
    }
  };

  const handlePlaceOrder = async () => {
    if (!allQuantitiesValid) {
      showToast(
        minError ||
          (mode === "buynow"
            ? "This item's quantity is not valid. Please go back and choose again."
            : "Some items need attention. Please fix them in your cart."),
        "error",
      );
      return;
    }
    if (!selectedAddressId) {
      showToast("Please select a delivery address.", "error");
      return;
    }
    if (!quote || quoteLoading || quoteError || quote.shipping?.requiresQuote || quote.totalAmount == null)
      return;
    setPlacing(true);
    try {
      const payload = {
        buyerName: user?.name,
        buyerEmail: user?.email,
        buyerPhone: user?.phone || "",
        buyerCompany: user?.company || "",
        // Only the id is sent; the server finds it in THIS customer's saved addresses
        // and copies it into the order as a snapshot.
        shippingAddressId: selectedAddressId, checkoutId,
        items: toOrderItems(items),
        ...(shippingQuoteId ? { shippingQuoteId } : {}),
        customerGst: gst.enabled
          ? {
              gstin: gst.gstin,
              legalName: gst.legalName,
              registeredAddress: gst.registeredAddress,
            }
          : { gstin: "" },
      };

      const res = await placeOrder(token, payload);
      // Cart is NOT cleared here. It is cleared only once payment is confirmed
      // (my-orders/[id]). Pressing "Place Order" again reuses the same unpaid order.
      const createdOrderId = res.order._id;

      if (mode === "buynow") {
        // The order exists now: consume the Buy Now data, and remember this order id
        // so the payment-return page does NOT empty the customer's normal cart.
        clearBuyNow();
        markBuyNowOrder(createdOrderId);
      }

      // The server is the only authority on price (bulk discounts, price changes).
      const serverTotal = Number(res.order.totalAmount);
      const shownTotal =
        quote && quote.totalAmount !== null
          ? Number(quote.totalAmount)
          : totalAmount;
      if (
        Number.isFinite(serverTotal) &&
        Math.abs(serverTotal - shownTotal) > 0.5
      ) {
        const proceed = window.confirm(
          `The final amount is ₹${serverTotal.toLocaleString("en-IN")} (checkout showed ₹${shownTotal.toLocaleString("en-IN")}) because prices, discounts or taxes were updated. Continue to payment?`,
        );
        if (!proceed) {
          router.push(`/my-orders/${createdOrderId}`);
          return;
        }
      }

      await startPayment(createdOrderId);
    } catch (err) {
      showToast(
        err.response?.data?.message || err.message || "Failed to place order.",
        "error",
      );
      setPlacing(false);
    }
  };

  if (resumeError) {
    return (
      <main className="sw-page co-shell">
        <div
          className="co-card"
          style={{
            textAlign: "center",
            padding: "48px 24px",
          }}
        >
          <h2>Shipping Quote Unavailable</h2>

          <p style={{ margin: "16px 0 24px" }}>{resumeError}</p>

          <button
            className="sw-btn sw-btn--primary"
            onClick={() => router.push("/products")}
          >
            Continue Shopping
          </button>
        </div>
      </main>
    );
  }

  if (!authChecking && !isAuthenticated) return null;
  if (authChecking || !hydrated || buyPricing.pending || (mode === "cart" && cart.pricesLoading)) {
    return (
      <main className="co-loading" aria-busy="true">
        <div className="sw-spinner" aria-hidden="true" />
        <p>Loading...</p>
      </main>
    );
  }

  if (!quote && items.some(i => !Number.isFinite(i.price)) && mode !== "quote") {
    return <main className="co-loading"><p role="alert">Prices unavailable. Please refresh or review your cart.</p></main>;
  }
  return (
    <main className="sw-page co-shell">
      <PaymentModal
        state={pay}
        orderId={payOrderId}
        onClose={() => {
          if (payOrderId && ["pending", "cancelled"].includes(pay?.status)) {
            router.replace(`/my-orders/${payOrderId}?payment=return`);
            return;
          }
          setPay(null);
          setPlacing(false);
        }}
        onRetry={() => startPayment(payOrderId)}
      />
      <Toast
        isVisible={toast.isVisible}
        message={toast.message}
        type={toast.type}
        onClose={hideToast}
      />
      <div className="co-wrap">
        <div className="co-head sw-page-enter">
          <p className="sw-eyebrow">Secure Checkout</p>
          <h1 className="sw-heading sw-heading--xl">
            Review &amp; Place Order
          </h1>
          {mode === "buynow" && (
            <p className="co-note">
              Buy Now: this order contains only the product you selected. Your
              cart is unchanged.
            </p>
          )}
        </div>

        <div className="co-layout">
          <div className="co-main">
            <div className="co-card co-buyer">
              <h2 className="sw-eyebrow co-card__title">Buyer Details</h2>
              <p>{user?.name}</p>
              <p>{user?.email}</p>
              {user?.company && <p>{user.company}</p>}
            </div>

            <AddressSection
              token={token}
              selectedId={selectedAddressId}
              onSelect={setSelectedAddressId}
            />

            <div className="co-card">
              <h2 className="sw-eyebrow co-card__title">Order Items</h2>
              <div className="co-items">
                {displayItems.map((item) => (
                  <div key={lineKeyOf(item)} className="co-item">
                    <div>
                      <p className="co-item__name">
                        {item.name}
                        {item.colour ? ` — ${item.colour}` : ""}
                      </p>
                      <p className="co-item__qty">
                        {item.setId
                          ? `${item.sets} set${item.sets === 1 ? "" : "s"} · ${item.pieces} pieces`
                          : `${item.pieces} pieces`}
                      </p>
                      {item.setId && (item.setSizes ?? item.sizes)?.length > 0 && (
                        <p className="co-item__qty">
                          {(item.setSizes ?? item.sizes)
                            .map((z) => `${z.size} ${z.qty * item.sets}`)
                            .join(" · ")}
                        </p>
                      )}
                    </div>
                    <p className="co-item__amt">
                      ₹{item.subtotal.toLocaleString("en-IN")}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <aside className="co-summary" aria-label="Order total">
            <h2 className="sw-eyebrow" style={{ marginBottom: 12 }}>
              Order Summary
            </h2>
            <div className="co-summary__row">
              <span>
                Product subtotal ({totalSets} sets · {totalPieces} pieces)
              </span>
              <span>₹{totalAmount.toLocaleString("en-IN")}</span>
            </div>
            {quote?.shipping?.enabled && !quote.shipping.requiresQuote && (
              <div className="co-summary__row">
                <span>
                  Shipping
                  {quote.shipping.estimatedDays
                    ? ` (${quote.shipping.estimatedDays})`
                    : ""}
                </span>
                <span>
                  ₹{Number(quote.shipping.charge).toLocaleString("en-IN")}
                </span>
              </div>
            )}
            {quote?.shipping?.requiresQuote && (
              <>
                <div className="co-summary__row">
                  <span>Shipping</span>
                  <span>Contact for Shipping Quote</span>
                </div>
                <ShippingQuoteBox
                  token={token}
                  shipping={quote.shipping}
                  addressId={selectedAddressId}
                  orderItems={toOrderItems(items)}
                  key={quoteKey}
                  checkoutId={checkoutId}
                  onChanged={(nextId) => {
                    if (nextId && nextId !== checkoutId) setBinding({ key: cartKey, id: nextId });
                    refreshQuote();
                  }}
                />
              </>
            )}
            <TaxSummary tax={quote} />
            <GstDetailsBox value={gst} onChange={setGst} />
            {quoteLoading && (
              <p className="co-summary__msg">Calculating GST...</p>
            )}
            {!quote && !quoteLoading && !quoteError && (
              <p className="co-summary__msg">
                GST is added once you select a delivery address.
              </p>
            )}
            {quoteError && (
              <p className="co-summary__msg co-summary__msg--error">
                {quoteError}{" "}
                <button type="button" className="sw-btn sw-btn--outline" onClick={restart}>
                  Start fresh checkout
                </button>
              </p>
            )}
            <div className="co-summary__total">
              <span>{quote ? "Total payable" : "Total (excl. GST)"}</span>
              <strong>
                {quote && quote.totalAmount === null
                  ? "Pending shipping quote"
                  : `₹${(quote ? Number(quote.totalAmount) : totalAmount).toLocaleString("en-IN")}`}
              </strong>
            </div>

            <button
              type="button"
              onClick={handlePlaceOrder}
              disabled={
                placing ||
                !allQuantitiesValid ||
                !selectedAddressId ||
                quoteLoading ||
                quote?.totalAmount == null ||
                Boolean(quoteError) ||
                Boolean(quote?.shipping?.requiresQuote) ||
                (gst.enabled &&
                  (!gst.gstin || Boolean(gstinFormatError(gst.gstin))))
              }
              className="sw-btn sw-btn--primary sw-btn--block co-summary__cta"
              style={{ minHeight: 52 }}
            >
              {placing ? "Placing Order..." : "Place Order"}
            </button>
            {minError && (
              <p className="co-summary__hint" role="alert">
                {minError}
              </p>
            )}
            {!selectedAddressId && (
              <p className="co-summary__hint">
                Select or add a delivery address to continue.
              </p>
            )}
          </aside>
        </div>
      </div>
    </main>
  );
}
