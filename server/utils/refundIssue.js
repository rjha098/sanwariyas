// Only application-generated cancellation instructions can be retired.
// Never erase a separate stock, accounting, or payment warning.
const instruction=/(^| )(?:Stock restored\. )?REFUND REQUIRED: order was cancelled after payment [-—] refund in Cashfree dashboard\.(?= |$)/g;
export function afterVerifiedRefund(order) {
  const issue=order.paymentIssue;
  if(order.status!=="cancelled" || typeof issue!=="string") return issue;
  return issue.replace(instruction,"").trim();
}

// Legacy records are read-only. Require a full, matching server-side receipt.
// Ambiguous or mixed payments remain for manual review.
export function activeIssue(order) {
  const issue=order.paymentIssue, last=order.refundHistory?.at(-1);
  if(!issue || order.refundRequired!==false || order.paymentStatus!=="paid" ||
    !order.cfPaymentId || order.duplicatePaymentIds?.length ||
    last?.action!=="refund.resolved" || last.order!==order.orderNumber ||
    !last.actor || !(last.at instanceof Date) || last.priorIssue!==issue ||
    !Array.isArray(last.extraPayments) || last.extraPayments.length ||
    !Array.isArray(last.verified) || !last.verified.length) return issue;
  let paid=0;
  const seen=new Set();
  for(const line of last.verified) {
    if(line?.status!=="SUCCESS" || line.currency!=="INR" ||
      typeof line.reference!=="string" || !line.reference || seen.has(line.reference) ||
      !Number.isFinite(line.amount) || line.amount<=0) return issue;
    seen.add(line.reference);
    paid+=Math.round(line.amount*100);
  }
  if(!Number.isSafeInteger(paid) || paid<=0 || paid!==Math.round(order.totalAmount*100)) return issue;
  return afterVerifiedRefund(order);
}
