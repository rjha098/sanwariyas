// FILE: client/src/app/cart/page.js

"use client";

import NextImage from "next/image";
import { canResizePublicImage } from "@/lib/imageUrl";
import Link from "next/link";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { redirect, useRouter } from "next/navigation";
import { useAuth } from "@/hooks/useAuth";
import {
  useCart,
  computeMoq,
  getItemError,
  MIN_SETS,
  SET_SIZE,
} from "@/hooks/useCart";
import { useToast } from "@/hooks/useToast";
import { getImageUrl } from "@/lib/imageUrl";
import { parseQuantity } from "@/lib/quantityRules";
import { lineKeyOf, parseSets } from "@/lib/setRules";
import { clearBuyNow } from "@/lib/buyNow";
import { availability } from "@/lib/cartCheck.mjs";
import { syncCartLines } from "@/lib/api";
import CartSyncPanel from "@/components/cart/CartSyncPanel";
import { SHOP_ENABLED } from "@/lib/shopConfig";
import "./cart.css";

export default function CartPage() {
  // Shop is hidden until NEXT_PUBLIC_ENABLE_SHOP=true (client/.env.local).
  if (!SHOP_ENABLED) redirect("/");

  const router = useRouter();
  const toast = useToast();
  const { isAuthenticated, authChecking, token } = useAuth();
  const {
    items,
    pricesLoading,
    availableProducts,
    priceError,
    updatePieces,
    updateSets,
    removeItem,
    removeProduct,
    applySync,
    totalPieces,
    totalSets,
    cartError,
    totalAmount,
    allQuantitiesValid,
    hydrated,
  } = useCart();

  useEffect(() => {
    if (!authChecking && !isAuthenticated) {
      router.replace("/login?mode=signin&redirect=/cart");
    }
  }, [authChecking, isAuthenticated, router]);

  // CartProvider scopes this response to the current account and product IDs.
  const pruneUnavailable = useEffectEvent(available => {
    for (const item of items) {
      if (!available.has(item.productId) && removeProduct(item.productId).ok)
        toast.info(`${item.name} is no longer available and was removed.`);
    }
  });
  useEffect(() => {
    if (hydrated && availableProducts) pruneUnavailable(availableProducts);
  }, [hydrated, availableProducts]);

  const handleRemove = (item) => {
    const result = removeItem(lineKeyOf(item));
    if (result.ok) {
      toast.success(`${result.name} removed from cart.`);
    } else {
      toast.error("This item is already removed from your cart.");
    }
  };

  const stepItem = (item, delta) => {
    const base = parseQuantity(item.pieces) ?? 0;
    updatePieces(item.productId, String(Math.max(0, base + delta)));
  };

  const stepSets = (item, delta) => {
    const base = parseSets(item.sets) ?? 0;
    updateSets(
      item.lineKey || lineKeyOf(item),
      String(Math.max(0, base + delta)),
    );
  };

  const snapshot = JSON.stringify(items.map(({ lineKey,productId,name,price,bulkDiscountTiers,setId,colour,sets,piecesPerSet,sizes,pieces }) => ({
    lineKey:lineKey||productId,productId,name,price,bulkDiscountTiers,setId,colour,sets,piecesPerSet,sizes,pieces
  })));
  const [refresh,setRefresh]=useState(0);
  const [checked,setChecked]=useState(null);
  const [syncing,setSyncing]=useState(false);
  const version=useRef(null);
  const ready=Boolean(token && hydrated && items.length && !pricesLoading && !priceError);
  const current=ready && checked?.snapshot===snapshot && checked.token===token ? checked : null;
  const syncReport=current?.report;
  useEffect(()=>{
    if(!ready)return;
    const id=Symbol();
    version.current=id;
    const timer=setTimeout(async()=>{
      if(version.current!==id)return;
      try {
        const report=await syncCartLines(token,JSON.parse(snapshot));
        if(id===version.current)setChecked({token,snapshot,report,auto:true});
      } catch {
        if(id===version.current)setChecked({token,snapshot,failed:true});
      }
    },400);
    const onFocus=()=>{
      if (document.hidden) return;
      version.current=null;
      setChecked(null);
      setRefresh(n=>n+1);
    };
    window.addEventListener("focus",onFocus);
    document.addEventListener("visibilitychange",onFocus);
    return ()=>{
      clearTimeout(timer);
      version.current=null;
      window.removeEventListener("focus",onFocus);
      document.removeEventListener("visibilitychange",onFocus);
    };
  },[ready,token,snapshot,refresh]);
  const runSync=async()=>{
    if(!ready || syncing)return null;
    setSyncing(true);
    const id=Symbol();
    version.current=id;
    try {
      const report=await syncCartLines(token,JSON.parse(snapshot));
      if(id!==version.current)return null;
      setChecked({token,snapshot,report});
      return report;
    } catch {
      if(id===version.current){
        setChecked({token,snapshot,failed:true});
        toast.error("Could not refresh your cart.");
      }
      return null;
    } finally {setSyncing(false)}
  };

  const handleCheckout = async () => {
    if (!allQuantitiesValid) {
      toast.error(cartError || "Fix the highlighted quantities first.");
      return;
    }
    // Re-validate against the latest stock and prices before checkout.
    const report = await runSync();
    if (!report) return;
    if (
      report.lines.some(
        (l) => l.status === "changed" || l.status === "unavailable",
      )
    ) {
      toast.info(
        "Some items changed. Please review the updates before checking out.",
      );
      return;
    }
    clearBuyNow(); // a normal cart checkout must never pick up an old Buy Now item
    router.push("/checkout");
  };

  if (authChecking || !hydrated || pricesLoading) {
    return (
      <main className="cart-loading" aria-busy="true">
        <div className="sw-spinner" aria-hidden="true" />
        <p>Loading...</p>
      </main>
    );
  }

  if (!isAuthenticated) return null;
  if (priceError) return (
    <main className="cart-loading">
      <p role="alert">We could not verify your cart prices. Your items are saved.</p>
      <button className="sw-btn sw-btn--primary" onClick={() => window.location.reload()}>Retry</button>
    </main>
  );

  return (
    <main className="sw-page cart-shell">
      <div className="cart-wrap">
        <div className="cart-head sw-page-enter">
          <p className="sw-eyebrow">Shopping Bag</p>
          <h1 className="sw-heading sw-heading--xl">Your Wholesale Cart</h1>
          <div style={{ margin: "12px 0" }}>
            <button
              type="button"
              className="sw-btn sw-btn--outline"
              onClick={runSync}
              disabled={syncing || items.length === 0}
            >
              {syncing ? "Refreshing…" : "Refresh cart"}
            </button>
          </div>
          <CartSyncPanel
            report={current?.auto && syncReport?.lines.every(l=>l.status==="ok") ? null : syncReport}
            onApply={() => {
              if (!applySync(syncReport)) return toast.info("Your cart changed. Refresh and review it.");
              setChecked(null);
              toast.success("Your cart has been updated.");
            }}
            onDismiss={() => setChecked(null)}
          />
          <p>
            Minimum order is {MIN_SETS} sets in total across your cart. You can
            combine different products and colours. Pending orders can hold stock. Check My Orders before placing the same order again.
          </p>
        </div>

        {items.length === 0 ? (
          <div className="sw-empty sw-fade-in">
            <div className="sw-empty__icon" aria-hidden="true">
              <svg
                width="26"
                height="26"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M6 7h12l-1 13H7L6 7z" />
                <path d="M9 7a3 3 0 016 0" />
              </svg>
            </div>
            <p className="sw-heading sw-heading--md mb-2">
              Your cart is empty.
            </p>
            <p className="sw-muted text-sm mb-6">
              Browse the wholesale catalogue and add a design to get started.
            </p>
            <Link href="/products" className="sw-btn sw-btn--primary">
              Browse Products
            </Link>
          </div>
        ) : (
          <div className="cart-layout">
            <ul className="cart-list">
              {items.map((item) => {
                const meta = computeMoq(item.pieces);
                const error = getItemError(item);
                const qtyNumber = parseQuantity(item.pieces) ?? 0;
                const isSetLine = Boolean(item.setId);
                const setsNumber = parseSets(item.sets) ?? 0;
                const errorId = `cart-qty-error-${lineKeyOf(item)}`;
                return (
                  <li key={lineKeyOf(item)} className="cart-item">
                    <div className="cart-item__media">
                      {item.image && (
                        <NextImage width={104} height={139} unoptimized={!canResizePublicImage(getImageUrl(item.image))}
                          src={getImageUrl(item.image)}
                          alt={item.name}
                          loading="lazy"
                        />
                      )}
                    </div>

                    <div className="cart-item__body">
                      <div className="cart-item__head">
                        <div className="cart-item__title">
                          <p>
                            {item.name}
                            {item.colour ? ` — ${item.colour}` : ""}
                          </p>
                          <p className="cart-item__hint">
                            ₹{item.unitPrice.toLocaleString("en-IN")} / piece
                          </p>
                          <p className="cart-item__hint" role="status">{current?.failed ? "Availability unverified. Refresh cart." : availability(syncReport?.lines.find(l=>l.lineKey===(item.lineKey||item.productId)))}</p>
{isSetLine && item.sizes?.length > 0 && (
                            <p className="cart-item__hint">
                              1 set ({item.piecesPerSet} pieces):{" "}
                              {item.sizes
                                .map((z) => `${z.size} ${z.qty}`)
                                .join(" · ")}
                            </p>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => handleRemove(item)}
                          aria-label={`Remove ${item.name} from cart`}
                          className="cart-item__remove font-sans text-[10px] uppercase tracking-widest"
                        >
                          Remove
                        </button>
                      </div>

                      <div className="cart-item__qty">
                        <div className="cart-item__stepper">
                          <button
                            type="button"
                            className="cart-item__step-btn"
                            onClick={() =>
                              isSetLine
                                ? stepSets(item, -1)
                                : stepItem(item, -SET_SIZE)
                            }
                            disabled={
                              isSetLine
                                ? setsNumber <= 1
                                : qtyNumber - SET_SIZE < SET_SIZE
                            }
                            aria-label={`Decrease ${item.name} by ${SET_SIZE}`}
                          >
                            −
                          </button>
                          <input
                            type="text"
                            inputMode="numeric"
                            className="cart-item__input font-sans"
                            value={isSetLine ? item.sets : item.pieces}
                            onChange={(e) =>
                              isSetLine
                                ? updateSets(
                                    item.lineKey || lineKeyOf(item),
                                    e.target.value,
                                  )
                                : updatePieces(item.productId, e.target.value)
                            }
                            aria-label={`${isSetLine ? "Sets" : "Pieces"} of ${item.name}`}
                            aria-invalid={Boolean(error)}
                            aria-describedby={error ? errorId : undefined}
                          />
                          <button
                            type="button"
                            className="cart-item__step-btn"
                            onClick={() =>
                              isSetLine
                                ? stepSets(item, 1)
                                : stepItem(item, SET_SIZE)
                            }
                            aria-label={`Increase ${item.name}`}
                          >
                            +
                          </button>
                        </div>
                        <span className="cart-item__hint">
                          {isSetLine
                            ? `${setsNumber} set${setsNumber === 1 ? "" : "s"} = ${meta.pieces} pieces`
                            : `pieces (${meta.sets} sets)`}
                        </span>
                        <span className="cart-item__line-total">
                          ₹{item.subtotal.toLocaleString("en-IN")}
                        </span>
                      </div>

                      <div aria-live="polite">
                        {error && (
                          <p id={errorId} className="cart-item__error">
                            {error}
                          </p>
                        )}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>

            <aside className="cart-summary" aria-label="Order summary">
              <p className="sw-eyebrow">Order Summary (excl. GST)</p>
              <h2 className="cart-summary__title">Your Order</h2>
              <div className="cart-summary__row">
                <span>Items</span>
                <span>{items.length}</span>
              </div>
              <div className="cart-summary__row">
                <span>
                  {totalSets} sets · {totalPieces} pieces
                </span>
                <span>₹{totalAmount.toLocaleString("en-IN")}</span>
              </div>
              <div className="cart-summary__total">
                <span>Subtotal</span>
                <strong>₹{totalAmount.toLocaleString("en-IN")}</strong>
              </div>
              <p className="cart-summary__note">
                GST is calculated at checkout.
              </p>
              <button
                type="button"
                disabled={!allQuantitiesValid || syncing || !ready}
                onClick={handleCheckout}
                className="sw-btn sw-btn--primary sw-btn--block"
              >
                Proceed to Checkout
              </button>
              {!allQuantitiesValid && (
                <p className="cart-summary__error">
                  {cartError || "Fix the quantities marked above."}
                </p>
              )}
              <Link
                href="/products"
                className="sw-btn sw-btn--ghost sw-btn--block"
                style={{ marginTop: 10 }}
              >
                Continue Shopping
              </Link>
            </aside>
          </div>
        )}
      </div>
    </main>
  );
}
