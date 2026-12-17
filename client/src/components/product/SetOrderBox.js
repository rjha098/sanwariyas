// FILE: client/src/components/product/SetOrderBox.js
"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useCart } from "@/hooks/useCart";
import { useAuth } from "@/hooks/useAuth";
import { useToast } from "@/hooks/useToast";
import { saveBuyNow } from "@/lib/buyNow";
import { linePrice } from "@/lib/setRules";
import { getImageUrl } from "@/lib/imageUrl";
import {
  MIN_SETS,
  colourStatus,
  imagesForColour,
  lineKeyOf,
  parseSets,
  setLabel,
  sizeTotals,
  totalSetsOf,
} from "@/lib/setRules";
import { useProductVariant } from "./ProductVariantContext";
import MinimumOrderNote from "./MinimumOrderNote";
import "@/app/products/shop-catalog.css";
import "./set-order.css";

const STATUS_TEXT = { in: "In stock", low: "Low stock", out: "Out of stock" };

export default function SetOrderBox({ product }) {
  const router = useRouter();
  const variant = useProductVariant();
  const { items, addSetItem, totalSets: cartSets } = useCart();
  const { user } = useAuth();
  const toast = useToast();

  const [qty, setQty] = useState(String(MIN_SETS));
  const [added, setAdded] = useState(false);
  const [buying, setBuying] = useState(false);
  const timers = useRef([]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  const { set, setId, colour, colourRow, setSetId, setColour } = variant || {};
  const threshold = product.lowStockSets ?? 10;
  const available = colourRow ? colourRow.availableSets : 0;
  const inCart = useMemo(() => {
    if (!set || !colourRow) return 0;
    const key = lineKeyOf({
      productId: product._id,
      setId,
      colour: colourRow.colour,
    });
    return parseSets(items.find((i) => i.lineKey === key)?.sets) || 0;
  }, [items, product._id, set, setId, colourRow]);

  if (!variant || !set) return null;

  const sets = parseSets(qty);
  const remaining = Math.max(0, available - inCart);
  let error = "";
  if (!colourRow) error = "Choose a colour.";
  else if (available <= 0) error = "This colour is out of stock.";
  else if (sets === null || sets < 1) error = "Enter a whole number of sets.";
  else if (sets > remaining) {
    error =
      inCart > 0
        ? `Only ${available} sets available. You already have ${inCart} in your cart.`
        : `Only ${available} sets available.`;
  }
  const buyNowError =
    error ||
    ((sets ?? 0) < MIN_SETS
      ? `Buy Now needs at least ${MIN_SETS} sets. Use Add to Cart to combine with other products.`
      : "");

  const pieces = (sets ?? 0) * set.piecesPerSet;
  const totals = sizeTotals(set.sizes, sets ?? 0);
  const step = (delta) => setQty(String(Math.max(0, (sets ?? 0) + delta)));

  const handleAdd = () => {
    if (added) return;
    const result = addSetItem(product, { setId, colour, sets });
    if (!result.ok) {
      toast.error(result.message);
      return;
    }
    setAdded(true);
    timers.current.push(setTimeout(() => setAdded(false), 1800));
    toast.success(
      `${product.name} (${colour}) — ${result.total} set${result.total === 1 ? "" : "s"} in your cart.`,
    );
  };

  const handleBuyNow = () => {
    if (buying) return;
    if (buyNowError) {
      toast.error(buyNowError);
      return;
    }
    const saved = saveBuyNow(
      {
        productId: product._id,
        name: product.name,
        slug: product.slug,
        image: getImageUrl(
          imagesForColour(product, colour)[0] || product.image,
        ),
        price: product.price,
        bulkDiscountTiers: product.bulkDiscountTiers || [],
        setId,
        colour: colourRow.colour,
        sets,
        piecesPerSet: set.piecesPerSet,
        sizes: set.sizes.map((s) => ({ size: s.size, qty: s.qty })),
        pieces,
        available,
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
    timers.current.push(setTimeout(() => setBuying(false), 5000));
    router.push("/checkout?buynow=1");
  };

  const allSoldOut = product.setConfigs.every((s) =>
    s.colours.every((c) => c.availableSets <= 0),
  );
  if (allSoldOut) {
    return (
      <div className="sw-calc__soldout">
        <h3>OUT OF STOCK</h3>
        <p>
          All colours are currently sold out. Please inquire below for restock
          dates.
        </p>
      </div>
    );
  }

  return (
    <div className="sw-calc so-box">
      <p className="sw-eyebrow">Wholesale Order</p>
      <h3 className="sw-calc__title">Choose Colour &amp; Sets</h3>
      <p className="sw-calc__intro">
        Choose a complete set and check the sizes included below.
      </p>

      {product.setConfigs.length > 1 && (
        <div className="so-group" role="radiogroup" aria-label="Set type">
          <span className="so-label">Set type</span>
          <div className="so-chips">
            {product.setConfigs.map((s) => (
              <button
                key={s.setId}
                type="button"
                role="radio"
                aria-checked={s.setId === setId}
                className={`so-chip ${s.setId === setId ? "is-active" : ""}`}
                onClick={() => setSetId(s.setId)}
              >
                {setLabel(s)}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="so-comp" aria-label="Size composition of one set">
        <span className="so-label">1 set = {set.piecesPerSet} pieces</span>
        <ul className="so-sizes">
          {set.sizes.map((z) => (
            <li key={z.size}>
              <strong>{z.size}</strong>
              <span>× {z.qty}</span>
            </li>
          ))}
        </ul>
        <p className="so-hint">
          Every colour of this set has the same size composition.
        </p>
      </div>

      <div className="so-group" role="radiogroup" aria-label="Colour">
        <span className="so-label">
          Colour{colourRow ? `: ${colourRow.colour}` : ""}
        </span>
        <div className="so-chips">
          {set.colours.map((c) => {
            const status = colourStatus(c.availableSets, threshold);
            const active = colourRow && c.colour === colourRow.colour;
            return (
              <button
                key={c.colour}
                type="button"
                role="radio"
                aria-checked={Boolean(active)}
                disabled={status === "out"}
                className={`so-chip so-chip--colour ${active ? "is-active" : ""} ${status === "out" ? "is-out" : ""}`}
                onClick={() => setColour(c.colour)}
              >
                <span>{c.colour}</span>
                <small>
                  {status === "out" ? "Sold out" : `${c.availableSets} sets`}
                </small>
              </button>
            );
          })}
        </div>
        {colourRow && (
          <p
            className={`so-status so-status--${colourStatus(available, threshold)}`}
          >
            {STATUS_TEXT[colourStatus(available, threshold)]} — {available} set
            {available === 1 ? "" : "s"} ({available * set.piecesPerSet} pieces)
            available in {colourRow.colour}
          </p>
        )}
      </div>

      {inCart > 0 && (
        <p className="sw-badge sw-badge--gold so-incart">
          You already have {inCart} set{inCart === 1 ? "" : "s"} of {colour} in
          your cart.
        </p>
      )}

      <MinimumOrderNote piecesPerSet={set.piecesPerSet} />
      <div className="sw-calc__qtyrow">
        <div className={`sw-qty ${error ? "is-invalid" : ""}`}>
          <button
            type="button"
            onClick={() => step(-1)}
            disabled={(sets ?? 0) <= 1}
            aria-label="Decrease sets"
          >
            −
          </button>
          <input
            type="text"
            inputMode="numeric"
            value={qty}
            onChange={(e) =>
              setQty(e.target.value.replace(/\D/g, "").slice(0, 4))
            }
            aria-label="Number of sets"
            aria-invalid={Boolean(error)}
          />
          <button
            type="button"
            onClick={() => step(1)}
            aria-label="Increase sets"
          >
            +
          </button>
        </div>
        <span className="sw-calc__unit">sets</span>
      </div>

      <div className="sw-calc__msg" aria-live="polite">
        {error && (
          <p className="sw-error-text" style={{ marginTop: 0 }}>
            {error}
          </p>
        )}
      </div>

      <div className="sw-calc__stats">
        <div className="sw-stat">
          <strong>{sets ?? 0}</strong>
          <span>Sets</span>
        </div>
        <div className="sw-stat">
          <strong>{pieces}</strong>
          <span>Total pieces</span>
        </div>
        <div className="sw-stat">
          <strong>₹{linePrice(product, pieces).subtotal.toLocaleString("en-IN")}</strong>
          <span>Subtotal</span>
        </div>
      </div>

      {(sets ?? 0) > 0 && (
        <p className="so-hint">
          Sizes you will receive:{" "}
          {totals.map((t) => `${t.size} ${t.qty}`).join(" · ")}
        </p>
      )}

      <div className="so-hint pb-3" aria-live="polite">
        <p>
          In cart: {cartSets} set{cartSets === 1 ? "" : "s"}
          {cartSets >= MIN_SETS
            ? " · Minimum met."
            : !error &&
              !added &&
              (totalSetsOf([{ setId, sets: sets ?? 0 }]) + cartSets >= MIN_SETS
                ? " · Adding this meets the minimum."
                : ` — you need ${MIN_SETS} sets in total.`)}
        </p>
        {!error && buyNowError && (
          <p className="mt-1 font-medium">
            Use Add to Cart to mix sets. Buy Now requires {MIN_SETS} sets of
            this selection.
          </p>
        )}
      </div>

      <div className="sw-calc__actions">
        <button
          type="button"
          onClick={handleAdd}
          disabled={Boolean(error) || added}
          className="sw-btn sw-btn--outline"
        >
          {added ? "Added ✓" : "Add to Cart"}
        </button>
        <button
          type="button"
          onClick={handleBuyNow}
          disabled={Boolean(buyNowError) || buying}
          className="sw-btn sw-btn--primary"
        >
          {buying ? "Opening…" : "Buy Now"}
        </button>
      </div>
    </div>
  );
}
