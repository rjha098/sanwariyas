// FILE: server/scripts/sampleInvoice.js
// Run from the server folder AFTER `npm install pdfkit`:
//     node scripts/sampleInvoice.js
// It writes sample-invoice-1.pdf (one product) and sample-invoice-2.pdf (many products with
// long names/addresses, several pages). Open both and check the layout. No database is used.

import fs from "fs";
import { buildInvoicePdf } from "../services/invoiceService.js";
import { getCompanyDetails } from "../config/company.js";

const base = {
  invoiceNumber: "INV-20261202-ABCDE",
  orderNumber: "ORD-1001",
  createdAt: new Date(),
  status: "confirmed",
  buyerName: "Rahul Sharma",
  buyerCompany: "Sharma Textiles Pvt Ltd",
  buyerEmail: "rahul@example.com",
  buyerPhone: "919876543210",
  shippingAddress: {
    addressLine1: "Plot 12, Very Long Industrial Area Road Name, Opposite The Big Famous Landmark Building",
    addressLine2: "Near the old mill compound",
    city: "Surat",
    state: "Gujarat",
    pincode: "395003",
    country: "India",
    alternatePhone: "9000000000",
  },
  paymentStatus: "paid",
  paidAt: new Date(),
  cfPaymentId: "123456789",
};

const items = (n, long) =>
  Array.from({ length: n }, (_, i) => ({
    name: long
      ? `Cotton Straight 3-Piece Suit With Embroidered Dupatta And Extra Long Descriptive Design Name ${i + 1}`
      : "Cotton Straight 3-Piece Suit",
    pricePerPiece: 850,
    pieces: 10 + (i % 4) * 5,
    sets: 2 + (i % 4),
    remainderPieces: 0,
    subtotal: (10 + (i % 4) * 5) * 850,
  }));

const make = (n, long) => {
  const list = items(n, long);
  return {
    ...base,
    items: list,
    totalPieces: list.reduce((s, x) => s + x.pieces, 0),
    totalAmount: list.reduce((s, x) => s + x.subtotal, 0),
  };
};

fs.writeFileSync("sample-invoice-1.pdf", await buildInvoicePdf(make(1, false), getCompanyDetails()));
fs.writeFileSync("sample-invoice-2.pdf", await buildInvoicePdf(make(45, true), getCompanyDetails()));
console.log("Written: sample-invoice-1.pdf and sample-invoice-2.pdf");