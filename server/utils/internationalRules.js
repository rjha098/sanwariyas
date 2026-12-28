// FILE: server/utils/internationalRules.js
// PURPOSE: Country, postal-code and phone rules for domestic and international checkout.
// Pure functions (no DB). The server is the authority; the client mirrors the user-facing hints.

import { COUNTRY_DIAL_CODES } from "./countryDialCodes.js";
import { validatePhone } from "./validators.js";

const norm = (v) =>
  String(v ?? "")
    .toLowerCase()
    .replace(/\./g, "")
    .replace(/\s+/g, " ")
    .trim();

const ALIASES = {
  usa: "united states",
  us: "united states",
  america: "united states",
  "united states of america": "united states",
  uk: "united kingdom",
  gb: "united kingdom",
  "great britain": "united kingdom",
  england: "united kingdom",
  uae: "united arab emirates",
  "russian federation": "russia",
  "islamic republic of iran": "iran",
  "syrian arab republic": "syria",
  bharat: "india",
};

// Cashfree does not serve checkout in these countries (Cashfree docs, Pay Native: restricted regions).
const RESTRICTED = new Set([
  "belarus",
  "cuba",
  "iran",
  "sudan",
  "syria",
  "russia",
  "iraq",
  "pakistan",
  "afghanistan",
]);

// Returns { key, name, dial } for a known country (aliases accepted), otherwise null.
export const canonicalCountry = (input) => {
  const n = norm(input);
  if (!n) return null;
  const key = Object.hasOwn(ALIASES, n) ? ALIASES[n] : n;
  const entry = Object.hasOwn(COUNTRY_DIAL_CODES, key) ? COUNTRY_DIAL_CODES[key] : null;
  return entry ? { key, name: entry.name, dial: entry.dial } : null;
};

export const isRestrictedCountry = (key) => RESTRICTED.has(key);

const POSTAL = {
  "united states": [
    /^\d{5}(-\d{4})?$/,
    "Enter a valid US ZIP code (e.g. 10001 or 10001-1234).",
  ],
  "united kingdom": [
    /^[A-Za-z]{1,2}\d[A-Za-z\d]?\s?\d[A-Za-z]{2}$/,
    "Enter a valid UK postcode (e.g. SW1A 1AA).",
  ],
  canada: [
    /^[A-Za-z]\d[A-Za-z][ -]?\d[A-Za-z]\d$/,
    "Enter a valid Canadian postal code (e.g. K1A 0B1).",
  ],
  australia: [/^\d{4}$/, "Enter a valid 4-digit Australian postcode."],
  germany: [/^\d{5}$/, "Enter a valid 5-digit German postal code."],
  france: [/^\d{5}$/, "Enter a valid 5-digit French postal code."],
  italy: [/^\d{5}$/, "Enter a valid 5-digit Italian postal code."],
  spain: [/^\d{5}$/, "Enter a valid 5-digit Spanish postal code."],
  singapore: [/^\d{6}$/, "Enter a valid 6-digit Singapore postal code."],
  "new zealand": [/^\d{4}$/, "Enter a valid 4-digit New Zealand postcode."],
  netherlands: [
    /^\d{4}\s?[A-Za-z]{2}$/,
    "Enter a valid Dutch postcode (e.g. 1011 AB).",
  ],
  switzerland: [/^\d{4}$/, "Enter a valid 4-digit Swiss postal code."],
  japan: [
    /^\d{3}-?\d{4}$/,
    "Enter a valid Japanese postal code (e.g. 100-0001).",
  ],
  "saudi arabia": [
    /^\d{5}(-\d{4})?$/,
    "Enter a valid 5-digit Saudi postal code.",
  ],
  malaysia: [/^\d{5}$/, "Enter a valid 5-digit Malaysian postcode."],
  sweden: [
    /^\d{3}\s?\d{2}$/,
    "Enter a valid Swedish postal code (e.g. 114 55).",
  ],
};

const GENERIC_POSTAL = /^[A-Za-z0-9][A-Za-z0-9 -]{1,10}[A-Za-z0-9]$/;

// Returns "" when valid, otherwise an error message.
export const validatePostal = (countryKey, pincode) => {
  const code = String(pincode ?? "").trim();
  if (countryKey === "india") {
    return /^[0-9]{6}$/.test(code) ? "" : "Enter a valid 6-digit PIN code.";
  }
  const rule = POSTAL[countryKey];
  if (rule) return rule[0].test(code) ? "" : rule[1];
  return GENERIC_POSTAL.test(code)
    ? ""
    : "Enter a valid postal code (3-12 letters, numbers, spaces or hyphens).";
};

const DIALS_DESC = [
  ...new Set(Object.values(COUNTRY_DIAL_CODES).map((c) => c.dial)),
].sort((a, b) => b.length - a.length);

const dialOf = (digits) => DIALS_DESC.find((d) => digits.startsWith(d)) || "";

// Validates dial-code + number digits (no auto "+91"). Returns { digits, dial } or { error }.
export const validateInternationalDigits = (raw) => {
  const digits = String(raw ?? "").replace(/\D/g, "");
  if (!digits) return { error: "Phone number is required." };
  const dial = dialOf(digits);
  if (!dial)
    return { error: "Enter the phone number with a valid country code." };
  const error = validatePhone(digits, dial);
  return error ? { error } : { digits, dial };
};

// Optional delivery contact phone. International numbers must start with "+" and a country code.
// Plain Indian mobile numbers are accepted only for an Indian address and are stored with +91.
export const validateContactPhone = (raw, isIndia) => {
  const text = String(raw ?? "").replace(/[\s-]/g, "");
  if (!text) return { value: "" };
  if (text.startsWith("+")) {
    const r = validateInternationalDigits(text);
    return r.error ? { error: r.error } : { value: `+${r.digits}` };
  }
  if (isIndia && /^[6-9][0-9]{9}$/.test(text)) return { value: `+91${text}` };
  if (isIndia && /^91[6-9][0-9]{9}$/.test(text)) return { value: `+${text}` };
  return {
    error: isIndia
      ? "Enter a valid 10-digit Indian mobile number."
      : "Enter the phone number with a country code (for example +1 415 555 2671).",
  };
};

// Phone sent to Cashfree: 10-digit for India, "+<country code><number>" otherwise.
// Returns "" when the number is not valid (never guesses a country code).
export const toCashfreePhone = (raw) => {
  const r = validateInternationalDigits(raw);
  if (r.error) return "";
  if (r.dial === "91") return r.digits.slice(2);
  return `+${r.digits}`;
};

export const isInternationalEnabled = () =>
  String(process.env.CASHFREE_INTERNATIONAL_ENABLED || "")
    .trim()
    .toLowerCase() === "true";

// Delivery-country gate for quotes and orders.
// Returns { country, international } or { error }.
export const checkDeliverable = (countryInput) => {
  const country = canonicalCountry(countryInput == null ? "India" : countryInput);
  if (!country) return { error: "Enter a valid country name." };
  if (isRestrictedCountry(country.key)) {
    return {
      error: `Sorry, we cannot accept orders for delivery to ${country.name}.`,
    };
  }
  const international = country.key !== "india";
  if (international && !isInternationalEnabled()) {
    return {
      code:"INTERNATIONAL_DISABLED",
      error:
        "International orders are not available online yet. Please contact us to place an export order.",
    };
  }
  return { country, international };
};
