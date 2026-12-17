// FILE: server/tests/combinedImportTemplate.test.js
// ACTION: NEW
import { expect, it } from "vitest";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import ExcelJS from "exceljs";
import { generateCombinedImportTemplate } from "../scripts/generateCombinedImportTemplate.js";
import { parseCombinedWorkbook } from "../utils/combinedImportWorkbook.js";
import { buildCombinedPlan } from "../utils/combinedImportPlan.js";

const headers = [
  "SKU",
  "Product Name",
  "Description",
  "Price",
  "Category",
  "Colour",
  "Set Pattern",
  "Sets",
  "Image File",
];
const open = (bytes) => new ExcelJS.Workbook().xlsx.load(bytes);

it("reproduces every approved Import cell and keeps data types and instructions", async () => {
  const bytes = await generateCombinedImportTemplate();
  const book = await open(bytes);
  const fixture = new URL(
    "./fixtures/combined-import-sample.xlsx",
    import.meta.url,
  );
  const approved = await open(await readFile(fixture));
  const sheet = book.getWorksheet("Import");
  expect(book.worksheets.map((s) => s.name)).toEqual(["Import", "Read Me"]);
  expect(sheet.rowCount).toBe(14);
  expect(sheet.columnCount).toBe(9);
  expect(sheet.views[0]).toMatchObject({
    state: "frozen",
    xSplit: 1,
    ySplit: 1,
  });
  expect(sheet.getRow(1).values.slice(1)).toEqual(headers);
  expect(sheet.getCell("A2").numFmt).toBe("@");
  expect(sheet.getCell("D2").type).toBe(ExcelJS.ValueType.Number);
  expect(sheet.getCell("H2").type).toBe(ExcelJS.ValueType.Number);
  sheet.eachRow((row, i) => {
    for (let col = 1; col <= 9; col++) {
      expect(row.getCell(col).value).toEqual(
        approved.getWorksheet("Import").getRow(i).getCell(col).value,
      );
    }
  });
  book.eachSheet((s) =>
    s.eachRow((row) =>
      row.eachCell((cell) => {
        expect(cell.type).not.toBe(ExcelJS.ValueType.Formula);
        expect(cell.type).not.toBe(ExcelJS.ValueType.Hyperlink);
      }),
    ),
  );
});

it("plans the generated workbook as five products with 23 unique image references", async () => {
  const input = await parseCombinedWorkbook(
    await generateCombinedImportTemplate(),
  );
  const entries = input.rows.flatMap((r) => r.values.imageFile.split("|"));
  expect(new Set(entries).size).toBe(23);
  const p = buildCombinedPlan(input, { entries });
  expect(p.imageIssues).toEqual([]);
  expect(p.groups.map((g) => g.status)).toEqual(Array(5).fill("will-create"));
  expect(p.groups.map((g) => g.changes.totalPieces)).toEqual([
    225, 142, 72, 80, 170,
  ]);
  expect(p.totals).toEqual({
    products: 5,
    newConfigurations: 6,
    colourRows: 13,
    sets: 150,
    pieces: 689,
    imageReferences: 23,
  });
});

it("accepts distinct combinations and zero stock in the blank template, rejecting XL2", async () => {
  const bytes = await generateCombinedImportTemplate({ blank: true });
  const book = await open(bytes);
  const sheet = book.getWorksheet("Import");
  expect(sheet.rowCount).toBe(1);
  expect(sheet.getRow(1).values.slice(1)).toEqual(headers);
  await expect(parseCombinedWorkbook(bytes)).rejects.toThrow(
    /no product rows/i,
  );
  sheet.addRows([
    [
      "0001",
      "Linen suit",
      "Light linen suit",
      700,
      "Suits",
      "Red",
      "S1-M1-L1-XL1",
      0,
      "a.jpg",
    ],
    ["0001", "", "", "", "", "Navy", "M1-L1-XL1-XXL1-XXXL1", 3, "b.jpg"],
    [
      "0002",
      "Cotton suit",
      "Printed suit",
      550,
      "Suits",
      "Blue",
      "M1-L1-XL2-XXL1",
      2,
      "c.jpg",
    ],
  ]);
  const input = await parseCombinedWorkbook(
    Buffer.from(await book.xlsx.writeBuffer()),
  );
  const p = buildCombinedPlan(input, { entries: ["a.jpg", "b.jpg", "c.jpg"] });
  expect(p.groups[0]).toMatchObject({ sku: "0001", status: "will-create" });
  expect(
    p.groups[0].changes.stockChanges.map((s) => [s.setId, s.after, s.pieces]),
  ).toEqual([
    ["A", 0, 0],
    ["B", 3, 15],
  ]);
  expect(p.groups[1].status).toBe("rejected-SKU-group");
  expect(p.groups[1].rows[0].errors.join()).toMatch(/exactly one piece/);
});

it("runs both CLI modes and refuses to overwrite files or write other formats", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "combined-template-"));
  const script = fileURLToPath(
    new URL("../scripts/generateCombinedImportTemplate.js", import.meta.url),
  );
  const run = (...args) =>
    promisify(execFile)(process.execPath, [script, ...args], { cwd });
  try {
    await run();
    const path = join(cwd, "combined-import-sample.xlsx");
    const original = await readFile(path);
    expect((await parseCombinedWorkbook(original)).rows).toHaveLength(13);
    await run("--blank", "blank sample.xlsx");
    const blank = await open(await readFile(join(cwd, "blank sample.xlsx")));
    expect(blank.getWorksheet("Import").rowCount).toBe(1);
    await expect(run("--blank", path)).rejects.toThrow(/EEXIST/);
    expect(await readFile(path)).toEqual(original);
    await expect(run("invalid.csv")).rejects.toThrow(/Usage/);
    expect((await readdir(cwd)).sort()).toEqual([
      "blank sample.xlsx",
      "combined-import-sample.xlsx",
    ]);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

it("keeps Zoho imports and calls out of the combined importer", async () => {
  const checked = [];
  for (const dir of [
    "controllers",
    "routes",
    "middlewares",
    "services",
    "utils",
    "scripts",
  ]) {
    const folder = new URL("../" + dir + "/", import.meta.url);
    for (const name of await readdir(folder)) {
      if (
        !/^(combinedImport\w*|importGuard|generateCombinedImportTemplate)\.js$/i.test(
          name,
        )
      )
        continue;
      expect(await readFile(new URL(name, folder), "utf8"), name).not.toMatch(
        /zoho/i,
      );
      checked.push(name);
    }
  }
  expect(checked).toEqual(
    expect.arrayContaining([
      "combinedImportRoutes.js",
      "combinedImportController.js",
      "combinedImportService.js",
      "combinedImportWorkbook.js",
      "combinedImportPlan.js",
      "importGuard.js",
    ]),
  );
});
