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
import { loadBuyNow, buyNowVersion, consumeBuyNow, markBuyNowOrder, cartRevision, markCartOrder } from "@/lib/buyNow";

import {
  placeOrder,
  quoteOrder,
  getShippingQuote,
} from "@/lib/api";

import TaxSummary from "@/components/orders/TaxSummary";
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
  const replaces = params.get("replace") || "";
  const resumeId = params.get("shippingQuote") || "";
  const mode = resumeId ? "quote" : params.get("buynow") === "1" ? "buynow" : "cart";
  return <Checkout key={JSON.stringify([user?.id || user?._id || user?.email, mode, resumeId, replaces])} replaces={replaces} mode={mode} resumeId={resumeId} />;
}

const keyFor = (address, lines) => JSON.stringify([address, toOrderItems(lines)]);

async function intentSlot(identity) {
  const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(identity));
  return "sw.checkout."+Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("");
}

function Checkout({ mode, resumeId, replaces }) {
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
    const timer = setTimeout(() => {
      setBuyNowItem(loadBuyNow(user?.email || "")); // null if expired / invalid
      setBuyNowLoaded(true);
    }, 0);
    return () => clearTimeout(timer);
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
    if (mode !== "quote" || !token || resumeLoaded) return;
    const request = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const invalid = "This shipping quote cannot be resumed. Please request a new quote.";
        if (!/^[a-f0-9]{24}$/.test(resumeId)) throw new Error(invalid);
        const { quote: q } = await getShippingQuote(token, resumeId, request.signal);
        if (request.signal.aborted) return;
        if (q?._id !== resumeId || !q.checkoutItems?.length || !q.shippingAddressId ||
            (q.international && !q.checkoutId) || !["requested", "quoted", "approved"].includes(q.status))
          throw new Error(invalid);
        setBinding({
          key: keyFor(String(q.shippingAddressId), q.checkoutItems),
          id: q.checkoutId || crypto.randomUUID(),
          resume: q._id,
        });
        setResumeItems(q.checkoutItems);
        setSelectedAddressId(String(q.shippingAddressId));
      } catch (error) {
        if (!request.signal.aborted)
          setResumeError(error.response?.data?.message || error.message || "Unable to load shipping quote.");
      } finally {
        if (!request.signal.aborted) setResumeLoaded(true);
      }
    }, 0);
    return () => { clearTimeout(timer); request.abort(); };
  }, [mode, token, resumeId, resumeLoaded]);

  const [preview, setPreview] = useState(null);


  // Server-calculated GST breakdown for the selected address (nothing is saved).
  // Keep the identifier only while this address and cart are unchanged.
  // A notification deliberately restores one specific checkout.
  const cartKey = keyFor(selectedAddressId, items);
  const checkoutId = binding?.key === cartKey ? binding.id : "";
  const identity=JSON.stringify([user?.id || user?._id || user?.email,mode,replaces,cartKey]);
  useEffect(() => {
    if (!selectedAddressId || !isAuthenticated) return;
    let cancelled=false;
    (async()=>{
      let slot;
      try {
        slot=await intentSlot(identity);
        if(cancelled) return;
        if(checkoutId) {
          sessionStorage.setItem(slot,JSON.stringify({id:checkoutId,until:Date.now()+24*3600000,
            newPurchase:binding?.newPurchase===true}));
          return;
        }
        const saved=JSON.parse(sessionStorage.getItem(slot));
        if(saved?.until>Date.now() && saved.until<=Date.now()+24*3600000 &&
          /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i.test(saved.id)){
          setBinding({key:cartKey,id:saved.id,newPurchase:saved.newPurchase===true});
          return;
        }
      } catch { /* Storage may be disabled. Server uniqueness still applies. */ }
      if(!cancelled && !checkoutId) setBinding({key:cartKey,id:crypto.randomUUID()});
    })();
    return ()=>{cancelled=true;};
  },[identity,isAuthenticated,cartKey,checkoutId,selectedAddressId,binding?.newPurchase]);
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

  const canQuote = Boolean(token && selectedAddressId && checkoutId && allQuantitiesValid);
  const current = canQuote && preview?.key === quoteKey && preview.tick === quoteTick &&
    preview.id === shippingQuoteId ? preview : null;
  const quote = current?.data || null;
  const quoteError = current?.error || "";
  const quoteLoading = canQuote && !current;
  const displayItems = quote?.items ?? estimated.lines;
  const totalPieces = displayItems.reduce((n, i) => n + (Number(i.pieces) || 0), 0);
  const totalAmount = quote?.productSubtotal ?? estimated.subtotal;

  const resumedQuote = binding?.resume;
  useEffect(() => {
    if (!canQuote) return;
    const request = new AbortController();
    const snapshot = { key: quoteKey, tick: quoteTick, id: shippingQuoteId };
    const timer = setTimeout(async () => {
      try {
        // Reuse the exact address and lines that identify this checkout.
        const [shippingAddressId, lines] = JSON.parse(cartKey);
        const { quote: result } = await quoteOrder(token, {
          shippingAddressId, checkoutId, items: lines,
          ...(shippingQuoteId ? { shippingQuoteId } : {}),
        }, request.signal);
        if (request.signal.aborted) return;
        const shipping = result.shipping;
        const q = shipping?.quote;
        if (resumedQuote && shipping?.requiresQuote && q?._id !== resumedQuote) {
          setPreview({ ...snapshot, error: "This shipping quote has changed. Start a new request." });
          return;
        }
        setPreview({ ...snapshot, data: result });
        if (shipping?.requiresQuote && q && ["approved", "used"].includes(q.status) &&
            q._id !== shippingQuoteId) {
          setApproval({ key: quoteKey, id: q._id });
        }
      } catch (err) {
        if (request.signal.aborted) return;
        if (shippingQuoteId && [404, 409].includes(err.response?.status)) {
          setApproval(null);
          setPreview({ ...snapshot, id: "", error: "Shipping approval changed. Please refresh your quote." });
          return;
        }
        setPreview({ ...snapshot, error: err.response?.data?.message ||
          "Could not calculate the final amount. Please try again." });
      }
    }, 0);
    return () => { clearTimeout(timer); request.abort(); };
  }, [token, canQuote, cartKey, checkoutId, quoteKey, resumedQuote, shippingQuoteId, quoteTick]);

  useEffect(() => {
    if (mode !== null && !authChecking && !isAuthenticated) {
      const back =
        mode === "quote"
          ? encodeURIComponent(`/checkout?shippingQuote=${resumeId}`)
          : mode === "buynow"
            ? encodeURIComponent("/checkout?buynow=1")
            : replaces ? encodeURIComponent("/checkout?replace="+replaces) : "/checkout";

      router.replace(`/login?mode=signin&redirect=${back}`);
    }
  }, [mode, authChecking, isAuthenticated, router, resumeId, replaces]);

  useEffect(() => {
    if (isAuthenticated && hydrated && items.length === 0 && mode !== "quote") {
      if (mode === "buynow") {
        toastCtx.info(
          "Your Buy Now selection has expired. Please choose the product again.",
        );
        router.replace("/products");
      } else {
        router.replace("/cart");
      }
    }
  }, [isAuthenticated, hydrated, items.length, mode, router, toastCtx]);

  const handlePlaceOrder = async () => {
    if(placing) return;
    const draft=mode==="buynow"?buyNowVersion():"";
    if(mode==="buynow" && JSON.stringify(loadBuyNow(user?.email || ""))!==JSON.stringify(buyNowItem)) {
      showToast("Buy Now changed or expired. Open the product and try again.","error");
      return;
    }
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
        ...(replaces ? {replaces} : {}),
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

      const revision = mode === "cart" ? cartRevision(user?.id || user?._id) : "";
      const res = await placeOrder(token, {...payload,newPurchase:binding?.newPurchase===true});
      try {
        const slot=await intentSlot(identity);
        if(JSON.parse(sessionStorage.getItem(slot))?.id===checkoutId) sessionStorage.removeItem(slot);
      } catch { /* optional storage */ }
      // Cart is NOT cleared here. It is cleared only once payment is confirmed
      // (my-orders/[id]). Pressing "Place Order" again reuses the same unpaid order.
      const createdOrderId = res.order._id;

      if (mode === "buynow") {
        // The order exists now: consume the Buy Now data, and remember this order id
        // so the payment-return page does NOT empty the customer's normal cart.
        consumeBuyNow(draft);
        markBuyNowOrder(createdOrderId);
      } else if (revision) {
        markCartOrder(createdOrderId, revision);
      }

      router.replace("/my-orders/"+createdOrderId);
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
            Review &amp; Submit Order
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
                  Estimated Shipping
                  {quote.shipping.estimatedDays
                    ? ` (${quote.shipping.estimatedDays})`
                    : ""}
                </span>
                <span>
                  {quote.shipping.estimateUnavailable ? "Estimate unavailable" : "₹"+Number(quote.shipping.charge).toLocaleString("en-IN")}
                </span>
              </div>
            )}
            {quote?.shipping?.requiresQuote && (
              <>
                <div className="co-summary__row">
                  <span>Shipping</span>
                  <span>Contact for Shipping Quote</span>
                </div>
                {quote.shipping.estimate && <p>Estimated Shipping · {quote.shipping.estimate.currency} {quote.shipping.estimate.amount} based on weight. Final quote required.</p>}
                {quote.shipping.estimateUnavailable && <p>Shipping estimate unavailable. Please request a quote.</p>}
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
            {mode!=="resume" && !resumeId && !replaces && checkoutId && !binding?.newPurchase &&
              <button type="button" disabled={placing} className="sw-btn sw-btn--outline" onClick={()=>{
                if(!placing && window.confirm("Create a new checkout for the same items? Your earlier order will stay open. Choose Cancel to continue the existing purchase.")){
                  setBinding({key:cartKey,id:crypto.randomUUID(),newPurchase:true});
                  setApproval(null);
                }
              }}>Start a separate purchase</button>}
            <div className="co-summary__total">
              <span>{quote ? (quote.shipping?.estimateUnavailable ? "Subtotal before shipping adjustment" : "Estimated total") : "Total (excl. GST)"}</span>
              <strong>
                {quote && quote.totalAmount === null
                  ? "Pending shipping quote"
                  : `₹${(quote ? Number(quote.totalAmount) : totalAmount).toLocaleString("en-IN")}`}
              </strong>
            </div>

            <div className="my-3 space-y-2 text-sm leading-relaxed text-brand-coffee">
              <p>Review the INR total and <a className="underline" href="/terms#shipping" target="_blank" rel="noopener noreferrer">shipping terms</a>. International orders require a fresh approved quote. Cashfree shows eligible payment methods.</p>
              {replaces && <p>Submitting a replacement order. Check the revised items and quantities before submitting.</p>}
              <p><strong>No payment now.</strong> An administrator will check availability and final shipping. Review the approved amount in My Orders before paying.</p>
              <p> Before confirmation, request cancellation with a reason in My Orders. After confirmation, contact support. An admin must decide. Refunds are manual.</p>
              <p>By placing this order you agree to the <a className="underline" href="/terms" target="_blank" rel="noopener noreferrer">terms</a>, including the <a className="underline" href="/terms#cancellation" target="_blank" rel="noopener noreferrer">cancellation</a> and <a className="underline" href="/terms#returns" target="_blank" rel="noopener noreferrer">refund policies</a>.</p>
            </div>
            <p className="my-3 text-xs leading-relaxed text-brand-coffee">We use these details to process and deliver your order. <a href="/privacy" className="underline" target="_blank" rel="noopener noreferrer">Privacy policy</a></p>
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
              {placing ? "Submitting…" : "Submit for admin review"}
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
