// FILE: client/src/lib/setRules.js
// Display-side helpers for set-based ordering. The server re-checks everything
// (composition, stock, minimum) and is the only authority.

export const MIN_SETS = 2;

export function linePrice(product, pieces, combined = pieces) {
  const tiers = Array.isArray(product.bulkDiscountTiers) ? product.bulkDiscountTiers : [];
  let best;
  for (const tier of tiers) {
    if (tier && combined >= tier.minPieces && (!best || tier.minPieces > best.minPieces))
      best = tier;
  }
  const price = Number(product.price) * (1 - (best?.discountPercent ?? 0) / 100);
  const unitPrice = +price.toFixed(2);
  return { unitPrice, subtotal: (Math.round(unitPrice * 100) * pieces) / 100 };
}

export function cartPrices(items) {
  const counts = new Map();
  const key = (i) => String(i.productId).toLowerCase();
  for (const i of items)
    counts.set(key(i), (counts.get(key(i)) || 0) + (parseSets(i.pieces) || 0));
  const lines = items.map((i) => ({
    ...i, ...linePrice(i, parseSets(i.pieces) || 0, counts.get(key(i))),
  }));
  const subtotal = lines.reduce((n, i) => n + Math.round(i.subtotal * 100), 0) / 100;
  return { lines, subtotal };
}

export const hasSets = (product) =>
  Array.isArray(product?.setConfigs) && product.setConfigs.length > 0;

export const colourKey = (name) =>
  String(name ?? "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();

export const compositionLabel = (sizes = []) =>
  sizes.map((s) => `${s.size}: ${s.qty}`).join(" | ");

export const findSet = (product, setId) =>
  (product?.setConfigs || []).find((s) => s.setId === setId) || null;

export const findColour = (set, colour) =>
  (set?.colours || []).find((c) => colourKey(c.colour) === colourKey(colour)) ||
  null;

export const setLabel = (set) =>
  `${set.label || `Set ${set.setId}`} · ${set.piecesPerSet} pieces`;

export const colourStatus = (availableSets, threshold = 10) => {
  const n = Number(availableSets) || 0;
  if (n <= 0) return "out";
  return n <= threshold ? "low" : "in";
};

export const imagesForColour = (product, colour) =>
  (product?.colourImages || []).find(
    (c) => colourKey(c.colour) === colourKey(colour),
  )?.images || [];

export const parseSets = (value) => {
  if (typeof value === "number") {
    return Number.isInteger(value) && value >= 0 ? value : null;
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    return Number(value.trim());
  }
  return null;
};

export const lineKeyOf = (item) =>
  item.setId
    ? `${item.productId}|${item.setId}|${colourKey(item.colour)}`
    : item.productId;

// Sets a cart line counts for the cart-wide minimum. A legacy line is 5 pieces per set.
export const setsOfLine = (item) =>
  item.setId
    ? parseSets(item.sets) || 0
    : Math.floor((parseSets(item.pieces) || 0) / 5);

export const totalSetsOf = (items) =>
  items.reduce((sum, i) => sum + setsOfLine(i), 0);

export const cartMinError = (totalSets) =>
  totalSets >= MIN_SETS
    ? ""
    : `Minimum order is ${MIN_SETS} sets in total across your cart (any mix of products and colours). You have ${totalSets}.`;

// Per-line check for set lines. "" = valid.
export const getSetLineError = (item) => {
  const sets = parseSets(item.sets);
  if (!Number.isSafeInteger(sets) || sets < 1) return "Enter a whole number of sets.";
  if (sets > 5000) return "Quantity is too large.";
  if (!Number.isSafeInteger(item.piecesPerSet) || item.piecesPerSet < 1 ||
      typeof item.colour !== "string" || !item.colour.trim() || parseSets(item.pieces) !== sets * item.piecesPerSet)
    return "Refresh this set before checking out.";
  if (typeof item.available === "number") {
    if (item.available <= 0) return "This colour is out of stock.";
    if (sets > item.available) {
      return `Only ${item.available} set${item.available === 1 ? "" : "s"} available.`;
    }
  }
  return "";
};

// What is sent to the server: identifiers and counts only, never prices or composition.
export const toOrderItems = (items) =>
  items.map((i) =>
    i.setId
      ? {
          productId: i.productId,
          setId: i.setId,
          colour: i.colour,
          sets: parseSets(i.sets),
        }
      : { productId: i.productId, name: i.name, pieces: i.pieces },
  );

export const sizeTotals = (sizes = [], sets = 0) =>
  sizes.map((s) => ({ size: s.size, qty: s.qty * sets }));
