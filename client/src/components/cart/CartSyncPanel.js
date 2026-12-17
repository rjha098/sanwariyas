// FILE: client/src/components/cart/CartSyncPanel.js
"use client";

import "./cart-sync.css";

// Shows what changed in the cart. Nothing is applied until the customer presses "Apply updates".
export default function CartSyncPanel({ report, onApply, onDismiss }) {
  if (!report) return null;
  const issues = report.lines.filter((l) => l.messages.length > 0);
  if (issues.length === 0) {
    return (
      <div className="cs-panel cs-panel--ok" role="status">
        <p>
          Your cart is up to date: all items, colours, stock and prices are
          current.
        </p>
        <button
          type="button"
          className="sw-btn sw-btn--outline"
          onClick={onDismiss}
        >
          Close
        </button>
      </div>
    );
  }
  const needsAction = issues.some(
    (l) => l.status !== "ok" && l.status !== "info",
  );
  return (
    <div className="cs-panel" role="alert">
      <p className="cs-title">Some items in your cart have changed</p>
      <ul className="cs-list">
        {issues.map((l) => (
          <li key={l.lineKey} className={`cs-item cs-item--${l.status}`}>
            <strong>{l.name}</strong>
            {l.messages.map((m) => (
              <span key={m}>{m}</span>
            ))}
            {l.status === "unavailable" && (
              <em>This item will be removed if you apply the updates.</em>
            )}
          </li>
        ))}
      </ul>
      <div className="cs-actions">
        {needsAction && (
          <button
            type="button"
            className="sw-btn sw-btn--primary"
            onClick={onApply}
          >
            Apply updates
          </button>
        )}
        <button
          type="button"
          className="sw-btn sw-btn--outline"
          onClick={onDismiss}
        >
          {needsAction ? "Keep my cart as it is" : "Close"}
        </button>
      </div>
    </div>
  );
}
