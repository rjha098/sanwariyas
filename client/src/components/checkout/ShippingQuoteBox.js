// FILE: client/src/components/checkout/ShippingQuoteBox.js
"use client";

import { useState } from "react";
import { decideShippingQuote, getShippingQuote, requestShippingQuote } from "@/lib/api";
import "./checkout-extras.css";

const money = (n) =>
  `₹${Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const errorText = (e) => e?.response?.data?.message || e?.message || "Something went wrong.";

// Shown only when the destination has no live shipping rate. Payment stays blocked until the
// shipping quote has been priced by us AND approved by the customer.
export default function ShippingQuoteBox({ token, shipping, addressId, orderItems, checkoutId, onChanged }) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const quote = shipping?.quote || null;
  const status = quote?.status;

  const run = async (fn) => {
    setBusy(true);
    setError("");
    try {
      const result = await fn();
      const next = result?.quote;
      await onChanged(next?.checkoutId, next?.status === "approved" ? next._id : null);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="cx-quote" role="group" aria-label="Shipping quote">
      <p className="cx-quote__title">Contact for Shipping Quote</p>
      <p className="cx-quote__text">
        Approve the shipping charge, then submit your order. You can pay after we confirm the final total.
      </p>

      {(!quote || ["rejected", "expired"].includes(status)) && (
        <>
          {status && (
            <p className="cx-quote__note">
              {status === "expired" ? "Your previous quote expired." : "You declined the previous quote."} You can request a new one.
            </p>
          )}
          <textarea
            className="cx-input"
            rows={2}
            maxLength={500}
            placeholder="Anything we should know? (optional)"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            aria-label="Note for the shipping quote"
          />
          <button
            type="button"
            className="sw-btn sw-btn--outline"
            disabled={busy || !addressId}
            onClick={() => run(() => requestShippingQuote(token, { shippingAddressId: addressId, items: orderItems, note,
              checkoutId: status === "expired" || status === "rejected" ? crypto.randomUUID() : checkoutId, }))}
          >
            {busy ? "Sending…" : "Request shipping quote"}
          </button>
        </>
      )}

      {status === "requested" && (
        <>
          <p className="cx-quote__note">Quote requested. We will add the shipping charge soon — you will see it here.</p>
          <button type="button" className="sw-btn sw-btn--outline" disabled={busy} onClick={() => run(() => getShippingQuote(token, quote._id))}>
            {busy ? "Checking…" : "Check for update"}
          </button>
        </>
      )}

      {status === "quoted" && (
        <>
          <dl className="cx-quote__grid">
            <dt>Shipping charge</dt>
            <dd>
              {money(quote.amountInr)}
              {quote.currency !== "INR" && <small> ({quote.amount} {quote.currency} quoted)</small>}
            </dd>
            {quote.estimatedDays && (<><dt>Estimated delivery</dt><dd>{quote.estimatedDays}</dd></>)}
            <dt>Valid until</dt>
            <dd>{new Date(quote.validUntil).toLocaleString("en-IN")}</dd>
          </dl>
          {quote.adminNote && <p className="cx-quote__note">{quote.adminNote}</p>}
          <div className="cx-quote__actions">
            <button type="button" className="sw-btn sw-btn--primary" disabled={busy} onClick={() => run(() => decideShippingQuote(token, quote._id, true, quote.revision))}>
              Approve this quote
            </button>
            <button type="button" className="sw-btn sw-btn--outline" disabled={busy} onClick={() => run(() => decideShippingQuote(token, quote._id, false, quote.revision))}>
              Decline
            </button>
          </div>
        </>
      )}

      {error && <p className="cx-error" role="alert">{error}</p>}
    </div>
  );
}