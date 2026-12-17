// // FILE: server/utils/addressRules.js
// // PURPOSE: One pure validator for customer addresses (no DB / framework imports).
// // Mirrors the rules already used at checkout: India = 6-digit PIN, other countries =
// // 3-12 char postal code (letters / numbers / spaces / hyphens), any country allowed.

// import { validateState } from "./validateState.js";

// export const ADDRESS_LABELS = ["Home", "Office", "Other"];
// export const MAX_ADDRESSES = 10;

// const clean = (v) =>
//   String(v ?? "")
//     .replace(/[\u0000-\u001F\u007F]/g, " ")
//     .replace(/\s+/g, " ")
//     .trim();

// const TEXT_FIELDS = [
//   "label",
//   "addressLine1",
//   "addressLine2",
//   "city",
//   "state",
//   "pincode",
//   "country",
//   "alternatePhone",
// ];

// // Returns { value } (cleaned, safe to store) or { error, field }.
// export const validateAddressInput = (input) => {
//   if (!input || typeof input !== "object" || Array.isArray(input)) {
//     return { error: "Invalid address.", field: "address" };
//   }
//   for (const f of TEXT_FIELDS) {
//     const v = input[f];
//     if (
//       v !== undefined &&
//       v !== null &&
//       typeof v !== "string" &&
//       typeof v !== "number"
//     ) {
//       return { error: "Invalid address.", field: f };
//     }
//     if (v !== undefined && v !== null && String(v).length > 200) {
//       return { error: "This field is too long.", field: f };
//     }
//   }

//   const label = clean(input.label) || "Home";
//   if (!ADDRESS_LABELS.includes(label)) {
//     return {
//       error: "Address type must be Home, Office or Other.",
//       field: "label",
//     };
//   }

//   const addressLine1 = clean(input.addressLine1);
//   if (addressLine1.length < 3) {
//     return { error: "Address is required.", field: "addressLine1" };
//   }
//   const addressLine2 = clean(input.addressLine2);

//   const city = clean(input.city);
//   if (!city) return { error: "City is required.", field: "city" };

//   const country = clean(input.country) || "India";
//   const isIndia = /^india$/i.test(country);

//   const st = validateState(input.state);
//   if (st.error) return { error: st.error, field: "state" };

//   const pincode = clean(input.pincode);
//   if (isIndia && !/^[0-9]{6}$/.test(pincode)) {
//     return { error: "Enter a valid 6-digit PIN code.", field: "pincode" };
//   }
//   if (
//     !isIndia &&
//     !/^[A-Za-z0-9][A-Za-z0-9 -]{1,10}[A-Za-z0-9]$/.test(pincode)
//   ) {
//     return {
//       error:
//         "Enter a valid postal code (3-12 letters, numbers, spaces or hyphens).",
//       field: "pincode",
//     };
//   }

//   const alt = clean(input.alternatePhone);
//   if (alt) {
//     const digits = alt.replace(/[\s-]/g, "");
//     if (!/^\+?[0-9]{8,15}$/.test(digits)) {
//       return {
//         error: "Enter a valid phone number (8-15 digits).",
//         field: "alternatePhone",
//       };
//     }
//   }

//   return {
//     value: {
//       label,
//       addressLine1,
//       addressLine2,
//       city,
//       state: st.value,
//       pincode,
//       country,
//       alternatePhone: alt,
//     },
//   };
// };

// FILE: server/utils/addressRules.js
// PURPOSE: One pure validator for customer addresses (no DB / framework imports).
// Mirrors the rules already used at checkout: India = 6-digit PIN, other countries =
// 3-12 char postal code (letters / numbers / spaces / hyphens), any country allowed.

import { validateState } from "./validateState.js";
import {
  canonicalCountry,
  isRestrictedCountry,
  validatePostal,
  validateContactPhone,
} from "./internationalRules.js";

export const ADDRESS_LABELS = ["Home", "Office", "Other"];
export const MAX_ADDRESSES = 10;

const clean = (v) =>
  String(v ?? "")
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const TEXT_FIELDS = [
  "label",
  "addressLine1",
  "addressLine2",
  "city",
  "state",
  "pincode",
  "country",
  "alternatePhone",
];

// Returns { value } (cleaned, safe to store) or { error, field }.
export const validateAddressInput = (input) => {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { error: "Invalid address.", field: "address" };
  }
  for (const f of TEXT_FIELDS) {
    const v = input[f];
    if (
      v !== undefined &&
      v !== null &&
      typeof v !== "string" &&
      typeof v !== "number"
    ) {
      return { error: "Invalid address.", field: f };
    }
    if (v !== undefined && v !== null && String(v).length > 200) {
      return { error: "This field is too long.", field: f };
    }
  }

  const label = clean(input.label) || "Home";
  if (!ADDRESS_LABELS.includes(label)) {
    return {
      error: "Address type must be Home, Office or Other.",
      field: "label",
    };
  }

  const addressLine1 = clean(input.addressLine1);
  if (addressLine1.length < 3) {
    return { error: "Address is required.", field: "addressLine1" };
  }
  const addressLine2 = clean(input.addressLine2);

  const city = clean(input.city);
  if (!city) return { error: "City is required.", field: "city" };

  const canon = canonicalCountry(clean(input.country) || "India");
  if (!canon) return { error: "Enter a valid country name.", field: "country" };
  if (isRestrictedCountry(canon.key)) {
    return {
      error: `Sorry, we cannot deliver to ${canon.name}.`,
      field: "country",
    };
  }
  const country = canon.name;
  const isIndia = canon.key === "india";

  const st = validateState(input.state);
  if (st.error) return { error: st.error, field: "state" };

  const pincode = clean(input.pincode);
  const postalError = validatePostal(canon.key, pincode);
  if (postalError) return { error: postalError, field: "pincode" };

  const typedPhone = clean(input.alternatePhone);
  const phone = validateContactPhone(typedPhone, isIndia);
  if (phone.error) return { error: phone.error, field: "alternatePhone" };
  // A number typed with "+" and a country code keeps the customer's own formatting.
  const alt = typedPhone.startsWith("+") ? typedPhone : phone.value;

  return {
    value: {
      label,
      addressLine1,
      addressLine2,
      city,
      state: st.value,
      pincode,
      country,
      alternatePhone: alt,
    },
  };
};
