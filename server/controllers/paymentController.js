// import { isOrderNumber } from "../utils/validators.js";
// // FILE: server/controllers/paymentController.js
// //   GET  /api/payments/config            -> which Cashfree mode the server uses
// //   POST /api/payments/session/:orderId  -> start / resume payment for an order
// //   GET  /api/payments/verify/:orderId   -> server-to-server status check
// //   POST /api/payments/webhook           -> Cashfree -> us (signed, source of truth)

// import * as orderService from "../services/orderService.js";
// import { requirePayableShipping } from "../services/shippingService.js";
// import * as paymentService from "../services/paymentService.js";
// import Order, { PAYMENT_FAILURE_RECEIPT_LIMIT } from "../models/Order.js";
// import { checkDeliverable } from "../utils/internationalRules.js";

// const deny = (res) =>
//   res
//     .status(403)
//     .json({ success: false, message: "You do not have access to this order." });

// // Only the customer who owns the order may start its payment.
// const ownsOrder = (req, order) =>
//   String(order.userId) === String(req.authUser.id);

// // Use the same buyer, cart and total snapshot on every paid path.
// async function settle(order, cfOrderId, evidence) {
//   if (!evidence?.cfPaymentId || !paymentService.issuedAttempt(order, cfOrderId))
//     throw Error("Payment identity unavailable.");
//   const updated = await orderService.markOrderPaid(order._id, {
//     ...evidence, cfOrderId, reconciliation: { ...order, cfOrderId },
//   });
//   if (updated?.paymentStatus !== "paid" || !updated.cfPaymentId)
//     throw Error("Unconfirmed payment write.");
//   return updated;
// }

// // Customers must never see provider / config internals.
// const publicMessage = (e, fallback) => {
//   if (e?.statusCode && e.statusCode < 500) return orderService.customerOrderError(e, fallback);
//   if (/Payment configuration error/i.test(e?.message || ""))
//     return "Payments are temporarily unavailable.";
//   return fallback;
// };

// export const getPaymentConfig = (req, res) => {
//   res.set("Cache-Control", "no-store");
//   return res.json({ success: true, mode: paymentService.getPaymentMode() });
// };

// export const createSession = async (req, res) => {
//   let locked;
//   try {
//     let order = await orderService.getOrderById(req.params.orderId);
//     if (!ownsOrder(req, order)) return deny(res);

//     if (order.cancellation?.state === "requested")
//       return res.status(409).json({ success:false, message:"Your cancellation request is being reviewed." });
//     if (order.paymentStatus === "paid") {
//       return res.status(400).json({
//         success: false,
//         message: "This order is already paid.",
//         paymentStatus: "paid",
//       });
//     }
//     if (order.status === "cancelled") {
//       return res.status(409).json({
//         success: false,
//         message:
//           "This order was cancelled and can no longer be paid. Please place a new order.",
//       });
//     }

//     // Orders saved without a GST snapshot must never reach Cashfree (no resume, no retry).
//     if (!order.tax?.treatment) {
//       return res.status(409).json({
//         success: false,
//         message:
//           "This order was placed before GST was added and cannot be paid. Please place a new order.",
//       });
//     }

//     // International orders are payable only while international payments are switched on.
//     const delivery = checkDeliverable(order.shippingAddress?.country);
//     if (delivery.error) {
//       return res.status(400).json({ success: false, message: delivery.error });
//     }

//     if ((order.tax.customerCountry && checkDeliverable(order.tax.customerCountry).country?.key !== delivery.country.key) ||
//         (order.tax.treatment === "export_lut") !== delivery.international ||
//         !["domestic", "export_lut"].includes(order.tax.treatment)) {
//       return res.status(409).json({ success: false, message: "Check the delivery and tax country before paying. Contact support." });
//     }
//     const shippingExpiry = await requirePayableShipping(order);
//     const pause = () =>
//       res.status(503).json({
//         success: false,
//         message:
//           "We could not confirm the payment. Check My Orders before paying again.",
//       });

//     const tax = order.tax;
//     const { taxableAmount, totalTax, roundOff } = tax;
//     if (tax.currency !== "INR" || ![taxableAmount, totalTax, roundOff].every(Number.isFinite) ||
//         taxableAmount <= 0 || totalTax < 0 || Math.abs(roundOff) > 0.5 ||
//         Math.round(taxableAmount * 100) + Math.round(totalTax * 100) + Math.round(roundOff * 100)
//           !== paymentService.toPaise(order.totalAmount) ||
//         !isOrderNumber(order.orderNumber) ||
//         !Number.isSafeInteger(order.paymentAttempt ?? 0) || (order.paymentAttempt ?? 0) < 0 ||
//         (!order.cfOrderId && order.paymentAttempt > 1) ||
//         (order.cfOrderId && !paymentService.issuedAttempt(order, order.cfOrderId)))
//       return pause();

//     if (order.review) {
//       if (req.authUser.role!=="customer") return deny(res);
//       order=await orderService.openReviewedPayment(order,req.body);
//       locked={_id:order._id,"review.sessionKey":order.review.sessionKey};
//     }
//     // Compare the exact payment attempt before reserving or returning a session.
//     const needsHold = (order.items || []).some((i) => i.setId && i.colour);
//     let cycle = order.setStockReserved
//       ? order.setReservation?.cycleId
//       : undefined;

//     async function save(fields) {
//       if (shippingExpiry && fields.paymentSessionId) await requirePayableShipping(order);
//       const filter = {
//         _id: order._id,
//         ...(locked?{...locked,"review.dueAt":{$gt:new Date()},"review.sessionUntil":{$gt:new Date()},
//           "review.revision":order.review.revision,"review.amount":order.totalAmount}:{}),
//         userId: order.userId,
//         orderNumber: order.orderNumber,
//         "cancellation.state": { $ne: "requested" },
//         paymentIssue: { $in: ["", null] },
//         refundRequired: { $ne: true },
//         cfPaymentId: { $in: ["", null] },
//         status: "pending",
//         paymentStatus: order.paymentStatus ?? null,
//         totalAmount: order.totalAmount,
//         cfOrderId: order.cfOrderId ?? null,
//         paymentSessionId: order.paymentSessionId ?? null,
//         paymentAttempt: order.paymentAttempt ?? null,
//         paidAt: null,
//         stockDeducted: { $ne: true },
//         stockRestored: { $ne: true },
//         stockRecoveryId: { $exists: false },
//         "setReservation.releaseKey": { $exists: false },
//         $or: [
//           { paymentFailureReceipts: { $exists: false } },
//           {
//             paymentFailureReceipts: {
//               $type: "array",
//               $not: { $elemMatch: { state: { $ne: "done" } } },
//             },
//           },
//         ],
//       };
//       if (needsHold) {
//         // reserveForOrder can create a new cycle after the original read.
//         if (!cycle && !order.setStockReserved) {
//           const fresh = await Order.findById(order._id)
//             .select("setReservation")
//             .read("primary")
//             .lean();
//           cycle = fresh?.setReservation?.cycleId;
//           if (!cycle || cycle.equals(order.setReservation?.cycleId))
//             return false;
//         }
//         filter.setStockReserved = true;
//         if (cycle) filter["setReservation.cycleId"] = cycle;
//         else filter.setReservation = { $exists: false };
//         filter.setReservedUntil = { $type: "date" };
//         }
//       filter.$expr = { $and: [
//         { $eq: [{ $literal: order.items }, "$items"] },
//         { $eq: [{ $literal: order.tax }, "$tax"] },
//         ...(shippingExpiry || locked ? [
//           { $gt: [{ $literal: shippingExpiry || order.review.dueAt }, "$$NOW"] },
//           { $eq: [{ $literal: order.shippingAddress }, "$shippingAddress"] },
//           { $eq: [{ $literal: order.shipping }, "$shipping"] },
//         ] : []),
//         ...(needsHold ? [{ $gt: ["$setReservedUntil", "$$NOW"] }] : []),
//       ] };

//       if (Object.keys(fields).every((k) => order[k] === fields[k]))
//         return Boolean(await Order.exists(filter).read("primary"));

//       const result = await Order.updateOne(
//         filter,
//         { $set: fields },
//         { writeConcern: { w: "majority", j: true } },
//       );

//       if (result.matchedCount !== 1) return false;

//       Object.assign(order, fields);

//       return true;
//     }

//     const terminal = Symbol("terminal");

//     async function resume(id, collision = false) {
//       let cf;

//       try {
//         cf = await paymentService.fetchCashfreeOrder(id);
//       } catch {
//         return pause();
//       }

//       if (cf?.order_id !== id || !paymentService.matchesBuyer(cf, order, true))
//         return pause();

//       if (cf.order_status === "PAID") {
//         try {
//           if (!paymentService.matchesOrder(cf, order)) {
//             await orderService.recordPaymentIssue(
//               order._id,
//               `Paid amount/currency does not match the order (Cashfree order ${id}).`,
//             );

//             return res.status(409).json({
//               success: false,
//               message:
//                 "Payment needs review. Contact support before paying again.",
//             });
//           }

//           await settle(order, id, await paymentService.paymentEvidence(order, cf));
//         } catch {
//           return pause();
//         }

//         return res.status(409).json({
//           success: false,
//           message: "This order is already paid.",
//           paymentStatus: "paid",
//         });
//       }

//       if (order.paymentIssue || order.refundRequired ||
//           !["ACTIVE", "EXPIRED", "TERMINATED"].includes(cf.order_status) ||
//           !paymentService.matchesOrder(cf, order) ||
//           !(await paymentService.paymentEvidence(order, cf))?.clear) return pause();
//       if (cf.order_status !== "ACTIVE") return terminal;
//       if (paymentService.attemptNumber(order, id) < order.paymentAttempt)
//         return pause();

//       const token =
//         cf.payment_session_id || (!collision && order.paymentSessionId);

//       if (typeof token !== "string" || !token.trim()) return pause();

//       if (!collision && !locked) await orderService.reserveForOrder(order);

//       if (
//         !(await save({
//           cfOrderId: id,
//           paymentSessionId: token,
//         }))
//       )
//         return pause();

//       return res.json({
//         success: true,
//         paymentSessionId: token,
//         cfOrderId: id,
//         resumed: true,
//       });
//     }

//     if (order.cfOrderId) {
//       const result = await resume(order.cfOrderId);

//       if (result !== terminal) return result;
//     } else if (order.paymentSessionId) {
//       return pause();
//     }

//     if (order.paymentIssue || order.refundRequired || order.cfPaymentId) return pause();
//     if (!locked) await orderService.reserveForOrder(order);

//     // Reuse the reserved number after an interrupted create or session save.
//     // Only a verified terminal collision can advance to another ID.

//     for (let pass = 0; pass < 2; pass++) {
//       const base = order.orderNumber;
//       const previous = order.cfOrderId;
//       const counter = order.paymentAttempt ?? 0;

//       if (!Number.isSafeInteger(counter) || counter < 0) return pause();

//       let last = 0;

//       if (previous === base) {
//         last = 1;
//       } else if (previous) {
//         const suffix = previous.slice(base.length);

//         if (!previous.startsWith(base) || !/^-R[1-9]\d*$/.test(suffix))
//           return pause();

//         last = Number(suffix.slice(2));
//       }

//       const attempt = Math.max(last + 1, counter);

//       if (!Number.isSafeInteger(attempt)) return pause();

//       const cfId = previous || pass ? `${base}-R${attempt}` : base;

//       if (locked && Math.min(+order.review.dueAt, +order.setReservedUntil || Infinity,
//           +order.review.pieceUntil || Infinity) <= Date.now()+4*60000)
//         return res.status(409).json({success:false,message:"Too little time remains for a safe payment. Contact support."});
//       if (!(await save({ paymentAttempt: attempt }))) return pause();

//       let session;

//       try {
//         session = await paymentService.createPaymentSession(order, {
//           cfOrderId: cfId,
//         });
//       } catch (e) {
//         // A timeout may have committed. Query only this reserved ID.
//         // Never advance on an ambiguous create or a failed lookup.
//         const result = await resume(cfId, true);

//         if (result !== terminal) return result;

//         if (!(await save({ cfOrderId: cfId, paymentSessionId: "" })))
//           return pause();

//         continue;
//       }

//       const token = session?.paymentSessionId;

//       if (
//         session?.cfOrderId !== cfId ||
//         typeof token !== "string" ||
//         !token.trim()
//       )
//         return pause();

//       if (
//         !(await save({
//           cfOrderId: cfId,
//           paymentSessionId: token,
//         }))
//       )
//         return pause();

//       return res.json({
//         success: true,
//         paymentSessionId: token,
//         cfOrderId: cfId,
//       });
//     }

//     return pause();
//   } catch (error) {
//     console.error("[payments] session unavailable");
//     const status = [400, 403, 404, 409].includes(error.statusCode) ? error.statusCode : 503;
//     return res.status(status).json({ success: false,
//       message: publicMessage(error, "Payment status is uncertain. Check My Orders before retrying.") });
//   } finally {
//     if (locked) await Order.updateOne(locked,{$unset:{"review.sessionKey":1,"review.sessionUntil":1}},
//       {timestamps:false}).catch(()=>console.warn("[payments] session lock will expire"));
//   }
// };

// // A failure may omit amount and currency. Reject conflicting details.
// function matchesFailure(data, order) {
//   return (
//     data.order_id === order.cfOrderId &&
//     (data.order_amount === undefined ||
//       paymentService.amountsMatch(data.order_amount, order.totalAmount)) &&
//     (data.order_currency === undefined ||
//       (typeof data.order_currency === "string" &&
//         data.order_currency.toUpperCase() === "INR")) &&
//     String(data.order_status ?? "").toUpperCase() !== "PAID"
//   );
// }

// export const refundStatus = async (req,res) => {
//   try {
//     const actor = req.authUser;
//     if (!["customer","admin"].includes(actor?.role)) return deny(res);
//     const order = await orderService.getOrderById(req.params.orderId,actor);
//     if (order.paymentStatus !== "paid") return res.status(409).json({success:false,message:"No verified payment."});
//     const refunds = await paymentService.readRefunds(order);
//     const current = await Order.exists({_id:order._id,userId:order.userId,
//       updatedAt:order.updatedAt, paymentStatus:"paid", cfPaymentId:order.cfPaymentId});
//     if (!current) throw Error("Order changed.");
//     return res.json({success:true,refunds});
//   } catch (error) {
//     return res.status(error.statusCode === 404 ? 404 : 503).json({
//       success:false,message:"Refund status unavailable. Contact support before taking further action.",
//     });
//   }
// };

// export const verifyPayment = async (req, res) => {
//   try {
//     const order = await orderService.getOrderById(req.params.orderId);
//     if (!ownsOrder(req, order) && !["staff", "admin"].includes(req.authUser.role))
//       return deny(res);

//     if (order.paymentStatus === "paid") {
//       // Self-heal: paid but stock step never finished (e.g. crash mid-way).
//       if (!order.stockDeducted && order.status !== "cancelled") {
//         const healed = await orderService.markOrderPaid(order._id, {});
//         if (healed?.paymentStatus !== "paid")
//           return res.status(503).json({ success: false, message: "Payment verification pending." });
//         return res.json({
//           success: true,
//           paymentStatus: "paid",
//           order: orderService.customerOrder(healed),
//         });
//       }
//       return res.json({ success: true, paymentStatus: "paid", order: orderService.customerOrder(order) });
//     }

//     const unavailable = () => res.status(503).json({
//       success: false, message: "Could not verify the payment right now.",
//     });
//     const reserved = order.paymentAttempt ?? 0;
//     const current = paymentService.attemptNumber(order);
//     if (!order.cfOrderId && !reserved && !order.paymentSessionId && !order.paymentIssue)
//       return res.json({ success: true, paymentStatus: order.paymentStatus, order: orderService.customerOrder(order) });
//     const id = reserved > current
//       ? (reserved === 1 ? order.orderNumber : order.orderNumber + "-R" + reserved)
//       : order.cfOrderId;
//     if (!paymentService.issuedAttempt(order, id)) return unavailable();
//     const cfOrder = await paymentService.fetchCashfreeOrder(id);
//     if (cfOrder?.order_id !== id || !paymentService.matchesBuyer(cfOrder, order, true))
//       return unavailable();

//     if (cfOrder.order_status === "PAID") {
//       if (!paymentService.matchesOrder(cfOrder, order)) {
//         await orderService.recordPaymentIssue(
//           order._id,
//           `Paid amount/currency does not match the order (Cashfree order ${cfOrder.order_id}).`,
//         );
//         return res.status(409).json({
//           success: false,
//           message:
//             "Payment amount does not match the order. Please contact support.",
//         });
//       }
//       const updated = await settle(order, id, await paymentService.paymentEvidence(order, cfOrder));
//       return res.json({ success: true, paymentStatus: "paid", order: orderService.customerOrder(updated) });
//     }

//     if (!paymentService.matchesOrder(cfOrder, order) || order.paymentIssue ||
//         !["ACTIVE", "EXPIRED", "TERMINATED"].includes(cfOrder.order_status))
//       return unavailable();
//     const clear = (await paymentService.paymentEvidence(order, cfOrder))?.clear;
//     if (cfOrder.order_status !== "ACTIVE") {
//       if (!clear || !matchesFailure(cfOrder, order)) return unavailable();
//       const updated = await orderService.markOrderFailed(order._id, {
//         cfOrderId: cfOrder.order_id,
//         snapshot: order,
//       });
//       if (!["pending", "failed", "paid"].includes(updated?.paymentStatus))
//         return unavailable();
//       return res.json({
//         success: true,
//         paymentStatus: updated.paymentStatus,
//         order: orderService.customerOrder(updated),
//       });
//     }

//     const fresh = await orderService.getOrderById(req.params.orderId);
//     if (String(fresh.userId) !== String(order.userId)) return unavailable();
//     if (fresh.paymentStatus === "paid")
//       return res.json({ success: true, paymentStatus: "paid", order: orderService.customerOrder(fresh) });
//     if (fresh.cfOrderId !== order.cfOrderId || fresh.paymentAttempt !== order.paymentAttempt ||
//         fresh.paymentSessionId !== order.paymentSessionId || fresh.paymentIssue)
//       return unavailable();
//     // ACTIVE is not a failed attempt, even if an earlier attempt failed.
//     return res.json({ success: true, paymentStatus: "pending", order: orderService.customerOrder(fresh),
//       canResume: Boolean(fresh.cancellation?.state !== "requested" && clear && id === fresh.cfOrderId && fresh.status === "pending") });
//   } catch (error) {
//     console.error("[payments] verification unavailable");
//     return res.status(error.statusCode === 404 ? 404 : 503).json({
//       success: false, message: "Could not verify the payment right now.",
//     });
//   }
// };

// // A signed timestamp can rule out a hold. It never proves a stock credit.
// function failureTime(value) {
//   if (
//     typeof value !== "string" ||
//     !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(
//       value,
//     ) ||
//     Number(value.slice(11, 13)) > 23 ||
//     !Number.isFinite(Date.parse(value)) ||
//     new Date(value.slice(0, 10)).toISOString().slice(0, 10) !==
//       value.slice(0, 10)
//   )
//     throw new Error("FAILURE_TIME_REVIEW");
//   return Date.parse(value);
// }

// // Read only. Never acknowledge unfinished work as a completed return.
// async function ignoreFailure(order, event, keys) {
//   if (order.paymentStatus === "paid") return true;
//   const row = await Order.collection.findOne(
//     { _id: order._id },
//     {
//       projection: { paymentFailureReceipts: 1, cfOrderId: 1, paymentStatus: 1 },
//       readPreference: "primary",
//       readConcern: { level: "majority" },
//     },
//   );
//   if (!row) throw new Error("FAILURE_CHANGED");
//   if (row.paymentStatus === "paid" || row.cfOrderId !== keys.cfOrderId)
//     return true;

//   const receipts = Object.hasOwn(row, "paymentFailureReceipts")
//     ? row.paymentFailureReceipts
//     : [];
//   if (
//     !Array.isArray(receipts) ||
//     receipts.length > PAYMENT_FAILURE_RECEIPT_LIMIT
//   )
//     throw new Error("FAILURE_REVIEW");
//   const hash = (v) => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
//   const bodies = new Set(),
//     attempts = new Set(),
//     cycles = new Set();

//   let duplicate = false;
//   let resuming = false;
//   for (const r of receipts) {
//     const sameEvent =
//       r?.bodyKey === keys.bodyKey ||
//       (keys.attemptKey !== null && r?.attemptKey === keys.attemptKey);
//     const pending =
//       r?.state === "pending" &&
//       sameEvent &&
//       hash(r.recoveryKey) &&
//       r === receipts.at(-1) &&
//       order.setStockReserved === true &&
//       order.setReservation?.cycleId?.equals(r.cycleId);
//     if (
//       (!pending && r?.state !== "done") ||
//       !(r.cycleId instanceof Order.base.Types.ObjectId) ||
//       cycles.has(String(r.cycleId)) ||
//       !hash(r.bodyKey) ||
//       bodies.has(r.bodyKey) ||
//       (r.attemptKey !== null &&
//         (!hash(r.attemptKey) || attempts.has(r.attemptKey))) ||
//       (r.bodyKey === keys.bodyKey && r.attemptKey !== keys.attemptKey)
//     )
//       throw new Error("FAILURE_REVIEW");
//     cycles.add(String(r.cycleId));
//     bodies.add(r.bodyKey);
//     if (r.attemptKey !== null) attempts.add(r.attemptKey);
//     if (pending) resuming = true;
//     else if (sameEvent) duplicate = true;
//   }
//   // An authenticated retry can finish only the pinned operation. The
//   // service rechecks the original intent, quantities and movement evidence.
//   if (resuming) return false;
//   if (duplicate) return true;

//   if (receipts.length === PAYMENT_FAILURE_RECEIPT_LIMIT)
//     throw new Error("FAILURE_LIMIT");
//   if (!order.setStockReserved) return false;

//   const hold = order.setReservation;
//   if (
//     !(hold?.cycleId instanceof Order.base.Types.ObjectId) ||
//     !(hold.startedAt instanceof Date) ||
//     !Number.isFinite(+hold.startedAt) ||
//     cycles.has(String(hold.cycleId))
//   )
//     throw new Error("FAILURE_HOLD_REVIEW");
//   const times = [event.event_time, event.data.payment?.payment_time]
//     .filter((t) => t != null)
//     .map(failureTime);
//   if (!times.length) throw new Error("FAILURE_TIME_REVIEW");

//   if (times.some((t) => t < +hold.startedAt)) return true;

//   // Exact duplicates and pinned retries were handled above. A different
//   // no-ID event cannot be assigned to a later hold by its timestamp.
//   if (keys.attemptKey === null && receipts.length)
//     throw new Error("FAILURE_RETURN_REVIEW");
//   return false;
// }

// // Called directly by Cashfree's servers — no user is logged in. Authenticity
// // comes ONLY from the signature check. 2xx once processed/ignored, 5xx when WE failed.
// export const handleWebhook = async (req, res) => {
//   try {
//     const signature = req.headers["x-webhook-signature"];
//     const timestamp = req.headers["x-webhook-timestamp"];
//     const rawBody = req.rawBody; // set by the raw-body middleware in index.js

//     if (!paymentService.verifyWebhookSignature(signature, rawBody, timestamp)) {
//       return res
//         .status(400)
//         .json({ success: false, message: "Invalid signature." });
//     }

//     let event;
//     try {
//       event = JSON.parse(rawBody, (key, value, context) => {
//         if (key === "cf_payment_id" && typeof value === "number" &&
//             (!Number.isSafeInteger(value) || value <= 0 ||
//              (context?.source != null && context.source !== String(value))))
//           throw Error("Invalid payment identity");
//         return value;
//       });
//     } catch {
//       return res.status(400).json({ success: false, message: "Invalid body." });
//     }

//     const eventType = event?.type;
//     const cfOrderId = event?.data?.order?.order_id;
//     if (typeof cfOrderId !== "string" || !cfOrderId.trim())
//       return res.status(200).json({ success: true });

//     const order = await orderService.getOrderByCfOrderId(cfOrderId);
//     if (!order || !paymentService.issuedAttempt(order, cfOrderId))
//       return res.status(200).json({ success: true });

//     if (!paymentService.matchesBuyer(event.data, order) ||
//         !paymentService.matchesBuyer(event.data.order, order))
//       return res.status(400).json({ success: false });

//     if (eventType === "PAYMENT_SUCCESS_WEBHOOK") {
//       const evidence = paymentService.verifiedSuccess(event.data.payment, order, cfOrderId);
//       const status = event.data.order.order_status;
//       if (!evidence || !paymentService.matchesOrder(event.data.order, order) ||
//           (status !== undefined && status !== "PAID")) {
//         console.error(
//           `[payments] webhook amount/currency mismatch for ${order.orderNumber}`,
//         );
//         await orderService.recordPaymentIssue(
//           order._id,
//           `Payment webhook did not match the order amount/currency (Cashfree order ${cfOrderId}). Not marked paid — check Cashfree dashboard.`,
//         );
//         return res.status(200).json({ success: true });
//       }

//       await settle(order, cfOrderId, evidence);
//     } else if (
//       eventType === "PAYMENT_FAILED_WEBHOOK" ||
//       eventType === "PAYMENT_USER_DROPPED_WEBHOOK"
//     ) {
//       // Base order lookup also finds earlier attempts. Only a current
//       // failure may release stock. Keep earlier successes eligible above.
//       const state = event.data.payment?.payment_status;
//       const buyer = event.data.customer_details?.customer_id;
//       if (
//         !matchesFailure(event.data.order, order) ||
//         (buyer != null && buyer !== String(order.userId)) ||
//         (state != null &&
//           (typeof state !== "string" ||
//             !["FAILED", "USER_DROPPED"].includes(state.toUpperCase())))
//       )
//         return res.status(200).json({ success: true });

//       const keys = paymentService.identifyCashfreeFailure(
//         signature,
//         rawBody,
//         timestamp,
//       );
//       if (
//         !keys ||
//         keys.cfOrderId !== cfOrderId ||
//         (await ignoreFailure(order, event, keys))
//       )
//         return res.status(200).json({ success: true });

//       await orderService.markOrderFailed(order._id, {
//         cfOrderId,
//         signedFailure: { signature, rawBody, timestamp },
//         snapshot: order,
//       });
//     }

//     return res.status(200).json({ success: true });
//   } catch (error) {
//     console.error("[payments] webhook processing deferred");
//     return res.status(500).json({ success: false });
//   }
// };

import {logFailure} from "../middlewares/hide500Details.js";
import { isOrderNumber } from "../utils/validators.js";
// FILE: server/controllers/paymentController.js
//   GET  /api/payments/config            -> which Cashfree mode & capabilities the server uses
//   POST /api/payments/session/:orderId  -> start / resume payment for an order
//   GET  /api/payments/verify/:orderId   -> server-to-server status check
//   POST /api/payments/webhook           -> Cashfree -> us (signed, source of truth)

import { createHash } from "node:crypto";
import * as orderService from "../services/orderService.js";
import { requirePayableShipping } from "../services/shippingService.js";
import * as paymentService from "../services/paymentService.js";
import Order, { PAYMENT_FAILURE_RECEIPT_LIMIT } from "../models/Order.js";
import { checkDeliverable } from "../utils/internationalRules.js";
import {
  getPublicPaymentCapabilities,
  resolvePaymentMethods,
} from "../utils/paymentMethodPolicy.js";

const deny = (res) =>
  res
    .status(403)
    .json({ success: false, message: "You do not have access to this order." });

// Only the customer who owns the order may start its payment.
const ownsOrder = (req, order) =>
  String(order.userId) === String(req.authUser.id);

// Use the same buyer, cart and total snapshot on every paid path.
async function settle(order, cfOrderId, evidence) {
  if (!evidence?.cfPaymentId || !paymentService.issuedAttempt(order, cfOrderId))
    throw Error("Payment identity unavailable.");
  const updated = await orderService.markOrderPaid(order._id, {
    ...evidence,
    cfOrderId,
    reconciliation: { ...order, cfOrderId },
  });
  if (updated?.paymentStatus !== "paid" || !updated.cfPaymentId)
    throw Error("Unconfirmed payment write.");
  return updated;
}

// Customers must never see provider / config internals.
const publicMessage = (e, fallback) => {
  if (e?.statusCode && e.statusCode < 500)
    return orderService.customerOrderError(e, fallback);
  if (/Payment configuration error/i.test(e?.message || ""))
    return "Payments are temporarily unavailable.";
  return fallback;
};

export const getPaymentConfig = (req, res) => {
  res.set("Cache-Control", "no-store");
  return res.json({
    success: true,
    mode: paymentService.getPaymentMode(),
    ...getPublicPaymentCapabilities(),
  });
};

function bindingFor(order,id,policy) {
  if (!policy.ok || !order.review?.revision || order.review.amount!==order.totalAmount ||
      !(order.review.dueAt instanceof Date && +order.review.dueAt>Date.now()) || order.tax?.currency!=="INR" ||
      order.tax.treatment!==(policy.international?"export_lut":"domestic") ||
      (order.tax.customerCountry && checkDeliverable(order.tax.customerCountry).country?.key!==policy.country.key)) return null;
  return JSON.stringify([id,paymentService.getPaymentMode(),policy.country.key,policy.methods,
    order.review.revision,order.totalAmount,order.tax.currency]);
}
async function eligibleAttempt(order,id,hints,provider) {
  const attempt=await Order.findById(order._id)
    .select("+paymentPolicy +review +cancellation paymentAttempt userId status paymentStatus totalAmount shippingAddress tax paymentIssue refundRequired cfPaymentId paidAt stockRestored stockDeducted")
    .read("primary").lean();
  if (!attempt || String(attempt.userId)!==String(order.userId) ||
      attempt.status!=="pending" || !["failed","pending"].includes(attempt.paymentStatus) ||
      attempt.paymentIssue || attempt.refundRequired || attempt.cfPaymentId || attempt.paidAt ||
      attempt.stockRestored || attempt.stockDeducted ||
      ["requested","approved"].includes(attempt.cancellation?.state)) return false;
  const policy=resolvePaymentMethods({country:order.shippingAddress?.country,
    currency:order.tax?.currency,clientHints:hints});
  const key=bindingFor(order,id,policy);
  const current=resolvePaymentMethods({country:attempt.shippingAddress?.country,
    currency:attempt.tax?.currency,clientHints:hints});
  return Boolean(key && bindingFor(attempt,id,current)===key && attempt.paymentPolicy===key &&
    attempt.paymentAttempt===paymentService.attemptNumber(order,id) &&
    (!provider || paymentService.confirmsMethods(provider,policy)));
}

export const createSession = async (req, res) => {
  let locked;
  try {
    let order = await orderService.getOrderById(req.params.orderId);
    if (!ownsOrder(req, order)) return deny(res);

    if (order.cancellation?.state === "requested")
      return res.status(409).json({
        success: false,
        message: "Your cancellation request is being reviewed.",
      });
    if (order.paymentStatus === "paid") {
      return res.status(400).json({
        success: false,
        message: "This order is already paid.",
        paymentStatus: "paid",
      });
    }
    if (order.status === "cancelled") {
      return res.status(409).json({
        success: false,
        message:
          "This order was cancelled and can no longer be paid. Please place a new order.",
      });
    }

    // Orders saved without a GST snapshot must never reach Cashfree (no resume, no retry).
    if (!order.tax?.treatment) {
      return res.status(409).json({
        success: false,
        message:
          "This order was placed before GST was added and cannot be paid. Please place a new order.",
      });
    }

    // International orders are payable only while international payments are switched on.
    const delivery = checkDeliverable(order.shippingAddress?.country);
    if (delivery.error) {
      return res.status(400).json({ success: false, code:delivery.code, message: delivery.error });
    }

    if (
      (order.tax.customerCountry &&
        checkDeliverable(order.tax.customerCountry).country?.key !==
          delivery.country.key) ||
      (order.tax.treatment === "export_lut") !== delivery.international ||
      !["domestic", "export_lut"].includes(order.tax.treatment)
    ) {
      return res.status(409).json({
        success: false,
        message:
          "Check the delivery and tax country before paying. Contact support.",
      });
    }

    // R49/R50: Enforce country-based payment policy BEFORE reserving stock or advancing attempts.
    // Browser hints can only narrow Apple Pay; any browser-submitted paymentMethods/country is ignored.
    const clientHints =
      {applePaySupported:req.body?.applePaySupported===true};
    const paymentPolicy = resolvePaymentMethods({
      country: order.shippingAddress?.country,
      currency: order.tax?.currency || "INR",
      clientHints,
    });
    if (!paymentPolicy.ok) {
      return res.status(paymentPolicy.statusCode).json({
        success: false,
        message: paymentPolicy.error,
        code: paymentPolicy.code,
      });
    }

    const policyDenied=()=>res.status(409).json({success:false,code:"PAYMENT_POLICY_CHANGED",
      message:"This payment session is no longer eligible. Check My Orders or contact support."});
    if (!order.review) return res.status(409).json({success:false,
      message:"Admin approval of the final total is required. Contact support."});
    const shippingExpiry = await requirePayableShipping(order);
    const pause = () =>
      res.status(503).json({
        success: false,
        message:
          "We could not confirm the payment. Check My Orders before paying again.",
      });

    const tax = order.tax;
    const { taxableAmount, totalTax, roundOff } = tax;
    if (
      tax.currency !== "INR" ||
      ![taxableAmount, totalTax, roundOff].every(Number.isFinite) ||
      taxableAmount <= 0 ||
      totalTax < 0 ||
      Math.abs(roundOff) > 0.5 ||
      Math.round(taxableAmount * 100) +
        Math.round(totalTax * 100) +
        Math.round(roundOff * 100) !==
        paymentService.toPaise(order.totalAmount) ||
      !isOrderNumber(order.orderNumber) ||
      !Number.isSafeInteger(order.paymentAttempt ?? 0) ||
      (order.paymentAttempt ?? 0) < 0 ||
      (!order.cfOrderId && order.paymentAttempt > 1) ||
      (order.cfOrderId && !paymentService.issuedAttempt(order, order.cfOrderId))
    )
      return pause();

    if (order.review) {
      if (req.authUser.role !== "customer") return deny(res);
      if (+order.review.dueAt<=Date.now()+350000 || (order.setStockReserved && +order.setReservedUntil<=Date.now()+350000) ||
          (+order.review.pieceUntil>Date.now() && +order.review.pieceUntil<=Date.now()+350000))
        return res.status(409).json({success:false,code:"PAYMENT_WINDOW",
          message:"Too little time remains. Refresh My Orders or contact support before paying."});
      order = await orderService.openReviewedPayment(order, req.body);
      locked = { _id: order._id, "review.sessionKey": order.review.sessionKey };
    }
    // Compare the exact payment attempt before reserving or returning a session.
    const needsHold = (order.items || []).some((i) => i.setId && i.colour);
    let cycle = order.setStockReserved
      ? order.setReservation?.cycleId
      : undefined;

    async function save(fields) {
      if (shippingExpiry && fields.paymentSessionId)
        await requirePayableShipping(order);
      const filter = {
        _id: order._id,
        ...(locked
          ? {
              ...locked,
              "review.dueAt": { $gt: new Date() },
              "review.sessionUntil": { $gt: new Date() },
              "review.revision": order.review.revision,
              "review.amount": order.totalAmount,
            }
          : {}),
        userId: order.userId,
        orderNumber: order.orderNumber,
        "cancellation.state": { $ne: "requested" },
        paymentIssue: { $in: ["", null] },
        refundRequired: { $ne: true },
        cfPaymentId: { $in: ["", null] },
        status: "pending",
        paymentStatus: order.paymentStatus ?? null,
        totalAmount: order.totalAmount,
        cfOrderId: order.cfOrderId ?? null,
        paymentSessionId: order.paymentSessionId ?? null,
        paymentAttempt: order.paymentAttempt ?? null,
        paidAt: null,
        stockDeducted: { $ne: true },
        stockRestored: { $ne: true },
        stockRecoveryId: { $exists: false },
        "setReservation.releaseKey": { $exists: false },
        $or: [
          { paymentFailureReceipts: { $exists: false } },
          {
            paymentFailureReceipts: {
              $type: "array",
              $not: { $elemMatch: { state: { $ne: "done" } } },
            },
          },
        ],
      };
      if (needsHold) {
        if (!cycle && !order.setStockReserved) {
          const fresh = await Order.findById(order._id)
            .select("setReservation")
            .read("primary")
            .lean();
          cycle = fresh?.setReservation?.cycleId;
          if (!cycle || cycle.equals(order.setReservation?.cycleId))
            return false;
        }
        filter.setStockReserved = true;
        if (cycle) filter["setReservation.cycleId"] = cycle;
        else filter.setReservation = { $exists: false };
        filter.setReservedUntil = { $type: "date" };
      }
      filter.$expr = {
        $and: [
          { $eq: [{ $literal: order.items }, "$items"] },
          { $eq: [{ $literal: order.tax }, "$tax"] },
          ...(shippingExpiry || locked
            ? [
                {
                  $gt: [
                    { $literal: shippingExpiry || order.review.dueAt },
                    "$$NOW",
                  ],
                },
                {
                  $eq: [
                    { $literal: order.shippingAddress },
                    "$shippingAddress",
                  ],
                },
                { $eq: [{ $literal: order.shipping }, "$shipping"] },
              ]
            : []),
          ...(needsHold ? [{ $gt: ["$setReservedUntil", "$$NOW"] }] : []),
        ],
      };

      if (Object.keys(fields).every((k) => order[k] === fields[k]))
        return Boolean(await Order.exists(filter).read("primary"));

      const result = await Order.updateOne(
        filter,
        { $set: fields },
        { writeConcern: { w: "majority", j: true } },
      );

      if (result.matchedCount !== 1) return false;

      Object.assign(order, fields);

      return true;
    }

    const terminal = Symbol("terminal");
    const tooLate=()=>res.status(409).json({success:false,code:"PAYMENT_WINDOW",
      message:"Too little time remains. Refresh My Orders and ask support to review this order before paying."});

    async function resume(id, collision = false) {
      let cf;

      try {
        cf = await paymentService.fetchCashfreeOrder(id);
      } catch {
        return pause();
      }

      if (cf?.order_id !== id || !paymentService.matchesBuyer(cf, order, true))
        return pause();

      if (cf.order_status === "PAID") {
        try {
          if (!paymentService.matchesOrder(cf, order)) {
            await orderService.recordPaymentIssue(
              order._id,
              `Paid amount/currency does not match the order (Cashfree order ${id}).`,
            );

            return res.status(409).json({
              success: false,
              message:
                "Payment needs review. Contact support before paying again.",
            });
          }

          await settle(
            order,
            id,
            await paymentService.paymentEvidence(order, cf),
          );
        } catch {
          return pause();
        }

        return res.status(409).json({
          success: false,
          message: "This order is already paid.",
          paymentStatus: "paid",
        });
      }

      if (
        order.paymentIssue ||
        order.refundRequired ||
        !["ACTIVE", "EXPIRED", "TERMINATED"].includes(cf.order_status) ||
        !paymentService.matchesOrder(cf, order) ||
        !(await paymentService.paymentEvidence(order, cf))?.clear
      )
        return pause();
      if (cf.order_status !== "ACTIVE") return terminal;
      if (paymentService.attemptNumber(order, id) < order.paymentAttempt)
        return pause();

      if (!await eligibleAttempt(order,id,clientHints,cf)) return policyDenied();
      if (!paymentService.enoughTime(order,shippingExpiry,cf.order_expiry_time)) return tooLate();
      const token = cf.payment_session_id;

      if (typeof token !== "string" || !token.trim()) return pause();

      if (!collision && !locked) await orderService.reserveForOrder(order);

      if (
        !(await save({
          cfOrderId: id,
          paymentSessionId: token,
        }))
      )
        return pause();

      if (!await eligibleAttempt(order,id,clientHints,cf)) return policyDenied();
      if (!paymentService.enoughTime(order,shippingExpiry,cf.order_expiry_time)) return tooLate();
      return res.json({
        success: true,
        paymentSessionId: token,
        cfOrderId: id,
        resumed: true,
        requiresRedirect: Boolean(paymentPolicy.requiresRedirectForApplePay),
      });
    }

    if (order.cfOrderId) {
      const result = await resume(order.cfOrderId);

      if (result !== terminal) return result;
    } else if (order.paymentSessionId) {
      return pause();
    }

    if (order.paymentIssue || order.refundRequired || order.cfPaymentId)
      return pause();
    if (!locked) await orderService.reserveForOrder(order);

    // Reuse the reserved number after an interrupted create or session save.
    // Only a verified terminal collision can advance to another ID.
    for (let pass = 0; pass < 2; pass++) {
      const base = order.orderNumber;
      const previous = order.cfOrderId;
      const counter = order.paymentAttempt ?? 0;

      if (!Number.isSafeInteger(counter) || counter < 0) return pause();

      let last = 0;

      if (previous === base) {
        last = 1;
      } else if (previous) {
        const suffix = previous.slice(base.length);

        if (!previous.startsWith(base) || !/^-R[1-9]\d*$/.test(suffix))
          return pause();

        last = Number(suffix.slice(2));
      }

      const attempt = Math.max(last + 1, counter);

      if (!Number.isSafeInteger(attempt)) return pause();

      const cfId = previous || pass ? `${base}-R${attempt}` : base;

      const key=bindingFor(order,cfId,paymentPolicy);
      if (!key) return policyDenied();
      // A lost create response may already have opened the reserved attempt.
      // Never re-label it with today's approval, even if its token was lost.
      if (counter===attempt && counter>last) {
        const result=await resume(cfId,true);
        if(result!==terminal) return result;
        if(!await save({cfOrderId:cfId,paymentSessionId:""})) return pause();
        continue;
      }
      if (!paymentService.enoughTime(order,shippingExpiry)) return tooLate();
      paymentService.checkSessionInputs(order);
      if (!(await save({ paymentAttempt: attempt, paymentPolicy:key }))) return pause();

      let session;

      try {
        session = await paymentService.createPaymentSession(order, {
          cfOrderId: cfId,
          clientHints, shippingExpiry,
        });
      } catch (e) {
        if (e?.code==="PAYMENT_RESTRICTIONS_UNVERIFIED") return policyDenied();
        if (e?.statusCode && e.statusCode >= 400 && e.statusCode < 500) {
          throw e;
        }
        // A timeout may have committed. Query only this reserved ID.
        // Never advance on an ambiguous create or a failed lookup.
        const result = await resume(cfId, true);

        if (result !== terminal) return result;

        if (!(await save({ cfOrderId: cfId, paymentSessionId: "" })))
          return pause();

        continue;
      }

      const token = session?.paymentSessionId;

      if (
        session?.cfOrderId !== cfId ||
        typeof token !== "string" ||
        !token.trim()
      )
        return pause();

      if (
        !(await save({
          cfOrderId: cfId,
          paymentSessionId: token,
        }))
      )
        return pause();

      if (!await eligibleAttempt(order,cfId,clientHints)) return policyDenied();
      if (!paymentService.enoughTime(order,shippingExpiry,session.expiresAt)) return tooLate();
      return res.json({
        success: true,
        paymentSessionId: token,
        cfOrderId: cfId,
        requiresRedirect: Boolean(session.requiresRedirect),
      });
    }

    return pause();
  } catch (error) {
    if(!(error.statusCode<500)) logFailure(req,"payment.session",error);
    const status = [400, 403, 404, 409].includes(error.statusCode)
      ? error.statusCode
      : 503;
    return res.status(status).json({
      success: false,
      message: publicMessage(
        error,
        "Payment status is uncertain. Check My Orders before retrying.",
      ),
    });
  } finally {
    if (locked)
      await Order.updateOne(
        locked,
        { $unset: { "review.sessionKey": 1, "review.sessionUntil": 1 } },
        { timestamps: false },
      ).catch(() => console.warn("[payments] session lock will expire"));
  }
};

// A failure may omit amount and currency. Reject conflicting details.
function matchesFailure(data, order) {
  return (
    data.order_id === order.cfOrderId &&
    (data.order_amount === undefined ||
      paymentService.amountsMatch(data.order_amount, order.totalAmount)) &&
    (data.order_currency === undefined ||
      (typeof data.order_currency === "string" &&
        data.order_currency.toUpperCase() === "INR")) &&
    String(data.order_status ?? "").toUpperCase() !== "PAID"
  );
}

import { auditIdentity } from "../utils/authUtils.js";
import { afterVerifiedRefund } from "../utils/refundIssue.js";
export async function resolveRefund(req,res) {
  if (req.authUser?.role!=="admin" || !auditIdentity(req.authUser)) return deny(res);
  const refs=req.body?.references;
  if (!Array.isArray(refs) || !refs.length || refs.length>100 || new Set(refs).size!==refs.length ||
      refs.some(v=>typeof v!=="string" || !/^[A-Za-z0-9_-]{1,120}$/.test(v)))
    return res.status(400).json({success:false,message:"Enter each Cashfree refund reference once."});
  try {
    const row=await orderService.getOrderById(req.params.orderId,req.authUser);
    if (!row.refundRequired || row.paymentStatus!=="paid") throw Error();
    const verified=await paymentService.readRefunds(row,refs);
    const extras=row.duplicatePaymentIds || [];
    const duplicateOnly=extras.length>0 && (row.paymentIssue===
      "DUPLICATE PAYMENT received. Review the extra payments for refund." ||
      extras.some(id=>row.paymentIssue==="DUPLICATE PAYMENT received (payment id "+id+
        "). Refund the extra payment in Cashfree dashboard."));
    const remaining=duplicateOnly?"":afterVerifiedRefund(row);
    const result=await Order.updateOne({_id:row._id,updatedAt:row.updatedAt,status:row.status,
      paymentStatus:"paid",refundRequired:true,totalAmount:row.totalAmount,cfOrderId:row.cfOrderId,
      cfPaymentId:row.cfPaymentId,duplicatePaymentIds:row.duplicatePaymentIds ?? {$exists:false},
      restoreJob:{$exists:false},paymentIssue:row.paymentIssue??null,
      "cancellation.state":row.cancellation?.state??null},
      {$set:{refundRequired:false,...(remaining!==row.paymentIssue?{paymentIssue:remaining}:{})},
        $push:{refundHistory:{actor:auditIdentity(req.authUser),at:new Date(),verified,
          action:"refund.resolved",priorIssue:row.paymentIssue,extraPayments:extras,order:row.orderNumber}}},{writeConcern:{w:"majority",j:true}});
    if (result.modifiedCount!==1) throw Error();
    return res.json({success:true});
  } catch {
    return res.status(409).json({success:false,message:"Full refund could not be confirmed. Refresh and check Cashfree."});
  }
}

export const refundStatus = async (req, res) => {
  try {
    const actor = req.authUser;
    if (!["customer", "admin"].includes(actor?.role)) return deny(res);
    const order = await orderService.getOrderById(req.params.orderId, actor);
    if (order.paymentStatus !== "paid")
      return res
        .status(409)
        .json({ success: false, message: "No verified payment." });
    const refunds = await paymentService.readRefunds(order);
    const current = await Order.exists({
      _id: order._id,
      userId: order.userId,
      updatedAt: order.updatedAt,
      paymentStatus: "paid",
      cfPaymentId: order.cfPaymentId,
    });
    if (!current) throw Error("Order changed.");
    return res.json({ success: true, refunds });
  } catch (error) {
    return res.status(error.statusCode === 404 ? 404 : 503).json({
      success: false,
      message:
        "Refund status unavailable. Contact support before taking further action.",
    });
  }
};

// Retry one transient provider GET within a shared time budget. Never retry
// order creation, settlement, a missing order, or a contradictory response.
function paymentReader() {
  const started=Date.now();
  let retried=false;
  return async read=>{
    try { return await read(); }
    catch (error) {
      const transient=error?.response ? [502,503,504].includes(error.response.status) :
        ["ECONNRESET","EAI_AGAIN","ETIMEDOUT","ECONNABORTED"].includes(error?.code);
      if (!transient || retried || Date.now()-started>3000) throw error;
      retried=true;
      await new Promise(resolve=>setTimeout(resolve,180));
      return read();
    }
  };
}

export const verifyPayment = async (req, res) => {
  const statusRead=paymentReader();
  try {
    const order = await orderService.getOrderById(req.params.orderId);
    if (
      !ownsOrder(req, order) &&
      !["staff", "admin"].includes(req.authUser.role)
    )
      return deny(res);

    if (order.paymentStatus === "paid") {
      // Self-heal: paid but stock step never finished (e.g. crash mid-way).
      if (!order.stockDeducted && order.status !== "cancelled") {
        const healed = await orderService.markOrderPaid(order._id, {});
        if (healed?.paymentStatus !== "paid")
          return res
            .status(503)
            .json({ success: false, message: "Payment verification pending." });
        return res.json({
          success: true,
          paymentStatus: "paid",
          order: orderService.customerOrder(healed),
        });
      }
      return res.json({
        success: true,
        paymentStatus: "paid",
        order: orderService.customerOrder(order),
      });
    }

    const unavailable = (code="PAYMENT_REVIEW") =>
      res.status(503).json({
        success: false, code,
        message: "Payment is not confirmed. Do not pay again. Check My Orders or contact support.",
      });
    const reserved = order.paymentAttempt ?? 0;
    const current = paymentService.attemptNumber(order);
    if (
      !order.cfOrderId &&
      !reserved &&
      !order.paymentSessionId &&
      !order.paymentIssue
    ) {
      const saved=orderService.customerOrder(order);
      return res.json({
        success: true,
        paymentStatus: order.paymentStatus,
        order: saved,
        canResume: Boolean(saved.review?.canPay && !order.cfPaymentId && !order.paidAt &&
          !order.stockDeducted && !order.stockRestored && !order.review.sessionKey),
      });
    }
    const id =
      reserved > current
        ? reserved === 1
          ? order.orderNumber
          : order.orderNumber + "-R" + reserved
        : order.cfOrderId;
    if (!paymentService.issuedAttempt(order, id)) return unavailable();
    let cfOrder;
    try {
      cfOrder = await statusRead(() => paymentService.fetchCashfreeOrder(id));
    } catch (error) {
      logFailure(req,"payment.verify",error);
      return unavailable(error?.response?.status===404 ? "PAYMENT_LOOKUP_MISSING" : "PAYMENT_CHECK_UNAVAILABLE");
    }
    if (
      cfOrder?.order_id !== id ||
      !paymentService.matchesBuyer(cfOrder, order, true)
    )
      return unavailable();

    if (cfOrder.order_status === "PAID") {
      if (!paymentService.matchesOrder(cfOrder, order)) {
        await orderService.recordPaymentIssue(
          order._id,
          `Paid amount/currency does not match the order (Cashfree order ${cfOrder.order_id}).`,
        );
        return res.status(409).json({
          success: false,
          message:
            "Payment amount does not match the order. Please contact support.",
        });
      }
      const updated = await settle(
        order,
        id,
        await statusRead(() => paymentService.paymentEvidence(order, cfOrder)),
      );
      return res.json({
        success: true,
        paymentStatus: "paid",
        order: orderService.customerOrder(updated),
      });
    }

    if (
      !paymentService.matchesOrder(cfOrder, order) ||
      order.paymentIssue ||
      !["ACTIVE", "EXPIRED", "TERMINATED"].includes(cfOrder.order_status)
    )
      return unavailable();
    const clear = (await statusRead(() => paymentService.paymentEvidence(order, cfOrder)))?.clear;
    if (cfOrder.order_status !== "ACTIVE") {
      if (!clear || !matchesFailure(cfOrder, order)) return unavailable();
      const updated = await orderService.markOrderFailed(order._id, {
        cfOrderId: cfOrder.order_id,
        snapshot: order,
      });
      if (!["pending", "failed", "paid"].includes(updated?.paymentStatus))
        return unavailable();
      return res.json({
        success: true,
        paymentStatus: updated.paymentStatus,
        order: orderService.customerOrder(updated),
      });
    }

    const fresh = await orderService.getOrderById(req.params.orderId);
    if (String(fresh.userId) !== String(order.userId)) return unavailable();
    if (fresh.paymentStatus === "paid")
      return res.json({
        success: true,
        paymentStatus: "paid",
        order: orderService.customerOrder(fresh),
      });
    if (
      fresh.cfOrderId !== order.cfOrderId ||
      fresh.paymentAttempt !== order.paymentAttempt ||
      fresh.paymentSessionId !== order.paymentSessionId ||
      fresh.paymentIssue
    )
      return unavailable();
    return res.json({
      success: true,
      paymentStatus: "pending",
      order: orderService.customerOrder(fresh),
      canResume: Boolean(
        fresh.cancellation?.state !== "requested" &&
        clear &&
        // A lost create reply can leave only the reserved attempt. The session
        // endpoint rechecks this exact provider ID before returning any token.
        ((id === fresh.cfOrderId && fresh.paymentSessionId) || reserved === current+1) &&
        !fresh.refundRequired && fresh.status === "pending" &&
        typeof cfOrder.payment_session_id === "string" && cfOrder.payment_session_id.trim() &&
        paymentService.enoughTime(fresh,await requirePayableShipping(fresh),cfOrder.order_expiry_time) &&
        await eligibleAttempt(fresh,id,{applePaySupported:req.query?.applePaySupported==="true"},cfOrder),
      ),
    });
  } catch (error) {
    if(!(error.statusCode<500)) logFailure(req,"payment.verify",error);
    return res.status(error.statusCode === 404 ? 404 : 503).json({
      success: false,
      code: "PAYMENT_CHECK_UNAVAILABLE",
      message: "We could not confirm payment. Do not pay again until the status is clear.",
    });
  }
};

// A signed timestamp can rule out a hold. It never proves a stock credit.
function failureTime(value) {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(
      value,
    ) ||
    Number(value.slice(11, 13)) > 23 ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value.slice(0, 10)).toISOString().slice(0, 10) !==
      value.slice(0, 10)
  )
    throw new Error("FAILURE_TIME_REVIEW");
  return Date.parse(value);
}

// Read only. Never acknowledge unfinished work as a completed return.
async function ignoreFailure(order, event, keys) {
  if (order.paymentStatus === "paid") return true;
  const row = await Order.collection.findOne(
    { _id: order._id },
    {
      projection: { paymentFailureReceipts: 1, cfOrderId: 1, paymentStatus: 1 },
      readPreference: "primary",
      readConcern: { level: "majority" },
    },
  );
  if (!row) throw new Error("FAILURE_CHANGED");
  if (row.paymentStatus === "paid" || row.cfOrderId !== keys.cfOrderId)
    return true;

  const receipts = Object.hasOwn(row, "paymentFailureReceipts")
    ? row.paymentFailureReceipts
    : [];
  if (
    !Array.isArray(receipts) ||
    receipts.length > PAYMENT_FAILURE_RECEIPT_LIMIT
  )
    throw new Error("FAILURE_REVIEW");
  const hash = (v) => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
  const bodies = new Set(),
    attempts = new Set(),
    cycles = new Set();

  let duplicate = false;
  let resuming = false;
  for (const r of receipts) {
    const sameEvent =
      r?.bodyKey === keys.bodyKey ||
      (keys.attemptKey !== null && r?.attemptKey === keys.attemptKey);
    const pending =
      r?.state === "pending" &&
      sameEvent &&
      hash(r.recoveryKey) &&
      r === receipts.at(-1) &&
      order.setStockReserved === true &&
      order.setReservation?.cycleId?.equals(r.cycleId);
    if (
      (!pending && r?.state !== "done") ||
      !(r.cycleId instanceof Order.base.Types.ObjectId) ||
      cycles.has(String(r.cycleId)) ||
      !hash(r.bodyKey) ||
      bodies.has(r.bodyKey) ||
      (r.attemptKey !== null &&
        (!hash(r.attemptKey) || attempts.has(r.attemptKey))) ||
      (r.bodyKey === keys.bodyKey && r.attemptKey !== keys.attemptKey)
    )
      throw new Error("FAILURE_REVIEW");
    cycles.add(String(r.cycleId));
    bodies.add(r.bodyKey);
    if (r.attemptKey !== null) attempts.add(r.attemptKey);
    if (pending) resuming = true;
    else if (sameEvent) duplicate = true;
  }
  if (resuming) return false;
  if (duplicate) return true;

  if (receipts.length === PAYMENT_FAILURE_RECEIPT_LIMIT)
    throw new Error("FAILURE_LIMIT");
  if (!order.setStockReserved) return false;

  const hold = order.setReservation;
  if (
    !(hold?.cycleId instanceof Order.base.Types.ObjectId) ||
    !(hold.startedAt instanceof Date) ||
    !Number.isFinite(+hold.startedAt) ||
    cycles.has(String(hold.cycleId))
  )
    throw new Error("FAILURE_HOLD_REVIEW");
  const times = [event.event_time, event.data.payment?.payment_time]
    .filter((t) => t != null)
    .map(failureTime);
  if (!times.length) throw new Error("FAILURE_TIME_REVIEW");

  if (times.some((t) => t < +hold.startedAt)) return true;

  if (keys.attemptKey === null && receipts.length)
    throw new Error("FAILURE_RETURN_REVIEW");
  return false;
}

// Called directly by Cashfree's servers — no user is logged in. Authenticity
// comes ONLY from the signature check. 2xx once processed/ignored, 5xx when WE failed.
// Share only simultaneous, byte-identical successes after each delivery passes
// signature, order, buyer and payment checks. MongoDB remains authoritative.
const settling = new Map();
async function settleWebhook(order, id, evidence, rawBody) {
  const key=String(order._id)+":"+createHash("sha256").update(rawBody).digest("hex");
  const active=settling.get(key);
  if (active) return active;
  if (settling.size>=256) return settle(order,id,evidence);
  const work=settle(order,id,evidence);
  settling.set(key,work);
  try { return await work; }
  finally { settling.delete(key); }
}

export const handleWebhook = async (req, res) => {
  try {
    const signature = req.headers["x-webhook-signature"];
    const timestamp = req.headers["x-webhook-timestamp"];
    const rawBody = req.rawBody; // set by the raw-body middleware in index.js

    if (!paymentService.verifyWebhookSignature(signature, rawBody, timestamp)) {
      return res
        .status(400)
        .json({ success: false, message: "Invalid signature." });
    }

    let event;
    try {
      event = JSON.parse(rawBody, (key, value, context) => {
        if (
          key === "cf_payment_id" &&
          typeof value === "number" &&
          (!Number.isSafeInteger(value) ||
            value <= 0 ||
            (context?.source != null && context.source !== String(value)))
        )
          throw Error("Invalid payment identity");
        return value;
      });
    } catch {
      return res.status(400).json({ success: false, message: "Invalid body." });
    }

    const eventType = event?.type;
    const cfOrderId = event?.data?.order?.order_id;
    if (typeof cfOrderId !== "string" || !cfOrderId.trim())
      return res.status(200).json({ success: true });

    const order = await orderService.getOrderByCfOrderId(cfOrderId);
    if (!order || !paymentService.issuedAttempt(order, cfOrderId))
      return res.status(200).json({ success: true });

    if (
      !paymentService.matchesBuyer(event.data, order) ||
      !paymentService.matchesBuyer(event.data.order, order)
    )
      return res.status(400).json({ success: false });

    if (eventType === "PAYMENT_SUCCESS_WEBHOOK") {
      const evidence = paymentService.verifiedSuccess(
        event.data.payment,
        order,
        cfOrderId,
      );
      const status = event.data.order.order_status;
      if (
        !evidence ||
        !paymentService.matchesOrder(event.data.order, order) ||
        (status !== undefined && status !== "PAID")
      ) {
        logFailure(req,"payment.webhookMismatch");
        await orderService.recordPaymentIssue(
          order._id,
          `Payment webhook did not match the order amount/currency (Cashfree order ${cfOrderId}). Not marked paid — check Cashfree dashboard.`,
        );
        return res.status(200).json({ success: true });
      }

      await settleWebhook(order, cfOrderId, evidence, rawBody);
    } else if (
      eventType === "PAYMENT_FAILED_WEBHOOK" ||
      eventType === "PAYMENT_USER_DROPPED_WEBHOOK"
    ) {
      const state = event.data.payment?.payment_status;
      const buyer = event.data.customer_details?.customer_id;
      if (
        !matchesFailure(event.data.order, order) ||
        (buyer != null && buyer !== String(order.userId)) ||
        (state != null &&
          (typeof state !== "string" ||
            !["FAILED", "USER_DROPPED"].includes(state.toUpperCase())))
      )
        return res.status(200).json({ success: true });

      const keys = paymentService.identifyCashfreeFailure(
        signature,
        rawBody,
        timestamp,
      );
      if (
        !keys ||
        keys.cfOrderId !== cfOrderId ||
        (await ignoreFailure(order, event, keys))
      )
        return res.status(200).json({ success: true });

      await orderService.markOrderFailed(order._id, {
        cfOrderId,
        signedFailure: { signature, rawBody, timestamp },
        snapshot: order,
      });
    }

    return res.status(200).json({ success: true });
  } catch (error) {
    if(!(error.statusCode<500)) logFailure(req,"payment.webhook",error);
    return res.status(500).json({ success: false });
  }
};
