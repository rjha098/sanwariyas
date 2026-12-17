// FILE: server/utils/gstin.js
// GSTIN format + checksum validation (pure). Format, state code and the check character are
// verified here; whether the number is actually registered cannot be known offline.

const CHARSET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const FORMAT = /^(\d{2})([A-Z]{5}\d{4}[A-Z])([1-9A-Z])Z([0-9A-Z])$/;
const VALID_STATE_CODES = new Set([
  ...Array.from({ length: 38 }, (_, i) => String(i + 1).padStart(2, "0")),
  "97",
  "99",
]);

export const gstinCheckChar = (first14) => {
  let sum = 0;
  for (let i = 0; i < 14; i += 1) {
    const value = CHARSET.indexOf(first14[i]);
    if (value < 0) return "";
    const product = value * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return CHARSET[(36 - (sum % 36)) % 36];
};

// -> { value, error }. An empty input is valid (no GSTIN => invoice shows URP).
export const validateGstin = (input) => {
  const value = String(input ?? "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "");
  if (!value) return { value: "", error: "" };
  const match = FORMAT.exec(value);
  if (!match)
    return {
      value,
      error: "Enter a valid 15-character GSTIN (for example 08ABCDE1234F1Z5).",
    };
  if (!VALID_STATE_CODES.has(match[1]))
    return { value, error: "The GSTIN state code is not valid." };
  if (gstinCheckChar(value.slice(0, 14)) !== value[14]) {
    return {
      value,
      error:
        "This GSTIN is not valid (check digit does not match). Please re-check it.",
    };
  }
  return { value, error: "" };
};
