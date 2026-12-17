// FILE: server/utils/bulkImportRules.js
// Pure (dependency-free) CSV row rules for bulk product import.

import slugify from "slugify";
import { ALLOWED_IMAGE_EXTENSIONS } from "../services/imageService.js";

export const MAX_ROWS = 1000;
export const MAX_EXTRA_IMAGES = 4;

export const CSV_HEADERS = [
  "sku",
  "name",
  "description",
  "price",
  "category",
  "image",
  "images",
  "slug",
  "shortDescription",
  "originalPrice",
  "tags",
  "fabric",
  "occasion",
  "stock",
  "lowStockThreshold",
  "isAvailable",
  "isFeatured",
  "metaTitle",
  "metaDescription",
  "hsnCode",
  "gstRate",
];

const ALIASES = {
  sku: "sku",
  stylecode: "sku",
  name: "name",
  productname: "name",
  title: "name",
  description: "description",
  shortdescription: "shortDescription",
  price: "price",
  wholesaleprice: "price",
  originalprice: "originalPrice",
  mrp: "originalPrice",
  hsn: "hsnCode",
  hsncode: "hsnCode",
  gst: "gstRate",
  gstrate: "gstRate",
  category: "category",
  image: "image",
  mainimage: "image",
  images: "images",
  extraimages: "images",
  moreimages: "images",
  slug: "slug",
  tags: "tags",
  fabric: "fabric",
  occasion: "occasion",
  stock: "stock",
  quantity: "stock",
  qty: "stock",
  lowstockthreshold: "lowStockThreshold",
  lowstock: "lowStockThreshold",
  isavailable: "isAvailable",
  available: "isAvailable",
  isfeatured: "isFeatured",
  featured: "isFeatured",
  metatitle: "metaTitle",
  metadescription: "metaDescription",
};

// "Short Description", "short_description", "SHORT-DESCRIPTION" → shortDescription
export const canonicalHeader = (header) => {
  const key = String(header ?? "")
    .replace(/^\uFEFF/, "")
    .trim()
    .toLowerCase()
    .replace(/[\s_\-]+/g, "");
  return ALIASES[key] || null;
};

const clean = (value) => (typeof value === "string" ? value.trim() : "");

export const splitList = (value, separators = /[|;\n]/) =>
  clean(value)
    .split(separators)
    .map((item) => item.trim())
    .filter(Boolean);

export const parseBoolean = (value, fallback) => {
  const text = clean(value).toLowerCase();
  if (!text) return fallback;
  if (["true", "yes", "y", "1"].includes(text)) return true;
  if (["false", "no", "n", "0"].includes(text)) return false;
  return null; // invalid
};

// Strict number: allows "₹", "Rs", commas and spaces, rejects everything else.
export const parseNumber = (value) => {
  const text = clean(value).replace(/^(₹|rs\.?|inr)\s*/i, "").replace(/[,\s]/g, "");
  if (!text) return undefined;
  if (!/^\d+(\.\d+)?$/.test(text)) return NaN;
  return Number(text);
};

export const extensionOf = (filename) => {
  const match = /\.([a-z0-9]+)$/i.exec(filename);
  return match ? match[1].toLowerCase() : "";
};

export const normalizeImageName = (filename) =>
  clean(filename).replace(/\\/g, "/").split("/").pop().toLowerCase();

// Returns { errors: string[], data }. `row` uses canonical header names.
export const validateRow = (row) => {
  const errors = [];
  const data = {};

  const sku = clean(row.sku).toUpperCase();
  if (!sku) errors.push("sku is required");
  else if (!/^[A-Z0-9][A-Z0-9._-]{0,39}$/.test(sku))
    errors.push("sku may only contain letters, numbers, . _ - (max 40 characters, no spaces)");
  data.sku = sku;

  data.name = clean(row.name);
  if (!data.name) errors.push("name is required");
  else if (data.name.length > 150) errors.push("name is longer than 150 characters");

  data.description = clean(row.description);
  if (!data.description) errors.push("description is required");
  else if (data.description.length > 5000) errors.push("description is longer than 5000 characters");

  const price = parseNumber(row.price);
  if (price === undefined) errors.push("price is required");
  else if (Number.isNaN(price)) errors.push("price must be a number (e.g. 599)");
  else data.price = price;

  const originalPrice = parseNumber(row.originalPrice);
  if (Number.isNaN(originalPrice)) errors.push("originalPrice must be a number");
  else if (originalPrice !== undefined) {
    if (typeof data.price === "number" && originalPrice < data.price)
      errors.push("originalPrice cannot be lower than price");
    else data.originalPrice = originalPrice;
  }

  data.category = clean(row.category);
  if (!data.category) errors.push("category is required");
  else if (data.category.length > 60) errors.push("category is longer than 60 characters");

  const stockText = clean(row.stock);
  if (stockText !== "") {
    const stock = parseNumber(stockText);
    if (Number.isNaN(stock) || !Number.isInteger(stock) || stock < 0)
      errors.push("stock must be a whole number, 0 or more (leave blank for 'not tracked')");
    else data.stock = stock;
  }

  const lowText = clean(row.lowStockThreshold);
  if (lowText !== "") {
    const low = parseNumber(lowText);
    if (Number.isNaN(low) || !Number.isInteger(low) || low < 0)
      errors.push("lowStockThreshold must be a whole number, 0 or more");
    else data.lowStockThreshold = low;
  }

  const hsn = clean(row.hsnCode);
  if (hsn) {
    if (!/^\d{4,8}$/.test(hsn)) errors.push("hsnCode must be 4 to 8 digits");
    else data.hsnCode = hsn;
  }
  const gstText = clean(row.gstRate).replace(/%$/, "");
  if (gstText !== "") {
    const rate = parseNumber(gstText);
    if (Number.isNaN(rate) || ![0, 5, 12, 18, 28].includes(rate))
      errors.push("gstRate must be one of 0, 5, 12, 18 or 28");
    else data.gstRate = rate;
  }

  for (const field of ["isAvailable", "isFeatured"]) {
    const parsed = parseBoolean(row[field], undefined);
    if (parsed === null) errors.push(`${field} must be true or false`);
    else if (parsed !== undefined) data[field] = parsed;
  }

  for (const field of ["shortDescription", "fabric", "occasion", "metaTitle", "metaDescription"]) {
    const value = clean(row[field]);
    if (value) data[field] = value;
  }
  const tags = splitList(row.tags, /[|,;]/);
  if (tags.length) data.tags = [...new Set(tags)].slice(0, 20);

  const slugSource = clean(row.slug) || `${data.name}-${sku}`;
  data.slug = slugify(slugSource, { lower: true, strict: true });
  if (!data.slug) errors.push("slug could not be generated");

  const main = normalizeImageName(row.image);
  const extras = splitList(row.images).map(normalizeImageName);
  if (!main) errors.push("image (main image file name) is required");
  if (extras.length > MAX_EXTRA_IMAGES)
    errors.push(`images can list at most ${MAX_EXTRA_IMAGES} extra files`);
  const allNames = [main, ...extras].filter(Boolean);
  if (new Set(allNames).size !== allNames.length)
    errors.push("the same image file is listed more than once");
  for (const name of allNames) {
    if (!ALLOWED_IMAGE_EXTENSIONS.includes(extensionOf(name)))
      errors.push(`"${name}" is not a supported image type (use jpg, png, webp, heic ...)`);
  }
  data.imageNames = allNames;

  return { errors, data };
};

export const buildTemplateCsv = () => {
  const header = CSV_HEADERS.join(",");
  const sample = [
    "SW-1001",
    "Cotton Straight 3-Piece Suit",
    "Pure cotton 3-piece suit with printed dupatta.",
    "749",
    "Straight 3-Piece",
    "sw-1001-front.heic",
    "sw-1001-back.jpg|sw-1001-detail.jpg",
    "",
    "Pure cotton printed 3-piece suit",
    "999",
    "cotton|printed|3-piece",
    "Cotton",
    "Daily wear",
    "120",
    "10",
    "true",
    "false",
    "",
    "",
  ].map((cell) => (/[",\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell));
  return `${header}\n${sample.join(",")}\n`;
};