// FILE: server/tests/combinedImport.test.js
// ACTION: NEW
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { validateComposition } from "../utils/setRules.js";
import {
  assignSetIds, checkImageReferences, cleanText, parseImageNames,
  parseSetPattern, parseSets, setIdAt,
} from "../utils/combinedImportRules.js";
import { parseCombinedWorkbook, readImportSheet } from "../utils/combinedImportWorkbook.js";
import { buildCombinedPlan } from "../utils/combinedImportPlan.js";

const four = "M1-L1-XL1-XXL1";
const five = "M1-L1-XL1-XXL1-XXXL1";
const headers = [
  "SKU", "Product Name", "Description", "Price", "Category",
  "Colour", "Set Pattern", "Sets", "Image File",
];
const row = (sku = "SW-1", colour = "Red", pattern = four, qty = 10, photo = "red.jpg") =>
  [sku, "Suit", "Cotton suit", 749, "Suits", colour, pattern, qty, photo];
const more = (sku, colour, pattern = four, qty = 5, photo = "") =>
  [sku, "", "", "", "", colour, pattern, qty, photo];

function book(rows = [row()], columns = headers, name = "Import") {
  const wb = new ExcelJS.Workbook();
  const sheet = wb.addWorksheet(name);
  sheet.addRow(columns);
  for (const r of rows) sheet.addRow(r);
  return wb;
}

function plan(rows, options = {}, columns = headers) {
  const parsed = readImportSheet(book(rows, columns));
  return buildCombinedPlan(parsed, { entries: ["red.jpg", "blue.jpg"], ...options });
}

const errors = g => g.rows.flatMap(r => r.errors).join(" ");
const current = () => ({
  sku: "SW-1", slug: "saved-suit", price: 749, name: "Suit",
  category: "Suits", description: "Cotton suit", image: "saved.webp",
  images: ["detail.webp"], lowStockSets: 7, lowStockThreshold: 5,
  setConfigs: [{
    setId: "A", sizes: parseSetPattern(four).sizes, piecesPerSet: 4,
    colours: [{ colour: "Red", availableSets: 10 }, { colour: "Blue", availableSets: 7 }],
  }],
  colourImages: [{ colour: "Red", images: ["previous.webp"] }],
});
const update = (options = {}) => ({ mode: "update", products: [current()], ...options });

describe("new importer size and quantity rules", () => {
  it.each([four, five, "L1-XL1-XXL1-XXXL1", "XS1-S1-M1-L1",
    "2XL1-3XL1-4XL1-FREE1", "32 1-34 1-36 1-38 1"])("accepts %s", text => {
    const p = parseSetPattern(text);
    expect(p.piecesPerSet).toBe(text.split("-").length);
    expect(p.sizes.every(s => s.qty === 1)).toBe(true);
  });
  it.each(["M1-L1-XL2-XXL1", "M1-L1-XL11-XXL1", "M1-L1-XL0-XXL1",
    "M1-L1-XL1-m1", "M1-L1-XL1", "S1-M1-L1-XL1-XXL1-XXXL1",
    "M-L1-XL1-XXL1", "M1-L1--XL1-XXL1", "1-L1-XL1-XXL1", "M1-L1-XL1-XXL1.1",
    "M1-L1-XL01-XXL1", ""])("rejects %s", value => {
    expect(() => parseSetPattern(value)).toThrow();
  });
  it("preserves display order but ignores it for identity", () => {
    const a = parseSetPattern(" xxl1 - xl1 - L1 - m1 ");
    expect(a.key).toBe(parseSetPattern(four).key);
    expect(a.sizes.map(s => s.size)).toEqual(["XXL", "XL", "L", "M"]);
  });
  it("does not narrow application-wide rules or reuse an older repeated quantity", () => {
    const legacy = validateComposition(["M", "L", "XL", "XXL"].map(size =>
      ({ size, qty: size === "XL" ? 2 : 1 })));
    expect(legacy.errors).toEqual([]);
    const old = { setId: "A", ...legacy };
    const ids = assignSetIds([{ row: 2, pattern: parseSetPattern(five) }], [old]);
    expect([...ids.values()]).toEqual(["B"]);
  });
  it("honours configured totals through the existing validator", () => {
    const previous = process.env.SET_PIECES_ALLOWED;
    try {
      process.env.SET_PIECES_ALLOWED = "3";
      expect(parseSetPattern("M1-L1-XL1").piecesPerSet).toBe(3);
      expect(() => parseSetPattern(four)).toThrow();
      expect(() => parseSetPattern("M1-L2")).toThrow();
    } finally {
      if (previous === undefined) delete process.env.SET_PIECES_ALLOWED;
      else process.env.SET_PIECES_ALLOWED = previous;
    }
  });
  it("keeps zero, whole decimals and thousands separators", () => {
    expect([0, "10.0", "1,250"].map(parseSets)).toEqual([0, 10, 1250]);
  });
  it.each(["", "-1", 10.5, "1,2", "0x10", "1e2", "9007199254740992"])(
    "rejects invalid Sets %s", n => expect(() => parseSets(n)).toThrow());
  it("normalizes text without executing it", () => {
    expect(cleanText("\uFEFF  Cafe\u0301\u00a0  Ro\u200Bse ")).toBe("Café Rose");
    for (const text of ["A\u0000B", "a\uFFFD", "\uD800", "\u202Ered", "x".repeat(32768)]) {
      expect(() => cleanText(text)).toThrow();
    }
  });
});

describe("deterministic IDs", () => {
  it("uses the earliest Excel row and skips reserved and active IDs", () => {
    const a = parseSetPattern(four);
    const b = parseSetPattern(five);
    const c = parseSetPattern("S1-M1-L1-XL1");
    const ids = assignSetIds([{ row: 9, pattern: a }, { row: 2, pattern: b },
      { row: 3, pattern: c }, { row: 6, pattern: b }],
      [{ setId: "C", sizes: [...c.sizes].reverse() }], [" a ", "B", "d"]);
    expect([...ids.entries()]).toEqual([[b.key, "E"], [c.key, "C"], [a.key, "F"]]);
  });
  it("allocates AA after Z, then AB, AC and beyond", () => {
    expect([0, 25, 26, 27, 28, 51, 52, 701, 702].map(setIdAt))
      .toEqual(["A", "Z", "AA", "AB", "AC", "AZ", "BA", "ZZ", "AAA"]);
    const pattern = parseSetPattern(four);
    expect(assignSetIds([{ row: 2, pattern }], [],
      Array.from({ length: 26 }, (_, i) => setIdAt(i))).get(pattern.key)).toBe("AA");
  });
  it("rejects ambiguous existing patterns", () => {
    const product = current();
    product.setConfigs.push({ ...product.setConfigs[0], setId: "B" });
    const [g] = plan([row()], update({ products: [product] })).groups;
    expect(errors(g)).toMatch(/Multiple active sets/);
    expect(g.changes).toBeNull();
  });
});

describe("Excel structure and values", () => {
  it("maps reordered aliases, preserves row numbers and reports hidden data", () => {
    const wb = book([[], ["red.jpg", 0, four, "red", "Suits", 99, "D", "Top", "AA", "x"]],
      ["Image Files", "Available Sets", "set_pattern", "Color", "Category",
        "Wholesale Price", "Description", "Title", "Style Code", "Extra"], " im_port ");
    const s = wb.worksheets[0];
    s.state = "veryHidden";
    s.getRow(3).hidden = true;
    const parsed = readImportSheet(wb);
    expect(parsed.rows[0]).toMatchObject({ row: 3, values: { sku: "AA", sets: "0" } });
    expect(parsed.hiddenRows).toEqual([3]);
    expect(parsed.warnings).toHaveLength(2);
    expect(parsed.info[0]).toMatch(/Extra/);
  });
  it("rejects missing and duplicate headers, missing or ambiguous sheets and empty workbooks", () => {
    expect(() => readImportSheet(book([], headers, "Products"))).toThrow(/Import/);
    const ambiguous = book();
    ambiguous.addWorksheet("Im_port");
    expect(() => readImportSheet(ambiguous)).toThrow(/exactly one/);
    expect(() => readImportSheet(book([], headers.slice(0, 5)))).toThrow(/Colour.*Sets.*Image File/);
    expect(() => readImportSheet(book([row()], [...headers, "Color"]))).toThrow(/Duplicate/);
    expect(() => readImportSheet(book([]))).toThrow(/no product/);
    expect(() => readImportSheet(book([row(), row("B")]), 1)).toThrow(/exceeds 1/);
  });
  it("reads XLSX cached zero, cached text and hidden rows without evaluating formulas", async () => {
    const wb = book();
    const s = wb.worksheets[0];
    s.getRow(2).hidden = true;
    s.getCell("H2").value = { formula: "42+1", result: 0 };
    s.getCell("C2").value = { formula: '"ignored"', result: "Cached" };
    const parsed = await parseCombinedWorkbook(await wb.xlsx.writeBuffer());
    expect(parsed.rows[0].values).toMatchObject({ sets: "0", description: "Cached" });
    expect(parsed.rows[0].warnings).toHaveLength(2);
    expect(parsed.hiddenRows).toEqual([2]);
  });
  it("rejects uncached formulas, error values, dates, merged cells and misplaced booleans", () => {
    const wb = book([row(), more("SW-1", "Blue")]);
    const s = wb.worksheets[0];
    s.getCell("H2").value = { formula: "1+2" };
    s.getCell("C2").value = { error: "#REF!" };
    s.getCell("D2").value = new Date();
    s.getCell("F2").value = true;
    s.mergeCells("G2:G3");
    const parsed = readImportSheet(wb);
    expect(parsed.rows[0].errors).toHaveLength(5);
    expect(parsed.rows[0].errors.join(" ")).toMatch(/no cached/);
    expect(buildCombinedPlan(parsed).groups[0].changes).toBeNull();
  });
  it("retains plain text and rich text without following links", () => {
    const wb = book();
    const s = wb.worksheets[0];
    s.getCell("B2").value = { richText: [{ text: "Cotton " }, { text: "Suit" }] };
    s.getCell("C2").value = "=1+2 <b>literal</b>";
    const [g] = buildCombinedPlan(readImportSheet(wb), { entries: ["red.jpg"] }).groups;
    expect(g.changes.fields).toMatchObject({ name: "Cotton Suit", description: "=1+2 <b>literal</b>" });
  });
  it("rejects corrupt, over-limit or invalid XLSX data with safe messages", async () => {
    const input = await book().xlsx.writeBuffer();
    await expect(parseCombinedWorkbook(Buffer.from("csv"))).rejects.toThrow(/xlsx/);
    await expect(parseCombinedWorkbook(input.subarray(0, 60))).rejects.toThrow(/workbook/i);
    await expect(parseCombinedWorkbook(input, { maxBytes: 8 })).rejects.toThrow(/file size/);
    await expect(parseCombinedWorkbook(input, { maxExpandedBytes: 32 })).rejects.toThrow(/expansion/);
    await expect(parseCombinedWorkbook(input, { maxEntries: 1 })).rejects.toThrow(/Too many/);
    await expect(parseCombinedWorkbook(input, { maxRows: 0 })).rejects.toThrow(/Invalid/);
  });
});


describe("SKU validation and input semantics", () => {
  it("groups interleaved rows, assigns first-seen IDs and isolates a bad SKU", () => {
    const p = plan([
      row(" sw-01 ", "Red", five), row("bad"), [],
      more("SW-01", "Blue", four, 5), more("BAD", " red ", five, 1),
      more("SW-01", "Green", "XXL1-XL1-L1-M1-XXXL1", 0),
    ]);
    const [good, bad] = p.groups;
    expect(good.rowNumbers).toEqual([2, 5, 7]);
    expect(good.changes.stockChanges.map(x => x.setId)).toEqual(["A", "B", "A"]);
    expect(good.changes.totalPieces).toBe(70);
    expect(bad.status).toBe("rejected-SKU-group");
    expect(bad.rowNumbers).toEqual([3, 6]);
    expect(bad.changes).toBeNull();
    expect(errors(bad)).toMatch(/rows 3 and 6/);
    expect(p.totals.products).toBe(1);
  });
  it("reports missing first details and later conflicting values with their row numbers", () => {
    const a = row();
    a[1] = "";
    const b = row("SW-1", "Pink");
    b[3] = 900;
    const [g] = plan([a, [], b]).groups;
    expect(errors(g)).toMatch(/first SKU row \(row 2\)/);
    expect(errors(g)).toMatch(/Conflicting price on rows 2 and 4/);
    expect(g.changes).toBeNull();
  });
  it("requires SKU, colour, pattern and sets and rejects invalid SKUs and long colours", () => {
    for (const index of [0, 5, 6, 7]) {
      const data = row();
      data[index] = "  ";
      expect(plan([data]).groups[0].changes).toBeNull();
    }
    expect(errors(plan([row("a b")]).groups[0])).toMatch(/sku may only/);
    expect(errors(plan([row("A", "z".repeat(41))]).groups[0])).toMatch(/40/);
  });
  it("normalizes composed text and flags duplicate colours across different patterns", () => {
    const [g] = plan([row("Sku", "Rose\u00A0Café"), more("SKU", "rose  Cafe\u0301", five)]).groups;
    expect(errors(g)).toMatch(/Duplicate colour/);
  });
  it("treats an unidentifiable SKU separately and fails the known group for invalid cell text", () => {
    const p = plan([row("A"), row(""), more("A", "Bad\u0001Colour"), row("B")]);
    expect(p.groups.map(g => g.status)).toEqual(["rejected-SKU-group", "rejected-SKU-group", "will-create"]);
    expect(p.groups[0].rowNumbers).toEqual([2, 4]);
  });
  it("keeps missing and blank fields, and applies supplied zero and false", () => {
    const product = current();
    const before = structuredClone(product);
    const r = more("sw-1", "RED", four, 0);
    r[2] = "   ";
    const [g] = plan([[...r, 0, false, " "]], update({ products: [product], overwriteStock: true }),
      [...headers, "Low Stock Threshold", "Is Available", "Slug"]).groups;
    expect(g.changes.fields).toEqual({ lowStockThreshold: 0, isAvailable: false });
    expect(g.changes.stockChanges[0]).toMatchObject({ colour: "Red", after: 0, before: 10 });
    expect(g.changes.totalPieces).toBe(28);
    expect(g.changes.productImages).toBeNull();
    expect(product).toEqual(before);
  });
  it("reuses the product validator for every optional field and keeps per-piece price", () => {
    const columns = [...headers, "Original Price", "Short Description", "Tags", "Fabric",
      "Occasion", "HSN Code", "GST Rate", "Low Stock Threshold", "Is Available",
      "Is Featured", "Slug", "Meta Title", "Meta Description"];
    const data = [...row(), 799, "Light", "new,red|new", "Cotton", "Party", "0012",
      "12%", 6, "yes", false, "Style One", "Title", "Meta"];
    const [g] = plan([data], {}, columns).groups;
    expect(g.changes.fields).toMatchObject({
      price: 749, originalPrice: 799, shortDescription: "Light", tags: ["new", "red"],
      fabric: "Cotton", occasion: "Party", hsnCode: "0012", gstRate: 12, lowStockThreshold: 6,
      isAvailable: true, isFeatured: false, slug: "style-one", metaTitle: "Title", metaDescription: "Meta",
    });
    for (const [index, value] of [[9, 500], [14, "12"], [15, 17], [16, -1], [17, "maybe"]]) {
      const invalid = [...data];
      invalid[index] = value;
      expect(plan([invalid], {}, columns).groups[0].changes).toBeNull();
    }
  });
  it("checks supplied price against the stored original price", () => {
    const r = more("SW-1", "Red");
    r[3] = "Rs. 1,000";
    const [g] = plan([r], update({ products: [{ ...current(), originalPrice: 800 }] })).groups;
    expect(errors(g)).toMatch(/originalPrice/);
  });
  it("detects normalized saved SKU conflicts, existing SKU in create mode and slug collisions", () => {
    const saved = { ...current(), sku: " sw-1 " };
    expect(errors(plan([row()], { products: [saved] }).groups[0])).toMatch(/already exists/);
    expect(errors(plan([row()], update({ products: [saved, current()] })).groups[0])).toMatch(/Multiple saved/);
    const columns = [...headers, "Slug"];
    const p = plan([[...row("A"), "My Dress"], [...row("B"), "my-dress"], [...row("C"), "taken"]],
      { products: [{ slug: "taken" }] }, columns);
    expect(p.groups.every(g => g.changes === null && /Slug/.test(errors(g)))).toBe(true);
  });
  it("keeps a legacy product unchanged, and flags active holds or stale snapshots", () => {
    for (const options of [
      { products: [{ ...current(), setConfigs: [] }] },
      { activeReservations: ["sw-1 "], overwriteStock: true },
      { changedSkus: ["SW-1"] },
    ]) {
      const [g] = plan([more("SW-1", "Red", four, 1)], update(options)).groups;
      expect(g.status).toBe("skipped-conflict");
      expect(g.changes).toBeNull();
      expect(g.conflicts.length).toBeGreaterThan(0);
    }
  });
  it("rejects coercion of overwrite flags, invalid mode and duplicate row numbers", () => {
    expect(() => plan([row()], update({ overwriteStock: "false" }))).toThrow();
    expect(() => plan([row()], { mode: "upsert" })).toThrow();
    const parsed = readImportSheet(book());
    parsed.rows.push(parsed.rows[0]);
    expect(() => buildCombinedPlan(parsed)).toThrow(/row number/);
  });
});

describe("independent stock and image effects", () => {
  it.each([[false, false], [true, false], [false, true], [true, true]])(
    "stock %s, images %s", (overwriteStock, replaceImages) => {
      const product = current();
      product.setConfigs[0].colours.push(...["White", "Pink", "Black"].map(colour =>
        ({ colour, availableSets: 1 })));
      const before = structuredClone(product);
      const [g] = plan([more("SW-1", "RED", four, 4, "red.jpg"), more("SW-1", "BLUE", four, 2)],
        update({ products: [product], overwriteStock, replaceImages })).groups;
      expect(g.changes.stockChanges.map(s => s.after)).toEqual(overwriteStock ? [4, 2] : [10, 7]);
      expect(g.changes.omitted).toBe(3);
      expect(g.changes.totalPieces).toBe(overwriteStock ? 36 : 80);
      expect(g.changes.imageChanges.map(i => i.action)).toEqual([replaceImages ? "replace" : "preserve", "preserve"]);
      expect(g.changes.productImages).toBeNull();
      expect(product).toEqual(before);
    });
  it("adds initial stock to a new colour with both switches off", () => {
    const [g] = plan([more("SW-1", "Green", four, 3, "blue.jpg")], update()).groups;
    expect(g.changes.stockChanges[0]).toMatchObject({ action: "add", before: null, after: 3 });
    expect(g.changes.imageChanges[0].action).toBe("add");
    expect(g.changes.totalPieces).toBe(80);
  });
  it("preserves existing Red A when adding Red B and shares its gallery", () => {
    const product = current();
    product.setConfigs[0].colours.pop();
    const [g] = plan([more("SW-1", "red", five, 5, "red.jpg")],
      update({ products: [product], overwriteStock: true })).groups;
    expect(g.changes.stockChanges[0]).toMatchObject({ setId: "B", after: 5, action: "add" });
    expect(g.changes.totalPieces).toBe(65);
    expect(g.changes.imageChanges[0].action).toBe("preserve");
    expect(g.rows[0].warnings.join(" ")).toMatch(/New pattern/);
    expect(product.setConfigs[0].colours[0].availableSets).toBe(10);
  });
  it("skips historical IDs even when the supplied SKU has different casing", () => {
    const [g] = plan([row()], { reservedIdsBySku: new Map([["sw-1 ", ["A", "B"]]]) }).groups;
    expect(g.changes.newSets[0].setId).toBe("C");
  });
  it("keeps existing photos if all cells are blank and rejects a new SKU with no photo", () => {
    const data = row("SW-1", "Red", four, 10, "");
    expect(plan([data], update({ replaceImages: true })).groups[0].status).toBe("unchanged");
    expect(errors(plan([data]).groups[0])).toMatch(/at least one/);
  });
  it("takes the first eligible photo and up to four other colour covers in row order", () => {
    const photos = ["a.jpg", "b.jpg", "c.jpg", "d.jpg", "e.jpg", "f.jpg"];
    const rows = [row("A", "None", four, 0, ""), ...photos.map((name, i) =>
      more("A", `Colour ${i}`, four, 2, i === 0 ? "a.jpg|b.jpg" : name))];
    const [g] = plan(rows, { entries: photos }).groups;
    expect(g.changes.productImages).toEqual({ main: "a.jpg", gallery: photos.slice(1, 5) });
    expect(g.changes.imageChanges[1].imageNames).toEqual(["a.jpg", "b.jpg"]);
    expect(g.rows[0].warnings.length).toBeGreaterThan(0);
  });
});

describe("image filename checks without opening an image archive", () => {
  it("reports all conflicting paths and row numbers while unused duplicates only warn", () => {
    const entries = ["red/1.jpg", "blue/1.JPG", "a/x.jpg", "B/X.jpg", "red.jpg"];
    const result = plan([row("A", "Red", four, 10, "1.jpg"), row("B"),
      more("A", "Blue", four, 5, "1.JPG"), row("C", "Blue", five, 1, "1.jpg")], { entries });
    expect(result.groups.map(g => g.status)).toEqual(["rejected-SKU-group", "will-create", "rejected-SKU-group"]);
    expect(result.imageIssues).toMatchObject([
      { level: "error", paths: entries.slice(0, 2), rows: [2, 4, 5] },
      { level: "warning", paths: entries.slice(2, 4), rows: [] },
    ]);
  });
  it("rejects missing and oversized images, empty separators, duplicates and unsupported types", () => {
    const p = plan([row("A"), row("B", "Blue", five, 10, "blue.jpg")],
      { entries: [{ path: "red.jpg", uncompressedSize: 30 * 1024 ** 2 + 1 }] });
    expect(errors(p.groups[0])).toMatch(/30 MB/);
    expect(errors(p.groups[1])).toMatch(/not found/);
    for (const text of ["red.jpg|RED.jpg", "red.jpg||x.jpg", "bad.exe", "a.jpg|", "../red.jpg"]) {
      expect(() => parseImageNames(text)).toThrow();
    }
    const eight = Array.from({ length: 8 }, (_, i) => `${i}.jpg`).join("|");
    expect(parseImageNames(eight)).toHaveLength(8);
    expect(() => parseImageNames(eight + "|ninth.jpg")).toThrow(/8 images/);
  });
  it("rejects unsafe archive paths before basename matching", () => {
    for (const path of ["/red.jpg", "../red.jpg", "C:/red.jpg", "a\\red.jpg", "a/../red.jpg"]) {
      expect(() => checkImageReferences([path], [])).toThrow(/Unsafe/);
    }
  });
});

describe("acceptance samples", () => {
  it("reconciles revised section 7A without repeated quantities", () => {
    const p = plan([row("SW-001", "Red", five), ...["Green", "Blue", "Pink"].map(c =>
      more("SW-001", c, five, 10, "blue.jpg")), row("SW-002", "Maroon", four, 15),
    more("SW-002", "Black", four, 8, "red.jpg"), row("SW-003", "Yellow", "M1-L1-XXL1-XXXL1", 12)]);
    expect(p.groups.map(g => g.changes.totalPieces)).toEqual([200, 92, 48]);
    expect(p.totals).toMatchObject({ products: 3, sets: 75, pieces: 340 });
  });
  it("reads the revised five-product workbook and matches the expected ZIP manifest", async () => {
    const bytes = await readFile(new URL("./fixtures/combined-import-sample.xlsx", import.meta.url));
    const parsed = await parseCombinedWorkbook(bytes);
    const colours = [
      { red: 3, green: 2, blue: 1, pink: 4 }, { maroon: 2, black: 1, "navy-blue": 2 },
      { yellow: 2, wine: 1 }, { mint: 1, peach: 2 }, { orange: 1, teal: 1 },
    ];
    const entries = colours.flatMap((counts, i) => Object.entries(counts).flatMap(([c, n]) =>
      Array.from({ length: n }, (_, j) => `sw-${1001 + i}-${c}-${j + 1}.jpg`)));
    const p = buildCombinedPlan(parsed, { entries });
    expect(p.imageIssues).toEqual([]);
    expect(p.groups.map(g => g.changes.totalPieces)).toEqual([225, 142, 72, 80, 170]);
    expect(p.totals).toEqual({ products: 5, newConfigurations: 6, colourRows: 13,
      sets: 150, pieces: 689, imageReferences: 23 });
    const used = p.groups.flatMap(g => g.changes.imageChanges.flatMap(i => i.imageNames));
    expect([...used].sort()).toEqual(entries.sort());
  });
});


describe("review boundaries", () => {
  it("ignores safe directory metadata and rejects unsafe or unsupported entries", () => {
    const files = [{ type: "Directory", path: "items/" }, { type: "File", path: "items/Red.jpg" }];
    expect(plan([row()], { entries: files }).groups[0].status).toBe("will-create");
    expect(() => checkImageReferences([{ type: "Directory", path: "../" }], [])).toThrow();
    expect(() => checkImageReferences([{ type: "Link", path: "img.jpg" }], [])).toThrow();
  });
  it("rejects a new SKU with any missing required detail, even in update mode", () => {
    for (const field of [1, 2, 3, 4]) {
      const item = row();
      item[field] = "";
      expect(plan([item], { mode: "update" }).groups[0].status).toBe("rejected-SKU-group");
    }
  });
  it("reuses a non-sequential live ID and preserves the existing display order", () => {
    const product = current();
    product.setConfigs[0].setId = "D";
    const g = plan([more("SW-1", "rED", "XL1-L1-XXL1-M1", 4)],
      update({ products: [product] })).groups[0];
    expect(g.changes.stockChanges[0]).toMatchObject({ setId: "D", before: 10, after: 10 });
    expect(g.changes.newSets).toEqual([]);
    expect(product.setConfigs[0].sizes[0].size).toBe("M");
  });
  it("ignores a standalone Stock column and cannot create an unsafe piece total", () => {
    const p = plan([[...row(), 9999999]], {}, [...headers, "Stock"]);
    expect(p.totals.pieces).toBe(40);
    expect(p.groups[0].changes.fields).not.toHaveProperty("stock");
    expect(p.info).toHaveLength(1);
    expect(plan([row("SW-1", "Red", four, Number.MAX_SAFE_INTEGER)]).groups[0].changes).toBeNull();
  });
  it("keeps an update supplied as numeric zero even with a zero cached formula on another row", () => {
    const item = more("SW-1", "Red");
    item[3] = 0;
    const other = more("SW-1", "Blue");
    other[7] = { formula: "10-10", result: 0 };
    const parsed = readImportSheet(book([item, other]));
    const [g] = buildCombinedPlan(parsed, update({ overwriteStock: true })).groups;
    expect(g.changes.fields).toEqual({ price: 0 });
    expect(g.changes.stockChanges[1].after).toBe(0);
  });
  it("only proposes fallback product photos for a completely image-free product", () => {
    const product = { ...current(), image: "", images: [] };
    expect(plan([row()], update({ products: [product] })).groups[0].changes.productImages).toBeNull();
    product.colourImages = [];
    expect(plan([row()], update({ products: [product] })).groups[0].changes.productImages)
      .toEqual({ main: "red.jpg", gallery: [] });
  });
});