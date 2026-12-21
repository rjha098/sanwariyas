// FILE: client/src/components/payment/PaymentModal.js
"use client";

import Link from "next/link";
import "./payment-modal.css";

const COPY = {
  opening: {
    title: "Opening secure payment",
    body: "Please wait while we connect to our payment partner. Do not close or refresh this page.",
    busy: true,
  },
  redirecting: {
    title: "Taking you to your bank",
    body: "You will return to SANWARIYAS automatically once the payment is done.",
    busy: true,
  },
  verifying: {
    title: "Confirming your payment",
    body: "We are confirming the payment with our payment partner. This can take a few seconds.",
    busy: true,
  },
  paid: {
    title: "Payment received",
    body: "Thank you. Check My Orders for admin confirmation.",
    tone: "ok",
  },
  failed: {
    title: "Payment failed",
    body: "Payment was unsuccessful. If you see a debit, check with support before retrying.",
    tone: "bad",
  },
  cancelled: {
    title: "Order cancelled",
    body: "Do not pay again. If you were charged, check My Orders and contact support about your refund.",
    tone: "warn",
  },
  pending: {
    title: "Payment is still pending",
    body: "We are waiting for payment confirmation. Check My Orders before paying again.",
    tone: "warn",
  },
};

export default function PaymentModal({ state, orderId, onClose, onRetry }) {
  if (!state) return null;
  const copy = COPY[state.status] || COPY.opening;
  const done = !copy.busy;
  return (
    <div
      className="pm-backdrop"
      role="dialog"
      aria-modal="true"
      aria-live="polite"
      aria-label={copy.title}
    >
      <div className={`pm-card ${copy.tone ? `pm-card--${copy.tone}` : ""}`}>
        {copy.busy ? (
          <span className="pm-spinner" aria-hidden="true" />
        ) : (
          <span className={`pm-icon pm-icon--${copy.tone}`} aria-hidden="true">
            {copy.tone === "ok" ? "✓" : copy.tone === "bad" ? "✕" : "!"}
          </span>
        )}
        <h2 className="pm-title">{copy.title}</h2>
        <p className="pm-body">{copy.body}</p>
        {state.message && state.status === "failed" && (
          <p className="pm-detail">{state.message}</p>
        )}
        {done && (
          <div className="pm-actions">
            {state.status === "paid" && orderId && (
              <Link
                className="pm-btn pm-btn--primary"
                href={`/my-orders/${orderId}?payment=return`}
              >
                View order details
              </Link>
            )}
            {state.status === "failed" && onRetry && (
              <button
                type="button"
                className="pm-btn pm-btn--primary"
                onClick={onRetry}
              >
                Try payment again
              </button>
            )}
            {["failed", "cancelled", "pending"].includes(state.status) &&
              orderId && (
                <Link
                  className="pm-btn pm-btn--ghost"
                  href={`/my-orders/${orderId}${state.status === "pending" ? "?payment=return" : ""}`}
                >
                  Go to my order
                </Link>
              )}
            {state.status !== "paid" && onClose && (
              <button
                type="button"
                className="pm-btn pm-btn--ghost"
                onClick={onClose}
              >
                Close
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
