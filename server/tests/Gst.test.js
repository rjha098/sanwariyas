// File server/tests/Gst.test.js

import { describe, it, expect } from "vitest";
import {
  computeGst,
  getStateCode,
  getCountryCode,
  isIndiaCountry,
} from "../utils/gst.js";

// 10 pieces x Rs.749 = Rs.7490.00 taxable, 5% GST
const items = [{ pricePerPiece: 749, pieces: 10, gstRate: 5 }];

describe("GST calculation", () => {
  it("Rajasthan: CGST + SGST, round off +0.50, total 7865.00", () => {
    const r = computeGst({ items, shippingState: "Rajasthan" });
    expect(r.intraState).toBe(true);
    expect(r.taxableAmount).toBe(7490);
    expect(r.cgstAmount).toBe(187.25);
    expect(r.sgstAmount).toBe(187.25);
    expect(r.igstAmount).toBe(0);
    expect(r.roundOff).toBe(0.5);
    expect(r.totalAmount).toBe(7865);
  });
  it("Other state: IGST 374.50, total 7865.00", () => {
    const r = computeGst({ items, shippingState: "Gujarat" });
    expect(r.intraState).toBe(false);
    expect(r.igstAmount).toBe(374.5);
    expect(r.cgstAmount).toBe(0);
    expect(r.sgstAmount).toBe(0);
    expect(r.totalAmount).toBe(7865);
  });
  it("unknown Indian state is rejected, never silently IGST", () => {
    expect(() => computeGst({ items, shippingState: "New York" })).toThrow(
      "Unknown Indian state",
    );
    expect(() => computeGst({ items, shippingState: "" })).toThrow(
      "Unknown Indian state",
    );
  });
  it("export under LUT: zero tax, no state needed, total = taxable", () => {
    const r = computeGst({ items, shippingState: "", isExport: true });
    expect(r.isExport).toBe(true);
    expect(r.cgstAmount).toBe(0);
    expect(r.sgstAmount).toBe(0);
    expect(r.igstAmount).toBe(0);
    expect(r.totalTax).toBe(0);
    expect(r.totalAmount).toBe(7490);
    expect(r.lines[0].gstRate).toBe(0);
  });
  it("country helpers", () => {
    expect(isIndiaCountry("India")).toBe(true);
    expect(isIndiaCountry(" india ")).toBe(true);
    expect(isIndiaCountry("United States")).toBe(false);
    expect(getCountryCode("USA")).toBe("US");
    expect(getCountryCode("U.A.E")).toBe("AE");
    expect(getCountryCode("Narnia")).toBe("");
  });
  it("round off can be negative (rounds down below .50)", () => {
    const r = computeGst({
      items: [{ pricePerPiece: 100.1, pieces: 10, gstRate: 5 }],
      shippingState: "Gujarat",
    });
    // taxable 1001.00 + igst 50.05 = 1051.05 -> 1051.00, roundOff -0.05
    expect(r.totalAmount).toBe(1051);
    expect(r.roundOff).toBe(-0.05);
  });
  it("0% rate adds no tax; mixed rates are summed per line", () => {
    const z = computeGst({
      items: [{ pricePerPiece: 100, pieces: 10, gstRate: 0 }],
      shippingState: "Rajasthan",
    });
    expect(z.totalTax).toBe(0);
    expect(z.totalAmount).toBe(1000);
    const m = computeGst({
      items: [
        { pricePerPiece: 100, pieces: 10, gstRate: 5 },
        { pricePerPiece: 200, pieces: 10, gstRate: 12 },
      ],
      shippingState: "Gujarat",
    });
    expect(m.igstAmount).toBe(290); // 50 + 240
    expect(m.totalAmount).toBe(3290);
  });
  it("rejects a GST rate that is not allowed", () => {
    let msg = "";
    try {
      computeGst({
        items: [{ pricePerPiece: 100, pieces: 10, gstRate: 7 }],
        shippingState: "Rajasthan",
      });
    } catch (e) {
      msg = e.message;
    }
    expect(msg).toContain("Invalid GST rate");
  });
  it("state codes", () => {
    expect(getStateCode("Rajasthan")).toBe("08");
    expect(getStateCode("  rajasthan ")).toBe("08");
    expect(getStateCode("Gujarat")).toBe("24");
    expect(getStateCode("Maharashtra")).toBe("27");
    expect(getStateCode("Delhi")).toBe("07");
    expect(getStateCode("Jammu & Kashmir")).toBe("01");
    expect(getStateCode("Narnia")).toBe("");
  });
});
describe("bulk import HSN / GST columns", () => {
  const base = {
    sku: "A1",
    name: "N",
    description: "D",
    price: "100",
    category: "c",
    image: "a.jpg",
  };
  it("accepts valid values, aliases and a % sign", async () => {
    const { validateRow, canonicalHeader } =
      await import("../utils/bulkImportRules.js");
    expect(canonicalHeader("HSN")).toBe("hsnCode");
    expect(canonicalHeader("GST Rate")).toBe("gstRate");
    const r = validateRow({ ...base, hsnCode: "621142", gstRate: "5%" });
    expect(r.data.hsnCode).toBe("621142");
    expect(r.data.gstRate).toBe(5);
  });
  it("blank columns leave the fields unset; bad values are errors", async () => {
    const { validateRow } = await import("../utils/bulkImportRules.js");
    const blank = validateRow({ ...base, hsnCode: "", gstRate: "" });
    expect(blank.data.hsnCode).toBeUndefined();
    expect(blank.data.gstRate).toBeUndefined();
    const bad = validateRow({ ...base, hsnCode: "12", gstRate: "7" });
    expect(bad.errors.join(" ")).toContain("hsnCode");
    expect(bad.errors.join(" ")).toContain("gstRate");
  });
});
