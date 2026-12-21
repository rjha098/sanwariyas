// FILE: client/src/app/order-view/[token]/page.js
"use client";

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { useAuth } from "@/hooks/useAuth";
import Link from "next/link";
import { fetchOrderByLink } from "@/lib/api";
import "./order-view.css";

const money = (n) =>
  `₹${Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const PAY = {
  paid: { text: "Paid", cls: "ov-pill--ok" },
  pending: { text: "Payment pending", cls: "ov-pill--warn" },
  failed: { text: "Payment failed", cls: "ov-pill--bad" },
  refunded: { text: "Refunded", cls: "ov-pill--warn" },
};

export default function OrderViewPage() {
  const { token } = useParams();
  const { token: access, authChecking } = useAuth();
  const [view, setView] = useState(null);
  const order = view?.access === access && view?.token === token ? view?.order : null;
  const [state, setState] = useState("loading");

  useEffect(() => {
    let cancelled = false;
    if (authChecking) return;
    fetchOrderByLink(token, access)
      .then((res) => {
        if (cancelled) return;
        setView({ access, token, order: res.order });
        setState("ready");
      })
      .catch(() => {
        if (!cancelled) setState("invalid");
      });
    return () => {
      cancelled = true;
    };
  }, [token, access, authChecking]);

  if (authChecking || state === "loading" || (state === "ready" && !order))
    return (
      <main className="sw-page ov-wrap">
        <p>Loading your order…</p>
      </main>
    );
  if (state === "invalid") {
    return (
      <main className="sw-page ov-wrap">
        <h1 className="ov-title">This link is not valid</h1>
        <p>
          The link may have expired or been copied incorrectly. Please sign in
          to see your orders.
        </p>
        <Link
          href="/login?mode=signin&redirect=/my-orders"
          className="sw-btn sw-btn--primary"
        >
          Sign in
        </Link>
      </main>
    );
  }

  const pay = PAY[order.paymentStatus] || PAY.pending;
  const t = order.totals;
  const s = order.shipping;
  return (
    <main className="sw-page ov-wrap">
      <meta name="robots" content="noindex, nofollow" />
      <h1 className="ov-title">Order {order.orderNumber}</h1>
      <div className="ov-meta">
        <span>
          Placed{" "}
          {new Date(order.orderDate).toLocaleDateString("en-IN", {
            day: "numeric",
            month: "long",
            year: "numeric",
          })}
        </span>
        <span className={`ov-pill ${pay.cls}`}>{pay.text}</span>
        <span className="ov-pill ov-pill--neutral">
          Order status: {order.paymentStatus === "paid" && order.status === "pending" ? "Awaiting admin confirmation" : order.status}
        </span>
      </div>
      <p className="ov-note">
        Payment status is read live from our system. Opening this page does not
        change your order.
      </p>

      <section className="ov-card" aria-label="Items">
        <h2>Items</h2>
        {order.items.map((i, idx) => (
          <div key={idx} className="ov-item">
            <div>
              <strong>
                {i.name}
                {i.colour ? ` — ${i.colour}` : ""}
              </strong>
              <p>
                {i.setId
                  ? `${i.sets} set${i.sets === 1 ? "" : "s"} × ${i.piecesPerSet} pieces = ${i.pieces} pieces`
                  : `${i.pieces} pieces`}{" "}
                {t && <>@ {money(i.pricePerPiece)}</>}
              </p>
              {i.setSizes?.length > 0 && (
                <p>
                  Sizes:{" "}
                  {i.setSizes
                    .map((z) => `${z.size} ${z.qty * i.sets}`)
                    .join(" · ")}
                </p>
              )}
            </div>
            {t && <span>{money(i.subtotal)}</span>}
          </div>
        ))}
      </section>

      {t ? <section className="ov-card" aria-label="Amounts">
        <h2>Amount</h2>
        <div className="ov-row">
          <span>
            Product subtotal ({t.totalSets} sets · {t.totalPieces} pieces)
          </span>
          <span>{money(t.productSubtotal)}</span>
        </div>
        {t.shipping > 0 && (
          <div className="ov-row">
            <span>Shipping</span>
            <span>{money(t.shipping)}</span>
          </div>
        )}
        <div className="ov-row">
          <span>GST</span>
          <span>{money(t.gst)}</span>
        </div>
        <div className="ov-row ov-row--total">
          <span>Total</span>
          <span>{money(t.totalAmount)}</span>
        </div>
      </section> : <p className="ov-note"><Link href="/login?mode=signin&redirect=/my-orders">Sign in to your account to view prices.</Link></p>}

      <section className="ov-card" aria-label="Delivery">
        <h2>Delivery</h2>
        <p>
          {s.name}
          <br />
          {s.addressLine1}
          {s.addressLine2 ? `, ${s.addressLine2}` : ""}
          <br />
          {s.city}, {s.state} {s.pincode}
          <br />
          {s.country}
          {s.phone ? (
            <>
              <br />
              Phone {s.phone}
            </>
          ) : null}
        </p>
        {s.estimatedDays && <p>Estimated delivery: {s.estimatedDays}</p>}
        {(s.courierPartner || s.awbNumber) && (
          <p>
            Courier: {s.courierPartner || "—"}
            {s.awbNumber ? ` · Tracking ${s.awbNumber}` : ""}
          </p>
        )}
      </section>

      <section className="ov-card" aria-label="Payment">
        <h2>Payment</h2>
        <div className="ov-row">
          <span>Status</span>
          <span>{pay.text}</span>
        </div>
        {t && <div className="ov-row">
          <span>Amount</span>
          <span>{money(order.payment.amount)}</span>
        </div>}
        {order.payment.reference && (
          <div className="ov-row">
            <span>Payment reference</span>
            <span>{order.payment.reference}</span>
          </div>
        )}
        <div className="ov-row">
          <span>GSTIN on invoice</span>
          <span>{order.customerGstin}</span>
        </div>
      </section>

      <p className="ov-note">
        Need the invoice?{" "}
        <Link href="/login?mode=signin&redirect=/my-orders">Sign in</Link> and
        open My Orders. This private link expires on{" "}
        {new Date(order.linkExpiresAt).toLocaleDateString("en-IN", {
          day: "numeric",
          month: "long",
          year: "numeric",
        })}
        .
      </p>
    </main>
  );
}
