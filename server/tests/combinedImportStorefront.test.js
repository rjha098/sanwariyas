// FILE: server/tests/combinedImportStorefront.test.js
// ACTION: NEW
import { expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import {
  MIN_SETS,
  cartMinError,
  imagesForColour,
  lineKeyOf,
  totalSetsOf,
  toOrderItems,
} from "../../client/src/lib/setRules.js";

async function clientSource(path) {
  const file = new URL("../../client/src/" + path, import.meta.url);
  const code = await readFile(file, "utf8");
  return code
    .split(/\r?\n/)
    .filter((s) => !s.trim().startsWith("//"))
    .join("\n");
}

const line = (productId, colour, piecesPerSet, sets = 1) => ({
  productId,
  setId: "A",
  colour,
  sets,
  piecesPerSet,
  pieces: piecesPerSet * sets,
});

it.each([4, 5])("keeps the two-set minimum for a %i-piece set", (pieces) => {
  expect(MIN_SETS).toBe(2);
  const one = line("P", "Red", pieces);
  const two = line("P", "Red", pieces, 2);
  expect(totalSetsOf([one])).toBe(1);
  expect(cartMinError(totalSetsOf([one]))).toMatch(/2 sets/);
  expect(totalSetsOf([two])).toBe(2);
  expect(cartMinError(totalSetsOf([two]))).toBe("");
  expect(toOrderItems([two])).toEqual([
    { productId: "P", setId: "A", colour: "Red", sets: 2 },
  ]);
});

it("preserves mixed colours, mixed products and legacy cart lines", () => {
  const red = line("P", "Red", 4);
  const blue = line("P", "Navy Blue", 4);
  const other = line("Q", "Red", 5);
  const legacy = { productId: "R", pieces: 5 };
  for (const second of [blue, other, legacy]) {
    expect(lineKeyOf(red)).not.toBe(lineKeyOf(second));
    expect(totalSetsOf([red, second])).toBe(2);
    expect(cartMinError(totalSetsOf([red, second]))).toBe("");
  }
  const p = {
    image: "cover",
    images: ["main"],
    colourImages: [
      { colour: "Red", images: ["red"] },
      { colour: "Navy Blue", images: ["navy1", "navy2"] },
    ],
  };
  expect(imagesForColour(p, "  navy  BLUE ")).toEqual(["navy1", "navy2"]);
  expect(imagesForColour(p, "Red")).toEqual(["red"]);
  expect(imagesForColour(p, "Green")).toEqual([]);
  expect(p).toMatchObject({ image: "cover", images: ["main"] });
});

it("wires the shared minimum note to both quantity selectors", async () => {
  const note = await clientSource("components/product/MinimumOrderNote.js");
  expect(note).toContain("Minimum Order: {MIN_SETS} Sets");
  expect(note).toContain("1 set = {piecesPerSet} pieces");
  expect(note).toMatch(/regardless of the number of pieces/i);
  for (const [file, value] of [
    ["SetOrderBox", "set.piecesPerSet"],
    ["AddToCartBox", "SET_SIZE"],
  ]) {
    const src = await clientSource("components/product/" + file + ".js");
    const start = src.indexOf("<MinimumOrderNote piecesPerSet={" + value + "}");
    expect(start).toBeGreaterThan(-1);
    expect(src.indexOf("<input", start)).toBeGreaterThan(start);
  }
});

it.each([
  "app/products/[slug]/page.js",
  "components/shop/ShopProductCard.js",
  "components/ui/ProductCard.js",
  "components/home/FeaturedProductsSection.js",
])("checks JSON-LD escaping in %s", async (path) => {
  const source = await clientSource(path);
  expect(source.match(/dangerouslySetInnerHTML/g)).toHaveLength(1);
  const html = source
    .slice(source.indexOf("dangerouslySetInnerHTML"))
    .split("</script>")[0];
  expect(html).toMatch(/__html:\s*JSON\.stringify\(/);
  expect(html).toContain(').replace(/</g, "\\\\u003c")');
});

it("keeps imported text out of raw HTML in the admin preview and report", async () => {
  for (const name of ["CombinedImportPanel", "CombinedImportReport"]) {
    const code = await clientSource("components/admin/" + name + ".js");
    expect(code).not.toMatch(/dangerouslySetInnerHTML|\.innerHTML\s*=/);
  }
});
