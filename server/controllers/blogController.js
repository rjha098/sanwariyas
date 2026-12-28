import { keyFromPublicUrl, flagStorageReview } from "../services/r2Service.js";
// FILE: server/controllers/blogController.js
import { storePhotos, retirePhotos } from "../services/mediaStorage.js";

async function blogPhotos(req) {
  const fields = [["image","featuredImage"],["bannerImage","bannerImage"]]
    .filter(([name]) => req.files?.[name]?.length);
  const urls = await storePhotos("blogs", fields.map(([name]) => req.files[name][0]));
  return Object.fromEntries(fields.map(([,field],i) => [field,urls[i]]));
}
import Blog from "../models/Blog.js";
import Category from "../models/Category.js";

import sanitizeHtml from "sanitize-html";

const sanitizeBlogContent = (html = "") =>
  sanitizeHtml(html, {
    allowedTags: [
      "p",
      "br",
      "b",
      "strong",
      "i",
      "em",
      "u",
      "s",
      "blockquote",
      "h1",
      "h2",
      "h3",
      "h4",
      "ul",
      "ol",
      "li",
      "a",
      "img",
      "figure",
      "figcaption",
      "code",
      "pre",
      "span",
    ],
    allowedAttributes: {
      a: ["href", "target", "rel"],
      img: ["src", "alt", "width", "height"],
      "*": ["class"],
    },
    allowedSchemes: ["http", "https", "mailto"],
    transformTags: {
      a: sanitizeHtml.simpleTransform("a", { rel: "noopener noreferrer" }),
    },
  });

// Published, preview, editor and metadata-only update responses may contain
// pre-sanitizer records. Do not write back during reads or add omitted bodies.
function blogResponse(blog) {
  if (!blog) return blog;
  const data = blog.toObject ? blog.toObject() : blog;
  if (!Object.hasOwn(data, "content")) return data;
  return { ...data, content: sanitizeBlogContent(typeof data.content === "string" ? data.content : "") };
}

const generateBulletproofSlug = (text) => {
  return text
    .toLowerCase()
    .trim()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s-]/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
};

export const getAllBlogs = async (req, res) => {
  try {

    const { category } = req.query;
    const page = Math.max(parseInt(req.query.page) || 1, 1);
    const limit = Math.min(Math.max(parseInt(req.query.limit) || 10, 1), 50);

    const query = { status: "published" };
    if (category) {
      if (typeof category !== "string" || !/^[a-f0-9]{24}$/i.test(category))
        return res.status(400).json({ success: false, message: "Invalid category." });
      query.category = category;
    }

    const skip = (parseInt(page) - 1) * parseInt(limit);
    const total = await Blog.countDocuments(query);
    const blogs = await Blog.find(query)
      .populate("category", "name slug")
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(parseInt(limit))
      .select("-content")
      .lean();

    res.json({
      success: true,
      data: blogs,
      pagination: {
        total,
        page: parseInt(page),
        limit: parseInt(limit),
        pages: Math.ceil(total / parseInt(limit)),
      },
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

export const getBlogBySlug = async (req, res) => {
  try {
    const { slug } = req.params;
    const preview = req.authUser?.role === "admin" && req.query.preview === "true";
    if (preview) res.set("Cache-Control", "private, no-store");
    const blog = await Blog.findOne(preview ? { slug } : { slug, status: "published" })
      .populate("category", "name slug")
      .lean();

    if (!blog) {
      return res
        .status(404)
        .json({ success: false, message: "Blog not found." });
    }

    if (blog.status !== "published" && !preview) {
      return res.status(404).json({
        success: false,
        message: "Blog exists but is not published.",
      });
    }

    res.json({ success: true, data: blogResponse(blog) });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

export const getAdminBlogs = async (req, res) => {
  try {
    const { search, id } = req.query;
    
    //  FIX 1: Hard cap limit to prevent DB crash (DoS protection)
    const page = Math.max(parseInt(req.query.page) || 1, 1);
    const limit = Math.min(Math.max(parseInt(req.query.limit) || 20, 1), 100);

    const query = {};

    if (id) {
      query._id = id;
    }

    //  FIX 2: Escaped search regex (ReDoS protection)
    const escapeRegex = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    
    if (search) {
      const safeSearch = escapeRegex(search); // Special characters neutral ho jayenge
      query.$or = [
        { title: { $regex: safeSearch, $options: "i" } },
        { slug: { $regex: safeSearch, $options: "i" } },
      ];
    }

    const skip = (page - 1) * limit;
    const total = await Blog.countDocuments(query);

    let dbQuery = Blog.find(query)
      .populate("category", "name")
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean();

    if (!id) {
      dbQuery = dbQuery.select("-content");
    }

    const blogs = (await dbQuery).map(blogResponse);

    res.json({
      success: true,
      data: blogs,
      pagination: {
        total,
        page,
        limit,
        pages: Math.ceil(total / limit),
      },
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

export const createBlog = async (req, res) => {
  let fresh = {};
  try {
    const {
      title,
      content,
      category,
      excerpt,
      metaTitle,
      metaDescription,
      status,
      tags,
    } = req.body;

    if (!title || !content) {
      return res.status(400).json({
        success: false,
        message: "Title and content are required.",
      });
    }

    let finalSlug = generateBulletproofSlug(title);

    if (!finalSlug) {
      return res.status(400).json({
        success: false,
        message:
          "Title must contain at least one valid character to generate a URL.",
      });
    }

    const existing = await Blog.findOne({ slug: finalSlug });
    if (existing) {
      finalSlug = `${finalSlug}-${Date.now().toString().slice(-5)}`;
    }

    const validStatuses = ["published", "draft"];
    const finalStatus = validStatuses.includes(status) ? status : "draft";

     let parsedTags = [];
    if (tags) {
      try {
        parsedTags = JSON.parse(tags);
        if (!Array.isArray(parsedTags)) throw new Error();
      } catch {
        return res.status(400).json({ success: false, message: "Tags must be a valid array." });
      }
    }


    const cleanContent = sanitizeBlogContent(content);
    fresh = await blogPhotos(req);
    const blog = await Blog.create({
      title,
      slug: finalSlug,
      content: cleanContent,
      category: category || null,
      featuredImage: fresh.featuredImage || "",
      bannerImage: fresh.bannerImage || "",
      excerpt: excerpt || "",
      metaTitle: metaTitle || title,
      metaDescription: metaDescription || "",
      status: finalStatus,
      tags: parsedTags,
    });

    return res.status(201).json({ success: true, data: blog });
  } catch (err) {
    if (err.name === "ValidationError" || err.name === "CastError" || err.code === 11000)
      await retirePhotos("blogs",Object.values(fresh));
    else if (Object.keys(fresh).length)
      for (const url of Object.values(fresh)) await flagStorageReview(keyFromPublicUrl(url),"uncertain blog write");
    if (err.status === 503) return res.status(503).json({success:false,message:err.message});
    if (err.code === 11000) {
      return res.status(409).json({
        success: false,
        message: "A blog with this slug already exists. Please try again.",
      });
    }
    return res.status(400).json({ success: false, message: err.message });
  }
};

export const updateBlog = async (req, res) => {
  let fresh = {};
  try {
    const {
      title,
      slug,
      content,
      category,
      excerpt,
      metaTitle,
      metaDescription,
      status,
      tags,
    } = req.body;

    const cleanSlug = slug ? generateBulletproofSlug(slug) : undefined;
    const validStatuses = ["published", "draft"];
    const finalStatus = validStatuses.includes(status) ? status : undefined;

    const update = {};
    if (title !== undefined) update.title = title;
    if (cleanSlug !== undefined) update.slug = cleanSlug;
    if (content !== undefined) update.content = sanitizeBlogContent(content);
    if (category !== undefined) update.category = category || null;
    if (excerpt !== undefined) update.excerpt = excerpt;
    if (metaTitle !== undefined) update.metaTitle = metaTitle;
    if (metaDescription !== undefined) update.metaDescription = metaDescription;
    if (finalStatus) update.status = finalStatus;

    if (tags) {
      try {
        const parsedTags = JSON.parse(tags);
        if (!Array.isArray(parsedTags)) throw new Error();
        update.tags = parsedTags;
      } catch {
        return res.status(400).json({ success: false, message: "Tags must be a valid array." });
      }
    }


    const oldBlog = await Blog.findById(req.params.id);
    if (!oldBlog) {
      return res
        .status(404)
        .json({ success: false, message: "Blog not found." });
    }

    fresh = await blogPhotos(req);
    Object.assign(update,fresh);
    const filter = { _id: oldBlog._id };
    for (const field of Object.keys(fresh)) filter[field] = oldBlog[field] || { $in:["",null] };
    const blog = await Blog.findOneAndUpdate(filter, update, {
      new: true, runValidators: true,
    });
    if (!blog) {
      await retirePhotos("blogs",Object.values(fresh));
      return res.status(409).json({success:false,message:"Blog changed. Reload and retry."});
    }
    await retirePhotos("blogs",Object.keys(fresh).map(field => oldBlog[field]));
    res.json({ success: true, data: blogResponse(blog) });
 } catch (err) {
    if (err.name === "ValidationError" || err.name === "CastError" || err.code === 11000)
      await retirePhotos("blogs",Object.values(fresh));
    else if (Object.keys(fresh).length)
      for (const url of Object.values(fresh)) await flagStorageReview(keyFromPublicUrl(url),"uncertain blog write");
    if (err.status === 503) return res.status(503).json({success:false,message:err.message});
    if (err.code === 11000) {  
      return res.status(409).json({
        success: false,
        message: "A blog with this slug already exists. Please try again.",
      });
    }
    res.status(400).json({ success: false, message: err.message });
  }
};

export const deleteBlog = async (req, res) => {
  try {
    const blog = await Blog.findByIdAndDelete(req.params.id);
    if (!blog) {
      return res
        .status(404)
        .json({ success: false, message: "Blog not found." });
    }

    await retirePhotos("blogs",[blog.featuredImage,blog.bannerImage]);
    res.json({
      success: true,
      message: "Blog deleted successfully.",
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

export const getCategories = async (req, res) => {
  try {
    const cats = await Category.find().lean();
    res.json({ success: true, data: cats });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

export const createCategory = async (req, res) => {
  try {
    const { name } = req.body;
    if (!name) {
      return res
        .status(400)
        .json({ success: false, message: "Category name is required." });
    }

    const slug = generateBulletproofSlug(name);
    const cat = await Category.create({ name: name.trim(), slug });
    res.status(201).json({ success: true, data: cat });
  } catch (err) {
    if (err.code === 11000) {
      return res
        .status(409)
        .json({ success: false, message: "Category already exists." });
    }
    res.status(400).json({ success: false, message: err.message });
  }
};

// NEW FIX: Delete Category Function
export const deleteCategory = async (req, res) => {
  try {
    const cat = await Category.findById(req.params.id);
    if (!cat) {
      return res
        .status(404)
        .json({ success: false, message: "Category not found." });
    }

    await Category.findByIdAndDelete(req.params.id);

    // Safely remove this category from any blogs that were using it
    await Blog.updateMany({ category: req.params.id }, { category: null });

    res.json({ success: true, message: "Category deleted successfully." });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};
