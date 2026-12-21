// FILE: client/src/providers/CartProvider.js
"use client";

import { createContext, useState, useEffect, useCallback, useRef } from "react";
import { withoutPrices } from "@/lib/buyNow";
import { useProductPrices } from "@/hooks/useProductPrices";
import { getImageUrl } from "@/lib/imageUrl";
import {
  SET_SIZE,
  MIN_PIECES,
  parseQuantity,
  getQuantityError,
  getAddError,
} from "@/lib/quantityRules";
import {
  MIN_SETS,
  parseSets,
  lineKeyOf,
  getSetLineError,
  totalSetsOf,
  cartPrices,
  cartMinError,
  findSet,
  findColour,
} from "@/lib/setRules";

export const CartContext = createContext(null);

const STORAGE_KEY = "sanwariyas_cart";

// Re-exported so existing imports (`useCart`, AddToCartBox, checkout...) keep working.
export { SET_SIZE, MIN_SETS, MIN_PIECES };

// Smart Set Calculator (unchanged behaviour)
export function computeMoq(pieces) {
  const p = Math.max(0, parseInt(pieces, 10) || 0);
  const sets = Math.floor(p / SET_SIZE);
  const remainderPieces = p % SET_SIZE;
  const moqMet = p >= MIN_PIECES;
  const progressPercent = Math.min(100, Math.round((p / MIN_PIECES) * 100));
  return { pieces: p, sets, remainderPieces, moqMet, progressPercent };
}

// Validation message for one cart line ("" = valid). Uses the stock saved with the line.
export function getItemError(item) {
  if (item.setId) return getSetLineError(item);
  return getQuantityError(item.pieces, {
    stock: typeof item.stock === "number" ? item.stock : undefined,
  });
}

export function CartProvider({ children }) {
  const [items, setItems] = useState([]);
  const [revision, setRevision] = useState(0);
  const [hydrated, setHydrated] = useState(false);

  // Always holds the latest cart so back-to-back actions (rapid clicks) merge
  // correctly even before React has re-rendered.
  const itemsRef = useRef([]);
  const commit = useCallback((next) => {
    itemsRef.current = next;
    setItems(next);
  }, []);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          commit(parsed.map((i) => ({ ...withoutPrices(i), lineKey: lineKeyOf(i) })));
        }
      }
    } catch {
      // ignore corrupt storage
    }
    setHydrated(true);
  }, [commit]);

  useEffect(() => {
    if (!hydrated) return;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(items.map(withoutPrices)));
    } catch {
      // storage full
    }
  }, [items, hydrated]);

  // Adds `pieces` more of a product. Merges into the existing line (no duplicate rows).
  // Returns { ok, message, total } — the caller decides how to show the message.
  const addItem = useCallback(
    (product, pieces) => {
      const prev = itemsRef.current;
      const existing = prev.find((i) => i.productId === product._id);
      const current = existing ? parseQuantity(existing.pieces) || 0 : 0;
      const stock =
        typeof product.stock === "number" ? product.stock : undefined;

      const message = getAddError(pieces, { inCart: current, stock });
      if (message) return { ok: false, message };

      const total = current + parseQuantity(pieces);

      if (existing) {
        commit(
          prev.map((i) =>
            i.productId === product._id
              ? {
                  ...i,
                  price: product.price,
                  bulkDiscountTiers: product.bulkDiscountTiers || [],
                  pieces: total,
                  ...(stock !== undefined ? { stock } : {}),
                }
              : i,
          ),
        );
      } else {
        commit([
          ...prev,
          {
            productId: product._id,
            name: product.name,
            slug: product.slug,
            image: getImageUrl(product.image),
            price: product.price,
            bulkDiscountTiers: product.bulkDiscountTiers || [],
            pieces: total,
            ...(stock !== undefined ? { stock } : {}),
          },
        ]);
      }
      return { ok: true, total, merged: Boolean(existing) };
    },
    [commit],
  );

  // Adds `sets` more of one colour of one set. Lines are keyed by product + set + colour,
  // so the same product in two colours is two lines of ONE product listing.
  const addSetItem = useCallback(
    (product, { setId, colour, sets }) => {
      const prev = itemsRef.current;
      const set = findSet(product, setId);
      const colourRow = findColour(set, colour);
      if (!set || !colourRow) {
        return { ok: false, message: "This colour is not available." };
      }
      const add = parseSets(sets);
      if (add === null || add < 1) {
        return { ok: false, message: "Enter a whole number of sets." };
      }
      const key = lineKeyOf({
        productId: product._id,
        setId,
        colour: colourRow.colour,
      });
      const existing = prev.find((i) => i.lineKey === key);
      const current = existing ? parseSets(existing.sets) || 0 : 0;
      const total = current + add;
      const available = colourRow.availableSets;
      if (total > available) {
        return {
          ok: false,
          message:
            available <= 0
              ? `${colourRow.colour} is out of stock.`
              : current > 0
                ? `Only ${available} sets available. You already have ${current} in your cart.`
                : `Only ${available} sets available.`,
        };
      }
      const line = {
        lineKey: key,
        productId: product._id,
        name: product.name,
        slug: product.slug,
        image: getImageUrl(
          (product.colourImages || []).find(
            (c) => c.colour === colourRow.colour,
          )?.images?.[0] || product.image,
        ),
        price: product.price,
        bulkDiscountTiers: product.bulkDiscountTiers || [],
        setId,
        colour: colourRow.colour,
        sets: total,
        piecesPerSet: set.piecesPerSet,
        sizes: set.sizes.map((s) => ({ size: s.size, qty: s.qty })),
        pieces: total * set.piecesPerSet,
        available,
      };
      commit(
        existing
          ? prev.map((i) => (i.lineKey === key ? line : i))
          : [...prev, line],
      );
      return { ok: true, total, merged: Boolean(existing) };
    },
    [commit],
  );

  const updateSets = useCallback(
    (lineKey, value) => {
      const raw = String(value ?? "")
        .replace(/\D/g, "")
        .slice(0, 4);
      const sets = raw === "" ? "" : parseInt(raw, 10);
      commit(
        itemsRef.current.map((i) =>
          i.lineKey === lineKey
            ? {
                ...i,
                sets,
                pieces: (parseInt(sets, 10) || 0) * (i.piecesPerSet || 0),
              }
            : i,
        ),
      );
    },
    [commit],
  );

  // Stores exactly what the customer typed (digits only). It is NOT snapped or
  // auto-removed; the cart page shows a validation message and blocks checkout
  // until the quantity is valid.
  const updatePieces = useCallback(
    (productId, pieces) => {
      const raw = String(pieces ?? "")
        .replace(/\D/g, "")
        .slice(0, 6);
      const value = raw === "" ? "" : parseInt(raw, 10);
      commit(
        itemsRef.current.map((i) =>
          i.productId === productId ? { ...i, pieces: value } : i,
        ),
      );
    },
    [commit],
  );

  // Applies a cart-refresh report ONLY when the customer asks for it: drops unavailable lines,
  // lowers quantities to what is in stock, and refreshes price / composition / availability.
  const applySync = useCallback(
    (report) => {
      const byKey = new Map(report.lines.map((l) => [l.lineKey, l]));
      const next = [];
      for (const item of itemsRef.current) {
        const r = byKey.get(item.lineKey || item.productId);
        if (!r) {
          next.push(item);
          continue;
        }
        if (r.status === "unavailable") continue;
        const c = r.current || {};
        const line = { ...item };
        if (typeof c.price === "number") line.price = c.price;
        if (Array.isArray(c.bulkDiscountTiers)) line.bulkDiscountTiers = c.bulkDiscountTiers;
        if (c.setId) {
          line.available = c.available;
          line.piecesPerSet = c.piecesPerSet;
          line.sizes = c.sizes;
          if (c.suggestedSets !== undefined) line.sets = c.suggestedSets;
          line.pieces = (parseInt(line.sets, 10) || 0) * c.piecesPerSet;
          if (!(parseInt(line.sets, 10) > 0)) continue;
        } else {
          if (typeof c.available === "number") line.stock = c.available;
          if (c.suggestedPieces !== undefined) line.pieces = c.suggestedPieces;
          if (!(line.pieces > 0)) continue;
        }
        next.push(line);
      }
      setRevision((n) => n + 1);
      commit(next);
    },
    [commit],
  );

  // Removes one cart line (by lineKey; a legacy line's key is its product id).
  // Returns { ok, name } so the UI can show a toast.
  const removeItem = useCallback(
    (key) => {
      const target = itemsRef.current.find(
        (i) => (i.lineKey || i.productId) === key,
      );
      if (!target) return { ok: false };
      commit(
        itemsRef.current.filter((i) => (i.lineKey || i.productId) !== key),
      );
      return { ok: true, name: target.name };
    },
    [commit],
  );

  // Removes every line of a product (used when the product is no longer available).
  const removeProduct = useCallback(
    (productId) => {
      const target = itemsRef.current.find((i) => i.productId === productId);
      if (!target) return { ok: false };
      commit(itemsRef.current.filter((i) => i.productId !== productId));
      return { ok: true, name: target.name };
    },
    [commit],
  );

  const clearCart = useCallback(() => commit([]), [commit]);

  useEffect(() => {
    const onClear = () => commit([]);
    window.addEventListener("sanwariyas:cart-clear", onClear);
    return () => window.removeEventListener("sanwariyas:cart-clear", onClear);
  }, [commit]);

  const loadItems = useCallback((newItems) => commit(newItems), [commit]);

  const totalPieces = items.reduce(
    (sum, i) => sum + (parseInt(i.pieces, 10) || 0),
    0,
  );
  const { prices, pending, failed } = useProductPrices(items.map(i => i.productId), revision);
  const fresh = items.map(i => ({ ...withoutPrices(i), ...prices?.get(i.productId) }));
  const priced = fresh.every(i => Number.isFinite(i.price));
  const { lines: pricedItems, subtotal: totalAmount } = priced ?
    cartPrices(fresh) : { lines: fresh, subtotal: null };
  const totalSets = totalSetsOf(items);
  const cartError = items.length > 0 ? cartMinError(totalSets) : "";
  // Minimum 2 sets IN TOTAL across the cart, and every line valid — enables checkout.
  const allMoqMet = items.length > 0 && !cartError;
  const allQuantitiesValid =
    items.length > 0 && !cartError && items.every((i) => !getItemError(i));

  return (
    <CartContext.Provider
      value={{
        items: pricedItems,
        pricesLoading: pending,
        priceError: failed || !priced,
        hydrated,
        addItem,
        addSetItem,
        updateSets,
        updatePieces,
        removeItem,
        removeProduct,
        applySync,
        clearCart,
        loadItems,
        totalPieces,
        totalSets,
        cartError,
        totalAmount,
        allMoqMet,
        allQuantitiesValid,
        itemCount: items.length,
        MIN_PIECES,
        SET_SIZE,
      }}
    >
      {children}
    </CartContext.Provider>
  );
}
