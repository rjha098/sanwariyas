// FILE: client/src/components/product/AddToCartBox.js
"use client";

import { useState, useRef, useEffect, useMemo } from "react";
import { useRouter } from "next/navigation";
import {
  useCart,
  computeMoq,
  SET_SIZE,
  MIN_SETS,
  MIN_PIECES,
} from "@/hooks/useCart";
import Link from "next/link";
import { useProductPrice } from "@/hooks/useProductPrices";
import { useAuth } from "@/hooks/useAuth";
import { useToast } from "@/hooks/useToast";
import { getAddError, parseQuantity } from "@/lib/quantityRules";
import {useProductVariant,useQuantityCheck} from "./ProductVariantContext";
import { saveBuyNow } from "@/lib/buyNow";
import { linePrice } from "@/lib/setRules";
import { getImageUrl } from "@/lib/imageUrl";
import SetOrderBox from "./SetOrderBox";
import MinimumOrderNote from "./MinimumOrderNote";
import { hasSets } from "@/lib/setRules";
import "@/app/products/shop-catalog.css";

const ADDED_MS = 1800;

// Products imported with set composition + colours use SetOrderBox;
// older piece-based products keep the original calculator below.
export default function AddToCartBox({ product: initial }) {
  const variant=useProductVariant();
  const details=variant?.product ?? initial;
  const { isAuthenticated } = useAuth();
  const { price, message } = useProductPrice(details);
  if(details.isAvailable===false || (details.setConfigs?.length && !variant?.set)) return <p role="status">Currently unavailable. Refresh to check this product again.</p>;
  if (!price) return (
    <div className="sw-panel sw-panel--pad space-y-4">
      <p className="sw-eyebrow">Minimum order · 2 sets</p>
      {isAuthenticated ? <p role="status">{message}</p> :
        <Link className="sw-btn sw-btn--primary" href={"/login?mode=signin&redirect=" + encodeURIComponent("/products/" + details.slug)}>
          Sign in to see prices
        </Link>}
    </div>
  );
  const product = { ...details, ...price };
  const discount = product.originalPrice > product.price ?
    Math.round((1 - product.price / product.originalPrice) * 100) : 0;
  return (
    <>
      <div className="sw-panel sw-panel--pad space-y-4">
        {/* MOQ badge */}
        <div className="sw-badge" style={{ padding: "6px 14px" }}>
          <span>Minimum Order:&nbsp;</span>
          <strong className="text-brand-african">2 Sets</strong>
        </div>

        {/* Price row */}
        <div className="flex items-baseline gap-3 flex-wrap">
          <span className="sw-eyebrow">Wholesale Price:</span>
          <span className="sw-pdp-price">
            <span className="sr-only">Current Price: </span>₹
            {product.price.toLocaleString("en-IN")}
            <span className="text-sm font-sans text-brand-coffee font-medium ml-1">
              / piece
            </span>
          </span>
          {discount > 0 && (
            <div className="flex items-center gap-2 ml-2">
              <span className="font-sans text-lg text-brand-coffee/60 line-through">
                ₹{product.originalPrice.toLocaleString("en-IN")}
              </span>
              <span className="sw-badge sw-badge--gold">
                {discount}% OFF
              </span>
            </div>
          )}
        </div>
      </div>

      <div className="w-full">
        {hasSets(product) ? <SetOrderBox key={JSON.stringify([product._id,variant?.setId,variant?.colour])} product={product} /> :
          <LegacyAddToCartBox product={product} />}
      </div>
    </>
  );
}

function LegacyAddToCartBox({ product }) {
  const router = useRouter();
  const { items, addItem } = useCart();
  const { user, token } = useAuth();
  const toast = useToast();

  // Kept as TEXT so a typed value such as "23" is shown as typed (never silently changed).
  const { checking, check } = useQuantityCheck(token,product,toast);
  const [qty, setQty] = useState(String(MIN_PIECES));
  const [added, setAdded] = useState(false);
  const [buying, setBuying] = useState(false);
  const addedTimer = useRef(null);
  const buyTimer = useRef(null);

  useEffect(
    () => () => {
      clearTimeout(addedTimer.current);
      clearTimeout(buyTimer.current);
    },
    [],
  );

  const inCart = useMemo(() => {
    const line = items.find((i) => i.productId === product._id);
    return line ? parseQuantity(line.pieces) || 0 : 0;
  }, [items, product._id]);

  // A product already in the cart can be topped up by 5 (merged total is what counts).
  const minSelectable = SET_SIZE;
  const qtyNumber = parseQuantity(qty); // null when empty / not a whole number
  const meta = computeMoq(qtyNumber ?? 0);

  const addError = getAddError(qty, { inCart });
  const buyNowError =
    getAddError(qty, { inCart: 0 }) ||
    ((qtyNumber ?? 0) < MIN_PIECES
      ? `Buy Now needs at least ${MIN_PIECES} pieces (2 sets). Use Add to Cart to combine with other products.`
      : "");

  const isOutOfStock = !product.canOrder;

  const step = (delta) => {
    const base = qtyNumber ?? 0;
    setQty(String(Math.max(0, base + delta)));
  };
  const handleManual = (e) => {
    setQty(e.target.value.replace(/\D/g, "").slice(0, 6));
  };

  const handleAddToCart = async () => {
    if (added) return; // duplicate-click guard while the "Added" state is showing
    if(addError || !(await check({pieces:qtyNumber+inCart})))return;
    const result=addItem(product,qtyNumber,inCart);
    if (!result.ok) {
      toast.error(result.message);
      return;
    }
    setAdded(true);
    clearTimeout(addedTimer.current);
    addedTimer.current = setTimeout(() => setAdded(false), ADDED_MS);
    toast.success(
      result.merged
        ? `Cart updated — ${result.total} pieces of ${product.name} in your cart.`
        : `${product.name} added to cart (${result.total} pieces).`,
    );
  };

  const handleBuyNow = async () => {
    if (buying) return;
    if (buyNowError) {
      toast.error(buyNowError);
      return;
    }
    if (!(await check({pieces:qtyNumber}))) return;
    const saved = saveBuyNow(
      {
        productId: product._id,
        name: product.name,
        slug: product.slug,
        image: getImageUrl(product.image),
        price: product.price,
        bulkDiscountTiers: product.bulkDiscountTiers || [],
        pieces: qtyNumber,
      },
      user?.email || "",
    );
    if (!saved) {
      toast.error(
        "Could not start Buy Now in this browser. Please use Add to Cart instead.",
      );
      return;
    }
    setBuying(true);
    clearTimeout(buyTimer.current);
    buyTimer.current = setTimeout(() => setBuying(false), 5000); // never stay stuck
    router.push("/checkout?buynow=1");
  };

  if (isOutOfStock) {
    return (
      <div className="sw-calc__soldout">
        <h3>OUT OF STOCK</h3>
        <p>
          We are currently completely sold out of this design. Please inquire
          below for restock dates.
        </p>
      </div>
    );
  }

  const errorId = `qty-error-${product._id}`;

  return (
    <div className="sw-calc">
      <p className="sw-eyebrow">Wholesale Order</p>
      <h3 className="sw-calc__title">Smart Set Calculator</h3>
      <p className="sw-calc__intro">
        Enter the number of pieces in multiples of {SET_SIZE} for this product.
      </p>
      {inCart>0 && <p>Already in cart · {inCart} pieces.
        {!addError && !added && <> Add to Cart brings this to {inCart+qtyNumber} pieces.</>}
        {!buyNowError && <> Buy Now orders only {qtyNumber} pieces and leaves your cart unchanged.</>}</p>}
      <MinimumOrderNote piecesPerSet={SET_SIZE} />
      <div className="sw-calc__qtyrow">
        <div className={`sw-qty ${addError ? "is-invalid" : ""}`}>
          <button
            type="button"
            onClick={() => step(-SET_SIZE)}
            disabled={checking || (qtyNumber ?? 0) - SET_SIZE < minSelectable}
            aria-label={`Decrease quantity by ${SET_SIZE}`}
          >
            −
          </button>
          <input disabled={checking}
            type="text"
            inputMode="numeric"
            value={qty}
            onChange={handleManual}
            aria-label="Number of pieces"
            aria-invalid={Boolean(addError)}
            aria-describedby={addError ? errorId : undefined}
          />
          <button disabled={checking}
            type="button"
            onClick={() => step(SET_SIZE)}
            aria-label={`Increase quantity by ${SET_SIZE}`}
          >
            +
          </button>
        </div>
        <span className="sw-calc__unit">pieces</span>
      </div>

      <div className="sw-calc__msg" aria-live="polite">
        {addError ? (
          <p id={errorId} className="sw-error-text" style={{ marginTop: 0 }}>
            {addError}
          </p>
        ) : null}
      </div>

      <div className="sw-calc__stats">
        <div className="sw-stat">
          <strong>{meta.sets}</strong>
          <span>Full Sets</span>
        </div>
        <div className="sw-stat">
          <strong>{meta.remainderPieces}</strong>
          <span>Extra Pieces</span>
        </div>
        <div className="sw-stat">
          <strong>
            ₹{linePrice(product, qtyNumber ?? 0).subtotal.toLocaleString("en-IN")}
          </strong>
          <span>Subtotal</span>
        </div>
      </div>

      <div className="sw-progress">
        <div className="sw-progress__head">
          <span>Buy Now minimum</span>
          <span>{meta.progressPercent}%</span>
        </div>
        <div className="sw-progress__track">
          <div
            className={`sw-progress__bar ${meta.moqMet ? "is-met" : ""}`}
            style={{ width: `${meta.progressPercent}%` }}
          />
        </div>
      </div>

      {!addError && buyNowError && (
        <p className="sw-help-text mb-3" aria-live="polite">
          Use Add to Cart to mix sets. Buy Now requires {MIN_SETS} sets of this
          product ({MIN_PIECES} pieces).
        </p>
      )}

          <div className="sw-calc__actions">
        <button
          type="button"
          onClick={handleAddToCart}
          disabled={checking || Boolean(addError) || added}
          className="sw-btn sw-btn--outline"
        >
          {added ? "Added ✓" : "Add to Cart"}
        </button>
        <button
          type="button"
          onClick={handleBuyNow}
          disabled={checking || Boolean(buyNowError) || buying}
          className="sw-btn sw-btn--primary"
        >
          {buying ? "Opening…" : "Buy Now"}
        </button>
      </div>
    </div>
  );
}
