import { retirePages, retirePhotos } from "../services/mediaStorage.js";
import { keyFromPublicUrl } from "../services/r2Service.js";
// FILE: server/controllers/lookbookInquiryController.js
import { Resend } from "resend";
import Lookbook from "../models/Lookbook.js";
import LookbookCatalogue from "../models/LookbookCatalogue.js";
import LookbookInquiry from "../models/LookbookInquiry.js";
import Notification from "../models/Notification.js";
import { escapeHtml } from "../utils/escapeHtml.js";
import { validateState } from "../utils/validateState.js";

// ======================================================
// CONFIGURATION
// ======================================================

const MAX_SELECTED_STYLES = 40;
const DUPLICATE_WINDOW_MS = 60 * 1000;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const OBJECT_ID_RE = /^[a-f\d]{24}$/i;

const INQUIRY_STATUSES = ["new", "contacted", "closed"];

const lookbookInflight = new Map();

const getAdminEmail = () => process.env.ADMIN_EMAIL || "hrsanwariyas@gmail.com";

// ======================================================
// HELPERS
// ======================================================

const str = (value, maxLength) =>
  typeof value === "string" ? value.trim().slice(0, maxLength) : "";

const isObjectId = (value) =>
  typeof value === "string" && OBJECT_ID_RE.test(value);

const fail = (res, status, message) =>
  res.status(status).json({
    success: false,
    message,
  });

const handleError = (res, error) => {
  console.error("[lookbook-inquiry]", error.message);

  if (error.name === "ValidationError") {
    return fail(res, 400, "Please check your inquiry details.");
  }

  if (error.name === "CastError") {
    return fail(res, 400, "Invalid inquiry ID.");
  }

  return fail(res, 500, "Unable to process the inquiry. Please try again.");
};

// ======================================================
// ADMIN EMAIL NOTIFICATION
// ======================================================

const notifyAdmin = async (inquiry) => {
  if (!process.env.RESEND_API_KEY) {
    return;
  }

  try {
    const resend = new Resend(process.env.RESEND_API_KEY);

    const rows = inquiry.items
      .map(
        (item) =>
          `<li>
            <strong>
              ${escapeHtml(item.styleNumber || "—")}
            </strong>
            — ${escapeHtml(item.title)}
            (${escapeHtml(item.category)})
          </li>`,
      )
      .join("");

    const answers = inquiry.answers
      .map(
        (answer) =>
          `<li>
            ${escapeHtml(answer.question)}:
            <strong>
              ${escapeHtml(answer.answer.join(", "))}
            </strong>
          </li>`,
      )
      .join("");

    const result = await resend.emails.send({
      from: process.env.RESEND_FROM_EMAIL || "onboarding@resend.dev",

      to: getAdminEmail(),

      subject:
        `Lookbook inquiry — ${inquiry.items.length} ` +
        `style(s) from ${inquiry.name}`,

      html: `
        <h2>New Lookbook Inquiry</h2>

        <p>
          <strong>Name:</strong>
          ${escapeHtml(inquiry.name)}<br/>

          <strong>Company:</strong>
          ${escapeHtml(inquiry.companyName)}<br/>

          <strong>WhatsApp:</strong>
          ${escapeHtml(inquiry.whatsapp)}<br/>

          <strong>Email:</strong>
          ${escapeHtml(inquiry.email)}<br/>

          <strong>Country:</strong>
          ${escapeHtml(inquiry.country)}<br/>

          <strong>State:</strong>
          ${escapeHtml(inquiry.state || "—")}
        </p>

        <h3>Selected Styles</h3>

        <ul>${rows}</ul>

        ${
          answers
            ? `<h3>Preferences</h3>
               <ul>${answers}</ul>`
            : ""
        }

        ${
          inquiry.note
            ? `<h3>Note</h3>
               <p>${escapeHtml(inquiry.note)}</p>`
            : ""
        }
      `,
    });

    if (result?.error) {
      console.error("[lookbook-inquiry] Email failed:", result.error.message);
    }
  } catch (error) {
    console.error("[lookbook-inquiry] Email failed:", error.message);
  }
};

// ======================================================
// ADMIN BELL NOTIFICATION
// ======================================================

const createAdminNotification = async (inquiry) => {
  try {
    const items = inquiry.items;
    const first = items[0];

    await Notification.create({
      isGlobalAdmin: true,

      type: "new_inquiry",

      title: "New Lookbook Inquiry",

      message:
        `${inquiry.companyName || inquiry.name} ` +
        `selected ${items.length} ` +
        `style${items.length === 1 ? "" : "s"}` +
        `${
          first?.styleNumber
            ? ` (${first.styleNumber}${
                items.length > 1 ? " +" + (items.length - 1) : ""
              })`
            : ""
        }.`,

      link: "/operations-center/lookbook",
    });
  } catch (error) {
    console.error("[lookbook-inquiry] Notification failed:", error.message);
  }
};

// ======================================================
// VALIDATE SELECTED CATALOGUE STYLES
// ======================================================

const getSelectedStyles = async (ids) => {
  const publishedCatalogues = await LookbookCatalogue.find({
    status: "published",
  })
    .select("_id")
    .lean();

  const catalogueIds = publishedCatalogues.map((catalogue) => catalogue._id);

  const documents = await Lookbook.find({
    pageType: { $nin: ["cover", "thank-you"] },
    _id: {
      $in: ids,
    },

    // Pending and unpublished images are not allowed.
    $and: [
      {
        $or: [
          {
            catalogueId: null,
            isPublished: {
              $ne: false,
            },
          },
          {
            catalogueId: {
              $in: catalogueIds,
            },
            isPublished: true,
          },
        ],
      },
      {
        sourceType: {
          $ne: "embedded",
        },
      },
      {
        $or: [
          {
            cropRequired: {
              $ne: true,
            },
          },
          {
            cropStatus: "approved",
          },
        ],
      },
    ],
  })
    .select("_id styleNumber title category image")
    .lean();

  const byId = new Map(
    documents.map((document) => [String(document._id), document]),
  );

  // Preserve the customer's selection order.
  const items = [];

  for (const id of ids) {
    const document = byId.get(id);

    if (!document || !document.image || document.image === "pending-crop") {
      return null;
    }

    // All style information comes from the
    // independent Lookbook collection.
    // Never trust product details from the browser.

    items.push({
      lookbookId: document._id,

      styleNumber: document.styleNumber || "",

      title: document.title || "",

      category: document.category || "",

      image: document.image || "",
    });
  }

  return items;
};

// ======================================================
// PUBLIC: CREATE CATALOGUE INQUIRY
// ======================================================

export const createLookbookInquiry = async (req, res) => {
  let duplicateKey = null;
  let ownedPromise = null;
  let release = null;
  let createdId = null;

  try {
    const body = req.body || {};

    const name = str(body.name, 120);

    const companyName = str(body.companyName, 150);

    const email = str(body.email, 150).toLowerCase();

    const whatsapp = str(body.whatsapp, 30);

    const country = str(body.country, 80);

    const note = str(body.note, 1500);

    const checkedState = validateState(body.state);

    if (checkedState.error) {
      return fail(res, 400, checkedState.error);
    }

    // ==================================================
    // CUSTOMER VALIDATION
    // ==================================================

    if (
      !name ||
      !companyName ||
      !whatsapp ||
      !country ||
      !EMAIL_RE.test(email)
    ) {
      return fail(
        res,
        400,
        "Please fill name, company, WhatsApp, a valid email and country.",
      );
    }

    const phoneDigits = whatsapp.replace(/\D/g, "");

    if (
      !/^\+?[\d\s().-]+$/.test(whatsapp) ||
      phoneDigits.length < 7 ||
      phoneDigits.length > 15
    ) {
      return fail(res, 400, "Please enter a valid WhatsApp number.");
    }

    // ==================================================
    // SELECTION VALIDATION
    // ==================================================

    if (!Array.isArray(body.lookbookIds) || body.lookbookIds.length === 0) {
      return fail(res, 400, "Please select at least one style.");
    }

    if (body.lookbookIds.length > MAX_SELECTED_STYLES) {
      return fail(
        res,
        400,
        `You can select a maximum of ${MAX_SELECTED_STYLES} styles per inquiry.`,
      );
    }

    if (body.lookbookIds.some((id) => !isObjectId(id))) {
      return fail(
        res,
        400,
        "Your selection contains an invalid style. Please refresh the catalogue.",
      );
    }

    const ids = [...new Set(body.lookbookIds.map((id) => id.toLowerCase()))];

    // ==================================================
    // VERIFY ALL SELECTED STYLES
    // ==================================================

    const items = await getSelectedStyles(ids);

    if (!items || items.length !== ids.length) {
      return fail(
        res,
        400,
        "One or more selected styles are no longer available. Please refresh the catalogue and select again.",
      );
    }

    // ==================================================
    // EXISTING QUESTION ANSWERS
    // ==================================================

    const answers = (
      Array.isArray(body.lookbookAnswers) ? body.lookbookAnswers : []
    )
      .slice(0, 12)
      .map((answer) => ({
        question: str(answer?.question, 200),

        answer: (Array.isArray(answer?.answer)
          ? answer.answer
          : [answer?.answer]
        )
          .slice(0, 8)
          .map((value) => str(value, 80))
          .filter(Boolean),
      }))
      .filter((answer) => answer.question && answer.answer.length);

    // ==================================================
    // PREVENT SIMULTANEOUS DUPLICATE INQUIRIES
    // ==================================================

    duplicateKey = `${email}|${[...ids].sort().join(",")}`;

    while (lookbookInflight.has(duplicateKey)) {
      const existingPromise = lookbookInflight.get(duplicateKey);

      const existingId = await existingPromise;

      if (existingId) {
        return res.status(201).json({
          success: true,

          id: existingId,

          count: items.length,
        });
      }
    }

    ownedPromise = new Promise((resolve) => {
      release = resolve;
    });

    lookbookInflight.set(duplicateKey, ownedPromise);

    // ==================================================
    // CHECK RECENT DUPLICATE INQUIRY
    // ==================================================

    const recentDuplicate = await LookbookInquiry.findOne({
      email,

      "items.lookbookId": {
        $all: items.map((item) => item.lookbookId),
      },

      items: {
        $size: items.length,
      },

      createdAt: {
        $gte: new Date(Date.now() - DUPLICATE_WINDOW_MS),
      },
    })
      .select("_id")
      .lean();

    if (recentDuplicate) {
      createdId = recentDuplicate._id;

      return res.status(201).json({
        success: true,

        id: createdId,

        count: items.length,
      });
    }

    // ==================================================
    // SAVE INDEPENDENT CATALOGUE INQUIRY
    // ==================================================

    const inquiry = await LookbookInquiry.create({
      name,

      companyName,

      email,

      whatsapp,

      country,

      state: checkedState.value,

      note,

      items,

      answers,
    });

    createdId = inquiry._id;

    // Existing admin bell notification.
    await createAdminNotification(inquiry);

    // Existing email notification.
    // Email failure must not fail a saved inquiry.
    void notifyAdmin(inquiry);

    return res.status(201).json({
      success: true,

      id: inquiry._id,

      count: items.length,
    });
  } catch (error) {
    return handleError(res, error);
  } finally {
    // Always release the in-process duplicate lock.

    if (release) {
      if (lookbookInflight.get(duplicateKey) === ownedPromise) {
        lookbookInflight.delete(duplicateKey);
      }

      release(createdId);
    }
  }
};

// ======================================================
// ADMIN: GET CATALOGUE INQUIRIES
// ======================================================

export const getLookbookInquiries = async (req, res) => {
  try {
    const query = {};

    if (INQUIRY_STATUSES.includes(req.query.status)) {
      query.status = req.query.status;
    }

    const [inquiries, newCount] = await Promise.all([
      LookbookInquiry.find(query)
        .sort({
          createdAt: -1,
        })
        .limit(300)
        .lean(),

      LookbookInquiry.countDocuments({
        status: "new",
      }),
    ]);

    return res.json({
      success: true,

      inquiries,

      newCount,
    });
  } catch (error) {
    return handleError(res, error);
  }
};

// ======================================================
// ADMIN: UPDATE INQUIRY STATUS
// ======================================================

export const updateLookbookInquiry = async (req, res) => {
  try {
    const { id } = req.params;

    const { status } = req.body || {};

    if (!isObjectId(id)) {
      return fail(res, 400, "Invalid inquiry ID.");
    }

    if (!INQUIRY_STATUSES.includes(status)) {
      return fail(res, 400, "Invalid status.");
    }

    const inquiry = await LookbookInquiry.findByIdAndUpdate(
      id,
      {
        $set: {
          status,
        },
      },
      {
        new: true,

        runValidators: true,
      },
    );

    if (!inquiry) {
      return fail(res, 404, "Not found.");
    }

    return res.json({
      success: true,

      inquiry,
    });
  } catch (error) {
    return handleError(res, error);
  }
};

// ======================================================
// ADMIN: DELETE CATALOGUE INQUIRY
// ======================================================

export const deleteLookbookInquiry = async (req, res) => {
  try {
    const { id } = req.params;

    if (!isObjectId(id)) {
      return fail(res, 400, "Invalid inquiry ID.");
    }

    const inquiry = await LookbookInquiry.findByIdAndDelete(id);

    if (!inquiry) {
      return fail(res, 404, "Not found.");
    }

    const urls = inquiry.items.map(item => item.image);
    await retirePhotos("lookbook", urls);
    await retirePages(urls.map(keyFromPublicUrl)).catch(() => console.warn("[storage] Saved page cleanup pending"));
    return res.json({
      success: true,
    });
  } catch (error) {
    return handleError(res, error);
  }
};
