// FILE: client/src/lib/quantityRules.js
// PURPOSE: One place for the SANWARIYAS quantity rule on the client.
//   Legacy (piece-based) products: quantity must be a multiple of 5 (one set = 5 pieces).
//   The minimum of 2 sets applies to the whole cart (see lib/setRules.js), not to one product.
// The server enforces the same rule (server/utils/quantityRules.js) — this file
// only gives the customer an instant, clear message; it is never the authority.

export const SET_SIZE = 5;
export const MIN_SETS = 2;
export const MIN_PIECES = MIN_SETS * SET_SIZE; // 10

// Returns a whole number, or null if the value is not a clean non-negative integer.
export function parseQuantity(value) {
  if (typeof value === "number") {
    return Number.isInteger(value) && value >= 0 ? value : null;
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    return Number(value.trim());
  }
  return null;
}

const multiplesMessage = () =>
  `Quantity must be in multiples of ${SET_SIZE} (${SET_SIZE}, ${2 * SET_SIZE}, ${3 * SET_SIZE}…).`;

// Validates a TOTAL quantity for one product line (cart line / checkout line).
// Returns "" when valid, otherwise a customer-friendly message.
export function getQuantityError(value, { stock } = {}) {
  const q = parseQuantity(value);
  if (q === null) return "Enter a whole number of pieces.";
  if (q < SET_SIZE) return `Minimum is 1 set (${SET_SIZE} pieces) per product.`;
  if (q % SET_SIZE !== 0) return multiplesMessage();
  if (typeof stock === "number" && q > stock) {
    return `Only ${stock} pieces available.`;
  }
  return "";
}

// Validates an "add this many more" action against what is already in the cart.
// A product already in the cart may be topped up by 5, because the MERGED total
// (e.g. 10 + 5 = 15) is what must satisfy the rule.
export function getAddError(add, { inCart = 0, stock } = {}) {
  const a = parseQuantity(add);
  if (a === null || a <= 0) return "Enter a whole number of pieces.";
  if (a % SET_SIZE !== 0) return multiplesMessage();
  const total = inCart + a;
  if (typeof stock === "number" && total > stock) {
    return inCart > 0
      ? `Only ${stock} pieces available. You already have ${inCart} in your cart.`
      : `Only ${stock} pieces available.`;
  }
  if (total % SET_SIZE !== 0) return multiplesMessage();
  return "";
}
