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
  for (const key of ["available","stock","availableSets","lowStockThreshold","lowStockSets","price", "originalPrice", "bulkDiscountTiers", "unitPrice", "subtotal", "pricePerPiece", "discountPercent"]) delete line[key];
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

// A delayed response must never consume a newer Buy Now draft in this tab.
export function buyNowVersion() {
  try { return store()?.getItem(KEY) || ""; } catch {return "";}
}
export function consumeBuyNow(snapshot) {
  if(snapshot && snapshot===buyNowVersion()) clearBuyNow();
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
        ? typeof it.colour === "string" && !getSetLineError(withoutPrices(it))
        : !getQuantityError(it.pieces)) &&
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

// Bounded per-tab history. Only a positively identified cart checkout may
// consume the same owner's unchanged cart. An older single ID meant Buy Now.
function origins() {
  const raw = store()?.getItem(ORDER_KEY);
  if (!raw) return [];
  if (!raw.startsWith("[")) return [{id:raw,buy:true}];
  const rows=JSON.parse(raw);
  return Array.isArray(rows) ? rows : [];
}

function remember(entry) {
  try {
    const rows=origins().filter(x=>x.id!==entry.id).slice(-31);
    store()?.setItem(ORDER_KEY,JSON.stringify([...rows,entry]));
  } catch { /* An absent marker cannot authorize a cart clear. */ }
}
export function markBuyNowOrder(id) {
  remember({id:String(id),buy:true});
}
export function isBuyNowOrder(id) {
  try { return origins().some(x=>x.id===String(id) && x.buy===true); }
  catch { return false; }
}
export function cartRevision(owner) {
  try {
    const cart=JSON.parse(window.localStorage.getItem("sanwariyas_cart"));
    return owner && cart?.owner===String(owner) && typeof cart.revision==="string"
      ? cart.revision : "";
  } catch { return ""; }
}
export function markCartOrder(id,revision) {
  if (revision && !isBuyNowOrder(id)) remember({id:String(id),revision});
}
export function mayClearCart(id,owner) {
  const revision=cartRevision(owner);
  try { return !!revision && origins().some(x=>x.id===String(id) && !x.buy && x.revision===revision); }
  catch { return false; }
}
export function clearBuyNowOrderMark() {
  try {
    store()?.removeItem(ORDER_KEY);
  } catch {
    /* ignore */
  }
}