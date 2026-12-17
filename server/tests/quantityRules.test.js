// File ->> Server/tests/quantityRules.tesst.js

import { describe, it, expect } from "vitest";
import { getQuantityError } from "../utils/quantityRules.js";

const rule = { min: 10, step: 5 };

describe("order quantity rule (min 10, multiples of 5)", () => {
  it.each([10, 15, 20, 25, 30, 35, 40, 180])("accepts %i", (q) => {
    expect(getQuantityError(q, rule)).toBeNull();
  });
  it.each([1, 2, 3, 4, 5, 9])("rejects %i as below MOQ", (q) => {
    expect(getQuantityError(q, rule)).toContain("minimum order");
  });
  it.each([11, 12, 13, 14, 16, 23, 26, 31])(
    "rejects %i as not a multiple of 5",
    (q) => {
      expect(getQuantityError(q, rule)).toContain("multiples of 5");
    },
  );
  it("rejects fractions, NaN and non-numbers", () => {
    expect(getQuantityError(10.5, rule)).toContain("whole number");
    expect(getQuantityError(NaN, rule)).toContain("whole number");
    expect(getQuantityError("10", rule)).toContain("whole number");
  });
});
