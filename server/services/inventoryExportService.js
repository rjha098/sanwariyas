// FILE: server/services/inventoryExportService.js
// Excel inventory report built from the live database (nothing cached, nothing customer-facing).
// "Set Composition" and "Colour Stock" use the SAME headings as the import template, so the
// file can be edited and uploaded again. Other sheets are derived and labelled read-only.

import ExcelJS from "exceljs";
import Product from "../models/Product.js";
import {
  compositionLabel,
  stockStatus,
  DEFAULT_LOW_STOCK_SETS,
  totalSetsOf,
} from "../utils/setRules.js";

const STATUS_TEXT = { in: "In Stock", low: "Low Stock", out: "Out of Stock" };

const sheet = (wb, name, columns, tabColor) => {
  const ws = wb.addWorksheet(name, {
    properties: { tabColor: { argb: tabColor } },
  });
  ws.columns = columns;
  const head = ws.getRow(1);
  head.font = { bold: true, color: { argb: "FFFFFFFF" } };
  head.fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FF7A3D2A" },
  };
  ws.views = [{ state: "frozen", ySplit: 1 }];
  return ws;
};

export const buildInventoryWorkbook = async () => {
  const products = await Product.find({})
    .select(
      "name sku category price isAvailable stock lowStockThreshold lowStockSets setConfigs updatedAt",
    )
    .sort({ category: 1, name: 1 })
    .lean();

  const wb = new ExcelJS.Workbook();
  wb.creator = "SANWARIYAS";
  wb.created = new Date();

  const about = sheet(
    wb,
    "Read Me",
    [{ header: "About this report", width: 120 }],
    "FFB8923A",
  );
  [
    `Generated ${new Date().toISOString()} from the live database.`,
    '"Set Composition" and "Colour Stock" can be edited and uploaded back through Admin > Products > Colour-wise Inventory > Import from Excel (only the first four columns are read).',
    "One SET is the ordering unit. Total pieces = available sets x pieces per set. Size-wise figures are derived from the set composition and are read-only.",
    '"Product Totals" counts each product once. Do not add the Colour Stock and Size-wise sheets together: they describe the same stock in different ways.',
    '"Legacy Products" lists products that are still sold by pieces (no set composition imported yet).',
  ].forEach((t) => about.addRow([t]));

  const comp = sheet(
    wb,
    "Set Composition",
    [
      { header: "SKU", key: "sku", width: 18 },
      { header: "Set ID", key: "setId", width: 10 },
      { header: "Size", key: "size", width: 10 },
      { header: "Pieces per Set", key: "qty", width: 16 },
      { header: "Product (info)", key: "name", width: 34 },
      { header: "Total Pieces per Set (info)", key: "total", width: 24 },
    ],
    "FF7A3D2A",
  );

  const colours = sheet(
    wb,
    "Colour Stock",
    [
      { header: "SKU", key: "sku", width: 18 },
      { header: "Set ID", key: "setId", width: 10 },
      { header: "Colour", key: "colour", width: 16 },
      { header: "Available Sets", key: "available", width: 16 },
      { header: "Colour Image References", key: "images", width: 30 },
      { header: "Product (info)", key: "name", width: 34 },
      { header: "Category (info)", key: "category", width: 18 },
      { header: "Pieces per Set (info)", key: "pps", width: 20 },
      { header: "Set Composition (info)", key: "composition", width: 30 },
      { header: "Total Pieces (info)", key: "pieces", width: 18 },
      { header: "Status (info)", key: "status", width: 14 },
      { header: "Low-stock level, sets (info)", key: "low", width: 24 },
    ],
    "FF7A3D2A",
  );

  const sizes = sheet(
    wb,
    "Size-wise Stock (derived)",
    [
      { header: "SKU", key: "sku", width: 18 },
      { header: "Product", key: "name", width: 34 },
      { header: "Set ID", key: "setId", width: 10 },
      { header: "Colour", key: "colour", width: 16 },
      { header: "Size", key: "size", width: 10 },
      { header: "Pieces per Set", key: "qty", width: 16 },
      { header: "Available Sets", key: "available", width: 16 },
      { header: "Pieces of this Size in Stock", key: "pieces", width: 26 },
    ],
    "FFB8923A",
  );

  const totals = sheet(
    wb,
    "Product Totals",
    [
      { header: "SKU", key: "sku", width: 18 },
      { header: "Product", key: "name", width: 34 },
      { header: "Category", key: "category", width: 18 },
      { header: "Colours", key: "colours", width: 10 },
      { header: "Total Sets", key: "sets", width: 12 },
      { header: "Total Pieces", key: "pieces", width: 14 },
      { header: "Low / Out Colours", key: "alert", width: 18 },
      { header: "Listed for Sale", key: "listed", width: 14 },
    ],
    "FFB8923A",
  );

  const legacy = sheet(
    wb,
    "Legacy Products",
    [
      { header: "SKU", key: "sku", width: 18 },
      { header: "Product", key: "name", width: 34 },
      { header: "Category", key: "category", width: 18 },
      { header: "Stock (pieces)", key: "stock", width: 16 },
      { header: "Full 5-piece Sets", key: "sets", width: 18 },
      { header: "Low-stock level (pieces)", key: "low", width: 22 },
      { header: "Price per Piece (INR)", key: "price", width: 20 },
      { header: "Listed for Sale", key: "listed", width: 14 },
    ],
    "FFB8923A",
  );

  for (const p of products) {
    const sku = p.sku || "";
    const listed = p.isAvailable === false ? "No" : "Yes";
    if (!Array.isArray(p.setConfigs) || p.setConfigs.length === 0) {
      const tracked = typeof p.stock === "number";
      legacy.addRow({
        sku,
        name: p.name,
        category: p.category || "",
        stock: tracked ? p.stock : "Not tracked",
        sets: tracked ? Math.floor(p.stock / 5) : "",
        low: tracked ? (p.lowStockThreshold ?? 5) : "",
        price: p.price,
        listed,
      });
      continue;
    }
    const threshold =
      typeof p.lowStockSets === "number"
        ? p.lowStockSets
        : DEFAULT_LOW_STOCK_SETS;
    let setsTotal = 0;
    let piecesTotal = 0;
    let colourCount = 0;
    let alerts = 0;
    for (const set of p.setConfigs) {
      set.sizes.forEach((z) =>
        comp.addRow({
          sku,
          setId: set.setId,
          size: z.size,
          qty: z.qty,
          name: p.name,
          total: set.piecesPerSet,
        }),
      );
      const label = compositionLabel(set.sizes);
      for (const c of set.colours) {
        const status = stockStatus(c.availableSets, threshold);
        colourCount += 1;
        if (status !== "in") alerts += 1;
        colours.addRow({
          sku,
          setId: set.setId,
          colour: c.colour,
          available: c.availableSets,
          images: "",
          name: p.name,
          category: p.category || "",
          pps: set.piecesPerSet,
          composition: label,
          pieces: c.availableSets * set.piecesPerSet,
          status: STATUS_TEXT[status],
          low: threshold,
        });
        set.sizes.forEach((z) =>
          sizes.addRow({
            sku,
            name: p.name,
            setId: set.setId,
            colour: c.colour,
            size: z.size,
            qty: z.qty,
            available: c.availableSets,
            pieces: z.qty * c.availableSets,
          }),
        );
      }
      setsTotal += totalSetsOf(set);
      piecesTotal += totalSetsOf(set) * set.piecesPerSet;
    }
    totals.addRow({
      sku,
      name: p.name,
      category: p.category || "",
      colours: colourCount,
      sets: setsTotal,
      pieces: piecesTotal,
      alert: alerts,
      listed,
    });
  }
  return wb;
};
