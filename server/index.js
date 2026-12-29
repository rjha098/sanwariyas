// FILE:-   server/index.js
// MUST stay the first import: loads server/.env before any module reads process.env
import "./config/env.js";
import express from "express";
import helmet from "helmet";
import cors from "cors";
import cookieParser from "cookie-parser";
import mongoose from "mongoose";
import connectDB from "./config/db.js";
import { resumeInterruptedCatalogues } from "./services/lookbookPdfService.js";

import rateLimit from "express-rate-limit";
import { hide500Details, logFailure } from "./middlewares/hide500Details.js";
import { loginFailures, authNetwork, authAction } from "./middlewares/authLimits.js";

import mongoSanitize from "express-mongo-sanitize";

import authRoutes from "./routes/authRoutes.js";
import productRoutes from "./routes/productRoutes.js";
import { startImportMaintenance } from "./services/combinedImportMaintenance.js";
import inquiryRoutes from "./routes/inquiryRoutes.js";
import lookbookRoutes from "./routes/lookbookRoutes.js";
import notificationRoutes from "./routes/notificationRoutes.js";
import auditRoutes from "./routes/auditRoutes.js";
import wishlistRoutes from "./routes/wishlistRoutes.js";
import cartRoutes from "./routes/cartRoutes.js";
import shippingRoutes from "./routes/shippingRoutes.js";
import blogRoutes from "./routes/blogRoutes.js";
import orderRoutes from "./routes/orderRoutes.js";
import paymentRoutes from "./routes/paymentRoutes.js";
import inventoryRoutes from "./routes/inventoryRoutes.js";
import zohoRoutes from "./routes/zohoRoutes.js";
import { startZohoScheduler } from "./services/zohoSyncService.js";
import { logPaymentConfigAtBoot } from "./services/paymentService.js";
import {
  expireStaleUnpaidOrders,
  releaseExpiredReservations, retryOrderEffects,
  reconcilePendingPayments,
} from "./services/orderService.js";

import instagramRoutes from "./routes/instagramRoutes.js";

// ═══════════════════════════════════════════════════════════════════════════
// PROCESS-LEVEL SAFETY NET
// ═══════════════════════════════════════════════════════════════════════════
// Exception text and stacks can include tokens, request data or credentials.
const logFatal = (label) => console.error("[FATAL]", label);

// After an uncaught error the process state is undefined, so we do NOT keep
// running. Close the HTTP server gracefully, then exit(1) so PM2 / systemd /
// the host restarts a clean process. A hard timeout guarantees the exit.
let shuttingDown = false;
let stockMaintenance;
let httpServer = null;
const fatalExit = (label, err) => {
  logFatal(label, err);
  if (shuttingDown) return;
  shuttingDown = true;
  void stockMaintenance?.stop();
  setTimeout(() => process.exit(1), 10000).unref();
  if (httpServer) httpServer.close(() => process.exit(1));
  else process.exit(1);
};

process.on("uncaughtException", (err) => fatalExit("uncaughtException", err));
process.on("unhandledRejection", (reason) =>
  fatalExit("unhandledRejection", reason),
);

async function drain() {
  if (shuttingDown) return;
  shuttingDown = true;
  const deadline = setTimeout(() => process.exit(1), 15000);
  deadline.unref();
  try {
    await Promise.all([
      stockMaintenance?.stop(),
      new Promise(resolve => httpServer ? httpServer.close(resolve) : resolve()),
    ]);
    await mongoose.disconnect();
    process.exit(0);
  } catch {
    process.exit(1);
  }
}
process.on("SIGTERM", drain);
process.on("SIGINT", drain);

const app = express();

app.use(
  helmet({
    crossOriginResourcePolicy: { policy: "cross-origin" },
  }),
);

app.set("trust proxy", 1);

connectDB();
mongoose.connection.once("open", () => {
  if (shuttingDown) return;
  resumeInterruptedCatalogues();
  startImportMaintenance();
  if (!shuttingDown && ((process.env.NODE_ENV === "test" && process.env.ACCOUNT_CLEANUP_TEST_ENABLED === "1") ||
      ["dry-run","apply"].includes(process.env.ACCOUNT_ANONYMIZATION_MODE))) {
    void import("./services/accountClosure.js").then(({ startAccountCleanup }) => {
      if (!shuttingDown) startAccountCleanup();
    }).catch(() => console.warn("[account] Cleanup disabled."));
  }
  // Do not load recovery models on a normal application boot.
  const c = mongoose.connection;
  if (!shuttingDown && process.env.NODE_ENV === "test" &&
      process.env.STOCK_RECOVERY_TEST_ENABLED === "1" &&
      c.host === "127.0.0.1" && /^sanwariyas_recovery_test_[a-f0-9]{24}$/.test(c.name) &&
      c.getClient().options.hosts?.length &&
      c.getClient().options.hosts.every(s => s.host === "127.0.0.1")) {
    void import("./services/stockRecoveryWorker.js").then(worker => {
      if (!shuttingDown) stockMaintenance = worker.startStockRecoveryMaintenance();
    }).catch(() => console.warn("[stock] Recovery startup unavailable."));
  }
  // Zoho Inventory auto-sync (does nothing unless ZOHO_ENABLED=true)
  startZohoScheduler();

  // Auto-cancel unpaid website orders (default after 48h; AUTO_CANCEL_UNPAID_HOURS=0 = off).
  const unpaidHours = Number(process.env.AUTO_CANCEL_UNPAID_HOURS ?? 48);
  if (unpaidHours > 0) {
    const runExpiry = () =>
      expireStaleUnpaidOrders(unpaidHours)
        .then(
          (n) =>
            n &&
            console.log(
              `[orders] auto-cancelled ${n} unpaid order(s) older than ${unpaidHours}h`,
            ),
        )
        .catch((e) =>
          console.error("[orders] auto-cancel failed"),
        );
    setTimeout(runExpiry, 60 * 1000).unref();
    setInterval(runExpiry, 60 * 60 * 1000).unref();
  }

  // Sets held for unpaid orders go back on sale when the hold expires (every minute).
  const runReleaseHolds = () =>
    releaseExpiredReservations()
      .then(
        (n) => n && console.log(`[orders] released ${n} expired stock hold(s)`),
      )
      .catch((e) => console.error("[orders] hold release failed"));
  const retryEffects = () => retryOrderEffects().catch(()=>console.error("[orders] recovery unavailable"));
  retryEffects();
  setInterval(retryEffects,60000).unref();
  setInterval(runReleaseHolds, 60 * 1000).unref();

  // Safety net for missed webhooks: ask Cashfree about pending orders.
  const reconcileMin = Number(process.env.PAYMENT_RECONCILE_MINUTES ?? 15);
  if (reconcileMin > 0) {
    const runReconcile = () =>
      reconcilePendingPayments()
        .then(
          (r) =>
            r.paid &&
            console.log(
              `[orders] reconciled ${r.paid} paid order(s) from Cashfree`,
            ),
        )
        .catch((e) => console.error("[orders] reconcile failed"));
    setTimeout(runReconcile, 90 * 1000).unref();
    setInterval(runReconcile, reconcileMin * 60 * 1000).unref();
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// 1. CORS MIDDLEWARE
// ═══════════════════════════════════════════════════════════════════════════
const explicitAllowedOrigins = [
  "http://localhost:3000",
  "http://localhost:3001",
  "https://sanwariya-project.vercel.app",
  "https://sanwariyas.vercel.app",
  process.env.CLIENT_URL,
].filter(Boolean);

// Vercel preview deployments look like
//   sanwariya-project-<hash>-<TEAM-SLUG>.vercel.app
// The old pattern accepted ANY team slug ending in "-projects", so anyone could
// create a Vercel project with a matching name and get a credentialed-CORS
// origin (refresh cookie is SameSite=None in production). Previews are now
// allowed ONLY for your own team slug, set via VERCEL_PREVIEW_SCOPE
// (e.g. "yourname-projects"). Unset = previews blocked.
const previewScope = (process.env.VERCEL_PREVIEW_SCOPE || "")
  .trim()
  .toLowerCase();
const vercelPreviewPattern = /^[a-z0-9-]+$/.test(previewScope)
  ? new RegExp(
      `^https://sanwariya-project-[a-z0-9-]+-${previewScope}\\.vercel\\.app$`,
    )
  : null;

const isAllowedOrigin = (origin) => {
  if (!origin) return true;
  if (explicitAllowedOrigins.includes(origin)) return true;
  return vercelPreviewPattern ? vercelPreviewPattern.test(origin) : false;
};

app.use(
  cors({
    origin: (origin, callback) => {
      if (isAllowedOrigin(origin)) callback(null, true);
      else callback(new Error("Not allowed by CORS"));
    },
    credentials: true,
    methods: ["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
    exposedHeaders: ["Retry-After"],
    allowedHeaders: ["Content-Type", "Authorization"],
  }),
);

// ═══════════════════════════════════════════════════════════════════════════
// 2. BODY PARSERS
// ═══════════════════════════════════════════════════════════════════════════
// IMPORTANT: Cashfree's webhook signature is calculated over the exact raw
// bytes of the request body. If express.json() parses it first, we lose
// that raw string and signature verification will always fail. So this
// ONE route gets the raw body captured before the general JSON parser runs.
app.use(
  "/api/payments/webhook",
  express.raw({ type: "application/json" }),
  (req, res, next) => {
    if (!Buffer.isBuffer(req.body)) return res.sendStatus(400);
    req.rawBody = req.body;
    next();
  },
);

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());
app.use(mongoSanitize());

import { legacyPublicImages } from "./services/attachmentAccess.js";
app.use("/uploads", legacyPublicImages());

// ═══════════════════════════════════════════════════════════════════════════
// 3. RATE LIMITING (ENTERPRISE ISOLATION)
// ═══════════════════════════════════════════════════════════════════════════
const generalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 1000,
  skip: (req) => {
    return (
      req.path.includes("/auth/session") ||
      req.path.includes("/auth/heartbeat") ||
      req.path.includes("/notification/unread-count") ||
      req.path.includes("/auth/visibility")
    );
  },
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Too many requests. Please slow down." },
});

// Dedicated relaxed limiter for rapid F5 mashing and dashboard polling
const highFreqLimiter = rateLimit({
  windowMs: 1 * 60 * 1000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many background requests. Please slow down.",
  },
});

const notificationLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 500,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Too many requests. Please slow down." },
});

// Apply Limiters
app.use("/api/", (req, res, next) => {
  if (req.headers.authorization || req.path.startsWith("/products") || req.path.startsWith("/orders/view")) {
    res.set("Cache-Control", "private, no-store");
    res.vary("Authorization");
  }
  next();
});
app.use("/api/", hide500Details);
// Keep liveness separate. A load balancer should use this database probe.
app.get("/api/ready", (_req, res) => {
  const ready = !shuttingDown && mongoose.connection.readyState === 1;
  res.set("Cache-Control", "no-store").status(ready ? 200 : 503)
    .json({ status: ready ? "ready" : "unavailable" });
});
// Select one bounded quota before any business processing. This is the same
// method/path as the raw-body payment handler. Authentication stays mandatory.
const webhookLimiter = rateLimit({
  windowMs: 15*60*1000, max: 1000, standardHeaders:true, legacyHeaders:false,
  message:{success:false,message:"Too many requests. Please slow down."},
});
app.use("/api/", (req,res,next) => {
  const hook = req.method==="POST" && /^\/payments\/webhook\/?$/i.test(req.path);
  return (hook ? webhookLimiter : generalLimiter)(req,res,next);
});
app.use("/api/auth", (_req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  next();
});
app.use("/api/auth/delete-account", authNetwork, authAction);
app.use("/api/auth/recovery", authNetwork, authAction);
app.use("/api/auth/login", authNetwork, loginFailures);
app.use("/api/auth/verify-otp", authNetwork, authAction);
app.use("/api/auth/customer/signup", authNetwork, authAction);
app.use("/api/auth/forgot-password", authNetwork, authAction);
app.use("/api/auth/verify-reset-code", authNetwork, authAction);
app.use("/api/auth/google", authNetwork, authAction);
app.use("/api/auth/password/set", authNetwork, authAction);

app.use("/api/inquiry/claim", authNetwork, authAction);
app.use("/api/auth/reset-password", authNetwork, authAction);

app.use("/api/auth/session", highFreqLimiter);
app.use("/api/auth/heartbeat", highFreqLimiter);

// ═══════════════════════════════════════════════════════════════════════════
// 4. ROUTES
// ═══════════════════════════════════════════════════════════════════════════
app.use("/api/auth", authRoutes);
app.use("/api/products", productRoutes);
app.use("/api/inquiry", inquiryRoutes);
app.use("/api/lookbook", lookbookRoutes);
app.use("/api/notification", notificationLimiter, notificationRoutes);
app.use("/api/blogs", blogRoutes);
app.use("/api/orders", orderRoutes);
app.use("/api/payments", paymentRoutes);
app.use("/api/inventory", inventoryRoutes);
app.use("/api/audit", auditRoutes);
app.use("/api/wishlist", wishlistRoutes);
app.use("/api/cart", cartRoutes);
app.use("/api/shipping", shippingRoutes);
app.use("/api/zoho", zohoRoutes);
app.use("/api/instagram", instagramRoutes);

app.get("/api/health", (req, res) => {
  res.json({ status: "ok", message: "Server is running" });
});

app.use((req, res) => {
  res.status(404).json({ success: false, message: "Route not found" });
});

// ═══════════════════════════════════════════════════════════════════════════
// 5. GLOBAL ERROR HANDLER
// ═══════════════════════════════════════════════════════════════════════════
app.use((err, req, res, next) => {
  if (err.code === "LIMIT_FILE_SIZE") {
    return res.status(400).json({
      success: false,
      message: req.path.startsWith("/api/blog")
        ? "Blog images must be at most 2 MB." : "File exceeds the permitted size for this upload.",
    });
  }

  if (Number.isInteger(err.status) && err.status >= 400 && err.status < 500) {
    return res.status(err.status).json({
      success: false,
      message:
        err.type === "entity.too.large"
          ? "Request body is too large."
          : err.type === "entity.parse.failed"
            ? "Invalid JSON in request body."
            : "Bad request.",
    });
  }

  if (err.message === "Not allowed by CORS") {
    return res.status(403).json({
      success: false,
      message: "Origin blocked by CORS policy",
    });
  }

  logFailure(req,"express",err);
  res.status(500).json({ success: false, message: "Internal server error" });
});

const PORT = process.env.PORT || 5000;
httpServer = app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
  logPaymentConfigAtBoot();
});
