import { isOrderNumber } from "../utils/validators.js";
// Read-only evidence for the combined importer. A hold is taken before the
// order is saved. Settlement keeps its marker, and returns can stop mid-loop.
const orderFields = {
  createdAt: 1,
  updatedAt: 1,
  orderNumber: 1,
  status: 1,
  paymentStatus: 1,
  paidAt: 1,
  setStockReserved: 1,
  stockDeducted: 1,
  stockRestored: 1,
  stockShortLines: 1,
  setReservedUntil: 1,
  "items.product": 1,
  "items.colour": 1,
  "items.setId": 1,
  "items.sets": 1,
};

const movementFields = {
  product: 1,
  setId: 1,
  colour: 1,
  unit: 1,
  type: 1,
  note: 1,
  before: 1,
  after: 1,
  change: 1,
  createdAt: 1,
};

const settled = new Set(["confirmed", "processing", "shipped", "delivered"]);
const key = (row) =>
  JSON.stringify([String(row.product), row.setId, row.colour]);
const validDate = (value) => value instanceof Date && Number.isFinite(+value);
const count = (value) => Number.isSafeInteger(value) && value >= 0;

// A retried checkout may have completed one or more hold/release cycles.
function expectedState(order) {
  const held = order.setStockReserved;
  if (
    typeof held !== "boolean" ||
    !Array.isArray(order.stockShortLines) ||
    order.stockShortLines.length ||
    (!held && order.setReservedUntil != null)
  )
    return null;

  if (order.paymentStatus === "paid") {
    if (!validDate(order.paidAt) || order.stockDeducted !== true) return null;
    if (order.status === "cancelled")
      return order.stockRestored === true ? "returned" : null;
    if (!settled.has(order.status) || order.stockRestored !== false)
      return null;
    return held ? "reserved-sale" : "direct-sale";
  }

  if (
    !held &&
    ["pending", "failed"].includes(order.paymentStatus) &&
    ["pending", "cancelled"].includes(order.status) &&
    order.paidAt == null &&
    order.stockDeducted === false &&
    order.stockRestored === false
  )
    return "released";
  return null;
}

// Use exact order references written by orderService, never a substring match.
const patterns = {
  order_reserve: /^Held for (ORD-\d+|\d{5,16})$/,
  order_release:
    /^(?:Hold released|Hold expired|Hold rolled back|Payment failed|Order cancelled|Order auto-cancelled) \((ORD-\d+|\d{5,16})\)$/,
  order_sale: /^Order (ORD-\d+|\d{5,16})$/,
  order_cancel: /^Order (ORD-\d+|\d{5,16}) cancelled$/,
};
function reference(move) {
  if (typeof move.note !== "string") return null;
  const number = patterns[move.type]?.exec(move.note)?.[1];
  return isOrderNumber(number) ? number : null;
}

function matches(line, events, held, expected) {
  if (!events?.length || !count(line.sets) || !line.sets) return false;
  events.sort(
    (a, b) =>
      a.createdAt - b.createdAt || String(a._id).localeCompare(String(b._id)),
  );
  let state = "start";
  for (const move of events) {
    const debit = move.type === "order_reserve" || move.type === "order_sale";
    if (
      move.unit !== "sets" ||
      !validDate(move.createdAt) ||
      !count(move.before) ||
      !count(move.after) ||
      move.change !== move.after - move.before ||
      move.change !== (debit ? -line.sets : line.sets)
    )
      return false;

    if (move.type === "order_reserve" && ["start", "released"].includes(state))
      state = "reserved-sale";
    else if (move.type === "order_release" && state === "reserved-sale")
      state = "released";
    else if (move.type === "order_sale" && state === "released" && !held)
      state = "direct-sale";
    else if (
      move.type === "order_cancel" &&
      state === (held ? "reserved-sale" : "direct-sale")
    )
      state = "returned";
    else return false;
  }
  return state === expected;
}

export async function blockedProducts(store, products, remember) {
  const targets = new Set(products.map(String));
  const blocked = new Set();
  const orders = new Map();
  const ids = new Map(products.map((id) => [String(id), id]));
  const refs = () => [...ids.values(), ...ids.keys()];
  const block = (lines) => {
    for (const line of lines) {
      const id = String(line.product);
      if (targets.has(id)) blocked.add(id);
    }
  };

  for await (const order of store.orders.find(
    { "items.product": { $in: refs() } },
    { projection: orderFields },
  )) {
    const items = order.items ?? [];
    for (const item of items) remember?.(item, order);
    const lines = items.filter((item) => item.setId || item.colour);
    // Plain piece orders and bare historical references have no set effect.
    if (!lines.length) {
      if (order.setStockReserved || order.setReservedUntil) block(items);
      continue;
    }
    if (
      order.setStockReserved === undefined &&
      !order.setReservedUntil &&
      !order.paymentStatus &&
      !order.stockDeducted &&
      !order.stockRestored &&
      !order.stockShortLines?.length &&
      lines.every((l) => l.sets == null)
    )
      continue;
    if (order.setStockReserved)
      block(items.filter((item) => !item.setId || !item.colour));
    const expected = expectedState(order);
    const number = order.orderNumber;
    if (
      !expected ||
      typeof number !== "string" ||
      !isOrderNumber(number) ||
      lines.some((l) => !l.product || !l.setId || !l.colour) ||
      new Set(lines.map(key)).size !== lines.length ||
      orders.has(number)
    ) {
      block(items);
      if (orders.has(number)) block(orders.get(number).lines);
      continue;
    }
    // Check every set line, including a sibling SKU outside this workbook.
    for (const l of lines) {
      const id = String(l.product);
      if (!ids.has(id) || typeof l.product !== "string") ids.set(id, l.product);
    }
    orders.set(number, {
      lines,
      expected,
      held: order.setStockReserved,
      events: new Map(),
    });
  }

  const orphaned = new Map();
  for await (const move of store.moves.find(
    {
      product: { $in: refs() },
      type: {
        $in: ["order_reserve", "order_release", "order_sale", "order_cancel"],
      },
    },
    { projection: movementFields },
  )) {
    if (
      move.unit === "pieces" &&
      !move.setId &&
      !move.colour &&
      ["order_sale", "order_cancel"].includes(move.type)
    )
      continue;
    const number = reference(move);
    const order = orders.get(number);
    if (!order && !targets.has(String(move.product))) continue;
    if (!number) {
      block([move]);
      continue;
    }
    const map = order ? order.events : orphaned;
    const id = order ? key(move) : JSON.stringify([number, key(move)]);
    if (!map.has(id)) map.set(id, []);
    map.get(id).push(move);
  }

  for (const { lines, expected, held, events } of orders.values()) {
    if (
      events.size !== lines.length ||
      lines.some((l) => !matches(l, events.get(key(l)), held, expected))
    )
      block(lines);
  }
  // A failed checkout can compensate its holds before an order ever exists.
  for (const events of orphaned.values()) {
    const line = events.find((m) => m.type === "order_reserve");
    if (
      !line ||
      events.length !== 2 ||
      !events.some(
        (m) => m.note === "Hold rolled back (" + reference(line) + ")",
      ) ||
      !matches({ sets: -line.change }, events, false, "released")
    )
      block(events);
  }
  return blocked;
}
