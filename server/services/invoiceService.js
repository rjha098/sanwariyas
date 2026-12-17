// FILE: server/services/invoiceService.js
// PURPOSE: Builds the invoice PDF (PDFKit) from the SAVED order only.
// Nothing is calculated or invented here: amounts, quantities, addresses, payment status
// and GST are printed exactly as stored on the order. Orders saved before GST was added
// (no order.tax) keep the original layout; newer orders get the GST tax-invoice layout.
//
// Note: the built-in PDF fonts have no rupee symbol, so amounts are printed as "Rs.".

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import PDFDocument from "pdfkit";

// The existing SANWARIYAS logo (copied unchanged from client/public/images/logooo.png).
const HERE = path.dirname(fileURLToPath(import.meta.url));
const LOGO_PATH =
  process.env.INVOICE_LOGO_PATH ||
  path.join(HERE, "..", "assets", "sanwariyas-logo.png");
// Dominant colour of that logo (rgb 190,124,72). Override with INVOICE_BRAND_COLOUR if it changes.
export const LOGO_BRAND_COLOUR = process.env.INVOICE_BRAND_COLOUR || "#BE7C48";
const LOGO_BOX = 54;

export const INVOICE_TERMS = [
  "No returns or replacements.",
  "Goods once sold will not be taken back.",
  "We are not responsible for any damage to the goods after dispatch/delivery, subject to applicable law.",
  "Subject to Jaipur jurisdiction only.",
];

const PAGE_W = 595.28; // A4
const PAGE_H = 841.89;
const M = 40; // margin
const CONTENT_W = PAGE_W - M * 2;
const FOOTER_H = 44;
const BOTTOM = PAGE_H - M - FOOTER_H; // lowest y that body content may use

const C = {
  ink: "#222222",
  muted: "#6B6B6B",
  line: "#D9D2C5",
  brand: "#7A3D2A",
  logo: LOGO_BRAND_COLOUR,
  band: "#F6EFE3",
  paid: "#1B7F3B",
  pending: "#B26A00",
  failed: "#B3261E",
};

// Built-in PDF fonts only cover Latin text; anything else becomes "?" instead of garbage.
const safe = (v) =>
  String(v ?? "")
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, " ")
    .replace(/[^\n\x20-\x7E\u00A0-\u00FF]/g, "?")
    .trim();

const money = (n) =>
  `Rs. ${Number(n || 0).toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

const num = (n) =>
  Number(n || 0).toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

const ONES = [
  "",
  "One",
  "Two",
  "Three",
  "Four",
  "Five",
  "Six",
  "Seven",
  "Eight",
  "Nine",
  "Ten",
  "Eleven",
  "Twelve",
  "Thirteen",
  "Fourteen",
  "Fifteen",
  "Sixteen",
  "Seventeen",
  "Eighteen",
  "Nineteen",
];
const TENS = [
  "",
  "",
  "Twenty",
  "Thirty",
  "Forty",
  "Fifty",
  "Sixty",
  "Seventy",
  "Eighty",
  "Ninety",
];
const below100 = (n) =>
  n < 20
    ? ONES[n]
    : `${TENS[Math.floor(n / 10)]}${n % 10 ? ` ${ONES[n % 10]}` : ""}`;
const below1000 = (n) =>
  `${n >= 100 ? `${ONES[Math.floor(n / 100)]} Hundred${n % 100 ? " " : ""}` : ""}${below100(n % 100)}`;
const wordsOf = (n) => {
  const parts = [];
  const units = [
    [10000000, "Crore"],
    [100000, "Lakh"],
    [1000, "Thousand"],
  ];
  let rest = n;
  for (const [size, label] of units) {
    const q = Math.floor(rest / size);
    if (q) parts.push(`${below1000(q)} ${label}`);
    rest %= size;
  }
  if (rest) parts.push(below1000(rest));
  return parts.join(" ");
};

// "Rupees Seven Thousand Eight Hundred Sixty Five Only" (Indian numbering).
export const amountInWords = (amount) => {
  const total = Math.round(Number(amount || 0) * 100);
  const rupees = Math.floor(total / 100);
  const paise = total % 100;
  return `Rupees ${wordsOf(rupees) || "Zero"}${paise ? ` and ${wordsOf(paise)} Paise` : ""} Only`;
};

const fmtDate = (d) =>
  d
    ? new Date(d).toLocaleDateString("en-IN", {
        day: "2-digit",
        month: "short",
        year: "numeric",
        timeZone: "Asia/Kolkata",
      })
    : "-";

const PAYMENT = {
  paid: { label: "PAID", color: C.paid },
  pending: { label: "PAYMENT PENDING", color: C.pending },
  failed: { label: "PAYMENT FAILED", color: C.failed },
};

const font = (doc, name, size, color = C.ink) =>
  doc.font(name).fontSize(size).fillColor(color);

// Draws text and returns the y position just below it.
const block = (doc, text, x, y, width, opts = {}) => {
  doc.text(text, x, y, { width, ...opts });
  return doc.y;
};

export const buildInvoicePdf = (order, company) =>
  new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({
        size: "A4",
        margin: M,
        bufferPages: true,
        info: {
          Title: `Invoice ${safe(order.taxInvoiceNumber || order.invoiceNumber || order.orderNumber)}`,
          Author: safe(company.tradeName),
        },
      });
      const tax = order.tax;
      const gst = Boolean(tax?.treatment);
      const isExport = gst && tax.treatment === "export_lut";
      const chunks = [];
      doc.on("data", (c) => chunks.push(c));
      doc.on("end", () => resolve(Buffer.concat(chunks)));
      doc.on("error", reject);

      // ---------- Header: company (left) + invoice details (right) ----------
      const leftW = 290;
      const rightX = M + 310;
      const rightW = CONTENT_W - 310;
      let y = M;

      // Logo (aspect ratio preserved by `fit`) with the brand name beside it in the logo colour.
      let textX = M;
      let headY = y;
      if (fs.existsSync(LOGO_PATH)) {
        try {
          doc.image(LOGO_PATH, M, y, { fit: [LOGO_BOX, LOGO_BOX] });
          textX = M + LOGO_BOX + 10;
          headY = y + 8;
        } catch {
          textX = M;
        }
      }
      font(doc, "Helvetica-Bold", 24, C.logo);
      doc.text(safe(company.tradeName).toUpperCase(), textX, headY, {
        width: leftW - (textX - M),
        characterSpacing: 1.5,
        lineBreak: false,
      });
      font(doc, "Helvetica", 8, C.muted);
      doc.text("WHOLESALE ETHNIC WEAR", textX, headY + 28, {
        width: leftW - (textX - M),
        characterSpacing: 1,
        lineBreak: false,
      });
      let yl = Math.max(y + LOGO_BOX, headY + 40);

      font(doc, "Helvetica", 9, C.muted);
      const companyLines = [];
      const gstin = gst ? tax.sellerGstin : company.gstin;
      if (gstin) companyLines.push(`GSTIN: ${safe(gstin)}`);
      company.addressLines.forEach((l) => companyLines.push(safe(l)));
      if (company.phones.length)
        companyLines.push(`Phone: ${company.phones.map(safe).join(", ")}`);
      if (company.email) companyLines.push(`Email: ${safe(company.email)}`);
      if (companyLines.length) {
        yl = block(doc, companyLines.join("\n"), M, yl + 3, leftW, {
          lineGap: 2,
        });
      }

      font(doc, "Helvetica-Bold", 22, C.ink);
      let yr = block(doc, gst ? "TAX INVOICE" : "INVOICE", rightX, y, rightW, {
        align: "right",
      });
      font(doc, "Helvetica", 9, C.muted);
      const meta = gst
        ? [
            ["Invoice No", safe(order.taxInvoiceNumber) || "-"],
            ["Invoice Date", fmtDate(order.paidAt || order.createdAt)],
            ["Order No", safe(order.orderNumber) || "-"],
            [
              "Place of Supply",
              isExport
                ? `Outside India (${safe(tax.customerCountry)})`
                : `${safe(tax.placeOfSupply)}${tax.placeOfSupplyCode ? ` (${safe(tax.placeOfSupplyCode)})` : ""}`,
            ],
            ["Order Status", safe(order.status).toUpperCase() || "-"],
          ]
        : [
            ["Invoice No", safe(order.invoiceNumber) || "-"],
            ["Invoice Date", fmtDate(order.createdAt)],
            ["Order No", safe(order.orderNumber) || "-"],
            ["Order Status", safe(order.status).toUpperCase() || "-"],
          ];
      yr += 4;
      for (const [k, v] of meta) {
        font(doc, "Helvetica", 9, C.muted);
        doc.text(`${k}:`, rightX, yr, { width: 78, lineBreak: false });
        font(doc, "Helvetica-Bold", 9, C.ink);
        doc.text(v, rightX + 78, yr, { width: rightW - 78, align: "right" });
        yr = doc.y + 3;
      }

      y = Math.max(yl, yr) + 14;
      doc
        .moveTo(M, y)
        .lineTo(PAGE_W - M, y)
        .lineWidth(1)
        .strokeColor(C.line)
        .stroke();
      y += 14;

      // ---------- Customer + shipping ----------
      const colW = (CONTENT_W - 20) / 2;
      const buyer = [
        safe(order.buyerName),
        safe(order.buyerCompany),
        safe(order.buyerEmail),
        order.buyerPhone ? `Phone: ${safe(order.buyerPhone)}` : "",
        // Only what the customer typed at checkout; no GSTIN means unregistered (URP).
        gst
          ? order.customerGst?.gstin
            ? `GSTIN: ${safe(order.customerGst.gstin)}`
            : "GSTIN: URP"
          : "",
        gst && order.customerGst?.gstin && order.customerGst.legalName
          ? `Registered name: ${safe(order.customerGst.legalName)}`
          : "",
        gst && order.customerGst?.gstin && order.customerGst.registeredAddress
          ? `Registered address: ${safe(order.customerGst.registeredAddress)}`
          : "",
      ]
        .filter(Boolean)
        .join("\n");

      const a = order.shippingAddress || {};
      const ship = [
        safe(a.addressLine1),
        safe(a.addressLine2),
        [
          safe(a.city),
          [safe(a.state), safe(a.pincode)].filter(Boolean).join(" "),
        ]
          .filter(Boolean)
          .join(", "),
        safe(a.country),
        a.alternatePhone ? `Phone: ${safe(a.alternatePhone)}` : "",
      ]
        .filter(Boolean)
        .join("\n");

      font(doc, "Helvetica-Bold", 8, C.muted);
      doc.text("CUSTOMER DETAILS", M, y, { width: colW });
      doc.text("SHIPPING ADDRESS", M + colW + 20, y, { width: colW });
      y += 13;
      font(doc, "Helvetica", 10, C.ink);
      const hBuyer = doc.heightOfString(buyer || "-", {
        width: colW,
        lineGap: 2,
      });
      const hShip = doc.heightOfString(ship || "-", {
        width: colW,
        lineGap: 2,
      });
      doc.text(buyer || "-", M, y, { width: colW, lineGap: 2 });
      doc.text(ship || "-", M + colW + 20, y, { width: colW, lineGap: 2 });
      y += Math.max(hBuyer, hShip) + 18;

      // ---------- Export details (LUT exports only) ----------
      if (isExport) {
        const lines = [
          `Customer country: ${safe(tax.customerCountry)}${tax.customerCountryCode ? ` (${safe(tax.customerCountryCode)})` : ""}`,
          `Place of supply: Outside India (${safe(tax.customerCountry)})`,
          `Currency: ${safe(tax.currency)}`,
          "Tax treatment: Zero-rated export under LUT, no IGST payable",
        ];
        if (tax.lutArn) {
          lines.push(
            `LUT ARN: ${safe(tax.lutArn)}${tax.lutValidFrom && tax.lutValidTo ? ` (valid ${safe(tax.lutValidFrom)} to ${safe(tax.lutValidTo)})` : ""}`,
          );
        }
        font(doc, "Helvetica-Bold", 8, C.muted);
        doc.text("EXPORT DETAILS", M, y, { width: CONTENT_W });
        y += 13;
        font(doc, "Helvetica", 9, C.ink);
        y = block(doc, lines.join("\n"), M, y, CONTENT_W, { lineGap: 2 }) + 6;
        font(doc, "Helvetica-Bold", 9.5, C.brand);
        y = block(doc, safe(tax.lutDeclaration), M, y, CONTENT_W) + 14;
      }

      // ---------- Product table ----------
      const col = gst
        ? {
            idx: { x: M, w: 20, align: "left" },
            name: { x: M + 20, w: 158, align: "left" },
            qty: { x: M + 178, w: 36, align: "right" },
            unit: { x: M + 214, w: 56, align: "right" },
            taxable: { x: M + 270, w: 64, align: "right" },
            rate: { x: M + 334, w: 34, align: "right" },
            tax: { x: M + 368, w: 78, align: "right" },
            amt: { x: M + 446, w: CONTENT_W - 446, align: "right" },
          }
        : {
            idx: { x: M, w: 26, align: "left" },
            name: { x: M + 26, w: 222, align: "left" },
            qty: { x: M + 252, w: 56, align: "right" },
            unit: { x: M + 312, w: 92, align: "right" },
            amt: { x: M + 408, w: CONTENT_W - 408, align: "right" },
          };
      const cell = (k, text, yy, opts = {}) =>
        doc.text(text, col[k].x + 4, yy, {
          width: col[k].w - 8,
          align: col[k].align,
          ...opts,
        });

      if (gst) {
        font(doc, "Helvetica", 8, C.muted);
        doc.text("All amounts in Rs. (INR)", M, y, {
          width: CONTENT_W,
          align: "right",
        });
        y += 12;
      }

      const tableHeader = (yy) => {
        doc.rect(M, yy, CONTENT_W, 22).fill(C.band);
        font(doc, "Helvetica-Bold", gst ? 7.5 : 8.5, C.ink);
        cell("idx", "#", yy + 7);
        cell("name", gst ? "PRODUCT / HSN" : "PRODUCT", yy + 7);
        cell("qty", gst ? "QTY" : "QTY (PCS)", yy + 7);
        cell("unit", "UNIT PRICE", yy + 7);
        if (gst) {
          cell("taxable", "TAXABLE", yy + 7);
          cell("rate", "GST %", yy + 7);
          cell("tax", "TAX", yy + 7);
          cell("amt", "TOTAL", yy + 7);
        } else {
          cell("amt", "AMOUNT", yy + 7);
        }
        return yy + 22;
      };

      const intra =
        gst &&
        !isExport &&
        (Number(tax.cgstAmount) > 0 ||
          Number(tax.sgstAmount) > 0 ||
          (Number(tax.igstAmount) === 0 &&
            String(tax.sellerGstin || "").slice(0, 2) ===
              tax.placeOfSupplyCode));
      const taxLines = (it) => {
        if (isExport) return "Nil";
        if (intra) return `CGST ${num(it.cgst)}\nSGST ${num(it.sgst)}`;
        return `IGST ${num(it.igst)}`;
      };

      y = tableHeader(y);
      const items = Array.isArray(order.items) ? order.items : [];
      items.forEach((it, i) => {
        const name = `${safe(it.name) || "-"}${it.colour ? ` - ${safe(it.colour)}` : ""}`;
        const setText =
          Number(it.sets) > 0
            ? it.setId && Number(it.piecesPerSet) > 0
              ? `${it.sets} set(s) x ${it.piecesPerSet} pcs`
              : `${it.sets} set(s)${Number(it.remainderPieces) > 0 ? ` + ${it.remainderPieces} pcs` : ""}`
            : "";
        const detail = gst
          ? [it.hsnCode ? `HSN: ${safe(it.hsnCode)}` : "", setText]
              .filter(Boolean)
              .join("  |  ")
          : setText;
        font(doc, "Helvetica-Bold", 9.5);
        const hName = doc.heightOfString(name, { width: col.name.w - 8 });
        font(doc, "Helvetica", 8.5);
        const hDetail = detail
          ? doc.heightOfString(detail, { width: col.name.w - 8 }) + 2
          : 0;
        const hTax = gst ? (intra ? 24 : 12) : 0;
        const rowH = Math.max(hName + hDetail, hTax, 14) + 12;

        if (y + rowH > BOTTOM) {
          doc.addPage();
          y = tableHeader(M);
        }
        const ty = y + 6;
        font(doc, "Helvetica", 9.5, C.muted);
        cell("idx", String(i + 1), ty);
        font(doc, "Helvetica-Bold", 9.5, C.ink);
        cell("name", name, ty);
        if (detail) {
          font(doc, "Helvetica", 8.5, C.muted);
          cell("name", detail, ty + hName + 2);
        }
        font(doc, "Helvetica", 9.5, C.ink);
        cell("qty", String(it.pieces ?? "-"), ty);
        if (gst) {
          const taxable = Number(it.taxableValue ?? it.subtotal) || 0;
          const lineTotal =
            taxable +
            (Number(it.cgst) || 0) +
            (Number(it.sgst) || 0) +
            (Number(it.igst) || 0);
          cell("unit", num(it.pricePerPiece), ty);
          cell("taxable", num(taxable), ty);
          cell("rate", `${Number(it.gstRate) || 0}%`, ty);
          font(doc, "Helvetica", 8.5, C.ink);
          cell("tax", taxLines(it), ty, { lineGap: 2 });
          font(doc, "Helvetica-Bold", 9.5, C.ink);
          cell("amt", num(lineTotal), ty);
        } else {
          cell("unit", money(it.pricePerPiece), ty);
          font(doc, "Helvetica-Bold", 9.5, C.ink);
          cell("amt", money(it.subtotal), ty);
        }

        y += rowH;
        doc
          .moveTo(M, y)
          .lineTo(PAGE_W - M, y)
          .lineWidth(0.5)
          .strokeColor(C.line)
          .stroke();
      });

      // ---------- Totals + payment status ----------
      const subtotal = items.reduce(
        (s, it) => s + (Number(it.subtotal) || 0),
        0,
      );
      const shipCharge = Number(order.shipping?.charge) || 0;
      const totalsH = (gst ? 170 : 96) + (shipCharge > 0 ? 40 : 0);
      if (y + 16 + totalsH > BOTTOM) {
        doc.addPage();
        y = M;
      }
      y += 16;

      const tx = M + 290;
      const tw = CONTENT_W - 290;
      const row = (label, value, bold = false, size = 10) => {
        font(
          doc,
          bold ? "Helvetica-Bold" : "Helvetica",
          size,
          bold ? C.ink : C.muted,
        );
        doc.text(label, tx, y, { width: tw - 110 });
        font(doc, bold ? "Helvetica-Bold" : "Helvetica", size, C.ink);
        doc.text(value, tx + tw - 110, y, { width: 110, align: "right" });
        y += size + 8;
      };
      const totalsTop = y;
      row("Total pieces", String(order.totalPieces ?? "-"));
      if (gst) {
        row("Product subtotal", money(subtotal));
        if (shipCharge > 0) row("Shipping charges", money(shipCharge));
        row("Total taxable amount", money(tax.taxableAmount));
        if (isExport) row("IGST (export under LUT)", "Nil");
        else if (intra) {
          row("CGST total", money(tax.cgstAmount));
          row("SGST total", money(tax.sgstAmount));
        } else row("IGST total", money(tax.igstAmount));
        row("Total GST", money(tax.totalTax));
        if (Number(tax.roundOff)) {
          row(
            "Round off",
            `${Number(tax.roundOff) < 0 ? "-" : "+"} ${money(Math.abs(tax.roundOff))}`,
          );
        }
      } else {
        row("Subtotal", money(subtotal));
      }
      doc
        .moveTo(tx, y)
        .lineTo(PAGE_W - M, y)
        .lineWidth(0.8)
        .strokeColor(C.ink)
        .stroke();
      y += 6;
      row(
        gst ? "Invoice Total" : "Order Total",
        money(order.totalAmount),
        true,
        12,
      );

      const pay = PAYMENT[order.paymentStatus] || {
        label: safe(order.paymentStatus).toUpperCase() || "-",
        color: C.muted,
      };
      let py = totalsTop;
      font(doc, "Helvetica-Bold", 8, C.muted);
      doc.text("PAYMENT STATUS", M, py, { width: 250 });
      py += 13;
      font(doc, "Helvetica-Bold", 12, pay.color);
      doc.text(pay.label, M, py, { width: 250 });
      py += 18;
      font(doc, "Helvetica", 9, C.muted);
      if (order.paymentStatus === "paid" && order.paidAt) {
        doc.text(`Paid on: ${fmtDate(order.paidAt)}`, M, py, { width: 250 });
        py += 13;
      }
      if (order.paymentStatus === "paid" && order.cfPaymentId) {
        doc.text(`Payment reference: ${safe(order.cfPaymentId)}`, M, py, {
          width: 250,
        });
        py += 13;
      }

      y = Math.max(y, py) + 12;
      if (gst) {
        font(doc, "Helvetica-Bold", 9, C.ink);
        doc.text(`Amount in words: ${amountInWords(order.totalAmount)}`, M, y, {
          width: CONTENT_W,
        });
        y = doc.y + 6;
        if (shipCharge > 0) {
          font(doc, "Helvetica", 8, C.muted);
          doc.text(
            "Shipping charges form part of the taxable value of supply and are taxed at the GST rate of the goods supplied (the taxable value of each line above includes its share).",
            M,
            y,
            { width: CONTENT_W },
          );
          y = doc.y + 6;
        }
        if (isExport) {
          y += 2;
          font(doc, "Helvetica-Bold", 9, C.brand);
          doc.text(safe(tax.lutDeclaration), M, y, { width: CONTENT_W });
          y = doc.y + 6;
        }
      }

      // ---------- Terms & Conditions ----------
      font(doc, "Helvetica", 8.5, C.ink);
      const termsH =
        18 +
        INVOICE_TERMS.reduce(
          (h, t, i) =>
            h + doc.heightOfString(`${i + 1}. ${t}`, { width: CONTENT_W }) + 3,
          0,
        );
      if (y + 14 + termsH > BOTTOM) {
        doc.addPage();
        y = M;
      }
      y += 14;
      doc
        .moveTo(M, y)
        .lineTo(PAGE_W - M, y)
        .lineWidth(0.5)
        .strokeColor(C.line)
        .stroke();
      y += 8;
      font(doc, "Helvetica-Bold", 9, C.logo);
      doc.text("TERMS & CONDITIONS", M, y, {
        width: CONTENT_W,
        characterSpacing: 0.5,
      });
      y = doc.y + 4;
      font(doc, "Helvetica", 8.5, C.ink);
      INVOICE_TERMS.forEach((t, i) => {
        doc.text(`${i + 1}. ${t}`, M, y, { width: CONTENT_W });
        y = doc.y + 3;
      });

      // ---------- Footer on every page ----------
      const range = doc.bufferedPageRange();
      const footerBits = [safe(company.tradeName)];
      if (company.email) footerBits.push(safe(company.email));
      if (company.phones.length)
        footerBits.push(company.phones.map(safe).join(" / "));
      for (let i = 0; i < range.count; i += 1) {
        doc.switchToPage(range.start + i);
        const oldBottom = doc.page.margins.bottom;
        doc.page.margins.bottom = 0; // allow drawing inside the bottom margin without a new page
        const fy = PAGE_H - M - 26;
        doc
          .moveTo(M, fy - 6)
          .lineTo(PAGE_W - M, fy - 6)
          .lineWidth(0.5)
          .strokeColor(C.line)
          .stroke();
        font(doc, "Helvetica", 8, C.muted);
        doc.text(
          `${footerBits.join("  |  ")}  |  This is a computer-generated invoice.`,
          M,
          fy,
          { width: CONTENT_W, align: "center", lineBreak: false },
        );
        doc.text(`Page ${i + 1} of ${range.count}`, M, fy + 11, {
          width: CONTENT_W,
          align: "center",
          lineBreak: false,
        });
        doc.page.margins.bottom = oldBottom;
      }

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
