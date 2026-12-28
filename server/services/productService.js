// // PURPOSE: All database logic for products lives HERE
// PURPOSE: All database logic for products lives HERE
//FILE:  ->>   server/services/productService.js

import Product from "../models/Product.js";
import slugify from "slugify";
import mongoose from "mongoose";
import { deleteByUrls } from "./r2Service.js";
import { reserveImport } from "./importGuard.js";
import StockRecovery from "../models/StockRecovery.js";
import { productConflict, productWriteFilter } from "./stockWriteGuard.js";
import { logMovement } from "./inventoryService.js";
import Order from "../models/Order.js";
import { isStockMasterZoho } from "./zohoService.js";

import { removePrintedPrice } from "../utils/pageLabel.js";

// Shared responses contain availability decisions only. Current prices still
// require the existing authenticated check-availability endpoint.
import { validateComposition, colourKey } from "../utils/setRules.js";
const catalogueFields = "name slug sku category image images tags description shortDescription metaTitle metaDescription fabric occasion isFeatured isAvailable dispatchEligible stock setConfigs colourImages";
const safeLabel = s => typeof s === "string" && /₹|\b(?:inr|rs\.?|price|mrp|rate|cost)\s*[:= -]*\d|\d\s*\/-/i.test(s) ? removePrintedPrice(s) : s;

function catalogueProduct({ stock, dispatchEligible, setConfigs = [], colourImages = [], ...row }) {
  for (const hidden of ["price","originalPrice","bulkDiscountTiers","lowStockSets","lowStockThreshold","stockVersion","stockReceipt","zohoItemId"]) delete row[hidden];
  for (const key of ["name","description","shortDescription","metaTitle","metaDescription","fabric","occasion","category"])
    row[key] = safeLabel(row[key]);
  row.tags = (row.tags || []).map(t => removePrintedPrice(t)).filter(Boolean);
  row.colourImages = colourImages.map(({colour, images}) => ({colour, images}));
  row.setConfigs = setConfigs.map(({setId,label,piecesPerSet,sizes=[],colours=[]}) => {
    const checked = validateComposition(sizes);
    const valid = !checked.errors.length && checked.piecesPerSet === piecesPerSet &&
      sizes.every(s => Number.isSafeInteger(s.qty)) && setConfigs.filter(s => s.setId === setId).length === 1;
    const counts = new Map();
    for (const c of colours) {
      const k = colourKey(c.colour);
      counts.set(k, (counts.get(k) || 0) + 1);
    }
    return {
      setId, label: label ? removePrintedPrice(label) : label, piecesPerSet,
      sizes: sizes.map(({size,qty}) => ({size,qty})),
      colours: colours.map(({colour,availableSets}) => ({
        colour, canOrder: valid && Boolean(colourKey(colour)) && counts.get(colourKey(colour)) === 1 &&
          Number.isSafeInteger(availableSets) && availableSets > 0,
      })),
    };
  });
  row.canOrder = row.setConfigs.length ? row.setConfigs.some(s => s.colours.some(c => c.canOrder))
    : stock == null || (Number.isSafeInteger(stock) && stock >= 5);
  if (row.canOrder && dispatchEligible !== false) row.dispatchEstimate = "24–48 hours";
  return row;
}

const escapeRegex = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const fold = value => String(value || "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu," ").trim();
const compact = value => value.replaceAll(" ", "");
const singular = word => word.length > 3 && !word.endsWith("ss") ? word.replace(/s$/, "") : word;
function near(a,b) {
  if (a.length < 4 || b.length < 4 || Math.abs(a.length-b.length)>1 ||
    !/^\p{L}+$/u.test(a) || !/^\p{L}+$/u.test(b)) return false;
  let i = 0;
  while (i<a.length && a[i]===b[i]) i++;
  if (a.length!==b.length) return a.length>b.length ? a.slice(i+1)===b.slice(i) : a.slice(i)===b.slice(i+1);
  return a.slice(i+1)===b.slice(i+1) ||
    (a[i]===b[i+1] && a[i+1]===b[i] && a.slice(i+2)===b.slice(i+2));
}
function searchable(p) {
  const attrs = [p.category,p.fabric,p.occasion,...(p.tags || []),
    ...(p.setConfigs || []).flatMap(s => [s.label,...(s.colours || []).map(c=>c.colour),...(s.sizes || []).map(c=>c.size)]),
    ...(p.colourImages || []).map(c=>c.colour)];
  const name = fold(safeLabel(p.name)), sku = fold(p.sku);
  return { id:p._id, name:compact(name), sku:compact(sku), title:name.split(" ").map(singular), codes:sku.split(" "),
    other:[...new Set(attrs.map(s=>fold(removePrintedPrice(s||""))).join(" ").split(" ").filter(Boolean).map(singular))] };
}
function rank(p,key,words) {
  if (p.sku===key) return 0;
  if (p.name===key) return 1;
  if (key.length>=2 && (p.name.includes(key)||p.sku.includes(key))) return 2;
  let score = 2;
  for (const word of words) {
    const matches = t => t===word || (word.length>=2 && t.includes(word));
    if (p.title.some(matches)) continue;
    if (p.other.some(matches) || p.codes.some(matches)) score=Math.max(score,3);
    else if (p.title.some(t=>near(t,word)) || p.other.some(t=>near(t,word))) score=4;
    else return -1;
  }
  return score;
}

// Only public search terms are cached. Every request checks current visibility
// and reads current inventory. Stream the tail of larger catalogues.
let directory;
const searchFields = "sku name category fabric occasion tags setConfigs.label setConfigs.colours.colour setConfigs.sizes.size colourImages.colour";
const readTerms = after => Product.find({isAvailable:true,...(after && {_id:{$gt:after}})})
  .select(searchFields).sort({_id:1}).maxTimeMS(6000).lean();
async function rankedIds(query,text) {
  const q = fold(text);
  if (!q) return [];
  const words = q.split(" ").map(singular), key = compact(q), db = Product.db.db;
  if (!directory || directory.db !== db || directory.until < Date.now()) {
    const first = readTerms().limit(20000).then(rows => rows.map(searchable));
    directory = {db,first,until:Date.now()+15000};
    first.catch(()=>{ if (directory?.first===first) directory=null; });
  }
  const rows = await directory.first;
  const buckets = [[],[],[],[],[]];
  const collect = p => {
    const priority=rank(p,key,words);
    if (priority>=0) buckets[priority].push(p.id);
  };
  for (const p of rows) collect(p);
  if (rows.length===20000) {
    for await (const p of readTerms(rows.at(-1).id).cursor()) collect(searchable(p));
  }
  const ids=buckets.flat(), visible=new Set();
  for(let i=0;i<ids.length;i+=5000) {
    const matches=await Product.find({...query,_id:{$in:ids.slice(i,i+5000)}}).select("_id").maxTimeMS(4000).lean();
    for (const p of matches) visible.add(String(p._id));
  }
  return ids.filter(id=>visible.has(String(id)));
}
// Only overlapping public, unfiltered first-page reads share work.
const listings=new WeakMap();
function getAllProducts(options) {
  const {category,featured,fabric,search,page=1,limit=12}=options;
  if ([category,featured,fabric,search].some(v=>v!==undefined) ||
      ![1,"1"].includes(page) || ![12,"12"].includes(limit)) return listProducts(options);
  const db=Product.db.getClient();
  if (!listings.has(db)) listings.set(db,listProducts(options).finally(()=>listings.delete(db)));
  return listings.get(db);
}
const listProducts = async ({category,featured,fabric,search,page=1,limit=12}) => {
  const invalid = () => { throw Object.assign(new Error("Invalid catalogue filters."),{statusCode:400}); };
  for (const value of [category,fabric,search,featured])
    if (value!==undefined && (typeof value!=="string" || value.length>100 || /[\u0000-\u001f]/.test(value))) invalid();
  if ((search && search.length>80) || (featured && !["true","false"].includes(featured))) invalid();
  const number = v => {
    if (!["number","string"].includes(typeof v) || !/^[1-9]\d{0,6}$/.test(v)) invalid();
    return Number(v);
  };
  const pageNum=number(page), limitNum=Math.min(60,number(limit)), skip=(pageNum-1)*limitNum;
  if (skip>1000000) invalid();
  const query={isAvailable:true};
  if (category?.trim()) query.category=category.trim();
  if (fabric?.trim() && fabric.toLowerCase()!=="all")
    query.fabric={$regex:escapeRegex(fabric.trim()),$options:"i"};
  if (featured==="true") {
    query.isFeatured=true;
    query.$or=[{"setConfigs.colours.availableSets":{$gt:0}},
      {"setConfigs.0":{$exists:false},$or:[{stock:null},{stock:{$gte:5}}]}];
  }
  const ids=search?.trim() ? await rankedIds(query,search) : null;
  const total=ids ? ids.length : await Product.countDocuments(query).maxTimeMS(5000);
  const pageIds=ids?.slice(skip,skip+limitNum);
  const fetch=Product.find(pageIds ? {...query,_id:{$in:pageIds}} : query).select(catalogueFields).maxTimeMS(5000).lean();
  if (!ids) fetch.sort({isFeatured:-1,createdAt:-1,_id:-1}).skip(skip).limit(limitNum);
  const rows=await fetch;
  if (pageIds) {
    const order=new Map(pageIds.map((id,i)=>[String(id),i]));
    rows.sort((a,b)=>order.get(String(a._id))-order.get(String(b._id)));
  }
  return { products:rows.map(catalogueProduct).filter(p=>!query.isFeatured||p.canOrder),
    pagination:{total,page:pageNum,limit:limitNum,pages:Math.ceil(total/limitNum)} };
};
const getProductBySlug = async slug => {
  const p=await Product.findOne({slug,isAvailable:true}).select(catalogueFields).lean();
  if(!p) throw new Error("Product not found");
  return catalogueProduct(p);
};
const getCategories = async () => {
  const [categories,fabrics]=await Promise.all(["category","fabric"].map(field=>
    Product.distinct(field,{isAvailable:true}).maxTimeMS(5000)));
  const labels=rows=>rows.filter(s=>typeof s==="string" && s.trim() && safeLabel(s)===s);
  return {categories:labels(categories),fabrics:labels(fabrics)};
};

const getAdminProducts = async ({
  page = 1,
  limit = 20,
  category,

  search,
  isAvailable,
  isFeatured,
}) => {
  const query = {};

  if (category) query.category = category;
  // Only the "true" filter is supported, matching the public getProducts behaviour.
  // It lets the dashboard get an exact featured count from pagination.total.
  if (isFeatured === "true") query.isFeatured = true;

  if (typeof isAvailable !== "undefined" && isAvailable !== "") {
    query.isAvailable = isAvailable === "true";
  }

  if (search) {
    const safe = escapeRegex(String(search).slice(0, 80));
    query.$or = [
      { name: { $regex: safe, $options: "i" } },
      { category: { $regex: safe, $options: "i" } },
      { slug: { $regex: safe, $options: "i" } },
    ];
  }

  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 20));
  const skip = (pageNum - 1) * limitNum;
  const total = await Product.countDocuments(query);
  const products = await Product.find(query)
    .sort({ createdAt: -1, _id: -1 })
    .skip(skip)
    .limit(limitNum)
    .lean();

  return {
    products,
    pagination: {
      total,
      page: pageNum,
      limit: limitNum,
      pages: Math.ceil(total / limitNum),
    },
  };
};

const getAdminProductById = async (id) => {
  const product = await Product.findById(id).lean();
  if (!product) throw new Error("Product not found");
  return product;
};

// Product create/update always goes through multipart/form-data (because
// image files ride along in the same request), and FormData can only carry
// strings — so the admin form JSON.stringifies the tiers array before
// sending it. This turns that string (or a plain array, if ever called
// directly with JSON) back into clean, validated tier objects.
const normalizeBulkDiscountTiers = (input) => {
  let tiers = input;
  if (typeof tiers === "string") {
    if (!tiers.trim()) return [];
    try {
      tiers = JSON.parse(tiers);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(tiers)) return [];
  return tiers
    .filter(
      (t) =>
        t &&
        t.minPieces !== undefined &&
        t.minPieces !== "" &&
        t.discountPercent !== undefined &&
        t.discountPercent !== "" &&
        Number(t.minPieces) > 0 &&
        Number(t.discountPercent) >= 0 &&
        Number(t.discountPercent) <= 100,
    )
    .map((t) => ({
      minPieces: Number(t.minPieces),
      discountPercent: Number(t.discountPercent),
    }));
};

const normalizeProductPayload = (payload = {}, { isUpdate = false } = {}) => {
  const cleanString = (value) =>
    typeof value === "string" ? value.trim() : "";
  const cleanNumber = (value, fallback = null) => {
    if (value === "" || value === null || typeof value === "undefined")
      return fallback;
    const parsed = Number(value);
    return Number.isNaN(parsed) ? fallback : parsed;
  };

  const tagsInput = Array.isArray(payload.tags)
    ? payload.tags
    : cleanString(payload.tags).split(",");

  const imagesInput = Array.isArray(payload.images)
    ? payload.images
    : cleanString(payload.images).split("\n");

  const data = {
    name: cleanString(payload.name),
    slug:
      cleanString(payload.slug) ||
      slugify(cleanString(payload.name), { lower: true, strict: true }),
    description: cleanString(payload.description),
    shortDescription: cleanString(payload.shortDescription),
    price: cleanNumber(payload.price, isUpdate ? undefined : 0),
    originalPrice: cleanNumber(payload.originalPrice, null),
    image: cleanString(payload.image),
    images: imagesInput.map((item) => cleanString(item)).filter(Boolean),
    category: cleanString(payload.category) || "General",
    tags: tagsInput.map((item) => cleanString(item)).filter(Boolean),
    fabric: cleanString(payload.fabric),
    occasion: cleanString(payload.occasion),
    isAvailable:
      typeof payload.isAvailable === "boolean"
        ? payload.isAvailable
        : payload.isAvailable === "true",
    isFeatured:
      typeof payload.isFeatured === "boolean"
        ? payload.isFeatured
        : payload.isFeatured === "true",

    metaTitle: cleanString(payload.metaTitle),
    metaDescription: cleanString(payload.metaDescription),
    weightGrams:
      payload.weightGrams === undefined
        ? undefined
        : payload.weightGrams === "" || payload.weightGrams === null
          ? null
          : cleanNumber(payload.weightGrams, null),
    dispatchEligible:
      typeof payload.dispatchEligible === "undefined"
        ? undefined
        : typeof payload.dispatchEligible === "boolean"
          ? payload.dispatchEligible
          : payload.dispatchEligible === "true",
    hsnCode: cleanString(payload.hsnCode) || undefined,
    gstRate:
      payload.gstRate === "" ||
      payload.gstRate === null ||
      typeof payload.gstRate === "undefined"
        ? undefined
        : cleanNumber(payload.gstRate, undefined),
    sku: cleanString(payload.sku).toUpperCase() || undefined,
    lowStockThreshold: cleanNumber(payload.lowStockThreshold, undefined), //  Stock Ready Architecture — optional; blank/undefined = stock not tracked (unlimited), same as before
    stock:
      payload.stock === "" ||
      payload.stock === null ||
      typeof payload.stock === "undefined"
        ? null
        : cleanNumber(payload.stock, null),
    //  Bulk Discount (Future Ready) — optional tiers array
    bulkDiscountTiers: normalizeBulkDiscountTiers(payload.bulkDiscountTiers),
  };

  if (isUpdate) {
    // On update ONLY change what the caller actually sent.
    for (const key of Object.keys(data)) {
      if (payload[key] === undefined) delete data[key];
    }
    if (!cleanString(payload.slug)) delete data.slug;
    if (!cleanString(payload.category)) delete data.category;
    Object.keys(data).forEach((key) => {
      if (typeof data[key] === "undefined") delete data[key];
    });
  }

  return data;
};

const ensureValidProduct = async (data, currentId = null) => {
  if (!data.name) throw new Error("Product name is required");
  if (!data.slug) throw new Error("Product slug is required");
  if (!data.description) throw new Error("Description is required");
  if (!data.image) throw new Error("Main image URL is required");
  if (typeof data.price !== "number" || data.price < 0)
    throw new Error("Valid price is required");

  if (data.sku) {
    if (!/^[A-Z0-9][A-Z0-9._-]{0,39}$/.test(data.sku))
      throw new Error(
        "SKU may only contain letters, numbers, . _ - (max 40, no spaces)",
      );
    const skuOwner = await Product.findOne({ sku: data.sku })
      .select("_id")
      .lean();
    if (skuOwner && String(skuOwner._id) !== String(currentId))
      throw new Error("A product with this SKU already exists");
  }
  if (typeof data.lowStockThreshold === "number" && data.lowStockThreshold < 0)
    throw new Error("Low-stock threshold cannot be negative");

  const existing = await Product.findOne({ slug: data.slug });

  if (existing && String(existing._id) !== String(currentId)) {
    throw new Error("A product with this slug already exists");
  }
};

const productWrite = { writeConcern: { w: "majority", j: true } };
const productSnapshot = id => Product.findById(id)
  .select("+stockVersion +stockReceipt").read("primary").readConcern("majority").lean();

function visibleProduct(doc) {
  const row = doc.toObject();
  delete row.stockVersion;
  delete row.stockReceipt;
  return row;
}

function validatePieceInput(data, raw) {
  if (!Object.hasOwn(data, "stock") || raw === undefined || raw === null || raw === "") return;
  if ((typeof raw !== "number" &&
       (typeof raw !== "string" || !/^\d+(?:\.0+)?$/.test(raw.trim()))) ||
      !Number.isSafeInteger(data.stock) || data.stock < 0)
    throw Object.assign(new Error("Stock must be a non-negative whole number."), { statusCode: 400 });
}

const createProduct = async (payload, actor = "admin") => {
  const data = normalizeProductPayload(payload);
  validatePieceInput(data, payload?.stock);
  if (isStockMasterZoho() && data.sku && data.stock > 0)
    throw Object.assign(new Error("Stock for this SKU is managed by Zoho. Start at zero and sync."),
      { statusCode: 409 });
  await ensureValidProduct(data);
  if (data.stock != null) data.stockVersion = 1;
  const product = await new Product(data).save(productWrite);
    directory=null;
  if (data.stock != null)
    await logMovement({ product, type: "manual_set", before: null, after: data.stock,
      actor, note: "Product created" });
  return visibleProduct(product);
};

// const updateProduct = async (id, payload) => {
//   const existing = await Product.findById(id);
//   if (!existing) throw new Error("Product not found");

//   const data = normalizeProductPayload(payload, { isUpdate: true });
//   const merged = {
//     ...existing.toObject(),
//     ...data,
//   };

//   await ensureValidProduct(merged, id);

//   Object.assign(existing, data);
//   await existing.save();
//   return existing.toObject();
// };

// const deleteProduct = async (id) => {
//   // 1.find  forstly   product   that is  for    the  getting  the   image  link

//   const product = await Product.findById(id);

//   if (!product) throw new Error("Product not found");

//   // 2.delete  the  product  from  the  database
//   await Product.findByIdAndDelete(id);

//   // 3. collect  the  image  path
//   const imagesToDelete = new Set();

//   if (product.image && product.image.startsWith("/uploads/")) {
//     imagesToDelete.add(product.image);
//   }

//   if (product.images && Array.isArray(product.images)) {
//     product.images.forEach((img) => {
//       if (img && img.startsWith("/uploads/")) {
//         imagesToDelete.add(img);
//       }
//     });
//   }

//   // 3b. images stored on Cloudflare R2 (bulk import) — best effort, never throws
//   await deleteByUrls(
//     [product.image, ...(product.images || [])].filter(Boolean),
//   );

//   // 4.delete  the  physical  file  from  the   server
//   for (const imgUrl of imagesToDelete) {
//     try {
//       const filePath = path.join(process.cwd(), imgUrl.replace(/^\//, ""));
//       await fs.unlink(filePath);
//       // console.log(`Successfully deleted physical file: ${filePath}`);
//     } catch (error) {
//       // console.log(`Could not delete file ${imgUrl}. Error: ${error.message}`);
//     }
//   }

//   return { deleted: true };
// };

// ── Image cleanup (safe) ─────────────────────────────────────────────────────
// A file is removed ONLY if no other product AND no order snapshot still uses it.
export const cleanupUnreferencedImages = async (urls = []) => {
  const unique = [
    ...new Set(urls.filter((u) => typeof u === "string" && u.trim())),
  ];
  for (const url of unique) {
    try {
      const [usedByProduct, usedByOrder] = await Promise.all([
        Product.exists({ $or: [{ image: url }, { images: url }] }),
        Order.exists({ "items.image": url }),
      ]);
      if (usedByProduct || usedByOrder) continue;
      // Historical local uploads are inventoried separately before removal.
      await deleteByUrls([url]);
    } catch (e) {
      console.warn(
        "[products] image cleanup skipped for one file:",
        e?.message,
      );
    }
  }
};

const collectImages = (p) =>
  [p?.image, ...(Array.isArray(p?.images) ? p.images : []),
    ...(p?.colourImages || []).flatMap(row => row.images || [])].filter(Boolean);

const updateProduct = async (id, payload, actor = "admin") => {
  const before = await productSnapshot(id);
  if (!before) throw new Error("Product not found");
  const guard = productWriteFilter(before);
  const existing = Product.hydrate(before, null, { defaults: false });
  const data = normalizeProductPayload(payload, { isUpdate: true });
  if (before.setConfigs?.length ||
      (isStockMasterZoho() && (before.sku || data.sku || before.zohoItemId)))
    delete data.stock;
  validatePieceInput(data, payload?.stock);
  const previous = before.stock ?? null;
  const changed = Object.hasOwn(data, "stock") && data.stock !== previous;
  if (changed) {
    if (payload.updatedAt !== undefined &&
        +new Date(payload.updatedAt) !== +before.updatedAt) throw productConflict();
    data.stockVersion = (before.stockVersion ?? 0) + 1;
  } else delete data.stock;

  const merged = {
    ...existing.toObject(),
    ...data,
  };

  await ensureValidProduct(merged, id);

  const oldImages = collectImages(existing.toObject());
  Object.assign(existing, data);
  // Mongoose adds this predicate to the same update that saves the document.
  existing.$where = existing.$where ? { $and: [existing.$where, guard] } : guard;
  try {
    await existing.save(productWrite);
    directory=null;
  } catch (error) {
    if (error.name === "DocumentNotFoundError" || error.name === "VersionError")
      throw productConflict();
    throw error;
  }
  if (changed)
    await logMovement({ product: existing, type: "manual_set", before: previous,
      after: data.stock, actor, note: "Product edited" });

  const keep = new Set(collectImages(existing.toObject()));
  await cleanupUnreferencedImages(oldImages.filter((u) => !keep.has(u)));

  return visibleProduct(existing);
};

const deleteProduct = async (id) => {
  if (!mongoose.isValidObjectId(id)) throw new Error("Product not found");
  const lease = await reserveImport("product-delete");
  let product;
  try {
    product = await productSnapshot(id);
    if (!product) throw new Error("Product not found");
    const inFlight = await Order.exists({
      "items.product": product._id,
      $or: [
        { status: "pending", paymentStatus: "pending" },
        { paymentStatus: "paid", status: { $in: ["pending", "confirmed", "processing", "shipped"] } },
        { status: "pending", stockRecoveryId: { $exists: true }, setReservedUntil: { $type: "date" } },
        { status: "cancelled", paymentStatus: "paid", stockDeducted: true, stockRestored: { $ne: true } },
        { setStockReserved: true, stockRestored: { $ne: true }, status: { $ne: "delivered" } },
        { "paymentFailureReceipts.state": "pending" },
        { "setReservation.releaseKey": { $exists: true } },
        { paidReturnKey: { $exists: true } },
      ],
    }).read("primary").readConcern("majority");
    if (inFlight || await StockRecovery.exists({
      "lines.product": product._id, completedAt: null,
    }).read("primary").readConcern("majority"))
      throw Object.assign(new Error(
        "An active order or stock return still needs this product. Mark it unavailable instead."
      ), { statusCode: 409 });

    const until = await lease.guard().catch(() => { throw productConflict(); });
    if (!(until instanceof Date)) throw productConflict();
    const result = await Product.collection.deleteOne({
      _id: product._id, ...productWriteFilter(product, until),
    }, productWrite);
    if (!result.acknowledged || result.deletedCount !== 1) throw productConflict();
    directory=null;
  } finally {
    await lease.release();
  }
  await cleanupUnreferencedImages(collectImages(product));

  return { deleted: true };
};

// NEW: check which of the given product IDs still exist AND are available.
// Used by the cart page to detect deleted/unavailable products WITHOUT
// depending on pagination limits — this works correctly no matter how
// large the product catalog grows.
export const checkProductsAvailability = async (ids, priced = false) => {
  const validIds = ids.filter(id=>typeof id==="string" && /^[a-f0-9]{24}$/i.test(id));
  const products = await Product.find({
    _id: { $in: validIds },
    isAvailable: true,
  })
    .select(priced ? "_id price originalPrice bulkDiscountTiers" : "_id")
    .lean();
  return {
    availableIds: products.map((p) => String(p._id)),
    ...(priced ? { prices: products } : {}),
  };
};

// Add sample products to empty database — for testing only

const seedProducts = async () => {
  const count = await Product.countDocuments();
  // If products already exist, do nothing — prevent duplicates

  if (count > 0) return;

  const sampleProducts = [
    {
      name: "Royal Banarasi Silk Saree",
      slug: "royal-banarasi-silk-saree",
      description:
        "A stunning Banarasi silk saree with intricate gold zari work. This masterpiece of Indian weaving tradition features elaborate floral motifs and a rich pallu with temple border. Perfect for weddings and festive occasions. The saree comes with a matching unstitched blouse piece.",
      shortDescription: "Exquisite gold zari Banarasi silk saree for weddings",
      price: 12500,
      originalPrice: 18000,
      image:
        "https://images.unsplash.com/photo-1610030469983-98e550d6193c?w=800&q=80",
      images: [
        "https://images.unsplash.com/photo-1610030469983-98e550d6193c?w=800&q=80",
        "https://images.unsplash.com/photo-1583391733956-6c5b800ee1c6?w=800&q=80",
      ],
      category: "Sarees",
      tags: ["banarasi", "silk", "wedding", "festive"],
      fabric: "Pure Silk",
      occasion: "Wedding",
      isFeatured: true,
      metaTitle: "Royal Banarasi Silk Saree | Premium Wedding Sarees",
      metaDescription:
        "Buy authentic Royal Banarasi Silk Saree with intricate gold zari work. Perfect for weddings and festive occasions.",
    },
    {
      name: "Anarkali Embroidered Suit",
      slug: "anarkali-embroidered-suit",
      description:
        "A floor-length Anarkali suit crafted with heavy embroidery and mirror work. Features a flared silhouette with a fitted bodice, adorned with delicate sequin and thread embroidery. Comes with churidar and dupatta. This ensemble radiates elegance and grace.",
      shortDescription: "Stunning floor-length Anarkali with heavy embroidery",
      price: 8900,
      originalPrice: 12000,
      image:
        "https://images.unsplash.com/photo-1614519379172-32183e78b3b6?w=800&q=80",
      images: [
        "https://images.unsplash.com/photo-1614519379172-32183e78b3b6?w=800&q=80",
      ],
      category: "Suits",
      tags: ["anarkali", "embroidery", "festive", "ethnic"],
      fabric: "Georgette",
      occasion: "Festive",
      isFeatured: true,
      metaTitle: "Anarkali Embroidered Suit | Designer Ethnic Wear",
      metaDescription:
        "Elegant Anarkali Embroidered Suit with heavy mirror work and sequin embroidery. Perfect for festive occasions.",
    },
    {
      name: "Chanderi Cotton Silk Saree",
      slug: "chanderi-cotton-silk-saree",
      description:
        "Lightweight and lustrous Chanderi cotton silk saree with delicate silver zari border. The subtle sheen and soft drape make it perfect for daytime events and office wear. Features traditional butis scattered across the body with a refined border.",
      shortDescription: "Lightweight Chanderi silk with silver zari border",
      price: 4500,
      originalPrice: 6000,
      image:
        "https://images.unsplash.com/photo-1605518216938-7c31b7b14ad0?w=800&q=80",
      images: [
        "https://images.unsplash.com/photo-1605518216938-7c31b7b14ad0?w=800&q=80",
      ],
      category: "Sarees",
      tags: ["chanderi", "cotton", "silk", "casual", "office"],
      fabric: "Cotton Silk",
      occasion: "Casual",
      isFeatured: false,
      metaTitle: "Chanderi Cotton Silk Saree | Casual & Office Wear",
      metaDescription:
        "Elegant Chanderi Cotton Silk Saree with silver zari border. Lightweight and perfect for daily and office wear.",
    },
    {
      name: "Bridal Lehenga Choli",
      slug: "bridal-lehenga-choli",
      description:
        "An opulent bridal lehenga featuring extensive hand embroidery with gold and silver threads, kundan work, and delicate mirror embellishments. The lehenga has a full flared skirt with multiple layers, paired with a heavily embroidered choli and a matching dupatta with scalloped borders.",
      shortDescription:
        "Opulent hand-embroidered bridal lehenga with kundan work",
      price: 45000,
      originalPrice: 65000,
      image:
        "https://images.unsplash.com/photo-1593030761757-71fae45fa0e7?w=800&q=80",
      images: [
        "https://images.unsplash.com/photo-1593030761757-71fae45fa0e7?w=800&q=80",
      ],
      category: "Lehengas",
      tags: ["bridal", "lehenga", "wedding", "kundan", "premium"],
      fabric: "Velvet & Net",
      occasion: "Bridal",
      isFeatured: true,
      metaTitle: "Bridal Lehenga Choli | Premium Wedding Lehengas",
      metaDescription:
        "Opulent bridal lehenga choli with hand embroidery, kundan work, and mirror embellishments. Your dream wedding outfit.",
    },
    {
      name: "Kantha Stitch Silk Saree",
      slug: "kantha-stitch-silk-saree",
      description:
        "A beautiful Bengal silk saree featuring the traditional Kantha embroidery stitch. Hand-stitched by skilled artisans, each saree tells a story through its intricate running stitch patterns depicting nature, mythology, and folk tales. A true collector's piece.",
      shortDescription:
        "Handcrafted Bengal silk with traditional Kantha embroidery",
      price: 7800,
      originalPrice: 10500,
      image:
        "https://images.unsplash.com/photo-1601933973783-43cf8a7d4c5f?w=800&q=80",
      images: [
        "https://images.unsplash.com/photo-1601933973783-43cf8a7d4c5f?w=800&q=80",
      ],
      category: "Sarees",
      tags: ["kantha", "bengal", "silk", "handcrafted", "artisan"],
      fabric: "Pure Silk",
      occasion: "Festive",
      isFeatured: false,
      metaTitle: "Kantha Stitch Silk Saree | Handcrafted Bengal Artisan Sarees",
      metaDescription:
        "Authentic Kantha Stitch Silk Saree handcrafted by Bengal artisans. Each piece is unique with traditional running stitch patterns.",
    },
    {
      name: "Palazzo Printed Kurti Set",
      slug: "palazzo-printed-kurti-set",
      description:
        "A chic contemporary kurti set featuring a flowy printed kurti paired with wide-leg palazzo pants. The set uses premium rayon fabric with vibrant block prints inspired by Rajasthani motifs. Comfortable for all-day wear and stylish enough for casual outings.",
      shortDescription: "Flowy Rajasthani block-print kurti with wide palazzo",
      price: 2800,
      originalPrice: 3800,
      image:
        "https://images.unsplash.com/photo-1594938298603-c8148c4dae35?w=800&q=80",
      images: [
        "https://images.unsplash.com/photo-1594938298603-c8148c4dae35?w=800&q=80",
      ],
      category: "Kurtis",
      tags: ["kurti", "palazzo", "printed", "casual", "daily wear"],
      fabric: "Rayon",
      occasion: "Casual",
      isFeatured: false,
      metaTitle: "Palazzo Printed Kurti Set | Casual Ethnic Wear",
      metaDescription:
        "Trendy Palazzo Printed Kurti Set with Rajasthani block prints. Comfortable rayon fabric perfect for daily and casual wear.",
    },
    {
      name: "Heavy Embellished Gown",
      slug: "heavy-embellished-gown",
      description:
        "A show-stopping evening gown with heavy stone work and sequin embellishments across the bodice and flowing skirt. This Indo-western fusion piece combines the elegance of Western silhouette with traditional Indian embroidery work. Features a dramatic train and off-shoulder design.",
      shortDescription:
        "Indo-western sequin gown with dramatic stone embellishments",
      price: 22000,
      originalPrice: 30000,
      image:
        "https://images.unsplash.com/photo-1507679799987-c73779587ccf?w=800&q=80",
      images: [
        "https://images.unsplash.com/photo-1507679799987-c73779587ccf?w=800&q=80",
      ],
      category: "Gowns",
      tags: ["gown", "indo-western", "sequin", "party", "evening"],
      fabric: "Net & Silk",
      occasion: "Party",
      isFeatured: true,
      metaTitle: "Heavy Embellished Gown | Indo-Western Party Wear",
      metaDescription:
        "Stunning Indo-western embellished gown with heavy stone work and sequins. Perfect for receptions and evening parties.",
    },
    {
      name: "Tussar Silk Salwar Kameez",
      slug: "tussar-silk-salwar-kameez",
      description:
        "An elegant Tussar silk salwar kameez with hand-painted madhubani motifs. The natural texture of Tussar silk gives it an earthy, authentic appeal. Features a straight-cut kameez with side slits and a matching straight salwar. A perfect blend of art and fashion.",
      shortDescription: "Natural Tussar silk with hand-painted Madhubani art",
      price: 6500,
      originalPrice: 8800,
      image:
        "https://images.unsplash.com/photo-1583391733956-6c5b800ee1c6?w=800&q=80",
      images: [
        "https://images.unsplash.com/photo-1583391733956-6c5b800ee1c6?w=800&q=80",
      ],
      category: "Suits",
      tags: ["tussar", "silk", "madhubani", "handpainted", "artisan"],
      fabric: "Tussar Silk",
      occasion: "Semi-Formal",
      isFeatured: false,
      metaTitle:
        "Tussar Silk Salwar Kameez | Madhubani Hand-painted Ethnic Wear",
      metaDescription:
        "Authentic Tussar Silk Salwar Kameez with hand-painted Madhubani motifs. Unique artisan piece blending art and fashion.",
    },
  ];

  // insertMany = add multiple documents at once — faster than one by one
  await Product.insertMany(sampleProducts);
  // console.log('Sample products seeded successfully');
};

export {
  createProduct,
  deleteProduct,
  getAdminProductById,
  getAdminProducts,
  getAllProducts,
  getProductBySlug,
  getCategories,
  seedProducts,
  updateProduct,
};
