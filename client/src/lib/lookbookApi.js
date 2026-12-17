// FILE: client/src/lib/lookbookApi.js

import api from "@/lib/api";

const auth = (token) => ({
  headers: {
    Authorization: `Bearer ${token}`,
  },
});

// ======================================================
// MAGAZINE QUESTIONS
// ======================================================

export const fetchLookbookQuestions = () =>
  api.get("/lookbook/questions").then((r) => r.data);

export const fetchAllLookbookQuestions = (token) =>
  api.get("/lookbook/questions/all", auth(token)).then((r) => r.data);

export const createLookbookQuestion = (token, body) =>
  api.post("/lookbook/questions", body, auth(token)).then((r) => r.data);

export const updateLookbookQuestion = (token, id, body) =>
  api.patch(`/lookbook/questions/${id}`, body, auth(token)).then((r) => r.data);

export const deleteLookbookQuestion = (token, id) =>
  api.delete(`/lookbook/questions/${id}`, auth(token)).then((r) => r.data);

// ======================================================
// LOOKBOOK INQUIRIES
// ======================================================

export const submitLookbookInquiry = (body) =>
  api.post("/lookbook/inquiries", body).then((r) => r.data);

export const fetchLookbookInquiries = (token, status = "") =>
  api
    .get("/lookbook/inquiries", {
      ...auth(token),
      params: status ? { status } : {},
    })
    .then((r) => r.data);

export const updateLookbookInquiryStatus = (token, id, status) =>
  api
    .patch(`/lookbook/inquiries/${id}`, { status }, auth(token))
    .then((r) => r.data);

export const deleteLookbookInquiry = (token, id) =>
  api.delete(`/lookbook/inquiries/${id}`, auth(token)).then((r) => r.data);

// ======================================================
// PUBLIC CATALOGUES
// ======================================================

export const fetchLookbookConfig = () =>
  api.get("/lookbook/config").then((r) => r.data);

export const fetchPublishedCatalogues = () =>
  api.get("/lookbook/catalogues").then((r) => r.data);

export const fetchAllLookbookItems = async (onPage) => {
  const PAGE_SIZE = 60;

  let page = 1;
  let all = [];

  for (;;) {
    const { data } = await api.get("/lookbook", {
      params: {
        scope: "all",
        page,
        limit: PAGE_SIZE,
      },
    });

    if (!data.success) {
      throw new Error(data.message || "Could not load lookbook");
    }

    all = all.concat(data.items || []);

    if (onPage) {
      onPage(all, data.pagination);
    }

    if (!data.pagination?.pages || page >= data.pagination.pages) {
      break;
    }

    page += 1;
  }

  return all;
};

export const fetchCatalogueItems = async (catalogueId, onPage) => {
  const PAGE_SIZE = 60;

  let page = 1;
  let all = [];

  for (;;) {
    const { data } = await api.get("/lookbook", {
      params: {
        catalogue: catalogueId,
        page,
        limit: PAGE_SIZE,
      },
    });

    if (!data.success) {
      throw new Error(data.message || "Could not load catalogue");
    }

    all = all.concat(data.items || []);

    if (onPage) {
      onPage(all, data.pagination);
    }

    if (!data.pagination?.pages || page >= data.pagination.pages) {
      break;
    }

    page += 1;
  }

  return all;
};

// ======================================================
// ADMIN CATALOGUES
// ======================================================

export const fetchAdminCatalogues = (token) =>
  api.get("/lookbook/catalogues/admin/all", auth(token)).then((r) => r.data);

export const fetchAdminCatalogue = (token, id, type = "") =>
  api
    .get(`/lookbook/catalogues/admin/${id}`, {
      ...auth(token),
      params: type ? { type } : {},
    })
    .then((r) => r.data);

export const uploadCataloguePdf = (token, formData, onProgress) =>
  api
    .post("/lookbook/catalogues", formData, {
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "multipart/form-data",
      },

      timeout: 0,

      onUploadProgress: (event) => {
        if (onProgress && event.total) {
          onProgress(Math.round((event.loaded * 100) / event.total));
        }
      },
    })
    .then((r) => r.data);

export const retryCatalogue = (token, id) =>
  api
    .post(`/lookbook/catalogues/${id}/retry`, {}, auth(token))
    .then((r) => r.data);

export const updateCatalogue = (token, id, body) =>
  api
    .patch(`/lookbook/catalogues/${id}`, body, auth(token))
    .then((r) => r.data);

export const deleteCatalogue = (token, id) =>
  api.delete(`/lookbook/catalogues/${id}`, auth(token)).then((r) => r.data);

export const updateCatalogueItem = (token, id, itemId, body) =>
  api
    .patch(`/lookbook/catalogues/${id}/items/${itemId}`, body, auth(token))
    .then((r) => r.data);

export const setCatalogueItemsPublished = (token, id, body) =>
  api
    .post(`/lookbook/catalogues/${id}/publish-items`, body, auth(token))
    .then((r) => r.data);

export const saveCatalogueOrder = (token, id, ids) =>
  api
    .put(`/lookbook/catalogues/${id}/order`, { ids }, auth(token))
    .then((r) => r.data);

// ======================================================
// PRIVATE IMAGE PREVIEW
// ======================================================

export const fetchCatalogueItemPreview = (token, id, itemId, signal) =>
  api
    .get(`/lookbook/catalogues/${id}/items/${itemId}/preview`, {
      ...auth(token),
      responseType: "blob",
      signal,
    })
    .then((r) => r.data);

export const previewCatalogueItemCrop = (token, id, itemId, cropRect, signal) =>
  api
    .post(
      `/lookbook/catalogues/${id}/items/${itemId}/crop-preview`,
      { cropRect },
      {
        ...auth(token),
        responseType: "blob",
        signal,
      },
    )
    .then((r) => r.data);

// ======================================================
// AUTOMATIC CROP AND OCR
// ======================================================

export const autoDetectCatalogueCrop = (token, id, itemId, signal) =>
  api
    .post(
      `/lookbook/catalogues/${id}/items/${itemId}/auto-crop`,
      {},
      {
        ...auth(token),
        signal,
        timeout: 360000,
      },
    )
    .then((r) => r.data);

// ======================================================
// SELECTED TEXT REGION OCR
// ======================================================

export const extractCatalogueItemText = (token, id, itemId, textRect, signal) =>
  api
    .post(
      `/lookbook/catalogues/${id}/items/${itemId}/extract-text`,
      { textRect },
      {
        ...auth(token),
        signal,
        timeout: 360000,
      },
    )
    .then((r) => r.data);

// ======================================================
// CROP APPROVAL
// ======================================================

export const approveCatalogueItemCrop = (token, id, itemId, body) =>
  api
    .post(`/lookbook/catalogues/${id}/items/${itemId}/approve-crop`, body, {
      ...auth(token),
      timeout: 360000,
    })
    .then((r) => r.data);
