"use client";

import { useState } from "react";
import Link from "next/link";
import { submitCancellation, fetchRefundStatus } from "@/lib/api";

const labels = { SUCCESS:"Successful", PENDING:"Processing", ONHOLD:"On hold", FAILED:"Failed", CANCELLED:"Cancelled" };
const button = "rounded-md border border-brand-coffee px-4 py-2 text-sm font-medium text-brand-coffee hover:bg-white disabled:opacity-50";

export default function OrderReview({ order, token, admin = false, busy = false, refresh }) {
  const [reason, setReason] = useState("");
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [refunds, setRefunds] = useState(null);
  const [sent, setSent] = useState("");
  const review = order.cancellation;
  const pending = review?.state === "requested";
  const canAsk = admin ? (!review || review.state === "rejected") && order.status !== "cancelled"
    : !review && !order.review?.approved && !order.review?.expired && order.status === "pending";
  const decide = admin && pending;
  const paid = order.paymentStatus === "paid";
  const disabled = busy || working || !!sent;
  const dispatched = ["shipped","delivered"].includes(order.status);
  const topic = dispatched ? "return" : "cancellation";
  const act = async action => {
    if (disabled || !reason.trim()) return;
    if (action === "approve" && !window.confirm(dispatched
      ? "Approve this return? Shipment history stays intact. Review the physical return and any refund manually."
      : "Approve cancellation of " + order.orderNumber + "? No automatic refund will be sent.")) return;
    setWorking(true);
    setError("");
    try {
      const data = await submitCancellation(token,order._id,{action,reason:reason.trim(),stage:order.status,requestTime:review?.requestedAt});
      setSent(data.state);
      setReason("");
      refresh();
    } catch (e) {
      setError(e.response?.data?.message || "Refresh the order before trying again.");
    } finally { setWorking(false); }
  };
  const checkRefund = async () => {
    setWorking(true);
    setError("");
    setRefunds(null);
    try {
      const result = await fetchRefundStatus(token,order._id);
      if (!Array.isArray(result.refunds)) throw Error();
      setRefunds(result.refunds);
    } catch {
      setError("We could not verify refunds. " + (admin ? "Check the original payment in Cashfree before taking action." : "Please contact support."));
    } finally { setWorking(false); }
  };

  return (
    <section aria-label="Cancellation and refunds" className="mb-6 rounded-xl border border-brand-lightgold/60 bg-brand-cream p-5 text-sm leading-relaxed text-brand-coffee print:hidden">
      <h2 className="font-semibold mb-2">Cancellations, returns &amp; refunds</h2>
      {(sent || review) && <p role="status">{["shipped","delivered"].includes(sent ? order.status : review?.stage) ? "Return" : "Cancellation"} {sent || review.state}.
        {(sent || review.state) === "requested" && " The order is on hold for admin review."}
        {(sent || review.state) === "approved" && dispatched && " Shipment history is retained. Contact support about the return."}
      </p>}
      {admin && review?.history?.map(item=><details key={item.requestedAt} className="break-words">
        <summary>Earlier request · {item.stage} · {item.state}</summary>
        <p>{item.reason} — {item.decisionReason} · {new Date(item.decidedAt).toLocaleString("en-IN")}</p>
      </details>)}
      {admin && review && <div className="mt-2 break-words">
        <p>{review.via === "support" ? "Support" : "Customer"} · {new Date(review.requestedAt).toLocaleString("en-IN")} · {review.stage}</p>
        <p>Reason — {review.reason}</p>
        {review.decisionReason && <p>Decision — {review.decisionReason}</p>}
      </div>}
      {!admin && !canAsk && <p className="mt-1">For exceptions or questions, <Link className="underline" href="/contact">contact support</Link> with your order number.</p>}
      {!sent && (canAsk || decide) && <details open={decide} className="mt-2">
        <summary className="cursor-pointer font-medium underline">{decide ? "Review request" : admin ? `Record a ${topic} request` : "Request cancellation"}</summary>
        <p className="mt-2">{decide ? "A decision is final. Check payment and shipment details first." :
          `An administrator reviews each ${topic}. This does not issue a refund.`}</p>
        <label className="block mt-3">{decide ? "Internal decision reason" : `Reason for ${topic}`} (required)
          <input className="mt-1 block w-full rounded-md border border-brand-lightgold bg-white p-3 text-base"
            placeholder="Do not enter card or bank details" required maxLength={500} value={reason}
            onChange={e=>setReason(e.target.value)} disabled={disabled} />
        </label>
        <div className="flex flex-wrap gap-3 mt-3">
          {decide ? <>
            <button type="button" className={button} disabled={disabled || !reason.trim()} onClick={()=>act("approve")}>Approve {topic}</button>
            <button type="button" className={button} disabled={disabled || !reason.trim()} onClick={()=>act("reject")}>Reject request</button>
          </> : <button type="button" className={button} disabled={disabled || !reason.trim()} onClick={()=>act(admin ? "support":"request")}>
            {admin ? "Record request" : "Submit request"}
          </button>}
        </div>
      </details>}
      {paid && <div className="mt-3 border-t border-brand-lightgold/60 pt-3">
        {order.refundRequired && <p>Refund flagged for review. This flag does not confirm a transfer.</p>}
        {admin && <p>Check the payment and all previous refunds in Cashfree before manually issuing any balance. Never refund twice.</p>}
        <button type="button" className={button + " mt-2"} disabled={working || busy} onClick={checkRefund}>Check refund status</button>
        {refunds && <div role="status" className="mt-2">
          {!refunds.length ? "Cashfree returned no refunds for this order." : <>
            <p>Cashfree records for individual refunds</p>
            {refunds.map((line,i)=><p key={i}>{line.currency} {Number(line.amount).toFixed(2)} · {labels[line.status] || "Unverified"}</p>)}
            <p>Bank credit can take longer than provider processing.</p>
          </>}
        </div>}
      </div>}
      {working && <p role="status">Checking…</p>}
      {error && <p role="alert" className="mt-2 text-red-800">{error}</p>}
    </section>
  );
}
