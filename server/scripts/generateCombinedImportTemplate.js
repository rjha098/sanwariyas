// FILE: server/scripts/generateCombinedImportTemplate.js
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import ExcelJS from "exceljs";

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

const four = "M1-L1-XL1-XXL1";
const five = four + "-XXXL1";
const samples = [
  [
    "SW-1001",
    "Cotton Straight 3-Piece Suit",
    "Pure cotton straight 3-piece suit with printed kurta, pant and cotton dupatta.",
    749,
    "Straight 3 Piece",
    [
      ["Red", five, 10, 3],
      ["Green", five, 12, 2],
      ["Blue", five, 8, 1],
      ["Pink", five, 15, 4],
    ],
  ],
  [
    "SW-1002",
    "A-Line Printed Suit",
    "A-line printed suit in soft rayon with matching pant and dupatta.",
    649,
    "A-Line Suits",
    [
      ["Maroon", four, 15, 2],
      ["Black", four, 8, 1],
      ["Navy Blue", five, 10, 2],
    ],
  ],
  [
    "SW-1003",
    "Embroidered Anarkali Kurti",
    "Festive Anarkali kurti with neckline embroidery and flared hem.",
    899,
    "Anarkali Kurtis",
    [
      ["Yellow", "M1-L1-XXL1-XXXL1", 12, 2],
      ["Wine", "M1-L1-XXL1-XXXL1", 6, 1],
    ],
  ],
  [
    "SW-1004",
    "Cotton Co-Ord Set",
    "Two-piece cotton co-ord set, kurta with straight pant, daily wear.",
    799,
    "Co-Ord Sets",
    [
      ["Mint", "S1-M1-L1-XL1", 10, 1],
      ["Peach", "S1-M1-L1-XL1", 10, 2],
    ],
  ],
  [
    "SW-1005",
    "Short Printed Kurti",
    "Casual short printed kurti in pure cotton, everyday wear.",
    449,
    "Short Kurtis",
    [
      ["Orange", five, 20, 1],
      ["Teal", five, 14, 1],
    ],
  ],
];

function heading(row) {
  row.height = 25;
  row.eachCell((cell) => {
    cell.font = {
      name: "Arial",
      size: 10,
      bold: true,
      color: { argb: "FFFFFFFF" },
    };
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FF392A21" },
    };
    cell.alignment = { vertical: "middle", horizontal: "center" };
  });
}

export async function generateCombinedImportTemplate({ blank = false } = {}) {
  const book = new ExcelJS.Workbook();
  book.creator = "SANWARIYAS";
  const sheet = book.addWorksheet("Import");
  sheet.views = [{ state: "frozen", xSplit: 1, ySplit: 1, topLeftCell: "B2" }];
  const widths = [15, 32, 49, 12, 22, 16, 29, 10, 48];
  widths.forEach((width, i) => {
    const column = sheet.getColumn(i + 1);
    column.width = width;
    column.font = { name: "Arial", size: 10 };
    column.alignment = { vertical: "middle", wrapText: true };
    if ([0, 6, 8].includes(i)) column.numFmt = "@";
  });
  heading(sheet.addRow(headers));

  if (!blank) {
    for (const [sku, name, description, price, category, colours] of samples) {
      colours.forEach(([colour, pattern, sets, count], i) => {
        const stem = (sku + "-" + colour).toLowerCase().replaceAll(" ", "-");
        const files = Array.from(
          { length: count },
          (_, j) => stem + "-" + (j + 1) + ".jpg",
        );
        const details =
          i === 0
            ? [name, description, price, category]
            : [null, null, null, null];
        const row = sheet.addRow([
          sku,
          ...details,
          colour,
          pattern,
          sets,
          files.join("|"),
        ]);
        row.height = count > 2 ? 54 : 42;
      });
    }
  }

  const guide = book.addWorksheet("Read Me");
  guide.getColumn(1).width = 105;
  guide.views = [{ showGridLines: false }];
  heading(guide.addRow(["SANWARIYAS   /   Combined Import"]));
  const notes = [
    "Keep the Import sheet and all nine headers. Start on row 2. Use one row per colour and repeat the SKU on every row.",
    "For each new SKU, enter Product Name, Description, Price and Category on its first row. Leave these cells blank on later rows.",
    "Price is in rupees per piece. Sets is the number of complete sets in stock. Zero is valid.",
    "Use four or five distinct sizes with one piece each. For example, use M1-L1-XL1-XXL1 or M1-L1-XL1-XXL1-XXXL1. XL2 is invalid.",
    "The importer assigns set IDs. The same sizes in a different order share one ID. List each colour only once per SKU.",
    "List up to eight filenames per colour in display order, separated by |. Include extensions and use unique filenames in the ZIP.",
    "Each new SKU needs at least one image. Include the images ZIP whenever you list filenames.",
    "Updates keep omitted colours. Review stock overwrites and image replacements separately before importing.",
    "Optional columns include Original Price, Short Description, Tags, Fabric, Occasion, HSN Code, GST Rate, Low Stock Threshold, Is Available, Is Featured, Slug, Meta Title and Meta Description.",
  ];
  if (!blank) {
    notes.push(
      "SW-1002 uses two sets. Maroon and Black have four sizes. Navy Blue has five.",
    );
    notes.push(
      "Sample totals are 5 products, 6 set configurations, 13 colour rows, 150 sets, 689 pieces and 23 images.",
    );
  }
  notes.forEach((text, i) => {
    const row = guide.addRow([text]);
    row.height = text.length > 150 ? 56 : 40;
    const cell = row.getCell(1);
    cell.font = { name: "Arial", size: 10, color: { argb: "FF392A21" } };
    cell.alignment = { wrapText: true, vertical: "middle" };
    if (i % 2 === 0) {
      cell.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: "FFFAF7F0" },
      };
    }
  });
  return Buffer.from(await book.xlsx.writeBuffer());
}

if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  const args = process.argv.slice(2);
  const blank = args[0] === "--blank";
  if (blank) args.shift();
  const file =
    args[0] ??
    (blank ? "combined-import-template.xlsx" : "combined-import-sample.xlsx");
  if (args.length > 1 || file.startsWith("-") || !/\.xlsx$/i.test(file)) {
    throw new Error(
      "Usage: node scripts/generateCombinedImportTemplate.js [--blank] [output.xlsx]",
    );
  }
  const bytes = await generateCombinedImportTemplate({ blank });
  await writeFile(resolve(file), bytes, { flag: "wx" });
  console.log("Created", resolve(file));
}
