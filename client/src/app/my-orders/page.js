// FILE: client/src/app/my-orders/page.js
// My Orders dashboard. Uses ONLY what the existing backend provides:
//   GET /orders/my-orders  -> every order of the signed-in customer (no server paging/filters,
//                             so search / filters / "load more" run on that list in the browser)
//   GET /orders/:id/invoice -> real invoice PDF (downloadInvoicePdf)
"use client";

import NextImage from "next/image";
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "@/hooks/useAuth";
import { useCart } from "@/hooks/useCart";
import { useToast } from "@/hooks/useToast";
import { fetchMyOrders, downloadInvoicePdf } from "@/lib/api";
import { getImageUrl } from "@/lib/imageUrl";
// import Navbar from "@/components/layout/Navbar";
import Footer from "@/components/layout/Footer";
import "./shop-orders.css";

const PAGE_SIZE = 8;

const STATUS_LABELS = {
  pending: "Pending",
  confirmed: "Confirmed",
  processing: "Processing",
  shipped: "Shipped",
  delivered: "Delivered",
  cancelled: "Cancelled",
};
const STATUS_FILTERS = [
  "pending",
  "confirmed",
  "processing",
  "shipped",
  "delivered",
  "cancelled",
];
// Order pipeline taken from the Order model's status enum (cancelled is outside it).
const STEPS = ["pending", "confirmed", "processing", "shipped", "delivered"];

const DATE_OPTIONS = [
  { value: "all", label: "All time" },
  { value: "30", label: "Last 30 days" },
  { value: "90", label: "Last 90 days" },
  { value: "365", label: "Last 12 months" },
];
const PAYMENT_OPTIONS = [
  { value: "all", label: "All payments" },
  { value: "paid", label: "Paid" },
  { value: "pending", label: "Payment pending" },
  { value: "failed", label: "Payment failed" },
];
const SORT_OPTIONS = [
  { value: "newest", label: "Newest first" },
  { value: "oldest", label: "Oldest first" },
  { value: "amount", label: "Highest amount" },
];

// Same courier map as the order detail page.
const generateTrackingLink = (courier, awb) => {
  if (!awb) return "#";
  const map = {
    DTDC: `https://www.dtdc.in/tracking/tracking_results.asp?trackType=awb&trackNo=${awb}`,
    Delhivery: `https://www.delhivery.com/tracking?id=${awb}`,
    BlueDart: `https://www.bluedart.com/tracking`,
    XpressBees: `https://www.xpressbees.com/track?awb=${awb}`,
    "Ecom Express": `https://ecomexpress.in/tracking/?awb=${awb}`,
    Shadowfax: `https://track.shadowfax.in/track?awb=${awb}`,
    Trackon: `https://trackon.in/Tracking/MultipleTracking?awb=${awb}`,
    "India Post": `https://www.indiapost.gov.in/_layouts/15/dop.portal.tracking/trackconsignment.aspx`,
    "Shree Maruti": `https://www.shreemaruti.com/track-your-shipment?awb=${awb}`,
  };
  return (
    map[courier] || `https://www.google.com/search?q=${courier}+tracking+${awb}`
  );
};

const formatDate = (value) =>
  value
    ? new Date(value).toLocaleDateString("en-IN", {
        day: "numeric",
        month: "short",
        year: "numeric",
      })
    : "";

const inr = (n) => `₹${Number(n || 0).toLocaleString("en-IN")}`;

function paymentInfo(order) {
  const status = order.paymentStatus || "pending";
  if (status === "paid") return { label: "Paid", tone: "paid" };
  if (status === "failed") return { label: "Payment failed", tone: "failed" };
  return {
    label: order.status === "cancelled" ? "Unpaid" : "Payment pending",
    tone: "pending",
  };
}

function Icon({ name }) {
  const paths = {
    download: "M12 4v12m0 0l-4-4m4 4l4-4M5 20h14",
    truck: "M3 6h11v9H3zM14 9h4l3 3v3h-7zM7 18.5a1.5 1.5 0 100-.01M17 18.5a1.5 1.5 0 100-.01",
    repeat: "M4 9a6 6 0 016-5h7m0 0l-3-3m3 3l-3 3M20 15a6 6 0 01-6 5H7m0 0l3 3m-3-3l3-3",
    card: "M3 7h18v10H3zM3 11h18",
    chevron: "M6 9l6 6 6-6",
    search: "M11 4a7 7 0 100 14 7 7 0 000-14zM20 20l-3.5-3.5",
  };
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}

function OrderCard({ order, onInvoice, invoiceBusy, onReorder }) {
  const [open, setOpen] = useState(false);
  const pay = paymentInfo(order);
  const items = order.items || [];
  const shown = items.slice(0, 4);
  const extra = items.length - shown.length;
  const waiting = order.status === "pending" && order.paymentStatus === "paid";
  const stepIndex = STEPS.indexOf(order.status);
  const cancelled = order.status === "cancelled";
  const unpaid = !cancelled && order.paymentStatus !== "paid";
  const detailsId = `order-details-${order._id}`;
  const addr = order.shippingAddress;

  return (
    <article className="mo-card" aria-label={`Order ${order.orderNumber}`}>
      <header className="mo-card__head">
        <div className="mo-card__id">
          <h3>{order.orderNumber}</h3>
          <p>Placed on {formatDate(order.createdAt)}</p>
        </div>
        <div className="mo-card__badges">
          <span className={`mo-badge mo-badge--${order.status}`}>
            {unpaid && order.review ? (order.review.expired ? "Window closed" : order.review.approved ? "Confirmed · Payment pending" : "Awaiting admin confirmation") : waiting ? "Awaiting admin confirmation" : STATUS_LABELS[order.status] || order.status}
          </span>
          <span className={`mo-badge mo-badge--pay-${pay.tone}`}>
            {pay.label}
          </span>
        </div>
      </header>

      <div className="mo-card__body">
        <div className="mo-thumbs" aria-label="Items in this order">
          {shown.map((item, i) => (
            <span className="mo-thumb" key={i} title={item.name}>
              <NextImage width={56} height={56} unoptimized
                src={getImageUrl(item.image)}
                alt={item.name}
                loading="lazy"
              />
            </span>
          ))}
          {extra > 0 && <span className="mo-thumb mo-thumb--more">+{extra}</span>}
        </div>
        <div className="mo-card__meta">
          <p className="mo-card__qty">
            {items.length} {items.length === 1 ? "item" : "items"} ·{" "}
            {order.totalPieces} pieces ({order.totalSets} sets)
          </p>
          <p className="mo-card__total">{unpaid && order.review && !order.review.approved ? "Estimate · " : ""}{inr(order.totalAmount)}</p>
        </div>
      </div>

      {!cancelled && stepIndex >= 0 && (
        <ol className="mo-steps" aria-label={`Order status: ${STATUS_LABELS[order.status]}`}>
          {STEPS.map((step, i) => (
            <li
              key={step}
              className={
                i < stepIndex ? "is-done" : i === stepIndex ? "is-current" : ""
              }
              aria-current={i === stepIndex ? "step" : undefined}
            >
              <span>{STATUS_LABELS[step]}</span>
            </li>
          ))}
        </ol>
      )}

      {order.cancellation && <p className="mo-refund" role="status">{["shipped","delivered"].includes(order.cancellation.stage) ? "Return" : "Cancellation"} {order.cancellation.state}</p>}
      {order.refundRequired && <p className="mo-refund">Refund review · Open the order to check Cashfree records.</p>}

      <div className="mo-actions">
        <button
          type="button"
          className="sw-btn sw-btn--outline sw-btn--sm"
          aria-expanded={open}
          aria-controls={detailsId}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? "Hide details" : "View details"}
          <span className={`mo-chev ${open ? "is-open" : ""}`}>
            <Icon name="chevron" />
          </span>
        </button>

        <Link href={"/my-orders/" + order._id} className="sw-btn sw-btn--outline sw-btn--sm">
          {order.cancellation ? "Review request" : order.status === "pending" ? "Cancellation & help" : "Order support"}
        </Link>
        {unpaid && (order.review?.approved && order.review.canPay) && order.cancellation?.state !== "requested" && (
          <Link
            href={`/my-orders/${order._id}`}
            className="sw-btn sw-btn--gold sw-btn--sm"
          >
            <Icon name="card" /> Pay Now
          </Link>
        )}
        {order.paymentStatus === "paid" && (
          <button
            type="button"
            className="sw-btn sw-btn--outline sw-btn--sm"
            onClick={() => onInvoice(order)}
            disabled={invoiceBusy}
          >
            <Icon name="download" /> {invoiceBusy ? "Preparing…" : "Invoice"}
          </button>
        )}
        {!cancelled && order.awbNumber && (
          <a
            href={generateTrackingLink(order.courierPartner, order.awbNumber)}
            target="_blank"
            rel="noopener noreferrer"
            className="sw-btn sw-btn--outline sw-btn--sm"
          >
            <Icon name="truck" /> Track shipment
          </a>
        )}
        {!cancelled && (
          <button
            type="button"
            className="sw-btn sw-btn--primary sw-btn--sm"
            onClick={() => onReorder(order)}
          >
            <Icon name="repeat" /> Reorder
          </button>
        )}
      </div>

      {open && (
        <div id={detailsId} className="mo-panel sw-fade-in">
          <section>
            <h4>Items</h4>
            <ul className="mo-lines">
              {items.map((item, i) => (
                <li key={i}>
                  <span className="mo-thumb mo-thumb--sm">
                    <NextImage width={40} height={40} unoptimized src={getImageUrl(item.image)} alt="" loading="lazy" />
                  </span>
                  <span className="mo-lines__name">
                    {item.name}
                    <small>
                      {item.pieces} pieces @ {inr(item.pricePerPiece)}
                    </small>
                  </span>
                  <span className="mo-lines__amt">{inr(item.subtotal)}</span>
                </li>
              ))}
            </ul>
            <p className="mo-panel__total">
              <span>{order.review && !order.review.approved ? "Estimated total" : order.tax ? "Total payable (incl. GST)" : "Total"}</span>
              <strong>{inr(order.totalAmount)}</strong>
            </p>
          </section>

          <section>
            <h4>Payment</h4>
            <dl>
              <div>
                <dt>Status</dt>
                <dd>{pay.label}</dd>
              </div>
              {order.paidAt && (
                <div>
                  <dt>Paid on</dt>
                  <dd>{formatDate(order.paidAt)}</dd>
                </div>
              )}
              {order.cfPaymentId && (
                <div>
                  <dt>Payment reference</dt>
                  <dd className="mo-break">{order.cfPaymentId}</dd>
                </div>
              )}
              {order.taxInvoiceNumber && (
                <div>
                  <dt>Tax invoice no.</dt>
                  <dd className="mo-break">{order.taxInvoiceNumber}</dd>
                </div>
              )}
            </dl>
          </section>

          <section>
            <h4>Shipping</h4>
            {addr && (
              <p className="mo-addr">
                {addr.addressLine1}
                {addr.addressLine2 ? `, ${addr.addressLine2}` : ""}
                <br />
                {addr.city}, {addr.state} {addr.pincode}
                {addr.country ? `, ${addr.country}` : ""}
              </p>
            )}
            {cancelled ? (
              <p className="mo-note">This order was cancelled.</p>
            ) : order.awbNumber ? (
              <dl>
                <div>
                  <dt>Courier</dt>
                  <dd>{order.courierPartner}</dd>
                </div>
                <div>
                  <dt>Tracking number</dt>
                  <dd className="mo-break">{order.awbNumber}</dd>
                </div>
              </dl>
            ) : (
              <p className="mo-note">
                Tracking details will appear here once your order is dispatched.
              </p>
            )}
            <Link href={`/my-orders/${order._id}`} className="mo-link">
              Open full order page →
            </Link>
          </section>
        </div>
      )}
    </article>
  );
}

export default function MyOrdersPage() {
  const { user } = useAuth();
  return <OrderList key={user?.id || user?._id || "guest"} />;
}

function OrderList() {
  const { token, isAuthenticated, authChecking } = useAuth();
  const { loadItems } = useCart();
  const toast = useToast();
  const router = useRouter();

  const [orders, setOrders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [invoiceBusyId, setInvoiceBusyId] = useState(null);

  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const [payment, setPayment] = useState("all");
  const [range, setRange] = useState("all");
const [now] = useState(() => Date.now());
  const [sort, setSort] = useState("newest");
  const [visible, setVisible] = useState(PAGE_SIZE);

  useEffect(() => {
    if (!authChecking && !isAuthenticated) {
      router.replace("/login?mode=signin&redirect=%2Fmy-orders");
    }
  }, [authChecking, isAuthenticated, router]);

  const loadOrders = useCallback(() => {
    if (!token) return;
    setLoading(true);
    setError("");
    fetchMyOrders(token)
      .then((data) => setOrders(data.orders || []))
      .catch((err) =>
        setError(
          err?.response?.data?.message ||
            "We could not load your orders. Please try again.",
        ),
      )
      .finally(() => setLoading(false));
  }, [token]);

  useEffect(() => {
    const timer=setTimeout(()=>loadOrders(),0);
    return ()=>clearTimeout(timer);
  }, [loadOrders]);

  // Any filter change starts again from the first page of results.
  const change = (setter) => (value) => {
    setter(value);
    setVisible(PAGE_SIZE);
  };

  const stats = useMemo(
    () => ({
      total: orders.length,
      awaiting: orders.filter(
        (o) => o.status !== "cancelled" && o.paymentStatus !== "paid",
      ).length,
      inProgress: orders.filter((o) =>
        (["confirmed", "processing", "shipped"].includes(o.status) || (o.status === "pending" && o.paymentStatus === "paid")),
      ).length,
      delivered: orders.filter((o) => o.status === "delivered").length,
    }),
    [orders],
  );

  const statusCounts = useMemo(() => {
    const counts = {};
    orders.forEach((o) => {
      counts[o.status] = (counts[o.status] || 0) + 1;
    });
    return counts;  
  }, [orders]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const cutoff = range === "all" ? 0 : now - Number(range) * 86400000;
    const list = orders.filter((o) => {
      if (status !== "all" && o.status !== status) return false;
      if (payment !== "all" && (o.paymentStatus || "pending") !== payment)
        return false;
      if (cutoff && new Date(o.createdAt).getTime() < cutoff) return false;
      if (q) {
        const haystack = [
          o.orderNumber,
          o.taxInvoiceNumber,
          o.invoiceNumber,
          o.awbNumber,
          ...(o.items || []).map((i) => i.name),
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
    list.sort((a, b) => {
      if (sort === "oldest") return new Date(a.createdAt) - new Date(b.createdAt);
      if (sort === "amount") return (b.totalAmount || 0) - (a.totalAmount || 0);
      return new Date(b.createdAt) - new Date(a.createdAt);
    });
    return list;
  }, [orders, query, status, payment, range, sort, now]);

  const hasFilters =
    query.trim() !== "" ||
    status !== "all" ||
    payment !== "all" ||
    range !== "all";

  const clearFilters = () => {
    setQuery("");
    setStatus("all");
    setPayment("all");
    setRange("all");
    setSort("newest");
    setVisible(PAGE_SIZE);
  };

  // Real PDF generated by the server from the saved order.
  const handleInvoice = async (order) => {
    if (invoiceBusyId) return;
    setInvoiceBusyId(order._id);
    try {
      const blob = await downloadInvoicePdf(token, order._id);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `Invoice-${String(order.taxInvoiceNumber || order.invoiceNumber || order.orderNumber).replace(/[^A-Za-z0-9._-]/g, "_")}.pdf`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch (err) {
      let message = "Could not download the invoice. Please try again.";
      try {
        // Error bodies arrive as a Blob when responseType is "blob".
        const text = await err.response?.data?.text?.();
        if (text) message = JSON.parse(text).message || message;
      } catch {
        /* keep the default message */
      }
      toast.error(message);
    } finally {
      setInvoiceBusyId(null);
    }
  };

  // Same mapping as the order detail page's Reorder.
  const handleReorder = (order) => {
    const cartItems = (order.items || []).map((i) => ({
      productId: i.product,
      name: i.name,
      slug: "",
      image: i.image,
      price: i.pricePerPiece,
      pieces: i.pieces,
    }));
    loadItems(cartItems);
    router.push("/cart");
  };

  if (authChecking) {
    return (
      <>
        <div className="mo-loading" aria-busy="true">
          <div className="sw-spinner" aria-hidden="true" />
          <p>Loading...</p>
        </div>
        <Footer />
      </>
    );
  }

  const shownOrders = filtered.slice(0, visible);
  const remaining = filtered.length - shownOrders.length;

  return (
    <>
      {/* <Navbar /> */}

      <main className="sw-page mo-shell">
        <div className="mo-wrap mo-wrap--wide sw-page-enter">
          <button
            type="button"
            onClick={() => router.push("/dashboard")}
            className="mo-back"
          >
            ← Back to Dashboard
          </button>

          <div className="mo-head">
            <div>
              <p className="sw-eyebrow">Your Account</p>
              <h1 className="sw-heading mo-title">My Orders</h1>
            </div>
            <p className="mo-sub">
              Track shipments, download invoices and reorder in one place.
            </p>
          </div>

          {error ? (
            <div className="sw-alert sw-alert--error mo-error" role="alert">
              <span>{error}</span>
              <button type="button" className="sw-btn sw-btn--outline sw-btn--sm" onClick={loadOrders}>
                Try again
              </button>
            </div>
          ) : (
            <>
              <div className="mo-stats">
                <div className="mo-stat">
                  <strong>{loading ? "–" : stats.total}</strong>
                  <span>Total orders</span>
                </div>
                <div className="mo-stat">
                  <strong>{loading ? "–" : stats.awaiting}</strong>
                  <span>Awaiting payment</span>
                </div>
                <div className="mo-stat">
                  <strong>{loading ? "–" : stats.inProgress}</strong>
                  <span>In progress</span>
                </div>
                <div className="mo-stat">
                  <strong>{loading ? "–" : stats.delivered}</strong>
                  <span>Delivered</span>
                </div>
              </div>

              {(loading || orders.length > 0) && (
                <div className="mo-toolbar">
                  <div className="mo-search">
                    <span className="mo-search__icon">
                      <Icon name="search" />
                    </span>
                    <input
                      type="search"
                      value={query}
                      onChange={(e) => change(setQuery)(e.target.value)}
                      placeholder="Search orders, products, invoices"
                      aria-label="Search orders"
                      className="sw-input"
                      maxLength={80}
                      disabled={loading}
                    />
                  </div>

                  <div className="sw-chiprow" role="group" aria-label="Filter by order status">
                    <button
                      type="button"
                      className={`sw-chip ${status === "all" ? "is-active" : ""}`}
                      aria-pressed={status === "all"}
                      onClick={() => change(setStatus)("all")}
                    >
                      All ({orders.length})
                    </button>
                    {STATUS_FILTERS.map((s) => (
                      <button
                        type="button"
                        key={s}
                        className={`sw-chip ${status === s ? "is-active" : ""}`}
                        aria-pressed={status === s}
                        onClick={() => change(setStatus)(s)}
                      >
                        {STATUS_LABELS[s]} ({statusCounts[s] || 0})
                      </button>
                    ))}
                  </div>

                  <div className="mo-selects">
                    <label>
                      <span className="sr-only">Payment</span>
                      <select
                        className="sw-input"
                        value={payment}
                        onChange={(e) => change(setPayment)(e.target.value)}
                      >
                        {PAYMENT_OPTIONS.map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      <span className="sr-only">Date range</span>
                      <select
                        className="sw-input"
                        value={range}
                        onChange={(e) => change(setRange)(e.target.value)}
                      >
                        {DATE_OPTIONS.map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      <span className="sr-only">Sort by</span>
                      <select
                        className="sw-input"
                        value={sort}
                        onChange={(e) => change(setSort)(e.target.value)}
                      >
                        {SORT_OPTIONS.map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                </div>
              )}

              {loading ? (
                <div className="mo-list" aria-busy="true">
                  {[0, 1, 2].map((i) => (
                    <div key={i} className="sw-skeleton mo-skeleton" />
                  ))}
                </div>
              ) : orders.length === 0 ? (
                <div className="sw-empty">
                  <div className="sw-empty__icon" aria-hidden="true">
                    <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M4 7l8-4 8 4v10l-8 4-8-4V7z" />
                      <path d="M4 7l8 4 8-4M12 11v10" />
                    </svg>
                  </div>
                  <p className="sw-heading sw-heading--md mb-2">No orders yet.</p>
                  <p className="sw-muted text-sm mb-6">
                    Your wholesale orders will appear here once you place one.
                  </p>
                  <button
                    type="button"
                    onClick={() => router.push("/products")}
                    className="sw-btn sw-btn--primary"
                  >
                    Browse Products
                  </button>
                </div>
              ) : filtered.length === 0 ? (
                <div className="sw-empty">
                  <p className="sw-heading sw-heading--md mb-2">
                    No orders match your filters.
                  </p>
                  <p className="sw-muted text-sm mb-6">
                    Try a different search or clear the filters.
                  </p>
                  <button type="button" className="sw-btn sw-btn--outline" onClick={clearFilters}>
                    Clear filters
                  </button>
                </div>
              ) : (
                <>
                  <p className="mo-count" aria-live="polite">
                    Showing {shownOrders.length} of {filtered.length}{" "}
                    {filtered.length === 1 ? "order" : "orders"}
                    {hasFilters && (
                      <button type="button" className="mo-link mo-link--btn" onClick={clearFilters}>
                        Clear filters
                      </button>
                    )}
                  </p>
                  <div className="mo-list">
                    {shownOrders.map((order) => (
                      <OrderCard
                        key={order._id}
                        order={order}
                        onInvoice={handleInvoice}
                        invoiceBusy={invoiceBusyId === order._id}
                        onReorder={handleReorder}
                      />
                    ))}
                  </div>
                  {remaining > 0 && (
                    <div className="mo-more">
                      <button
                        type="button"
                        className="sw-btn sw-btn--outline"
                        onClick={() => setVisible((v) => v + PAGE_SIZE)}
                      >
                        Load more ({remaining} remaining)
                      </button>
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </div>
      </main>
      <Footer />
    </>
  );
}