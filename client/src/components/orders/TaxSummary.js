// FILE: client/src/components/orders/TaxSummary.js
// PURPOSE: GST rows (taxable amount, CGST/SGST/IGST, round off) from an order's saved tax
// snapshot, or from the checkout quote. Renders nothing for orders placed before GST existed.

const fmt = (n) =>
  `₹${Number(n || 0).toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

export default function TaxSummary({ tax, showExport = false }) {
  if (!tax || !tax.treatment) return null;
  const isExport = tax.treatment === "export_lut";
  const rows = [
    [
      Number(tax.shippingAmount) > 0 ? "Taxable amount (goods + shipping)" : "Taxable amount",
      fmt(tax.taxableAmount),
    ],
  ];
  if (isExport) {
    rows.push(["IGST (export under LUT)", "Nil"]);
  } else if (Number(tax.igstAmount) > 0) {
    rows.push(["IGST", fmt(tax.igstAmount)]);
  } else if (Number(tax.cgstAmount) > 0 || Number(tax.sgstAmount) > 0) {
    rows.push(["CGST", fmt(tax.cgstAmount)], ["SGST", fmt(tax.sgstAmount)]);
  }
  rows.push(["Total GST", fmt(tax.totalTax)]);
  if (Number(tax.roundOff)) {
    rows.push([
      "Round off",
      `${Number(tax.roundOff) < 0 ? "-" : "+"}${fmt(Math.abs(tax.roundOff))}`,
    ]);
  }

  return (
    <div className="font-sans text-[13px] space-y-1.5 py-3 my-2 border-y border-dashed border-current/15">
      {rows.map(([label, value]) => (
        <div key={label} className="flex justify-between">
          <span className="opacity-70">{label}</span>
          <span>{value}</span>
        </div>
      ))}
      {showExport && (
        <div className="pt-2 mt-1 border-t border-current/10 space-y-1">
          <div className="flex justify-between">
            <span className="opacity-70">Customer country</span>
            <span>
              {tax.customerCountry}
              {tax.customerCountryCode ? ` (${tax.customerCountryCode})` : ""}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="opacity-70">Place of supply</span>
            <span>
              {isExport
                ? `Outside India (${tax.placeOfSupply})`
                : `${tax.placeOfSupply}${tax.placeOfSupplyCode ? ` (${tax.placeOfSupplyCode})` : ""}`}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="opacity-70">Tax treatment</span>
            <span>
              {isExport ? "Zero-rated export under LUT" : "Domestic GST"}
            </span>
          </div>
          {isExport && tax.lutArn && (
            <div className="flex justify-between">
              <span className="opacity-70">LUT ARN</span>
              <span>{tax.lutArn}</span>
            </div>
          )}
          {tax.sellerGstin && (
            <div className="flex justify-between">
              <span className="opacity-70">Seller GSTIN</span>
              <span>{tax.sellerGstin}</span>
            </div>
          )}
          {tax.usedDefaultTaxConfig && (
            <p className="text-amber-700">
              Default (demo) HSN / GST rate was used for at least one product.
            </p>
          )}
        </div>
      )}
    </div>
  );
}