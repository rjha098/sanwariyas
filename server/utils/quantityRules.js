// FILE: server/utils/quantityRules.js
// PURPOSE: Single pure rule for order quantities (no DB / no framework imports).
// Business rule: quantity must be a whole number, at least `min`, and a multiple of `step`.

export const getQuantityError = (pieces, { min, step }) => {
  if (typeof pieces !== "number" || !Number.isInteger(pieces)) {
    return "quantity must be a whole number.";
  }
  if (pieces < min) {
    return `minimum order is ${min} pieces. You have ${pieces}.`;
  }
  if (pieces % step !== 0) {
    return `quantity must be in multiples of ${step} (for example ${min}, ${min + step}, ${min + 2 * step}). You have ${pieces}.`;
  }
  return null;
};
