// // FILE: server/utils/gst.js
// // PURPOSE: Pure GST maths (no DB / framework imports). The server is the single source of truth.
// // Tax is added ON TOP of the price (B2B). All maths is done in integer paise, so there are no
// // floating-point surprises, and the final total is rounded to the nearest rupee (roundOff).
// //
// //   Place of supply = shipping state.
// //   Same state as the seller (Rajasthan)  -> CGST (rate/2) + SGST (rate/2)
// //   Any other Indian state                -> IGST (full rate)
// //   Unknown Indian state                  -> error (never silently IGST)
// //   isExport (LUT, zero-rated)            -> no CGST / SGST / IGST

// export const ALLOWED_GST_RATES = [0, 5, 12, 18, 28];

// // GST state codes (first two digits of a GSTIN).
// const STATE_CODES = {
//   "jammu and kashmir": "01",
//   "himachal pradesh": "02",
//   punjab: "03",
//   chandigarh: "04",
//   uttarakhand: "05",
//   haryana: "06",
//   delhi: "07",
//   "nct of delhi": "07",
//   rajasthan: "08",
//   "uttar pradesh": "09",
//   bihar: "10",
//   sikkim: "11",
//   "arunachal pradesh": "12",
//   nagaland: "13",
//   manipur: "14",
//   mizoram: "15",
//   tripura: "16",
//   meghalaya: "17",
//   assam: "18",
//   "west bengal": "19",
//   jharkhand: "20",
//   odisha: "21",
//   orissa: "21",
//   chhattisgarh: "22",
//   "madhya pradesh": "23",
//   gujarat: "24",
//   "dadra and nagar haveli and daman and diu": "26",
//   "dadra and nagar haveli": "26",
//   "daman and diu": "26",
//   maharashtra: "27",
//   karnataka: "29",
//   goa: "30",
//   lakshadweep: "31",
//   kerala: "32",
//   "tamil nadu": "33",
//   puducherry: "34",
//   pondicherry: "34",
//   "andaman and nicobar islands": "35",
//   telangana: "36",
//   "andhra pradesh": "37",
//   ladakh: "38",
// };

// const normState = (s) =>
//   String(s ?? "")
//     .toLowerCase()
//     .replace(/&/g, " and ")
//     .replace(/[^a-z\s]/g, " ")
//     .replace(/\s+/g, " ")
//     .trim();

// // "08" for Rajasthan, or "" when the state is not an Indian state we know.
// export const getStateCode = (stateName) =>
//   STATE_CODES[normState(stateName)] || "";

// const paise = (rupees) => Math.round(Number(rupees) * 100);
// const half = (x) => Math.round(x); // x is already a number of paise (rounds .5 up)

// // items: [{ pricePerPiece, pieces, gstRate }]
// // returns amounts in rupees (2 decimals) plus per-line detail.
// export const computeGst = ({
//   items,
//   shippingState,
//   sellerState = "Rajasthan",
//   isExport = false,
// }) => {
//   const sellerCode = getStateCode(sellerState);
//   const buyerCode = isExport ? "" : getStateCode(shippingState);
//   if (!sellerCode) throw new Error(`Unknown seller state: ${sellerState}`);
//   if (!isExport && !buyerCode) {
//     throw new Error(`Unknown Indian state: ${shippingState}`);
//   }
//   const intraState = Boolean(sellerCode) && sellerCode === buyerCode;

//   let taxable = 0;
//   let cgst = 0;
//   let sgst = 0;
//   let igst = 0;

//   const lines = items.map((it) => {
//     const rate = Number(it.gstRate);
//     if (!ALLOWED_GST_RATES.includes(rate)) {
//       throw new Error(`Invalid GST rate: ${it.gstRate}`);
//     }
//     const lineTaxable = paise(it.pricePerPiece) * Number(it.pieces);
//     let c = 0;
//     let s = 0;
//     let i = 0;
//     if (isExport) {
//       // zero-rated export under LUT: no tax at all
//     } else if (intraState) {
//       c = half((lineTaxable * rate) / 200);
//       s = half((lineTaxable * rate) / 200);
//     } else {
//       i = half((lineTaxable * rate) / 100);
//     }
//     taxable += lineTaxable;
//     cgst += c;
//     sgst += s;
//     igst += i;
//     return {
//       gstRate: isExport ? 0 : rate,
//       taxableValue: lineTaxable / 100,
//       cgst: c / 100,
//       sgst: s / 100,
//       igst: i / 100,
//     };
//   });

//   const totalTax = cgst + sgst + igst;
//   const beforeRound = taxable + totalTax;
//   const rounded = Math.round(beforeRound / 100) * 100; // nearest rupee (.50 rounds up)
//   const roundOff = rounded - beforeRound;

//   return {
//     isExport,
//     intraState,
//     placeOfSupplyCode: buyerCode,
//     taxableAmount: taxable / 100,
//     cgstAmount: cgst / 100,
//     sgstAmount: sgst / 100,
//     igstAmount: igst / 100,
//     totalTax: totalTax / 100,
//     roundOff: roundOff / 100,
//     totalAmount: rounded / 100, // FINAL PAYABLE amount
//     lines,
//   };
// };

// const COUNTRY_CODES = {
//   india: "IN",
//   "united states": "US",
//   usa: "US",
//   "united states of america": "US",
//   "united kingdom": "GB",
//   uk: "GB",
//   "united arab emirates": "AE",
//   uae: "AE",
//   australia: "AU",
//   canada: "CA",
//   singapore: "SG",
//   germany: "DE",
// };

// const normCountry = (c) =>
//   String(c ?? "")
//     .toLowerCase()
//     .replace(/\./g, "")
//     .replace(/\s+/g, " ")
//     .trim();

// export const isIndiaCountry = (country) => {
//   const n = normCountry(country);
//   return n === "" || n === "india" || n === "in";
// };

// // ISO 3166 alpha-2 for common countries; "" when not in the small list.
// export const getCountryCode = (country) =>
//   COUNTRY_CODES[normCountry(country)] || "";

// FILE: server/utils/gst.js
// PURPOSE: Pure GST maths (no DB / framework imports). The server is the single source of truth.
// Tax is added ON TOP of the price (B2B). All maths is done in integer paise, so there are no
// floating-point surprises, and the final total is rounded to the nearest rupee (roundOff).
//
//   Place of supply = shipping state.
//   Same state as the seller (Rajasthan)  -> CGST (rate/2) + SGST (rate/2)
//   Any other Indian state                -> IGST (full rate)
//   Unknown Indian state                  -> error (never silently IGST)
//   isExport (LUT, zero-rated)            -> no CGST / SGST / IGST

export const ALLOWED_GST_RATES = [0, 5, 12, 18, 28];

// GST state codes (first two digits of a GSTIN).
const STATE_CODES = {
  "jammu and kashmir": "01",
  "himachal pradesh": "02",
  punjab: "03",
  chandigarh: "04",
  uttarakhand: "05",
  haryana: "06",
  delhi: "07",
  "nct of delhi": "07",
  rajasthan: "08",
  "uttar pradesh": "09",
  bihar: "10",
  sikkim: "11",
  "arunachal pradesh": "12",
  nagaland: "13",
  manipur: "14",
  mizoram: "15",
  tripura: "16",
  meghalaya: "17",
  assam: "18",
  "west bengal": "19",
  jharkhand: "20",
  odisha: "21",
  orissa: "21",
  chhattisgarh: "22",
  "madhya pradesh": "23",
  gujarat: "24",
  "dadra and nagar haveli and daman and diu": "26",
  "dadra and nagar haveli": "26",
  "daman and diu": "26",
  maharashtra: "27",
  karnataka: "29",
  goa: "30",
  lakshadweep: "31",
  kerala: "32",
  "tamil nadu": "33",
  puducherry: "34",
  pondicherry: "34",
  "andaman and nicobar islands": "35",
  telangana: "36",
  "andhra pradesh": "37",
  ladakh: "38",
};

const normState = (s) =>
  String(s ?? "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

// "08" for Rajasthan, or "" when the state is not an Indian state we know.
export const getStateCode = (stateName) => {
  const key = normState(stateName);
  return Object.hasOwn(STATE_CODES, key) ? STATE_CODES[key] : "";
};

const paise = (rupees) => Math.round(Number(rupees) * 100);
const half = (x) => Math.round(x); // x is already a number of paise (rounds .5 up)

// items: [{ pricePerPiece, pieces, gstRate }]
// returns amounts in rupees (2 decimals) plus per-line detail.
export const computeGst = ({
  items,
  shippingState,
  sellerState = "Rajasthan",
  isExport = false,
}) => {
  const sellerCode = getStateCode(sellerState);
  const buyerCode = isExport ? "" : getStateCode(shippingState);
  if (!sellerCode) throw new Error(`Unknown seller state: ${sellerState}`);
  if (!isExport && !buyerCode) {
    throw new Error(`Unknown Indian state: ${shippingState}`);
  }
  const intraState = Boolean(sellerCode) && sellerCode === buyerCode;

  let taxable = 0;
  let cgst = 0;
  let sgst = 0;
  let igst = 0;

  const lines = items.map((it) => {
    const rate = Number(it.gstRate);
    if (!ALLOWED_GST_RATES.includes(rate)) {
      throw new Error(`Invalid GST rate: ${it.gstRate}`);
    }
    // extraTaxable = this line's share of shipping (part of the value of supply).
    const lineTaxable =
      paise(it.pricePerPiece) * Number(it.pieces) + paise(it.extraTaxable || 0);
    let c = 0;
    let s = 0;
    let i = 0;
    if (isExport) {
      // zero-rated export under LUT: no tax at all
    } else if (intraState) {
      c = half((lineTaxable * rate) / 200);
      s = half((lineTaxable * rate) / 200);
    } else {
      i = half((lineTaxable * rate) / 100);
    }
    taxable += lineTaxable;
    cgst += c;
    sgst += s;
    igst += i;
    return {
      gstRate: isExport ? 0 : rate,
      taxableValue: lineTaxable / 100,
      cgst: c / 100,
      sgst: s / 100,
      igst: i / 100,
    };
  });

  const totalTax = cgst + sgst + igst;
  const beforeRound = taxable + totalTax;
  const rounded = Math.round(beforeRound / 100) * 100; // nearest rupee (.50 rounds up)
  const roundOff = rounded - beforeRound;

  return {
    isExport,
    intraState,
    placeOfSupplyCode: buyerCode,
    taxableAmount: taxable / 100,
    cgstAmount: cgst / 100,
    sgstAmount: sgst / 100,
    igstAmount: igst / 100,
    totalTax: totalTax / 100,
    roundOff: roundOff / 100,
    totalAmount: rounded / 100, // FINAL PAYABLE amount
    lines,
  };
};

const COUNTRY_CODES = {
  india: "IN",
  "united states": "US",
  usa: "US",
  "united states of america": "US",
  "united kingdom": "GB",
  uk: "GB",
  "united arab emirates": "AE",
  uae: "AE",
  australia: "AU",
  canada: "CA",
  singapore: "SG",
  germany: "DE",
};

const normCountry = (c) =>
  String(c ?? "")
    .toLowerCase()
    .replace(/\./g, "")
    .replace(/\s+/g, " ")
    .trim();

export const isIndiaCountry = (country) => {
  const n = normCountry(country);
  return n === "" || n === "india" || n === "in";
};

// ISO 3166 alpha-2 for common countries; "" when not in the small list.
export const getCountryCode = (country) =>
  COUNTRY_CODES[normCountry(country)] || "";
