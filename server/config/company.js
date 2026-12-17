// FILE: server/config/company.js
// PURPOSE: Business details printed in the invoice header. Everything comes from
// environment variables (server/.env) so the legal name / GSTIN can be confirmed and
// changed without touching code. Any value that is not set is simply left out of the PDF.
//
//   COMPANY_TRADE_NAME   brand name, defaults to SANWARIYAS
//   COMPANY_LEGAL_NAME   legal name exactly as on the GST certificate
//   COMPANY_GSTIN        GSTIN
//   COMPANY_ADDRESS      address lines separated by |
//   COMPANY_PHONES       phone numbers separated by commas
//   COMPANY_EMAIL        contact email

const read = (key) => String(process.env[key] || "").trim();
const split = (value, sep) =>
  value
    .split(sep)
    .map((s) => s.trim())
    .filter(Boolean);

export const getCompanyDetails = () => ({
  tradeName: read("COMPANY_TRADE_NAME") || "SANWARIYAS",
  legalName: read("COMPANY_LEGAL_NAME"),
  gstin: read("COMPANY_GSTIN"),
  addressLines: split(read("COMPANY_ADDRESS"), "|"),
  phones: split(read("COMPANY_PHONES"), ","),
  email: read("COMPANY_EMAIL"),
});