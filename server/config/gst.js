// FILE: server/config/gst.js
// PURPOSE: GST / LUT settings read from server/.env (lazily, so .env is always used).
//
//   GST_DEFAULT_HSN      fallback HSN for products that have no hsnCode of their own
//   GST_DEFAULT_RATE     fallback GST % for products that have no gstRate of their own
//   GST_SELLER_STATE     seller state (CGST/SGST vs IGST), defaults to Rajasthan
//   INVOICE_PREFIX       prefix of new sequential tax-invoice numbers, defaults to SW
//   LUT_EXPORT_ENABLED   "true" turns on zero-rated LUT exports (keep false until LUT is confirmed)
//   LUT_ARN              LUT application reference number printed on export invoices
//   LUT_VALID_FROM/TO    LUT validity dates, YYYY-MM-DD

import { ALLOWED_GST_RATES } from "../utils/gst.js";

const read = (key) => String(process.env[key] || "").trim();

export const getGstConfig = () => {
  const rawRate = read("GST_DEFAULT_RATE");
  const rate = rawRate === "" ? NaN : Number(rawRate);
  return {
    defaultHsn: read("GST_DEFAULT_HSN"),
    defaultRate: ALLOWED_GST_RATES.includes(rate) ? rate : null,
    sellerState: read("GST_SELLER_STATE") || "Rajasthan",
    invoicePrefix: read("INVOICE_PREFIX") || "SW",
    lutEnabled: read("LUT_EXPORT_ENABLED").toLowerCase() === "true",
    lutArn: read("LUT_ARN"),
    lutValidFrom: read("LUT_VALID_FROM"),
    lutValidTo: read("LUT_VALID_TO"),
  };
};

// LUT export is allowed only when switched on AND ARN + validity dates are set AND today is inside them.
export const isLutActive = (at = new Date()) => {
  const c = getGstConfig();
  if (!c.lutEnabled || !c.lutArn || !c.lutValidFrom || !c.lutValidTo)
    return false;
  for (const value of [c.lutValidFrom, c.lutValidTo]) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(value + "T00:00:00Z");
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) return false;
  }
  const day = new Date(at.getTime() + 5.5 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
  return day >= c.lutValidFrom && day <= c.lutValidTo;
};

export const LUT_DECLARATION =
  "SUPPLY MEANT FOR EXPORT UNDER LUT WITHOUT PAYMENT OF IGST";
