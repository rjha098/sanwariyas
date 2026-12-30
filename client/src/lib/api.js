import { checkedCart } from "./cartCheck.mjs";
// FILE: client/src/lib/api.js

import axios from "axios";
import { tokenStorage, orderSignIn } from "./tokenStorage";

const rawApiUrl =
  process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000/api";

const API_URL = rawApiUrl.endsWith("/api")
  ? rawApiUrl
  : `${rawApiUrl.replace(/\/+$/, "")}/api`;

const api = axios.create({
  baseURL: API_URL,
  timeout: 30000,
  headers: { "Content-Type": "application/json" },
  withCredentials: true,
});

api.interceptors.request.use((config) => {
  return config;
});

let isRedirecting = false;
let replaceRoute;

// The app shell owns the router. Expiry before mount still fails closed.
export function registerSignInRouter(replace) {
  isRedirecting = false;
  replaceRoute = replace;
  return () => { if (replaceRoute === replace) replaceRoute = undefined; };
}

function signInAgain(message) {
  if (typeof window === "undefined") return;
  tokenStorage.clear();
  if (window.location.pathname === "/login" || isRedirecting) return;
  isRedirecting = true;
  try { sessionStorage.setItem("pending_toast", JSON.stringify({ message, type: "error" })); }
  catch {}
  const { pathname, search } = window.location;
  let login = orderSignIn(pathname, search);
  // A legacy emailed secret must first become a tab-local handle.
  if (pathname.startsWith("/order-view/") && login === "/login") {
    window.location.reload();
    return;
  }
  if (pathname === "/checkout") {
    const params = new URLSearchParams(search);
    const id = params.get("shippingQuote");
    const replacement=params.get("replace");
    const back = /^[a-f0-9]{24}$/.test(id) ? "/checkout?shippingQuote=" + id :
      /^[a-f0-9]{24}$/.test(replacement) ? "/checkout?replace="+replacement :
      params.get("buynow") === "1" ? "/checkout?buynow=1" : "/checkout";
    login = "/login?mode=signin&redirect=" + encodeURIComponent(back);
  }
  if (replaceRoute) replaceRoute(login);
  else window.location.replace(login);
}

// Refresh Token Lock Mechanism
let isRefreshing = false;
let refreshQueue = [];

function sessionOf(token) {
  try {
    const p = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
    return p.sessionId && JSON.stringify([p.id, p.role, p.sessionId]);
  } catch { return null; }
}

const processRefreshQueue = (error, token = null) => {
  refreshQueue.forEach((prom) => {
    if (error) prom.reject(error);
    else {
      prom.config._isRetry = true;
      prom.config.headers.Authorization = `Bearer ${token}`;
      prom.resolve(api(prom.config));
    }
  });
  refreshQueue = [];
};

api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const { config, response } = error;

    if (!response || error.message === "Network Error") {
      error.userMessage =
        "No internet connection. Please check your network and try again.";
    } else if (response?.data?.message) {
      const msg = response.data.message.toLowerCase();
      if (
        msg.includes("getaddrinfo") ||
        msg.includes("enotfound") ||
        msg.includes("econnrefused") ||
        msg.includes("mongodb.net")
      ) {
        response.data.message =
          "Network connection lost or something went wrong. Please try again.";
        error.userMessage = response.data.message;
      }
    }

    if (config?.signal?.aborted) return Promise.reject(error);

    if (error.isLocalPreflightReject) {
      signInAgain("Session expired. Please log in again.");
      return Promise.reject(error);
    }

    if (error.code === "ECONNABORTED" || error.message?.includes("timeout")) {
      error.isTimeout = true;
      error.userMessage =
        "Server is taking too long to respond. Please try again.";
    }

    if (!error.userMessage) {
      if (!response && error.request) {
        error.userMessage =
          "Network Error. Please check your internet connection.";
      } else if (response && response.status >= 500) {
        error.userMessage = "Unable to connect. Please try again later.";
      }
    }

    // Writes are never replayed by the generic rate limiter or token refresh.
    if (response?.status === 429) {
      error.retryAfterSeconds = Math.max(1, Math.min(900, Math.ceil(Number(
        response.headers?.["retry-after"] || response.data?.retryAfterSeconds
      )) || 30));
      return Promise.reject(error);
    }
    if (config?.method?.toLowerCase() === "post" &&
        /(?:^|\/)(?:auth|payments)(?:\/|$)/.test(config.url || ""))
      return Promise.reject(error);

    if (response && response.status === 401 && !config._isRetry) {
      const previous = tokenStorage.get();
      const sent = config.headers?.Authorization?.slice(7);
      if (!sent || !sessionOf(previous) || sessionOf(sent) !== sessionOf(previous))
        return Promise.reject(error);
      if (
        config.url.includes("/auth/session") ||
        config.url.includes("/auth/login")
      ) {
        // Refresh token itself failed or login failed, trigger hard logout
      } else {
        if (isRefreshing) {
          return new Promise((resolve, reject) => {
            refreshQueue.push({ resolve, reject, config });
          });
        }

        config._isRetry = true;
        isRefreshing = true;

        try {
          // Ask backend for a new access token using the HTTP-Only cookie
          const { data } = await axios.get(`${API_URL}/auth/session`, {
            withCredentials: true,
          });

          if (!data?.token || sessionOf(tokenStorage.get()) !== sessionOf(previous) ||
              sessionOf(data.token) !== sessionOf(previous)) {
            processRefreshQueue(error);
            if (tokenStorage.get() === previous) signInAgain("Your session has expired. Please log in again.");
            return Promise.reject(error);
          }
          if (data.token) {
            tokenStorage.set(data.token);
            // 🔴 NEW: Tell React about the new token!
            if (typeof window !== "undefined") {
              window.dispatchEvent(
                new CustomEvent("auth:token_refreshed", { detail: data.token }),
              );
            }
            config.headers.Authorization = `Bearer ${data.token}`;
            processRefreshQueue(null, data.token);
            return api(config);
          }
        } catch (refreshError) {
          processRefreshQueue(refreshError, null);
          if (tokenStorage.get() !== previous || ![401,403].includes(refreshError.response?.status))
            return Promise.reject(refreshError);
          // Refresh failed, proceed to logout block below
        } finally {
          isRefreshing = false;
        }
      }

      signInAgain("Your session has expired. Please log in again.");
    }

    return Promise.reject(error);
  },
);

const withAuth = (token) => ({
  headers: { Authorization: `Bearer ${token}` },
});

// AUTH & EXPORTS
export const unifiedLogin = (credentials) =>
  api.post("/auth/login", credentials).then((r) => r.data);

export const checkAuthSession = () =>
  api.get("/auth/session", { withCredentials: true }).then((r) => r.data);

export const verifyOTP = (data) =>
  api.post("/auth/verify-otp", data).then((r) => r.data);
export const customerSignup = (data) =>
  api.post("/auth/customer/signup", data).then((r) => r.data);
export const authLogout = (token, pushEndpoint = null) =>
  api
    .post("/auth/logout", pushEndpoint ? { pushEndpoint } : {}, withAuth(token))
    .then((r) => r.data);

//  STAFF MANAGEMENT APIs (PHASE 2)
export const createStaffAccount = (token, data) =>
  api.post("/auth/staff", data, withAuth(token)).then((r) => r.data);
export const fetchStaffList = (token) =>
  api.get("/auth/staff", withAuth(token)).then((r) => r.data);
export const updateStaffStatus = (token, id, data) =>
  api.patch(`/auth/staff/${id}`, data, withAuth(token)).then((r) => r.data);
export const deleteStaffAccount = (token, id) =>
  api.delete(`/auth/staff/${id}`, withAuth(token)).then((r) => r.data);

// PRODUCTS
export const fetchProducts = (params = {}, signal) =>
  api.get("/products", { params, signal }).then((r) => r.data);
export const fetchProductBySlug = (slug) =>
  api.get(`/products/${slug}`).then((r) => r.data);
export const fetchProductCategories = () =>
  api.get("/products/categories").then((r) => r.data);
export const checkProductsAvailability = (ids, token) =>
  api.post("/products/check-availability", { ids }, token ? withAuth(token) : {}).then((r) => r.data);

export const fetchAdminProducts = (token, params = {}) =>
  api
    .get("/products/admin/list", { ...withAuth(token), params })
    .then((r) => r.data);
export const fetchAdminProductById = (token, id) =>
  api.get(`/products/admin/${id}`, withAuth(token)).then((r) => r.data);

export const createAdminProduct = (token, formData) =>
  api
    .post("/products", formData, {
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "multipart/form-data",
      },
    })
    .then((r) => r.data);
export const updateAdminProduct = (token, id, formData) =>
  api
    .patch(`/products/${id}`, formData, {
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "multipart/form-data",
      },
    })
    .then((r) => r.data);

export const deleteAdminProduct = (token, id) =>
  api.delete(`/products/${id}`, withAuth(token)).then((r) => r.data);
export const seedAdminProducts = (token) =>
  api.post("/products/seed", {}, withAuth(token)).then((r) => r.data);

// BULK PRODUCT IMPORT (CSV + images ZIP → Sharp/WebP → Cloudflare R2 → MongoDB)
// timeout: 0 → a big ZIP upload must not be cut off by the default 30 s limit.
// "Content-Type": undefined lets the browser set the multipart boundary.
export const startBulkImport = (
  token,
  { csv, zip, dryRun, mode },
  onUploadProgress,
) => {
  const formData = new FormData();
  formData.append("csv", csv);
  formData.append("zip", zip);
  formData.append("dryRun", String(dryRun));
  formData.append("mode", mode);
  return api
    .post("/products/bulk-import", formData, {
      headers: { Authorization: `Bearer ${token}`, "Content-Type": undefined },
      timeout: 0,
      onUploadProgress,
    })
    .then((r) => r.data);
};
export const fetchBulkImportJob = (token, jobId) =>
  api
    .get(`/products/bulk-import/jobs/${jobId}`, withAuth(token))
    .then((r) => r.data);
export const downloadBulkImportTemplate = (token) =>
  api
    .get("/products/bulk-import/template", {
      ...withAuth(token),
      responseType: "blob",
    })
    .then((r) => r.data);

// INVENTORY (SKU-wise stock, CSV updates, stock history)
export const fetchInventory = (token, params = {}) =>
  api.get("/inventory", { ...withAuth(token), params }).then((r) => r.data);
export const updateInventoryStock = (token, id, data) =>
  api.patch(`/inventory/${id}`, data, withAuth(token)).then((r) => r.data);
export const fetchStockHistory = (token, id, params = {}) =>
  api
    .get(`/inventory/${id}/history`, { ...withAuth(token), params })
    .then((r) => r.data);
export const uploadStockCsv = (token, file) => {
  const formData = new FormData();
  formData.append("csv", file);
  return api
    .post("/inventory/bulk", formData, {
      headers: { Authorization: `Bearer ${token}`, "Content-Type": undefined },
      timeout: 120000,
    })
    .then((r) => r.data);
};
// WISHLIST, CART REFRESH, ORDER LINK, INVENTORY EXPORT
export const fetchWishlist = (token) =>
  api.get("/wishlist", withAuth(token)).then((r) => r.data);
export const fetchWishlistIds = (token) =>
  api.get("/wishlist/ids", withAuth(token)).then((r) => r.data);
export const addToWishlist = (token, productId) =>
  api.post(`/wishlist/${productId}`, {}, withAuth(token)).then((r) => r.data);
export const removeFromWishlist = (token, productId) =>
  api.delete(`/wishlist/${productId}`, withAuth(token)).then((r) => r.data);
export const syncCartLines = (token, items) =>
  api.post("/cart/sync", { items }, withAuth(token)).then((r) => checkedCart(r.data,items));
export const fetchOrderByLink = (linkToken, token) =>
  api.get(`/orders/view/${encodeURIComponent(linkToken)}`, token ? withAuth(token) : {}).then((r) => r.data);
export const downloadInventoryExport = (token) =>
  api
    .get("/inventory/export", {
      ...withAuth(token),
      responseType: "blob",
      timeout: 120000,
    })
    .then((r) => r.data);

// SHIPPING + AUDIT (admin)
export const fetchShippingSettings = (token) =>
  api.get("/shipping/admin/settings", withAuth(token)).then((r) => r.data);
export const saveShippingSettings = (token, data) =>
  api
    .put("/shipping/admin/settings", data, withAuth(token))
    .then((r) => r.data);
export const fetchShippingRates = (token, params = {}) =>
  api
    .get("/shipping/admin/rates", { ...withAuth(token), params })
    .then((r) => r.data);
export const saveShippingRate = (token, id, data) =>
  api
    .put(`/shipping/admin/rates/${id}`, data, withAuth(token))
    .then((r) => r.data);
export const fetchShippingQuotesAdmin = (token, params = {}) =>
  api
    .get("/shipping/admin/quotes", { ...withAuth(token), params })
    .then((r) => r.data);
export const respondShippingQuote = (token, id, data) =>
  api
    .post(`/shipping/admin/quotes/${id}/respond`, data, withAuth(token))
    .then((r) => r.data);
export const fetchAuditLogs = (token, params = {}) =>
  api.get("/audit", { ...withAuth(token), params }).then((r) => r.data);

// SET COMPOSITION + COLOUR-WISE INVENTORY (admin)
export const fetchColourInventory = (token, params = {}, signal) =>
  api
    .get("/inventory/sets", { ...withAuth(token), params, signal })
    .then((r) => r.data);
export const updateColourStock = (token, productId, data) =>
  api
    .patch(`/inventory/sets/${productId}/stock`, data, withAuth(token))
    .then((r) => r.data);
export const addInventoryColour = (token, productId, data) =>
  api
    .post(`/inventory/sets/${productId}/colours`, data, withAuth(token))
    .then((r) => r.data);
export const deleteInventoryColour = (token, productId, data) =>
  api
    .delete(`/inventory/sets/${productId}/colours`, {
      ...withAuth(token),
      data,
    })
    .then((r) => r.data);
export const updateLowStockLevel = (token, productId, lowStockSets) =>
  api
    .patch(
      `/inventory/sets/${productId}/settings`,
      { lowStockSets },
      withAuth(token),
    )
    .then((r) => r.data);
export const fetchColourHistory = (token, productId) =>
  api
    .get(`/inventory/sets/${productId}/history`, withAuth(token))
    .then((r) => r.data);
export const saveColourImages = (token, productId, { colour, keep, files }) => {
  const formData = new FormData();
  formData.append("colour", colour);
  formData.append("keep", JSON.stringify(keep));
  files.forEach((f) => formData.append("images", f));
  return api
    .post(`/inventory/sets/${productId}/colour-images`, formData, {
      headers: { Authorization: `Bearer ${token}`, "Content-Type": undefined },
      timeout: 120000,
    })
    .then((r) => r.data);
};
export const downloadSetImportTemplate = (token) =>
  api
    .get("/inventory/sets/template", {
      ...withAuth(token),
      responseType: "blob",
    })
    .then((r) => r.data);
export const previewSetImport = (token, file) => {
  const formData = new FormData();
  formData.append("file", file);
  return api
    .post("/inventory/sets/import/preview", formData, {
      headers: { Authorization: `Bearer ${token}`, "Content-Type": undefined },
      timeout: 120000,
    })
    .then((r) => r.data);
};
export const commitSetImport = (token, data) =>
  api
    .post("/inventory/sets/import/commit", data, {
      ...withAuth(token),
      timeout: 120000,
    })
    .then((r) => r.data);
export const fetchSetImports = (token) =>
  api.get("/inventory/sets/imports", withAuth(token)).then((r) => r.data);
export const rollbackSetImport = (token, batchId) =>
  api
    .post(`/inventory/sets/imports/${batchId}/rollback`, {}, withAuth(token))
    .then((r) => r.data);

// ZOHO INVENTORY (status, test connection, sync stock now)
export const fetchZohoStatus = (token) =>
  api.get("/zoho/status", withAuth(token)).then((r) => r.data);
export const testZohoConnection = (token) =>
  api.post("/zoho/test", {}, withAuth(token)).then((r) => r.data);
// A sync reads every Zoho item, so allow up to 2 minutes.
export const runZohoSync = (token) =>
  api
    .post("/zoho/sync", {}, { ...withAuth(token), timeout: 120000 })
    .then((r) => r.data);

export const downloadStockTemplate = (token) =>
  api
    .get("/inventory/template", { ...withAuth(token), responseType: "blob" })
    .then((r) => r.data);

// INQUIRIES
// "Content-Type": undefined is REQUIRED for multipart uploads: this axios instance
// defaults to application/json, and axios would then JSON-stringify a FormData body
// (silently dropping the image files). Unsetting it lets the browser send
// multipart/form-data with the correct boundary. Plain-object bodies still get
// JSON automatically, so existing callers are unaffected.
export const submitInquiry = (data, token) =>
  api
    .post("/inquiry", data, {
      headers: { ...withAuth(token).headers, "Content-Type": undefined },
    })
    .then((r) => r.data);
export const fetchAdminInquiries = (token, params = {}) =>
  api.get("/inquiry", { ...withAuth(token), params }).then((r) => r.data);
export const updateAdminInquiryStatus = (token, id, data) =>
  api.patch(`/inquiry/${id}/status`, data, withAuth(token)).then((r) => r.data);

// LOOKBOOK

export const fetchLookbook = async (signal) => {
  const PAGE_SIZE = 60;
  let page = 1;
  let allItems = [];
  let pagination = { total: 0, page: 1, limit: PAGE_SIZE, pages: 1 };

  while (true) {
    const { data } = await api.get("/lookbook", {
      signal, params: { page, limit: PAGE_SIZE },
    });
    if (!data.success) return data;

    allItems = allItems.concat(data.items || []);
    pagination = data.pagination || pagination;

    if (!pagination.pages || page >= pagination.pages) break;
    page += 1;
  }

  return { success: true, items: allItems, pagination };
};

export const createLookbookItem = (token, formData) =>
  api
    .post("/lookbook", formData, {
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "multipart/form-data",
      },
    })
    .then((r) => r.data);
export const updateLookbookItem = (token, id, formData) =>
  api
    .patch(`/lookbook/${id}`, formData, {
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "multipart/form-data",
      },
    })
    .then((r) => r.data);
export const deleteLookbookItem = (token, id) =>
  api.delete(`/lookbook/${id}`, withAuth(token)).then((r) => r.data);
export const bulkDeleteLookbookItems = (token, ids) =>
  api
    .post("/lookbook/bulk-delete", { ids }, withAuth(token))
    .then((r) => r.data);

// NOTIFICATIONS
export const fetchUnreadCount = (token, signal) =>
  api.get("/notification/unread-count", { ...withAuth(token), signal, skipRateLimitRetry: true }).then((r) => r.data);
export const fetchNotifications = (token, signal) =>
  api.get("/notification", { ...withAuth(token), signal, skipRateLimitRetry: true }).then((r) => r.data);
export const markNotificationsRead = (token) =>
  api.patch("/notification/mark-read", {}, withAuth(token)).then((r) => r.data);
export const deleteNotifications = (token) =>
  api.delete("/notification/clear", withAuth(token)).then((r) => r.data);
export const clearReadNotifications = (token) =>
  api.delete("/notification/clear-read", withAuth(token)).then((r) => r.data);
export const deleteNotificationByInquiry = (token, inquiryId) =>
  api
    .delete(`/notification/by-inquiry/${inquiryId}`, withAuth(token))
    .then((r) => r.data);

// BLOGS
export const fetchBlogs = (params = {}) =>
  api.get("/blogs", { params }).then((r) => r.data);
export const fetchBlogBySlug = (slug) =>
  api.get(`/blogs/${slug}`).then((r) => r.data);
export const fetchBlogCategories = () =>
  api.get("/blogs/categories").then((r) => r.data);
export const createBlogCategory = (token, data) =>
  api.post("/blogs/categories", data, withAuth(token)).then((r) => r.data);
export const createBlog = (token, formData) =>
  api
    .post("/blogs", formData, {
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "multipart/form-data",
      },
    })
    .then((r) => r.data);

// ORDERS — Wholesale Ordering System
const deviceHints = () => {
  try { return {applePaySupported:typeof window!=="undefined" && window.ApplePaySession?.canMakePayments?.()===true}; }
  catch { return {applePaySupported:false}; }
};
export const placeOrder = (token, data) =>
  api.post("/orders", {...data,...deviceHints()}, withAuth(token)).then((r) => r.data);
export const quoteOrder = (token, data, signal) =>
  api.post("/orders/quote", {...data,...deviceHints()}, { ...withAuth(token), signal }).then((r) => r.data);
export const requestShippingQuote = (token, data) =>
  api.post("/shipping/quotes", data, withAuth(token)).then((r) => r.data);
export const getShippingQuote = (token, id, signal) =>
  api.get(`/shipping/quotes/${id}`, { ...withAuth(token), signal }).then((r) => r.data);
export const decideShippingQuote = (token, id, approve, revision) =>
  api
    .post(
      `/shipping/quotes/${id}/${approve ? "approve" : "reject"}`,
      { revision },
      withAuth(token),
    )
    .then((r) => r.data);
export const submitCancellation = (token, id, data) =>
  api.post("/orders/" + encodeURIComponent(id) + "/cancellation", data, withAuth(token)).then(r => r.data);
const supportPath=id=>"/orders/support"+(id?"/"+encodeURIComponent(id):"");
export const orderHelp=(token,id,params,signal)=>
  api.get(supportPath(id),{...withAuth(token),params,signal}).then(r=>r.data);
export const saveOrderHelp=(token,id,ticket,data)=>ticket
  ? api.patch(supportPath(id)+"/"+encodeURIComponent(ticket),data,withAuth(token))
  : api.post(supportPath(id),data,withAuth(token));
export const resolveStockLine=(token,id,line)=>
  api.post("/orders/"+encodeURIComponent(id)+"/shortage",{line},withAuth(token));
export const resolveManualRefund = (token,id,references) =>
  api.post("/payments/refunds/"+encodeURIComponent(id)+"/resolve",{references},withAuth(token)).then(r=>r.data);
export const fetchRefundStatus = (token, id) =>
  api.get("/payments/refunds/" + encodeURIComponent(id), withAuth(token)).then(r => r.data);
export const fetchMyOrders = (token) =>
  api.get("/orders/my-orders", withAuth(token)).then((r) => r.data);
export const fetchOrderById = (token, id, adminMail = false, signal) =>
  api.get(`/orders/${encodeURIComponent(id)}${adminMail ? "?admin=1" : ""}`,
    { ...withAuth(token), signal }).then((r) => r.data);
export const downloadInvoicePdf = (token, id) =>
  api
    .get(`/orders/${id}/invoice`, { ...withAuth(token), responseType: "blob" })
    .then((r) => r.data);
export const fetchAdminOrders = (token, params = {}) =>
  api.get("/orders", { ...withAuth(token), params }).then((r) => r.data);
export const updateAdminOrderStatus = (token, id, data) =>
  api.patch(`/orders/${id}/status`, data, withAuth(token)).then((r) => r.data);
export const fetchOrderAnalytics = (token) =>
  api.get("/orders/analytics", withAuth(token)).then((r) => r.data);

// SAVED ADDRESSES (always the signed-in customer's own)
export const fetchAddresses = (token) =>
  api.get("/auth/addresses", withAuth(token)).then((r) => r.data);
export const createAddress = (token, data) =>
  api.post("/auth/addresses", data, withAuth(token)).then((r) => r.data);
export const updateAddress = (token, id, data) =>
  api.put(`/auth/addresses/${id}`, data, withAuth(token)).then((r) => r.data);
export const deleteAddress = (token, id) =>
  api.delete(`/auth/addresses/${id}`, withAuth(token)).then((r) => r.data);
export const setDefaultAddress = (token, id) =>
  api
    .patch(`/auth/addresses/${id}/default`, {}, withAuth(token))
    .then((r) => r.data);

// PAYMENTS — Cashfree
export const reviewOrderAmount = (token, id, body) =>
  api.post("/orders/"+encodeURIComponent(id)+"/amount",body,withAuth(token)).then(r=>r.data);
export const createPaymentSession = (token, orderId, review) =>
  api
    .post(`/payments/session/${orderId}`, {...deviceHints(),...(review ? {revision:review.revision,amount:review.amount} : {})}, withAuth(token))
    .then((r) => r.data);
export const verifyPayment = (token, orderId) =>
  api.get(`/payments/verify/${orderId}`, {...withAuth(token),params:deviceHints()}).then((r) => r.data);

export default api;
