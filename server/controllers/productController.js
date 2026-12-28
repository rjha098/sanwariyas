//File: Server/controllers/productController.js 
// PURPOSE: Receive HTTP request → call service → send response

import * as productService from "../services/productService.js";
import Product from "../models/Product.js";
import { actorFrom, logAudit } from "../services/auditService.js";

const getProducts = async (req, res) => {
  try {
    if(Object.keys(req.query).some(key=>/[\[\]$]/.test(key)))return res.status(400).json({success:false,message:"Invalid catalogue filters."});
    const { category, featured, fabric, search, page, limit } = req.query;
    const data = await productService.getAllProducts({
      category,
      featured,
      fabric,
      search,
      page,
      limit,
    });
    res.json({ success: true, ...data });
  } catch (error) {
    res
      .status(error.statusCode===400?400:500).json({ success: false, message: "Could not load products." });
  }
};

// NEW: given a list of product IDs (from a customer's cart), return only
// the ones that are still available. Powers the cart page's orphan-check
// — no pagination limit involved, so it stays correct at any catalog size.
const checkProductsAvailability = async (req, res) => {
  try {
    const ids=req.body?.ids;
    if (!Array.isArray(ids) || ids.length>500) {
      return res
        .status(400)
        .json({ success: false, message: "Supply up to 500 product IDs." });
    }
    const result = await productService.checkProductsAvailability(ids, Boolean(req.authUser));
    res.json({ success: true, ...result });
  } catch (error) {
    res.status(500).json({ success: false, message: "Could not check availability." });
  }
};

const getProductBySlug = async (req, res) => {
  try {
    const product = await productService.getProductBySlug(req.params.slug);
    res.json({ success: true, product });
  } catch (error) {
    const status = error.message === "Product not found" ? 404 : 500;
    res.status(status).json({ success: false, message: status === 404 ? "Product not found" : "Could not load product." });
  }
};

const getCategories = async (req, res) => {
  try {
    const filters=await productService.getCategories();
    res.json({success:true,...filters});
  } catch (error) {
    res.status(500).json({ success: false, message: "Could not load categories." });
  }
};

const getAdminProducts = async (req, res) => {
  try {
    const { page, limit, category, search, isAvailable, isFeatured } =
      req.query;
    const data = await productService.getAdminProducts({
      page,
      limit,
      category,
      search,
      isAvailable,
      isFeatured,
    });

    res.json({ success: true, ...data });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

const getAdminProductById = async (req, res) => {
  try {
    const product = await productService.getAdminProductById(req.params.id);
    res.json({ success: true, product });
  } catch (error) {
    const status = error.message === "Product not found" ? 404 : 500;
    res.status(status).json({ success: false, message: error.message });
  }
};


const fileUrl = (f) => {
  if (!f.publicUrl) throw new Error("Image upload was not confirmed.");
  return f.publicUrl;
};
const uploadedUrls = (req) =>
  Object.values(req.files || {}).flat().map((f) => f.publicUrl).filter(Boolean);

const createProduct = async (req, res) => {
  try {
    if (req.files?.image?.[0]) req.body.image = fileUrl(req.files.image[0]);
    if (req.files?.images?.length) req.body.images = req.files.images.map(fileUrl);
    const product = await productService.createProduct(req.body, actorFrom(req).actor);
    await logAudit({ req, action: "product.created", entityType: "product", entityId: product._id, entityLabel: product.name, after: { name: product.name, sku: product.sku, price: product.price } });
    res.status(201).json({ success: true, product, message: "Product created successfully" });
  } catch (error) {
    await productService.cleanupUnreferencedImages(uploadedUrls(req));
    res.status(error.statusCode === 409 ? 409 : 400).json({ success: false, message: error.message });
  }
};

const updateProduct = async (req, res) => {
  try {
    if (req.files?.image?.[0]) req.body.image = fileUrl(req.files.image[0]);
    if (req.files?.images?.length) {
      const existingGallery = Array.isArray(req.body.images)
        ? req.body.images
        : String(req.body.images || "").split("\n");
      req.body.images = [
        ...existingGallery.map((u) => String(u).trim()).filter(Boolean),
        ...req.files.images.map(fileUrl),
      ];
    }
    const before = await Product.findById(req.params.id)
      .select("name sku price isAvailable hsnCode gstRate weightGrams dispatchEligible")
      .lean();
    const product = await productService.updateProduct(req.params.id, req.body, actorFrom(req).actor);
    await logAudit({
      req,
      action: "product.updated",
      entityType: "product",
      entityId: req.params.id,
      entityLabel: product.name,
      before,
      after: {
        name: product.name,
        sku: product.sku,
        price: product.price,
        isAvailable: product.isAvailable,
        hsnCode: product.hsnCode,
        gstRate: product.gstRate,
        weightGrams: product.weightGrams,
        dispatchEligible: product.dispatchEligible,
      },
    });
    res.json({ success: true, product, message: "Product updated successfully" });
  } catch (error) {
    await productService.cleanupUnreferencedImages(uploadedUrls(req));
    const status = error.statusCode || (error.message === "Product not found" ? 404 : 400);
    res.status(status).json({ success: false, message: error.message });
  }
};

const deleteProduct = async (req, res) => {
  try {
    const gone = await Product.findById(req.params.id).select("name sku price").lean();
    await productService.deleteProduct(req.params.id);
    await logAudit({ req, action: "product.deleted", entityType: "product", entityId: req.params.id, entityLabel: gone?.name || "", before: gone });
    res.json({ success: true, message: "Product deleted successfully" });
  } catch (error) {
       const status = error.statusCode || (error.message === "Product not found" ? 404 : 400);
    res.status(status).json({ success: false, message: error.message });
  }
};

const seedData = async (req, res) => {
  try {
    await productService.seedProducts();
    res.json({ success: true, message: "Products seeded" });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

export {
  checkProductsAvailability,
  createProduct,
  deleteProduct,
  getAdminProductById,
  getAdminProducts,
  getCategories,
  getProductBySlug,
  getProducts,
  seedData,
  updateProduct,
};