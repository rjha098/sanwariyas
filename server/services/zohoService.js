// FILE: server/services/zohoService.js
const DATA_CENTERS = {
  in: { accounts: "https://accounts.zoho.in", api: "https://www.zohoapis.in" },
  com: {
    accounts: "https://accounts.zoho.com",
    api: "https://www.zohoapis.com",
  },
  eu: { accounts: "https://accounts.zoho.eu", api: "https://www.zohoapis.eu" },
  "com.au": {
    accounts: "https://accounts.zoho.com.au",
    api: "https://www.zohoapis.com.au",
  },
  jp: { accounts: "https://accounts.zoho.jp", api: "https://www.zohoapis.jp" },
  ca: {
    accounts: "https://accounts.zohocloud.ca",
    api: "https://www.zohoapis.ca",
  },
  sa: { accounts: "https://accounts.zoho.sa", api: "https://www.zohoapis.sa" },
};

const REQUEST_TIMEOUT_MS = 30000;
const MAX_RETRIES = 3;

// ── Config (read from .env every time, so no restart-order problems) ─────────

const flag = (name, def = "false") =>
  String(process.env[name] ?? def)
    .trim()
    .toLowerCase() === "true";

// Why order pushes are (not) allowed right now.
export const zohoPushBlockReason = () => {
  if (!flag("ZOHO_PUSH_ORDERS")) return "ZOHO_PUSH_ORDERS is not set to true.";
  if (flag("ZOHO_ALLOW_PUSH_IN_SANDBOX")) return "";
  if (process.env.NODE_ENV !== "production")
    return "Blocked: server is not running with NODE_ENV=production.";
  if (
    (process.env.CASHFREE_ENV || "SANDBOX").trim().toUpperCase() !==
    "PRODUCTION"
  )
    return "Blocked: Cashfree is in SANDBOX mode.";
  return "";
};
const zohoPushAllowed = () => zohoPushBlockReason() === "";

export const zohoConfig = () => {
  const dc = (process.env.ZOHO_DC || "in").trim().toLowerCase();
  return {
    enabled: String(process.env.ZOHO_ENABLED || "").toLowerCase() === "true",
    dc,
    domains: DATA_CENTERS[dc] || DATA_CENTERS.in,
    clientId: process.env.ZOHO_CLIENT_ID || "",
    clientSecret: process.env.ZOHO_CLIENT_SECRET || "",
    refreshToken: process.env.ZOHO_REFRESH_TOKEN || "",
    organizationId: process.env.ZOHO_ORGANIZATION_ID || "",
    // Which Zoho number becomes the website stock:
    //   available_stock        = sellable stock (after reserved/committed orders)  ← default
    //   stock_on_hand          = physical stock in warehouse
    //   actual_available_stock = physical minus what is already packed/shipped
    stockField: process.env.ZOHO_STOCK_FIELD || "available_stock",
    // true  → Zoho is the BOSS of stock. Website stock is overwritten from Zoho
    //         and manual edits on the website are blocked.
    // false → Zoho only links items (zohoItemId); website keeps its own stock.
    stockMaster:
      String(process.env.ZOHO_STOCK_MASTER ?? "true").toLowerCase() !== "false",
    // true → every paid website order is also posted to Zoho as a stock deduction.
    // SAFE BY DEFAULT: OFF unless ZOHO_PUSH_ORDERS=true AND NODE_ENV=production AND CASHFREE_ENV=PRODUCTION.
    pushRequested:
      String(process.env.ZOHO_PUSH_ORDERS ?? "false")
        .trim()
        .toLowerCase() === "true",
    pushOrders: zohoPushAllowed(),
    // Only needed if the Zoho org has MORE THAN ONE warehouse.
    warehouseId: process.env.ZOHO_WAREHOUSE_ID || "",
    // Auto sync interval in minutes (0 = no automatic sync, only the button).
    syncMinutes: Math.max(0, Number(process.env.ZOHO_SYNC_MINUTES ?? 15) || 0),
  };
};

export const getMissingZohoEnv = () => {
  const c = zohoConfig();
  const missing = [];
  if (!c.clientId) missing.push("ZOHO_CLIENT_ID");
  if (!c.clientSecret) missing.push("ZOHO_CLIENT_SECRET");
  if (!c.refreshToken) missing.push("ZOHO_REFRESH_TOKEN");
  if (!c.organizationId) missing.push("ZOHO_ORGANIZATION_ID");
  return missing;
};

export const isZohoConfigured = () => getMissingZohoEnv().length === 0;
export const isZohoActive = () => zohoConfig().enabled && isZohoConfigured();
// "Zoho decides the stock" — used to lock manual stock edits on the website.
export const isStockMasterZoho = () =>
  isZohoActive() && zohoConfig().stockMaster;

const zohoError = (message, statusCode = 502) => {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// fetch() with a timeout so a hung Zoho server can never hang our server.

const timedFetch = async (url, options = {}, { write = false } = {}) => {
  // Keep the deadline active through body consumption. Never forward credentials.
  const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  try {
    return await fetch(url, { ...options, signal, redirect: "error" });
  } catch {
    const e = signal.aborted
      ? zohoError("Zoho did not respond in time (timeout).", 504)
      : zohoError("Could not reach Zoho.");
    e.ambiguous = write;
    throw e;
  }
};

// ── Access token (refresh-token flow) ───────────────────────────────────────
let tokenCache = { token: null, expiresAt: 0 };
let tokenInFlight = null; // many parallel calls share ONE refresh request

export const clearTokenCache = () => {
  tokenCache = { token: null, expiresAt: 0 };
};

const refreshAccessToken = async () => {
  const c = zohoConfig();
  const body = new URLSearchParams({
    refresh_token: c.refreshToken,
    client_id: c.clientId,
    client_secret: c.clientSecret,
    grant_type: "refresh_token",
  });
  const response = await timedFetch(`${c.domains.accounts}/oauth/v2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  const json = await response.json().catch(() => ({}));
  if (!response.ok || typeof json?.access_token !== "string" || !json.access_token.trim()) {
    throw zohoError(
      `Zoho login failed (HTTP ${response.status}). Check ZOHO_CLIENT_ID / ZOHO_CLIENT_SECRET / ZOHO_REFRESH_TOKEN / ZOHO_DC.`,
      502,
    );
  }
  // Refresh 60 seconds before the real expiry to be safe.
  tokenCache = {
    token: json.access_token,
    expiresAt: Date.now() + (Number(json.expires_in) || 3600) * 1000 - 60000,
  };
  return tokenCache.token;
};

export const getAccessToken = async () => {
  if (tokenCache.token && Date.now() < tokenCache.expiresAt)
    return tokenCache.token;
  if (!tokenInFlight) {
    tokenInFlight = refreshAccessToken().finally(() => {
      tokenInFlight = null;
    });
  }
  return tokenInFlight;
};

// ── Generic request helper ──────────────────────────────────────────────────
// - adds organization_id automatically (Zoho needs it on every call)
// - 401 (expired token)  → refresh token once and retry
// - 429 (rate limit)     → wait and retry (Zoho allows ~100 calls/minute)
// - Zoho "code" != 0     → throw with Zoho's own message
export const zohoRequest = async (
  method,
  path,
  { params = {}, body, noOrg = false } = {},
) => {
  const c = zohoConfig();
  if (!c.enabled)
    throw zohoError(
      "Zoho integration is switched off (ZOHO_ENABLED is not true).",
      503,
    );
  const missing = getMissingZohoEnv();
  if (missing.length)
    throw zohoError(
      `Zoho is not configured. Missing: ${missing.join(", ")}`,
      503,
    );

  const query = new URLSearchParams(
    Object.fromEntries(
      Object.entries(params).filter(
        ([, v]) => v !== undefined && v !== null && v !== "",
      ),
    ),
  );
  if (!noOrg) query.set("organization_id", c.organizationId);
  const url = `${c.domains.api}/inventory/v1${path}?${query.toString()}`;

  let refreshedOnce = false;
  for (let attempt = 1; attempt <= MAX_RETRIES + 1; attempt++) {
    const token = await getAccessToken();

    const response = await timedFetch(
      url,
      {
        method,
        headers: {
          Authorization: `Zoho-oauthtoken ${token}`,
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      },
      { write: String(method).toUpperCase() !== "GET" },
    );

    if (response.status === 401 && !refreshedOnce) {
      await response.body?.cancel().catch(() => {});
      refreshedOnce = true;
      clearTokenCache();
      continue;
    }
    if (response.status === 429 && attempt <= MAX_RETRIES) {
      const wait =
        (Number(response.headers.get("retry-after")) || attempt * 5) * 1000;
      await response.body?.cancel().catch(() => {});
      if (!Number.isFinite(wait) || wait < 0 || wait > REQUEST_TIMEOUT_MS)
        throw zohoError("Zoho is busy. Retry later.", 429);
      await sleep(wait);
      continue;
    }

    const json = await response.json().catch(() => null);
    const write = String(method).toUpperCase() !== "GET";
    const validCode = typeof json?.code === "number" && Number.isSafeInteger(json.code);
    if (!response.ok || !validCode || json.code !== 0) {
      const e = zohoError(
        `Zoho request failed (HTTP ${response.status}${validCode ? ", code " + json.code : ""}).`,
        !validCode || response.status >= 500 ? 502 : 400,
      );
      e.ambiguous = write && (response.status >= 500 || response.status === 408 ||
        (response.ok && !validCode));
      throw e;
    }
    return json;
  }
  throw zohoError("Zoho is busy (rate limit). Try again in a minute.", 429);
};

// ── Items ────────────────────────────────────────────────────────────────────
const validId = id => (typeof id === "string" && id.trim() !== "") ||
  (Number.isSafeInteger(id) && id > 0);

// All items of the organisation (Zoho returns max 200 per page → we loop).
export const listAllItems = async () => {
  const items = [];
  for (let page = 1; page <= 100; page++) {
    const json = await zohoRequest("GET", "/items", {
      params: { page, per_page: 200, filter_by: "Status.All" },
    });
    if (!Array.isArray(json.items) || json.items.some(item => !item || !validId(item.item_id)))
      throw zohoError("Invalid Zoho inventory listing.");
    items.push(...json.items);
    const more = json.page_context?.has_more_page;
    if (more === false || (more === undefined && json.items.length < 200)) break;
    if (more !== true || page === 100 || !json.items.length)
      throw zohoError("Incomplete Zoho inventory listing. Stock was not imported.");
  }
  return items;
};

// Find ONE item id by SKU (used when a product is not linked yet).
export const findItemIdBySku = async (sku) => {
  const json = await zohoRequest("GET", "/items", {
    params: { sku, per_page: 5 },
  });
  if (!Array.isArray(json.items) || json.page_context?.has_more_page)
    throw zohoError("Cannot confirm a unique Zoho SKU.");
  const hits = json.items.filter(
    (it) => String(it.sku || "").toUpperCase() === String(sku).toUpperCase(),
  );
  if (hits.length > 1 || (hits.length && !validId(hits[0].item_id)))
    throw zohoError("Cannot confirm a unique Zoho SKU.");
  return hits[0]?.item_id ?? null;
};

// ── Stock adjustment (website sale → Zoho) ──────────────────────────────────
// lines: [{ itemId, quantity }]  — quantity NEGATIVE reduces Zoho stock.
export const createStockAdjustment = async ({
  lines,
  reference,
  reason,
  description,
}) => {
  const c = zohoConfig();
  const today = new Date().toISOString().slice(0, 10); // yyyy-mm-dd (Zoho format)
  const json = await zohoRequest("POST", "/inventoryadjustments", {
    body: {
      date: today,
      reason: reason || "Website sale",
      description: description || "",
      reference_number: reference || "",
      adjustment_type: "quantity",
      line_items: lines.map((line) => ({
        item_id: line.itemId,
        quantity_adjusted: line.quantity,
        ...(c.warehouseId ? { warehouse_id: c.warehouseId } : {}),
      })),
    },
  });
  const id = json.inventory_adjustment?.inventory_adjustment_id;
  if (!validId(id)) {
    const error = zohoError("Zoho did not confirm an adjustment ID.");
    error.ambiguous = true;
    throw error;
  }
  return String(id);
};

// ── Health check (used by the admin "Test connection" button) ───────────────
export const testConnection = async () => {
  const orgs = await zohoRequest("GET", "/organizations", { noOrg: true });
  const list = orgs.organizations || [];
  const c = zohoConfig();
  const mine = list.find(
    (o) => String(o.organization_id) === String(c.organizationId),
  );
  if (!mine) {
    throw zohoError(
      `ZOHO_ORGANIZATION_ID ${c.organizationId} not found. Available: ${
        list.map((o) => `${o.name} (${o.organization_id})`).join(", ") || "none"
      }`,
      400,
    );
  }
  const probe = await zohoRequest("GET", "/items", { params: { per_page: 1 } });
  return {
    organization: mine.name,
    organizationId: mine.organization_id,
    itemsReadable: Array.isArray(probe.items),
  };
};
