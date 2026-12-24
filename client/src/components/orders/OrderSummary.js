// FILE: client/src/components/orders/OrderSummary.js
// Read-only email presentation of the same saved order as the detailed invoice.
import "@/app/order-view/[token]/order-view.css";

const money = (n) =>
  `₹${Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const PAY = {
  paid: { text: "Paid", cls: "ov-pill--ok" },
  pending: { text: "Payment pending", cls: "ov-pill--warn" },
  failed: { text: "Payment failed", cls: "ov-pill--bad" },
  refunded: { text: "Refunded", cls: "ov-pill--warn" },
};

export default function OrderSummary({ order }) {
  const digits = String(order.buyerPhone || "").replace(/\D/g, "");
  const s = {
    ...order.shippingAddress,
    name: order.shippingAddress?.fullName || order.buyerName,
    phone: digits.length > 4 ? "•".repeat(digits.length - 4) + digits.slice(-4) : "",
    estimatedDays: order.shipping?.estimatedDays,
  };
  const t = {
    productSubtotal: order.items.reduce((sum, item) => sum + (item.subtotal || 0), 0),
    shipping: order.shipping?.charge || 0,
    gst: order.tax?.totalTax || 0,
  };
  const pay = PAY[order.paymentStatus] || PAY.pending;
  return (
    <section aria-label="Email summary" className="mx-auto max-w-[720px] text-brand-african">
      <div className="ov-meta">
        <span>
          Placed{" "}
          {new Date(order.createdAt).toLocaleDateString("en-IN", {
            day: "numeric",
            month: "long",
            year: "numeric",
          })}
        </span>
        <span className={`ov-pill ${pay.cls}`}>{pay.text}</span>
        <span className="ov-pill ov-pill--neutral">
          Order status: {order.review && order.status==="pending" && order.paymentStatus!=="paid" ?
            (order.review.expired ? "Window closed" : order.review.approved ? "Confirmed · Payment pending" : "Awaiting admin confirmation") : order.paymentStatus === "paid" && order.status === "pending" ? "Awaiting admin confirmation" : order.status}
        </span>
      </div>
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
                @ {money(i.pricePerPiece)}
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
            <span>{money(i.subtotal)}</span>
          </div>
        ))}
      </section>

      <section className="ov-card" aria-label="Amounts">
        <h2>Amount</h2>
        <div className="ov-row">
          <span>
            Product subtotal ({order.totalSets} sets · {order.totalPieces} pieces)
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
        {Boolean(order.tax?.roundOff) && (
          <div className="ov-row"><span>Round off</span><span>{money(order.tax.roundOff)}</span></div>
        )}
        <div className="ov-row ov-row--total">
          <span>{order.review && !order.review.approved ? "Estimated total" : "Total"}</span>
          <span>{money(order.totalAmount)}</span>
        </div>
      </section>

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
          {s.country || "India"}
          {s.phone ? (
            <>
              <br />
              Phone {s.phone}
            </>
          ) : null}
        </p>
        {s.estimatedDays && <p>Estimated delivery: {s.estimatedDays}</p>}
      </section>

      <section className="ov-card" aria-label="Payment">
        <h2>Payment</h2>
        <div className="ov-row">
          <span>Status</span>
          <span>{pay.text}</span>
        </div>
        <div className="ov-row">
          <span>Amount</span>
          <span>{money(order.totalAmount)}</span>
        </div>
        {order.cfPaymentId && (
          <div className="ov-row">
            <span>Payment reference</span>
            <span>••••{String(order.cfPaymentId).slice(-4)}</span>
          </div>
        )}
        <div className="ov-row">
          <span>GSTIN on invoice</span>
          <span>{order.customerGst?.gstin || "URP"}</span>
        </div>
      </section>

    </section>
  );
}
