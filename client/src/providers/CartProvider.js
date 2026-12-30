// FILE: client/src/providers/CartProvider.js
"use client";

import { createContext, useState, useEffect, useCallback, useRef } from "react";
import { useAuth } from "@/hooks/useAuth";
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

export function getItemError(item) {return item.setId ? getSetLineError(item) : getQuantityError(item.pieces);}

export function CartProvider({ children }) {
  const {user,authChecking}=useAuth();
  const owner=user ? String(user.id || user._id || user.role) : "";
  const [snapshot,setSnapshot]=useState(null);
  const [revision, setRevision] = useState(0);
  const hydrated=!authChecking && snapshot?.owner===owner;
  const items=hydrated ? snapshot.items : [];
  const itemsRef=useRef([]);
  const current=useRef(null);
  const install=useCallback((next,raw)=>{
    itemsRef.current=next;
    current.current={owner,raw};
    setSnapshot({owner,items:next});
  },[owner]);

  const sync=useCallback(()=>{
    let raw=null, next=[];
    try {
      raw=localStorage.getItem(STORAGE_KEY);
      if(current.current?.owner===owner && current.current.raw===raw) return;
      const saved=JSON.parse(raw);
      // Old carts were arrays. A guest cart follows sign-in once.
      const guest=Array.isArray(saved) || saved?.owner==="";
      const rows=Array.isArray(saved)?saved:saved?.items;
      if(Array.isArray(rows) && (guest || saved.owner===owner)){
        next=rows.filter(i=>i && typeof i.productId==="string")
          .map(i=>({...withoutPrices(i),lineKey:lineKeyOf(i)}));
        if((guest || !saved.revision) && owner && localStorage.getItem(STORAGE_KEY)===raw){
          raw=JSON.stringify({owner,revision:crypto.randomUUID(),items:next.map(withoutPrices)});
          localStorage.setItem(STORAGE_KEY,raw);
        }
      }
    } catch { /* Use an in-memory cart if storage is unavailable. */ }
    install(next,raw);
  },[install,owner]);
  const commit=useCallback(next=>{
    if(current.current?.owner!==owner) return false;
    let raw=null;
    try {
      // If another tab committed first, read its current state rather than
      // overwriting it with an edit calculated from an obsolete cart.
      if(localStorage.getItem(STORAGE_KEY)!==current.current.raw) { sync(); return false; }
      raw=JSON.stringify({owner,revision:crypto.randomUUID(),items:next.map(withoutPrices)});
      if(current.current.raw!==raw) localStorage.setItem(STORAGE_KEY,raw);
    } catch {raw=current.current.raw;}
    install(next,raw);
    return true;
  },[owner,sync,install]);
  useEffect(()=>{
    if(authChecking) return;
    const timer=setTimeout(sync,0);
    const onStorage=event=>{
      if(event.key===null || event.key===STORAGE_KEY) sync();
    };
    const clear=()=>{current.current=null;itemsRef.current=[];setSnapshot(null);};
    window.addEventListener("storage",onStorage);
    window.addEventListener("sanwariyas:cart-clear",clear);
    return ()=>{
      clearTimeout(timer);
      window.removeEventListener("storage",onStorage);
      window.removeEventListener("sanwariyas:cart-clear",clear);
    };
  },[authChecking,sync]);

  // Adds `pieces` more of a product. Merges into the existing line (no duplicate rows).
  // Returns { ok, message, total } — the caller decides how to show the message.
  const addItem = useCallback(
    (product, pieces, expectedCurrent) => {
      const prev = itemsRef.current;
      const existing = prev.find((i) => i.productId === product._id);
      const current = existing ? parseQuantity(existing.pieces) || 0 : 0;
      if(!product.canOrder || current!==expectedCurrent || existing?.setId)return {ok:false,message:"Availability or cart changed. Please refresh."};
      const message=getAddError(pieces,{inCart:current});
      if (message) return { ok: false, message };

      const total = current + parseQuantity(pieces);

      let saved;
      if (existing) {
        saved=commit(
          prev.map((i) =>
            i.productId === product._id
              ? {
                  ...i,
                  price: product.price,
                  bulkDiscountTiers: product.bulkDiscountTiers || [],
                  pieces: total,
                }
              : i,
          ),
        );
      } else {
        saved=commit([
          ...prev,
          {
            productId: product._id,
            name: product.name,
            slug: product.slug,
            image: getImageUrl(product.image),
            price: product.price,
            bulkDiscountTiers: product.bulkDiscountTiers || [],
            pieces: total,
          },
        ]);
      }
      if (!saved) return {ok:false,message:"Your cart changed. Review it before adding again."};
      return { ok: true, total, merged: Boolean(existing) };
    },
    [commit],
  );

  // Adds `sets` more of one colour of one set. Lines are keyed by product + set + colour,
  // so the same product in two colours is two lines of ONE product listing.
  const addSetItem = useCallback(
    (product, {setId,colour,sets,expectedCurrent}) => {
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
      if (total>5000) return {ok:false,message:"You can have up to 5,000 sets on this line."};
      if(!colourRow.canOrder || current!==expectedCurrent)return {ok:false,message:"Availability or cart changed. Please refresh."};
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
      };
      const saved=commit(
        existing
          ? prev.map((i) => (i.lineKey === key ? line : i))
          : [...prev, line],
      );
      if (!saved) return {ok:false,message:"Your cart changed. Review it before adding again."};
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
          line.piecesPerSet = c.piecesPerSet;
          line.sizes = c.sizes;
          if (c.suggestedSets !== undefined) line.sets = c.suggestedSets;
          line.pieces = (parseInt(line.sets, 10) || 0) * c.piecesPerSet;
          if (!(parseInt(line.sets, 10) > 0)) continue;
        } else {
          if (c.suggestedPieces !== undefined) line.pieces = c.suggestedPieces;
          if (!(line.pieces > 0)) continue;
        }
        next.push(line);
      }
      if (!commit(next)) return false;
      setRevision((n) => n + 1);
      return true;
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
      if (!commit(itemsRef.current.filter((i) => (i.lineKey || i.productId) !== key)))
        return {ok:false};
      return { ok: true, name: target.name };
    },
    [commit],
  );

  // Removes every line of a product (used when the product is no longer available).
  const removeProduct = useCallback(
    (productId) => {
      const target = itemsRef.current.find((i) => i.productId === productId);
      if (!target) return { ok: false };
      if (!commit(itemsRef.current.filter((i) => i.productId !== productId))) return {ok:false};
      return { ok: true, name: target.name };
    },
    [commit],
  );

  const clearCart = useCallback(() => commit([]), [commit]);

  const loadItems = useCallback((newItems) => commit(newItems), [commit]);

  const totalPieces = items.reduce(
    (sum, i) => sum + (parseInt(i.pieces, 10) || 0),
    0,
  );
  const { prices, available, pending, failed } = useProductPrices(items.map(i => i.productId), revision);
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
        availableProducts: available,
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
