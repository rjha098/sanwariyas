// PDFKit uses the saved order. Never query today's product or recompute GST.
// Built-in PDF fonts use Rs. for INR. Pre-GST orders keep their legacy fields.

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

export const INVOICE_TERMS = [
  "No returns or replacements.",
  "Goods once sold will not be taken back.",
  "We are not responsible for any damage to the goods after dispatch/delivery, subject to applicable law.",
  "Subject to Jaipur jurisdiction only.",
];

// Keep the original wording above for unversioned orders.
const TERMS_V2 = [
  "We do not normally accept change-of-mind returns.",
  "Please report damaged, incorrect or defective goods within 48 hours of delivery with clear photos or video.",
  "We arrange a replacement or exchange after verification. Our team checks any refund due and initiates it manually through Cashfree.",
  "Your rights under applicable law are preserved. Jaipur jurisdiction applies where permitted by law.",
];

const M = 32;
const C = {
  ink: "#352A25", muted: "#64564C", line: "#DCCFBC", brand: "#653B2B",
  gold: LOGO_BRAND_COLOUR, cream: "#F8F0E3", tint: "#FCF9F4",
  paid: "#365A46", pending: "#8B580F", failed: "#A32B26",
};

// Built-in PDF fonts only cover Latin text; anything else becomes "?" instead of garbage.
const safe = (v) =>
  String(v ?? "")
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, " ")
    .replace(/[^\n\x20-\x7E\u00A0-\u00FF–—‘’“”]/gu, "?")
    .replace(/\s+/g, " ")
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

const regular = "Helvetica";
const bold = "Helvetica-Bold";
const serif = "Times-Roman";
const lineHeight = 10.8;
const skuMissing = "—";

export const buildInvoicePdf = (order, company) =>
  new Promise((resolve, reject) => {
    const tax = order.tax;
    const gst = Boolean(tax?.treatment);
    const isExport = gst && tax.treatment === "export_lut";
    const number = safe(gst ? order.taxInvoiceNumber : order.invoiceNumber) || "-";
    const brand = safe(company.tradeName).toUpperCase();
    const doc = new PDFDocument({
      size: "A4", margin: 0, bufferPages: true,
      info: { Title: `Invoice ${number}`, Author: brand },
    });
    const chunks = [];
    doc.on("data", chunk => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    const width = doc.page.width - 2 * M;
    const bottom = doc.page.height - 62;
    const rule = (top, color = C.line, weight = 0.55) =>
      doc.moveTo(M, top).lineTo(M + width, top).strokeColor(color).lineWidth(weight).stroke();
    const fill = (x, y, w, h, color) => doc.rect(x, y, w, h).fill(color);
    const font = (face, size) => doc.font(face).fontSize(size);
    // Never let PDFKit silently paginate one cell independently of its row.
    const put = (s, x, y, w, size = 9, face = regular, color = C.ink, right = false, spacing = 0) => {
      const opts = { lineBreak: false, characterSpacing: spacing };
      const measured = font(face, size).widthOfString(s, opts);
      if (measured > w) {
        opts.horizontalScaling = 100 * w / measured;
      }
      const left = right ? x + Math.max(0, w - measured) : x;
      doc.fillColor(color).text(s, left, y, opts);
    };
    const label = (s, x, y, w, right = false) =>
      put(s, x, y, w, 7.6, bold, C.brand, right, 0.55);

    // Measure with the actual typeface, including unbroken SKUs and email addresses.
    const wrap = (s, w, size = 9, face = regular, color = C.ink) => {
      if (!s) return [];
      font(face, size);
      const lines = [];
      const push = text => lines.push({ text, size, face, color });
      let line = "";
      for (const word of s.split(/\s+/)) {
        const joined = line ? line + " " + word : word;
        if (doc.widthOfString(joined) <= w) {
          line = joined;
          continue;
        }
        if (line) push(line);
        line = "";
        for (const ch of word) {
          if (doc.widthOfString(line + ch) > w) { push(line); line = ""; }
          line += ch;
        }
      }
      if (line) push(line);
      return lines;
    };
    const draw = (lines, x, y, w) => lines.forEach(({ text, size, face, color }, i) =>
      put(text, x, y + i * lineHeight, w, size, face, color));
    let y = M;
    const nextPage = () => {
      doc.addPage();
      put(brand, M, M, 228, 15, serif, C.brand, false, 1.4);
      put(`${gst ? "TAX INVOICE" : "INVOICE"}   /   ${number}`, M + 230, M + 4, width - 230, 9, bold, C.ink, true);
      rule(M + 24, C.gold, 0.9);
      y = M + 36;
    };
    const reserve = h => { if (y + h > bottom) nextPage(); };

    // A4 masthead. Keep the original image and its aspect ratio.
    fill(M, y, width, 80, C.cream);
    rule(y, C.gold, 1.35);
    rule(y + 80, C.gold);
    let textX = M + 16;
    if (fs.existsSync(LOGO_PATH)) {
      try {
        doc.image(LOGO_PATH, M + 14, y + 9, { fit: [65, 62], align: "center", valign: "center" });
        textX = M + 91;
      } catch { /* The wordmark remains available without an image. */ }
    }
    const nameWidth = M + width - 186 - textX;
    put(brand, textX, y + 20, nameWidth, 25, serif, C.brand, false, 1.65);
    put("A TRUE STORY OF ELEGANCE", textX + 1, y + 51, nameWidth - 1, 7.4, regular, C.brand, false, 0.85);
    fill(M + width - 171, y + 17, 0.65, 46, C.gold);
    put(gst ? "TAX INVOICE" : "INVOICE", M + width - 157, y + 21, 141, 17, serif, C.ink, true);
    put(number, M + width - 157, y + 46, 141, 10.4, bold, C.brand, true);
    y += 80;

    // Flow paired blocks together. Very long addresses continue with both labels.
    const section = (columns, after = 0) => {
      const count = Math.max(...columns.map(c => c.lines.length));
      if (!count) return;
      const h = 27 + count * lineHeight;
      reserve(h + after <= bottom - M - 36 ? h + after : 27 + lineHeight);
      for (let offset = 0; offset < count;) {
        const take = Math.min(count - offset, Math.floor((bottom - y - 27) / lineHeight));
        for (const { title, x, w, lines } of columns) {
          if (offset >= lines.length) continue;
          label(title, x, y + 7, w);
          draw(lines.slice(offset, offset + take), x, y + 19, w);
        }
        y += take * lineHeight + 27;
        rule(y);
        offset += take;
        if (offset < count) nextPage();
      }
    };
    const col = (title, x, w, lines) => ({ title, x: M + x, w, lines });
    const details = (parts, w) => parts.filter(Boolean).flatMap(s => wrap(s, w, 8.8));
    const gstin = safe(gst ? tax.sellerGstin : company.gstin);
    const seller = [
      gstin && `GSTIN: ${gstin}`, ...(company.addressLines || []).map(safe),
      (company.phones || []).map(safe).filter(Boolean).join(" / "), safe(company.email),
    ].filter(Boolean).join("   |   ");
    if (seller) {
      const lines = wrap(seller, width, 8.3, regular, C.muted);
      for (const line of lines) {
        reserve(22);
        draw([line], M, y + 7, width);
        y += lineHeight;
      }
      y += 11;
      rule(y);
    }
    const place = isExport ? `Outside India (${safe(tax.customerCountry)})`
      : [safe(tax?.placeOfSupply), tax?.placeOfSupplyCode && `(${safe(tax.placeOfSupplyCode)})`].filter(Boolean).join(" ");
    const meta = [
      ["INVOICE DATE", fmtDate(gst ? order.paidAt || order.createdAt : order.createdAt)],
      ["ORDER NO.", safe(order.orderNumber)],
      ["ORDER STATUS", safe(order.status).toUpperCase()],
      ...(gst ? [["PLACE OF SUPPLY", place]] : []),
    ];
    const slot = width / meta.length;
    section(meta.map(([key, value], i) => col(key, i * slot, slot - 8, wrap(value || "-", slot - 8, 9.2, bold))), 74);

    const billing = order.customerGst;
    const buyer = [
      safe(order.buyerCompany), safe(order.buyerEmail),
      order.buyerPhone && `Phone: ${safe(order.buyerPhone)}`,
      gst && `GSTIN: ${safe(billing?.gstin) || "URP"}`,
      gst && billing?.gstin && billing.legalName && `Registered name: ${safe(billing.legalName)}`,
      gst && billing?.gstin && billing.registeredAddress && `Registered address: ${safe(billing.registeredAddress)}`,
    ];
    const a = order.shippingAddress || {};
    const ship = [
      safe(a.addressLine1), safe(a.addressLine2),
      [safe(a.city), [safe(a.state), safe(a.pincode)].filter(Boolean).join(" ")].filter(Boolean).join(", "),
      safe(a.country), a.alternatePhone && `Phone: ${safe(a.alternatePhone)}`,
    ].filter(Boolean);
    const half = width / 2 - 12;
    section([
      col("BILL TO", 0, half, [...wrap(safe(order.buyerName) || "-", half, 9.8, bold), ...details(buyer, half)]),
      col("SHIP TO", half + 24, half, [...wrap(ship[0] || "-", half, 9.8, bold), ...details(ship.slice(1), half)]),
    ], 68);
    if (isExport) {
      const valid = tax.lutValidFrom && tax.lutValidTo
        ? ` (valid ${safe(tax.lutValidFrom)} to ${safe(tax.lutValidTo)})` : "";
      section([col("EXPORT DETAILS", 0, width, [
        ...wrap(`Customer country: ${safe(tax.customerCountry)}${tax.customerCountryCode ? " (" + safe(tax.customerCountryCode) + ")" : ""}   |   Currency: ${safe(tax.currency) || "INR"}   |   Zero-rated export under LUT, no IGST payable`, width, 8.6),
        ...wrap(tax.lutArn ? `LUT ARN: ${safe(tax.lutArn)}${valid}` : "", width, 8.6),
        ...wrap(safe(tax.lutDeclaration), width, 8.4, bold, C.brand),
      ])], 68);
    }

    const intra = gst && !isExport && (Number(tax.cgstAmount) > 0 || Number(tax.sgstAmount) > 0 ||
      (Number(tax.igstAmount) === 0 && String(tax.sellerGstin || "").slice(0, 2) === tax.placeOfSupplyCode));
    const items = Array.isArray(order.items) ? order.items : [];
    const subtotal = items.reduce((sum, it) => sum + (Number(it.subtotal) || 0), 0);
    const shipping = Number(order.shipping?.charge ?? tax?.shippingAmount) || 0;
    // Savings are informational. The stored net rate already includes this reduction.
    const savings = items.reduce((sum, it) => {
      const delta = Math.round(it.listPricePerPiece * 100) - Math.round(it.pricePerPiece * 100);
      return sum + (delta > 0 ? delta * it.pieces : 0);
    }, 0) / 100;
    const totals = [["Total pieces", String(order.totalPieces ?? "-")]];
    if (savings > 0) {
      totals.push(["Before discount", money(subtotal + savings)], ["Bulk discount", "- " + money(savings)]);
    }
    totals.push([gst ? "Product subtotal" : "Subtotal", money(subtotal)]);
    if (shipping > 0) totals.push(["Shipping charges", money(shipping)]);
    if (gst) {
      totals.push(["Total taxable amount", money(tax.taxableAmount)]);
      if (isExport) totals.push(["IGST (export under LUT)", "Nil"]);
      else if (intra) totals.push(["CGST total", money(tax.cgstAmount)], ["SGST total", money(tax.sgstAmount)]);
      else totals.push(["IGST total", money(tax.igstAmount)]);
      totals.push(["Total GST", money(tax.totalTax)]);
      if (Number(tax.roundOff)) totals.push(["Round off", (tax.roundOff < 0 ? "- " : "+ ") + money(Math.abs(tax.roundOff))]);
    }

    const pay = PAYMENT[order.paymentStatus] || { label: safe(order.paymentStatus).toUpperCase() || "-", color: C.muted };
    const payWidth = width - 268;
    const payment = details(order.paymentStatus === "paid" ? [
      order.paidAt && `Paid on: ${fmtDate(order.paidAt)}`,
      order.cfPaymentId && `Payment reference: ${safe(order.cfPaymentId)}`,
    ] : [], payWidth);
    const words = gst ? wrap("Amount in words: " + amountInWords(order.totalAmount), payWidth, 9, bold) : [];
    const note = gst && shipping > 0
      ? wrap(isExport ? "Taxable values include each line's share of shipping. No IGST is payable under LUT."
        : "Taxable values include each line's share of shipping, taxed at the GST rate of the goods supplied.", payWidth, 8.3, regular, C.muted)
      : [];
    const policy = order.invoiceTermsVersion === 2 ? TERMS_V2 : INVOICE_TERMS;
    const terms = policy.flatMap((s, i) => wrap(`${i + 1}. ${s}`, width, 8.5, regular, C.muted));
    const summaryHeight = Math.max(42 + totals.length * 13, 56 + (payment.length + words.length + note.length) * lineHeight);
    const closingHeight = 12 + summaryHeight + 34 + terms.length * lineHeight;

    const columns = gst
      ? [["#",21],["SKU",73],["PRODUCT DETAILS",145],["PCS",31],["NET RATE",54],["TAXABLE",62],["TAX",77],["TOTAL",68]]
      : [["#",24],["SKU",90],["PRODUCT DETAILS",209],["PCS",40],["NET RATE",76],["AMOUNT",92]];
    let pos = M;
    const cells = columns.map(([title, span], i) => {
      const c = { title, x: pos + 5, w: span - 10, right: i >= 3 };
      pos += span;
      return c;
    });
    const tableTop = () => {
      label("ORDER ITEMS", M, y + 2, 185);
      put("All amounts in Rs. (INR)", M + 186, y + 2, width - 186, 8.2, regular, C.muted, true);
      y += 16;
      fill(M, y, width, 23, C.brand);
      for (const c of cells) put(c.title, c.x, y + 8, c.w, 7.5, bold, "#FFFFFF", c.right);
      y += 23;
    };
    const tableHeight = 39;
    const capacity = bottom - M - 36 - tableHeight;
    y += 14;
    let needsHeader = true;
    for (const [i, it] of items.entries()) {
      const setText = Number(it.sets) > 0 ? [
        `${it.sets} ${Number(it.sets) === 1 ? "set" : "sets"}`,
        it.piecesPerSet > 0 && `x ${it.piecesPerSet} pcs`,
        it.remainderPieces > 0 && `+ ${it.remainderPieces} pcs`,
      ].filter(Boolean).join(" ") : "";
      const variant = [safe(it.colour), it.setId && `Set ${safe(it.setId)}`, setText].filter(Boolean).join("  /  ");
      const sizes = (it.setSizes || []).map(s => `${safe(s.size)}×${s.qty}`).join("  /  ");
      const hsn = [it.hsnCode && `HSN: ${safe(it.hsnCode)}`, gst && it.gstRate != null && `GST ${it.gstRate}%`].filter(Boolean).join("  /  ");
      const sku = wrap(safe(it.sku) || skuMissing, cells[1].w, 8.4, bold, C.brand);
      const description = [
        ...wrap(safe(it.name) || "-", cells[2].w, 9.2, bold),
        ...[variant, sizes, hsn].flatMap(s => wrap(s, cells[2].w, 8.1, regular, C.muted)),
      ];
      const taxable = Number(it.taxableValue ?? it.subtotal) || 0;
      const lineTotal = taxable + (Number(it.cgst) || 0) + (Number(it.sgst) || 0) + (Number(it.igst) || 0);
      const taxLines = isExport ? ["Nil"] : intra
        ? ["CGST " + num(it.cgst), "SGST " + num(it.sgst)] : ["IGST " + num(it.igst)];
      const numbers = [[String(it.pieces ?? "-")], [num(it.pricePerPiece)],
        ...(gst ? [[num(taxable)], taxLines, [num(lineTotal)]] : [[num(it.subtotal)]])];
      const length = Math.max(description.length, sku.length, gst ? taxLines.length : 1);
      const height = 12 + lineHeight * length;
      // Keep the last normal row with the totals when that group fits a fresh page.
      const group = height + (i === items.length - 1 ? closingHeight : 0);
      const required = group <= capacity ? group : Math.min(height, capacity);
      if (y + (needsHeader ? tableHeight : 0) + required > bottom) {
        nextPage();
        needsHeader = true;
      }
      if (needsHeader) { tableTop(); needsHeader = false; }
      // Split only rows taller than a whole page. Print the amounts exactly once.
      for (let offset = 0; offset < length;) {
        const take = Math.min(length - offset, Math.floor((bottom - y - 12) / lineHeight));
        const rowH = 12 + take * lineHeight;
        if (i % 2) fill(M, y, width, rowH, C.tint);
        const top = y + 6;
        put(String(i + 1), cells[0].x, top, cells[0].w, 8.3, regular, C.muted);
        draw(sku.slice(offset, offset + take), cells[1].x, top, cells[1].w);
        draw(description.slice(offset, offset + take), cells[2].x, top, cells[2].w);
        if (!offset) numbers.forEach((lines, j) => {
          const c = cells[j + 3];
          const last = j === numbers.length - 1;
          lines.forEach((v, index) => put(v, c.x, top + index * lineHeight, c.w,
            lines.length === 2 || c.title === "TAX" ? 8.1 : 9, last ? bold : regular, C.ink, true));
        });
        else put("Continued", cells[3].x, top, 70, 8.2, regular, C.muted);
        y += rowH;
        rule(y);
        offset += take;
        if (offset < length) { nextPage(); tableTop(); }
      }
    }

    reserve(closingHeight);
    y += 12;
    label("PAYMENT STATUS", M, y + 2, payWidth);
    put(pay.label, M, y + 16, payWidth, 12, bold, pay.color);
    draw(payment, M, y + 34, payWidth);
    draw(words, M, y + 43 + payment.length * lineHeight, payWidth);
    draw(note, M, y + 52 + (payment.length + words.length) * lineHeight, payWidth);
    const tx = M + width - 248;
    const sumY = y;
    for (const [k, v] of totals) {
      put(k, tx + 10, y + 2, 119, 9, regular, C.muted);
      put(v, tx + 132, y + 2, 106, 9, k === "Total GST" ? bold : regular, C.ink, true);
      y += 13;
    }
    y += 4;
    fill(tx, y, 248, 32, C.cream);
    fill(tx, y, 2.5, 32, C.gold);
    put(gst ? "Invoice Total" : "Order Total", tx + 10, y + 10, 90, 11, bold, C.brand);
    put(money(order.totalAmount), tx + 102, y + 8, 136, 13, bold, C.brand, true);
    y = sumY + summaryHeight;
    y += 4;
    rule(y);
    label("TERMS & CONDITIONS", M, y + 10, width);
    draw(terms, M, y + 23, width);

    const { start, count } = doc.bufferedPageRange();
    for (let page = 0; page < count; page++) {
      doc.switchToPage(start + page);
      rule(bottom + 11, C.gold, 0.8);
      put("This is a computer-generated invoice.", M, bottom + 21, width - 99, 8, regular, C.muted);
      put(`Page ${page + 1} of ${count}`, M + width - 98, bottom + 21, 98, 8.5, bold, C.brand, true);
    }
    doc.end();
  });
