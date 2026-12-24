import { isOrderNumber } from "../utils/validators.js";
// FILE: server/services/orderStockEvidence.js
// Read-only. Movement history alone never authorises a stock change.

function movementTypes(number) {
  if (typeof number !== "string" || !isOrderNumber(number)) return null;

  const types = new Map([
    [`Held for ${number}`, "order_reserve"],
    [`Order ${number}`, "order_sale"],
    [`Order ${number} cancelled`, "order_cancel"],
  ]);

  for (const reason of [
    "Hold released",
    "Hold expired",
    "Hold rolled back",
    "Payment failed",
    "Order cancelled",
    "Order auto-cancelled",
  ]) {
    types.set(`${reason} (${number})`, "order_release");
  }

  return types;
}

// Use these exact notes for the history query.
// Do not use paginated UI history.
export function orderStockNotes(number) {
  const notes = movementTypes(number);

  if (!notes) {
    throw new Error("Cannot identify the order for stock review.");
  }

  return [...notes.keys()];
}

function key(row) {
  const product = String(row?.product?._id ?? row?.product ?? "");
  const set = row?.setId ?? "";
  const colour = row?.colour ?? "";

  if (
    !/^[a-f\d]{24}$/i.test(product) ||
    typeof set !== "string" ||
    typeof colour !== "string" ||
    set !== set.trim() ||
    colour !== colour.trim() ||
    Boolean(set) !== Boolean(colour)
  ) {
    return null;
  }

  return JSON.stringify([product.toLowerCase(), set, colour]);
}

function shortKey(item) {
  const id = item.product?._id ?? item.product;

  return `${id}|${item.setId}|${item.colour.toLowerCase()}`;
}

const count = (n) => Number.isSafeInteger(n) && n >= 0;

function lineState(order, item, events) {
  const isSet = Boolean(item.setId);
  const qty = isSet ? item.sets : item.pieces;

  if (!count(qty) || !qty) return "review";

  // Verify the original order's set quantity and piece snapshot.
  if (
    isSet &&
    (!count(item.piecesPerSet) ||
      !item.piecesPerSet ||
      !count(item.pieces) ||
      item.pieces !== item.piecesPerSet * qty)
  ) {
    return "review";
  }

  let state = "none";
  let lastTime = -Infinity;

  events.sort((a, b) => a.createdAt - b.createdAt);

  for (const m of events) {
    const time = m.createdAt.getTime();

    const debit = m.type === "order_reserve" || m.type === "order_sale";

    // Reject ambiguous chronology and incorrect quantities.
    if (
      !Number.isFinite(time) ||
      time <= lastTime ||
      m.unit !== (isSet ? "sets" : "pieces") ||
      !count(m.before) ||
      !count(m.after) ||
      m.change !== m.after - m.before ||
      m.change !== (debit ? -qty : qty)
    ) {
      return "review";
    }

    lastTime = time;

    if (
      isSet &&
      m.type === "order_reserve" &&
      (state === "none" || state === "released")
    ) {
      state = "held";
    } else if (m.type === "order_release" && state === "held") {
      state = "released";
    } else if (
      m.type === "order_sale" &&
      state === (isSet ? "released" : "none")
    ) {
      state = "sold";
    } else if (
      m.type === "order_cancel" &&
      (state === "sold" || state === "held")
    ) {
      if (isSet && order.setStockReserved !== (state === "held")) {
        return "review";
      }

      state = "returned";
    } else {
      return "review";
    }
  }

  const paid =
    order.paymentStatus === "paid" &&
    order.stockDeducted === true &&
    order.paidAt instanceof Date &&
    Number.isFinite(order.paidAt.getTime());

  const unpaid =
    ["pending", "failed"].includes(order.paymentStatus) &&
    ["pending", "cancelled"].includes(order.status) &&
    order.stockDeducted === false &&
    order.paidAt == null;

  // A payment-time shortfall must never create an automatic credit.
  if (isSet) {
    const short = shortKey(item);

    if (order.stockShortLines.includes(short)) {
      return paid &&
        order.setStockReserved === false &&
        (state === "none" || state === "released")
        ? "short"
        : "review";
    }
  }

  if (state === "returned") {
    return paid && order.status === "cancelled" && order.stockRestored === true
      ? "returned"
      : "review";
  }

  // The order claims restoration but this line has no matching return.
  if (order.stockRestored !== false) {
    return "review";
  }

  if (state === "none") {
    return unpaid && !isSet ? "no-hold" : "review";
  }

  if (state === "released") {
    return unpaid && !order.setStockReserved ? state : "review";
  }

  if (state === "held") {
    return (unpaid || paid) && order.setStockReserved === true
      ? state
      : "review";
  }

  return paid && (!isSet || order.setStockReserved === false)
    ? "sold"
    : "review";
}

// Supply the complete order and its matching order-related movements.
// This function never modifies orders, inventory or movement history.
export function inspectOrderStock(order, movements) {
  const review = {
    needsReview: true,
    lines: [],
  };

  const notes = movementTypes(order?.orderNumber);

  if (
    !notes ||
    !Array.isArray(order.items) ||
    !order.items.length ||
    !Array.isArray(order.stockShortLines) ||
    !Array.isArray(movements) ||
    typeof order.setStockReserved !== "boolean" ||
    typeof order.stockRestored !== "boolean" ||
    (!order.setStockReserved && order.setReservedUntil != null)
  ) {
    return review;
  }

  if (order.stockRestored && order.status !== "cancelled") {
    return review;
  }

  if (new Set(order.stockShortLines).size !== order.stockShortLines.length) {
    return review;
  }

  const groups = new Map();
  const setLines = new Set();

  for (const item of order.items) {
    const id = key(item);

    if (!id || groups.has(id)) return review;

    groups.set(id, []);

    if (item.setId) {
      const short = shortKey(item);

      if (setLines.has(short)) return review;

      setLines.add(short);
    }
  }

  if (order.setStockReserved && !setLines.size) {
    return review;
  }

  if (order.stockShortLines.some((id) => !setLines.has(id))) {
    return review;
  }

  for (const m of movements) {
    const expected = notes.get(m?.note);

    if (!expected || !(m.createdAt instanceof Date)) {
      return review;
    }

    const group = groups.get(key(m));

    if (!group || m.type !== expected) {
      return review;
    }

    group.push(m);
  }

  const lines = order.items.map((item, index) => ({
    index,
    state: lineState(order, item, groups.get(key(item))),
  }));

  return {
    needsReview: lines.some((line) => line.state === "review"),
    lines,
  };
}
