// FILE: server/controllers/legacyImportRetirement.js
// Mount only on the retired import actions, after the current access checks.
// These responses do not read upload data or start an import job.

function sendRetired(res, code, message) {
  res.setHeader("Cache-Control", "no-store");
  return res.status(410).json({
    success: false,
    code,
    message,
    replacementPage: "/operations-center/products",
  });
}

export function retiredProductCsvImport(_req, res) {
  return sendRetired(
    res,
    "PRODUCT_CSV_ZIP_RETIRED",
    "The product CSV and ZIP importer has been retired. Open Products > Combined Import and download the Excel template. The separate stock-only CSV tool is still available.",
  );
}

export function retiredTwoSheetImport(_req, res) {
  return sendRetired(
    res,
    "TWO_SHEET_INVENTORY_RETIRED",
    "The two-sheet colour inventory importer has been retired. Open Products > Combined Import and use the Excel template with one row per colour.",
  );
}
