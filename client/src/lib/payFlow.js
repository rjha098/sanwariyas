// // FILE: client/src/lib/payFlow.js
// // One payment flow for checkout, My Orders and the dashboard:
// // popup first, full redirect only if the popup cannot open, and ALWAYS confirm with the server.

// import { openCashfreeModal, redirectToCashfreeCheckout } from "@/lib/cashfree";
// import { verifyPayment } from "@/lib/api";

// const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// const VERIFY_ATTEMPTS = 6;
// const VERIFY_DELAY_MS = 2000;

// // onUpdate({ status, message? }) with status:
// //   opening | redirecting | verifying | paid | failed | pending | cancelled
// // Returns the final status. "redirecting" means the browser is leaving for the bank/UPI page and
// // the order page will verify the payment when the customer returns.
// export const runPaymentFlow = async ({
//   token,
//   orderId,
//   paymentSessionId,
//   onUpdate,
// }) => {
//   onUpdate({ status: "opening" });

//   let outcome;
//   try {
//     outcome = await openCashfreeModal(paymentSessionId);
//   } catch {
//     outcome = { kind: "unavailable" };
//   }

//   if (outcome.kind === "redirect") {
//     onUpdate({ status: "redirecting" });
//     return "redirecting";
//   }
//   if (outcome.kind === "unavailable") {
//     onUpdate({ status: "redirecting" });
//     await redirectToCashfreeCheckout(paymentSessionId);
//     return "redirecting";
//   }

//   onUpdate({ status: "verifying" });
//   for (let attempt = 0; attempt < VERIFY_ATTEMPTS; attempt += 1) {
//     try {
//       const { order, paymentStatus, success } = await verifyPayment(token, orderId);
//       if (success && order?._id === String(orderId)) {
//         if (order.status === "cancelled") {
//           onUpdate({ status: "cancelled" });
//           return "cancelled";
//         }
//         if (paymentStatus === order.paymentStatus && ["paid", "failed"].includes(paymentStatus)) {
//           onUpdate({ status: paymentStatus });
//           return paymentStatus;
//         }
//       }
//     } catch {
//       // A timeout does not prove failure or cancellation.
//       break;
//     }
//     if (outcome.kind === "error" && attempt >= 1) break;
//     if (attempt + 1 < VERIFY_ATTEMPTS) await wait(VERIFY_DELAY_MS);
//   }
//   onUpdate({ status: "pending" });
//   return "pending";
// };

// FILE: client/src/lib/payFlow.js
// One payment flow for checkout, My Orders and the dashboard:
// popup first, full redirect only if the popup cannot open (or Apple Pay requires redirect),
// and ALWAYS confirm with the server.

import { openCashfreeModal, redirectToCashfreeCheckout } from "@/lib/cashfree";
import { verifyPayment } from "@/lib/api";

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const VERIFY_ATTEMPTS = 6;
const VERIFY_DELAY_MS = 2000;

// onUpdate({ status, message? }) with status:
//   opening | redirecting | verifying | paid | failed | pending | cancelled
// An actual navigation unmounts the page. If it stays open, verify on the server.
export const runPaymentFlow = async ({
  token,
  orderId,
  paymentSessionId,
  requiresRedirect = false,
  onUpdate,
}) => {
  let outcome={kind:"unavailable"};
  if (!requiresRedirect) {
    onUpdate({status:"opening"});
    try { outcome=await openCashfreeModal(paymentSessionId); }
    catch { /* Failed to load. A fresh SDK load may recover. */ }
  }
  if (outcome.kind==="unavailable" || outcome.kind==="redirect") {
    onUpdate({status:"redirecting"});
    let timer;
    try {
      const response=outcome.kind==="redirect" ? {} : await Promise.race([
        redirectToCashfreeCheckout(paymentSessionId),
        new Promise(resolve=>{timer=setTimeout(()=>resolve({error:true}),30000);})
      ]);
      if (!response?.error) await wait(1500);
    } catch { /* A rejected redirect cannot establish payment failure. */ }
    finally { clearTimeout(timer); }
    outcome={kind:"error"};
  }

  onUpdate({ status: "verifying" });
  for (let attempt = 0; attempt < VERIFY_ATTEMPTS; attempt += 1) {
    try {
      const { order, paymentStatus, success } = await verifyPayment(
        token,
        orderId,
      );
      if (success && order?._id === String(orderId)) {
        if (order.status === "cancelled") {
          onUpdate({ status: "cancelled" });
          return "cancelled";
        }
        if (
          paymentStatus === order.paymentStatus &&
          ["paid", "failed"].includes(paymentStatus)
        ) {
          onUpdate({ status: paymentStatus });
          return paymentStatus;
        }
      }
    } catch {
      // A timeout does not prove failure or cancellation.
      break;
    }
    if (outcome.kind === "error" && attempt >= 1) break;
    if (attempt + 1 < VERIFY_ATTEMPTS) await wait(VERIFY_DELAY_MS);
  }
  onUpdate({ status: "pending" });
  return "pending";
};
