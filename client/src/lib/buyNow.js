// FILE: client/src/lib/buyNow.js
// PURPOSE: "Buy Now" holds ONE product for checkout in sessionStorage, completely
// separate from the normal cart (localStorage). It survives a page refresh, expires
// after 30 minutes, and is cleared once the order has been created.

import { getQuantityError } from "@/lib/quantityRules";
import { getSetLineError } from "@/lib/setRules";

const KEY = "sanwariyas_buynow";
const ORDER_KEY = "sanwariyas_buynow_order";
const TTL_MS = 30 * 60 * 1000;

const store = () => {
  try {
    return typeof window !== "undefined" ? window.sessionStorage : null;
  } catch {
    return null; // storage blocked (private mode etc.)
  }
};

// Cart and Buy Now persist quantities only. Refresh prices using the live account.
export function withoutPrices(item) {
  const line = { ...item };
  for (const key of ["price", "originalPrice", "bulkDiscountTiers", "unitPrice", "subtotal", "pricePerPiece", "discountPercent"]) delete line[key];
  return line;
}

export function saveBuyNow(item, email = "") {
  const s = store();
  if (!s) return false;
  try {
    s.setItem(
      KEY,
      JSON.stringify({ v: 1, savedAt: Date.now(), email: email || "", item: withoutPrices(item) }),
    );
    return true;
  } catch {
    return false;
  }
}

export function clearBuyNow() {
  try {
    store()?.removeItem(KEY);
  } catch {
    /* ignore */
  }
}

// Returns a validated item or null. Anything expired / malformed is removed.
export function loadBuyNow(currentEmail = "") {
  const s = store();
  if (!s) return null;
  try {
    const raw = s.getItem(KEY);
    if (!raw) return null;
    const rec = JSON.parse(raw);
    const it = rec?.item;
    const ok =
      rec?.v === 1 &&
      typeof rec.savedAt === "number" &&
      Date.now() - rec.savedAt <= TTL_MS &&
      it &&
      typeof it.productId === "string" &&
      /^[a-f0-9]{24}$/i.test(it.productId) &&
      typeof it.name === "string" &&
      (it.setId
        ? typeof it.colour === "string" && !getSetLineError(it)
        : !getQuantityError(it.pieces, {
            stock: typeof it.stock === "number" ? it.stock : undefined,
          })) &&
      // never reuse another customer's Buy Now data
      !(rec.email && currentEmail && rec.email !== currentEmail);
    if (!ok) {
      s.removeItem(KEY);
      return null;
    }
    return withoutPrices(it);
  } catch {
    try {
      s.removeItem(KEY);
    } catch {
      /* ignore */
    }
    return null;
  }
}

// After a Buy Now order exists, remember its id so the payment-return page does
// NOT empty the customer's normal cart when this order is paid.
export function markBuyNowOrder(orderId) {
  try {
    store()?.setItem(ORDER_KEY, String(orderId));
  } catch {
    /* ignore */
  }
}
export function isBuyNowOrder(orderId) {
  try {
    return store()?.getItem(ORDER_KEY) === String(orderId);
  } catch {
    return false;
  }
}
export function clearBuyNowOrderMark() {
  try {
    store()?.removeItem(ORDER_KEY);
  } catch {
    /* ignore */
  }
}