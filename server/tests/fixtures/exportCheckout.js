// Exercise the real quotation workflow in the existing isolated GST and Cashfree suites.
import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import ShippingRate from "../../models/ShippingRate.js";
import { buildOrderItemsForShipping } from "../../services/orderService.js";
import { updateSettings, requestQuote, respondToQuote, decideQuote } from "../../services/shippingService.js";

export async function exportCheckout(userId, cart, address, shippingAddressId = new mongoose.Types.ObjectId()) {
  await updateSettings({ internationalEnabled: true }, "test");
  await ShippingRate.updateOne({ scope: "international", key: "united states" },
    { $set: { name: "United States", mode: "quote", active: true, isDemo: false,
      currency: "INR", perKgCharge: 10, incrementKg: 0.5 } }, { upsert: true });
  const binding = { checkoutId: randomUUID(), shippingAddressId };
  const q = await requestQuote({ userId, address, items: await buildOrderItemsForShipping(cart), ...binding });
  const { after } = await respondToQuote(q._id, {
    actualKg: 4, perKgCharge: 10, validDays: 3, revision: q.revision,
  }, "test");
  await decideQuote({ quoteId: q._id, userId, approve: true, revision: after.revision });
  return { ...binding, shippingQuoteId: q._id };
}
