// FILE: client/src/utils/deliveryRules.js
// PURPOSE: Instant-feedback delivery rules for the checkout address form (country, postal code,
// phone). The server (server/utils/internationalRules.js) is the authority; keep both in sync.

import { countryCodes } from "@/utils/countryCodes";
import {
  parseInternationalNumber,
  validatePhoneLocal,
} from "@/utils/phoneRules";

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

const BY_NAME = new Map(countryCodes.map((c) => [norm(c.name), c]));

export const COUNTRY_NAMES = [...new Set(countryCodes.map((c) => c.name))];

// { key, name, dial } for a known country (aliases accepted), otherwise null.
export const findCountry = (input) => {
  const n = norm(input);
  const key = ALIASES[n] || n;
  const c = BY_NAME.get(key);
  return c ? { key, name: c.name, dial: c.code.replace(/\D/g, "") } : null;
};

export const dialForCountry = (input) => findCountry(input)?.dial || "";

export const isIndiaName = (input) => findCountry(input)?.key === "india";

export const countryError = (input) => {
  const c = findCountry(input);
  if (!c) return "Enter a valid country name.";
  if (RESTRICTED.has(c.key)) return `Sorry, we cannot deliver to ${c.name}.`;
  return "";
};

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

export const postalError = (countryInput, pincode) => {
  const code = String(pincode ?? "").trim();
  const key = findCountry(countryInput)?.key;
  if (key === "india") {
    return /^[0-9]{6}$/.test(code) ? "" : "Enter a valid 6-digit PIN code.";
  }
  const rule = POSTAL[key];
  if (rule) return rule[0].test(code) ? "" : rule[1];
  return /^[A-Za-z0-9][A-Za-z0-9 -]{1,10}[A-Za-z0-9]$/.test(code)
    ? ""
    : "Enter a valid postal / ZIP code (3-12 characters).";
};

// Stored phone is "+<country code><number>". Returns "" when valid or empty.
export const contactPhoneError = (stored) => {
  const digits = String(stored ?? "").replace(/\D/g, "");
  if (!digits) return "";
  const parsed = parseInternationalNumber(`+${digits}`);
  if (!parsed || !parsed.dial || parsed.pending) {
    return "Enter the phone number with a valid country code.";
  }
  return validatePhoneLocal(parsed.dial, parsed.local);
};

// Older saved addresses may hold a plain number. Only a plain Indian mobile on an Indian
// address is given +91; anything else is left for the customer to re-enter (never guessed).
export const normalizeStoredPhone = (value, country) => {
  const text = String(value ?? "").replace(/[\s-]/g, "");
  if (!text || text.startsWith("+")) return String(value ?? "");
  if (isIndiaName(country) && /^[6-9][0-9]{9}$/.test(text)) return `+91${text}`;
  if (isIndiaName(country) && /^91[6-9][0-9]{9}$/.test(text)) return `+${text}`;
  return "";
};

// Field labels that match the delivery country (the stored value is still the same field).
const POSTAL_LABEL = {
  india: "PIN Code",
  "united states": "ZIP Code",
  "united kingdom": "Postcode",
  ireland: "Eircode",
  canada: "Postal Code",
  australia: "Postcode",
  "new zealand": "Postcode",
  singapore: "Postal Code",
  germany: "Postleitzahl (PLZ)",
  france: "Code postal",
};
const REGION_LABEL = {
  india: "State / UT",
  "united states": "State",
  canada: "Province / Territory",
  australia: "State / Territory",
  "united kingdom": "County / Region",
  "united arab emirates": "Emirate",
};
export const postalLabel = (country) =>
  POSTAL_LABEL[findCountry(country)?.key] || "Postal / ZIP Code";
export const regionLabel = (country) =>
  REGION_LABEL[findCountry(country)?.key] || "State / Province / Region";
