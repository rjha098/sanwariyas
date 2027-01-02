// import {
//   describe,
//   it,
//   expect,
//   beforeAll,
//   afterAll,
//   beforeEach,
//   afterEach,
//   vi,
// } from "vitest";
// import crypto from "crypto";
// import mongoose from "mongoose";
// import { MongoMemoryServer } from "mongodb-memory-server";

// const cf = vi.hoisted(() => ({ created: [] }));
// vi.mock("cashfree-pg", () => ({
//   CFEnvironment: { SANDBOX: "SANDBOX", PRODUCTION: "PRODUCTION" },
//   Cashfree: class {
//     PGCreateOrder = async (req) => {
//       cf.created.push(req);
//       return {
//         data: {
//           payment_session_id: `sess-${cf.created.length}`,
//           ...req, order_status: "ACTIVE",
//           order_id: req.order_id,
//         },
//       };
//     };
//     PGFetchOrder = async (id) => ({
//       data: { order_id: id, order_status: "ACTIVE" },
//     });
//   },
// }));

// const rules = await import("../utils/internationalRules.js");
// const { validateAddressInput } = await import("../utils/addressRules.js");
// const { default: Order } = await import("../models/Order.js");
// const { default: Product } = await import("../models/Product.js");
// const { default: User } = await import("../models/User.js");
// const paymentService = await import("../services/paymentService.js");
// const { createOrder: createOrderCtl } =
//   await import("../controllers/orderController.js");
// const { createSession, handleWebhook } =
//   await import("../controllers/paymentController.js");

// const SECRET = "cfsk_ma_test_dummy_secret";
// const ENV_KEYS = [
//   "CASHFREE_INTERNATIONAL_ENABLED",
//   "CASHFREE_APP_ID",
//   "CASHFREE_SECRET_KEY",
//   "CASHFREE_ENV",
//   "GST_DEFAULT_HSN",
//   "GST_DEFAULT_RATE",
//   "LUT_EXPORT_ENABLED",
//   "LUT_ARN",
//   "LUT_VALID_FROM",
//   "LUT_VALID_TO",
// ];
// const saved = {};
// ENV_KEYS.forEach((k) => (saved[k] = process.env[k]));

// let mem;
// beforeAll(async () => {
//   mem = await MongoMemoryServer.create();
//   await mongoose.connect(mem.getUri("test"));
// });
// afterAll(async () => {
//   await mongoose.disconnect();
//   await mem.stop();
// });
// beforeEach(() => {
//   cf.created.length = 0;
//   Object.assign(process.env, {
//     CASHFREE_APP_ID: "test_app_id",
//     CASHFREE_SECRET_KEY: SECRET,
//     CASHFREE_ENV: "SANDBOX",
//     GST_DEFAULT_HSN: "621142",
//     GST_DEFAULT_RATE: "5",
//     CASHFREE_INTERNATIONAL_ENABLED: "false",
//     LUT_EXPORT_ENABLED: "true",
//     LUT_ARN: "TEST-ARN",
//     LUT_VALID_FROM: "2000-01-01",
//     LUT_VALID_TO: "2099-12-31",
//   });
// });
// afterEach(() => {
//   ENV_KEYS.forEach((k) => {
//     if (saved[k] === undefined) delete process.env[k];
//     else process.env[k] = saved[k];
//   });
// });

// describe("country, postal and phone rules", () => {
//   it("recognises countries and aliases, rejects unknown ones", () => {
//     expect(rules.canonicalCountry("USA").name).toBe("United States");
//     expect(rules.canonicalCountry("u.k.").name).toBe("United Kingdom");
//     expect(rules.canonicalCountry("UAE").name).toBe("United Arab Emirates");
//     expect(rules.canonicalCountry("india").key).toBe("india");
//     expect(rules.canonicalCountry("Narnia")).toBeNull();
//     for (const c of [
//       "new zealand",
//       "netherlands",
//       "switzerland",
//       "japan",
//       "saudi arabia",
//       "malaysia",
//       "sweden",
//       "france",
//       "germany",
//       "italy",
//       "spain",
//       "singapore",
//       "canada",
//       "australia",
//     ]) {
//       expect(rules.canonicalCountry(c), c).not.toBeNull();
//     }
//   });

//   it("postal codes follow the country", () => {
//     const ok = (k, v) => rules.validatePostal(k, v) === "";
//     expect(ok("india", "302001")).toBe(true);
//     expect(ok("india", "30200")).toBe(false);
//     expect(ok("united states", "10001")).toBe(true);
//     expect(ok("united states", "10001-1234")).toBe(true);
//     expect(ok("united states", "SW1A 1AA")).toBe(false);
//     expect(ok("united kingdom", "SW1A 1AA")).toBe(true);
//     expect(ok("united kingdom", "10001")).toBe(false);
//     expect(ok("canada", "K1A 0B1")).toBe(true);
//     expect(ok("australia", "2000")).toBe(true);
//     expect(ok("australia", "20000")).toBe(false);
//     expect(ok("united arab emirates", "00000")).toBe(true);
//   });

//   it("contact phone: never adds +91 to an international number", () => {
//     expect(rules.validateContactPhone("+1 415 555 2671", false).value).toBe(
//       "+14155552671",
//     );
//     expect(
//       rules.validateContactPhone("+44 20 7946 0958", false).error,
//     ).toBeUndefined();
//     expect(rules.validateContactPhone("4155552671", false).error).toMatch(
//       /country code/,
//     );
//     expect(rules.validateContactPhone("9876543210", true).value).toBe(
//       "+919876543210",
//     );
//     expect(rules.validateContactPhone("1234567890", true).error).toBeDefined();
//     expect(rules.validateContactPhone("+91 12345", true).error).toBeDefined();
//     expect(rules.validateContactPhone("", false).value).toBe("");
//     expect(rules.validateContactPhone("+999999", false).error).toBeDefined();
//   });

//   it("Cashfree phone: 10 digits for India, +E.164 for others, empty when invalid", () => {
//     expect(rules.toCashfreePhone("919876543210")).toBe("9876543210");
//     expect(rules.toCashfreePhone("14155552671")).toBe("+14155552671");
//     expect(rules.toCashfreePhone("971501234567")).toBe("+971501234567");
//     expect(rules.toCashfreePhone("447911123456")).toBe("+447911123456");
//     expect(rules.toCashfreePhone("12")).toBe("");
//     expect(rules.toCashfreePhone("")).toBe("");
//   });

//   it("delivery gate: unknown, restricted and not-yet-enabled countries", () => {
//     expect(rules.checkDeliverable("India").international).toBe(false);
//     expect(rules.checkDeliverable("United States").error).toMatch(
//       /not available online/,
//     );
//     process.env.CASHFREE_INTERNATIONAL_ENABLED = "true";
//     expect(rules.checkDeliverable("USA").international).toBe(true);
//     expect(rules.checkDeliverable("Russia").error).toMatch(/cannot accept/);
//     expect(rules.checkDeliverable("Pakistan").error).toMatch(/cannot accept/);
//     expect(rules.checkDeliverable("Narnia").error).toMatch(/valid country/);
//   });

//   it("address validation stores the canonical country", () => {
//     const base = {
//       addressLine1: "1 Main St",
//       city: "New York",
//       state: "New York",
//       pincode: "10001",
//       country: "usa",
//     };
//     const r = validateAddressInput(base);
//     expect(r.value.country).toBe("United States");
//     expect(validateAddressInput({ ...base, pincode: "ABCDE" }).field).toBe(
//       "pincode",
//     );
//     expect(validateAddressInput({ ...base, country: "Cuba" }).field).toBe(
//       "country",
//     );
//     expect(
//       validateAddressInput({ ...base, alternatePhone: "4155552671" }).field,
//     ).toBe("alternatePhone");
//   });
// });

// let n = 0;
// const makeProduct = () => {
//   n += 1;
//   return Product.create({
//     name: `IP${n}`,
//     slug: `intl-p${n}`,
//     sku: `ZZ-IP${n}`,
//     description: "d",
//     price: 749,
//     image: "x",
//     stock: 500,
//   });
// };
// let phoneSeq = 0;
// const PHONE_KINDS = {
//   in: (i) => `9198765${String(i).padStart(5, "0")}`,
//   us: (i) => `1415555${String(i).padStart(4, "0")}`,
//   bad: (i) => `12${String(i).padStart(3, "0")}`,
// };
// const makeUser = async (kind, address) => {
//   phoneSeq += 1;
//   const phone = PHONE_KINDS[kind](phoneSeq);
//   const _id = new mongoose.Types.ObjectId();
//   const addrId = new mongoose.Types.ObjectId();
//   await User.collection.insertOne({
//     _id,
//     name: "Buyer",
//     email: `b${n}${Date.now()}@x.com`,
//     phone,
//     addresses: [{ _id: addrId, label: "Home", isDefault: true, ...address }],
//   });
//   return { userId: String(_id), addrId: String(addrId), phone };
// };
// const res = () => ({
//   code: 200,
//   body: null,
//   status(c) {
//     this.code = c;
//     return this;
//   },
//   json(b) {
//     this.body = b;
//     return this;
//   },
// });
// const place = async ({ userId, addrId }, p, extra = {}, quote = false) => {
//   const r = res();
//   await createOrderCtl(
//     {
//       body: {
//         items: [{ productId: String(p._id), pieces: 10 }],
//         shippingAddressId: addrId,
//         checkoutId:crypto.randomUUID(), buyerPhone: "1111111111",
//         ...extra,
//       },
//       authUser: {
//         id: userId,
//         role: "customer",
//         name: "Buyer",
//         email: "b@x.com",
//       },
//       quoteOnly: quote,
//     },
//     r,
//   );
//   return r;
// };
// const approvedExport = async (u, p) => {
//   const { exportCheckout } = await import("./fixtures/exportCheckout.js");
//   return exportCheckout(u.userId, [{ productId: String(p._id), pieces: 10 }], US_ADDR, u.addrId);
// };
// const IN_ADDR = {
//   addressLine1: "1 Road",
//   city: "Jaipur",
//   state: "Rajasthan",
//   pincode: "302001",
//   country: "India",
// };
// const US_ADDR = {
//   addressLine1: "1 Main St",
//   city: "New York",
//   state: "New York",
//   pincode: "10001",
//   country: "United States",
// };

// describe("order controller: Indian and international checkout", () => {
//   it("Indian order works, phone comes from the account (not the request body)", async () => {
//     const p = await makeProduct();
//     const u = await makeUser("in", IN_ADDR);
//     const r = await place(u, p);
//     expect(r.code).toBe(201);
//     expect(r.body.order.totalAmount).toBe(7865);
//     expect(r.body.order.buyerPhone).toBe(u.phone);
//     expect(r.body.order.tax.treatment).toBe("domestic");
//   });

//   it("international order is refused while international payments are not switched on", async () => {
//     const p = await makeProduct();
//     const u = await makeUser("us", US_ADDR);
//     const r = await place(u, p);
//     expect(r.code).toBe(400);
//     expect(r.body.message).toMatch(/not available online/);
//     expect(await Order.countDocuments({ userId: u.userId })).toBe(0);
//   });

//   it("international order with a valid account phone: zero-rated export, phone kept", async () => {
//     process.env.CASHFREE_INTERNATIONAL_ENABLED = "true";
//     const p = await makeProduct();
//     const u = await makeUser("us", US_ADDR);
//     const quote = await place(u, p, {}, true);
//     expect(quote.body.quote.treatment).toBe("export_lut");
//     expect(quote.body.quote.totalAmount).toBeNull();
//     expect(quote.body.quote.productSubtotal).toBe(7490);
//     expect((await place(u, p)).code).toBe(409);
//     const r = await place(u, p, await approvedExport(u, p));
//     expect(r.code).toBe(201);
//     expect(r.body.order.tax.customerCountryCode).toBe("US");
//     expect(r.body.order.tax.currency).toBe("INR");
//     expect(r.body.order.buyerPhone).toBe(u.phone);
//   });

//   it("rejects bad ZIP, unknown and restricted countries, and an invalid account phone", async () => {
//     process.env.CASHFREE_INTERNATIONAL_ENABLED = "true";
//     const p = await makeProduct();
//     const badZip = await makeUser("us", { ...US_ADDR, pincode: "SW1A 1AA" });
//     expect((await place(badZip, p)).body.message).toMatch(/ZIP/);
//     const unknown = await makeUser("us", { ...US_ADDR, country: "Narnia" });
//     expect((await place(unknown, p)).body.message).toMatch(/valid country/);
//     const russia = await makeUser("us", {
//       ...US_ADDR,
//       country: "Russia",
//       pincode: "101000",
//     });
//     expect((await place(russia, p)).code).toBe(400);
//     const badPhone = await makeUser("bad", US_ADDR);
//     const r = await place(badPhone, p);
//     expect(r.code).toBe(400);
//     expect(r.body.message).toMatch(/phone number/);
//   });
// });

// describe("Cashfree order creation: phone and currency", () => {
//   const orderDoc = (over = {}) => ({
//     orderNumber: "ORD-X1",
//     userId: new mongoose.Types.ObjectId(),
//     buyerName: "B",
//     buyerEmail: "b@x.com",
//     totalAmount: 7490,
//     shippingAddress: { country: "United States" },
//     tax: { customerCountry: "United States" },
//     ...over,
//   });

//   it("international order sends +E.164 and keeps INR", async () => {
//     await paymentService.createPaymentSession(
//       orderDoc({ buyerPhone: "14155552671" }),
//     );
//     expect(cf.created[0].customer_details.customer_phone).toBe("+14155552671");
//     expect(cf.created[0].order_currency).toBe("INR");
//     expect(cf.created[0].order_amount).toBe(7490);
//   });

//   it("UAE number is not cut to 10 digits", async () => {
//     await paymentService.createPaymentSession(
//       orderDoc({ buyerPhone: "971501234567" }),
//     );
//     expect(cf.created[0].customer_details.customer_phone).toBe("+971501234567");
//   });

//   it("international order with no valid phone is refused, never a dummy number", async () => {
//     await expect(
//       paymentService.createPaymentSession(orderDoc({ buyerPhone: "12" })),
//     ).rejects.toThrow("country code");
//     expect(cf.created).toHaveLength(0);
//   });

//   it("Indian order keeps its 10-digit number and never sends a fabricated phone", async () => {
//     const india = {
//       shippingAddress: { country: "India" },
//       tax: { customerCountry: "India" },
//     };
//     await paymentService.createPaymentSession(
//       orderDoc({ ...india, buyerPhone: "919876543210" }),
//     );
//     expect(cf.created[0].customer_details.customer_phone).toBe("9876543210");
//     await expect(paymentService.createPaymentSession(
//       orderDoc({ ...india, buyerPhone: "" }),
//     )).rejects.toThrow(/valid phone/);
//     expect(cf.created).toHaveLength(1);
//   });

//   it("only the bound unexpired international order can initiate Cashfree", async () => {
//     process.env.CASHFREE_INTERNATIONAL_ENABLED = "true";
//     const p = await makeProduct(), u = await makeUser("us", US_ADDR);
//     const binding = await approvedExport(u, p);
//     const placed = await place(u, p, binding);
//     expect(placed.code).toBe(201);
//     const orderId = placed.body.order._id;
//     const {decideAmount}=await import("../services/orderService.js");
//     const confirm={revision:0,actualKg:4,charge:40,note:"Quoted parcel",action:"confirm",totalAmount:7530};
//     const actor={id:String(new mongoose.Types.ObjectId()),role:"admin"};
//     await expect(decideAmount(orderId,actor,{...confirm,charge:45})).rejects.toMatchObject({statusCode:409});
//     await decideAmount(orderId,actor,confirm);
//     const pay = async () => {
//       const reply = res();
//       await createSession({ body:{revision:1,amount:7530}, params: { orderId }, authUser: { id: u.userId, role: "customer" } }, reply);
//       return reply;
//     };
//     await Order.updateOne({ _id: orderId }, { $unset: { "shipping.checkoutId": 1 } });
//     expect((await pay()).code).toBe(409);
//     await Order.updateOne({ _id: orderId }, { $set: { "shipping.checkoutId": binding.checkoutId } });
//     expect(cf.created).toHaveLength(0);
//     const result = await pay();
//     expect(result.code, result.body.message).toBe(200);
//     expect(cf.created[0].order_amount).toBe(7530);
//     await mongoose.model("ShippingQuote").updateOne({ _id: binding.shippingQuoteId }, { $set: { validUntil: new Date(0) } });
//     expect((await pay()).code).toBe(409);
//     expect(cf.created).toHaveLength(1);
//   });

//   it("payment session is refused for an international order while the switch is off", async () => {
//     const p = await makeProduct();
//     process.env.CASHFREE_INTERNATIONAL_ENABLED = "true";
//     const u = await makeUser("us", US_ADDR);
//     const placed = await place(u, p, await approvedExport(u, p));
//     process.env.CASHFREE_INTERNATIONAL_ENABLED = "false";
//     const r = res();
//     await createSession(
//       {
//         params: { orderId: placed.body.order._id },
//         authUser: { id: u.userId, role: "customer" },
//       },
//       r,
//     );
//     expect(r.code).toBe(400);
//     expect(cf.created).toHaveLength(0);
//   });
// });

// describe("webhook: signature, currency, idempotency, stock", () => {
//   const sign = (raw, ts) =>
//     crypto
//       .createHmac("sha256", SECRET)
//       .update(ts + raw)
//       .digest("base64");
//   const fire = async (payload, { tamper = false, badSig = false } = {}) => {
//     const raw = JSON.stringify(payload);
//     const ts = String(Date.now());
//     const sig = badSig
//       ? "AAAA"
//       : sign(tamper ? raw.replace("SUCCESS", "SUCCESS ") : raw, ts);
//     const r = res();
//     await handleWebhook(
//       {
//         headers: { "x-webhook-signature": sig, "x-webhook-timestamp": ts },
//         rawBody: raw,
//       },
//       r,
//     );
//     return r;
//   };
//   const success = (order, over = {}, pay = {}) => ({
//     type: "PAYMENT_SUCCESS_WEBHOOK",
//     data: {
//       order: {
//         order_id: order.orderNumber,
//         order_amount: order.totalAmount,
//         order_currency: "INR",
//         ...over,
//       },
//       payment: {
//         cf_payment_id: 9001,
//         payment_status: "SUCCESS",
//         payment_amount: order.totalAmount,
//         payment_currency: "INR",
//         ...pay,
//       },
//     },
//   });
//   const setup = async (country = "India") => {
//     const p = await makeProduct();
//     if (country !== "India")
//       process.env.CASHFREE_INTERNATIONAL_ENABLED = "true";
//     const u = await makeUser(
//       country === "India" ? "in" : "us",
//       country === "India" ? IN_ADDR : US_ADDR,
//     );
//     const r = await place(u, p, country === "India" ? {} : await approvedExport(u, p));
//     const order = r.body.order;
//     await Order.updateOne(
//       { _id: order._id },
//       { $set: { cfOrderId: order.orderNumber } },
//     );
//     return { p, order };
//   };

//   it("Indian payment: marks paid once and deducts stock exactly once (duplicate webhooks)", async () => {
//     const { p, order } = await setup();
//     expect((await fire(success(order))).code).toBe(200);
//     expect((await fire(success(order))).code).toBe(200);
//     expect((await fire(success(order))).code).toBe(200);
//     const o = await Order.findById(order._id).lean();
//     expect(o.paymentStatus).toBe("paid");
//     expect(o.taxInvoiceNumber).toMatch(/\/26-27\/|\/\d{2}-\d{2}\//);
//     expect((await Product.findById(p._id).lean()).stock).toBe(490);
//   });

//   it("international payment in the customer's currency is accepted and recorded; INR amount still checked", async () => {
//     const { p, order } = await setup("United States");
//     const r = await fire(
//       success(
//         order,
//         {},
//         {
//           payment_amount: 88.12,
//           payment_currency: "USD",
//           international_payment: true,
//         },
//       ),
//     );
//     expect(r.code).toBe(200);
//     const o = await Order.findById(order._id).lean();
//     expect(o.paymentStatus).toBe("paid");
//     expect(o.cfPaymentCurrency).toBe("USD");
//     expect(o.cfPaymentAmount).toBe(88.12);
//     expect(o.cfInternational).toBe(true);
//     expect(o.totalAmount).toBe(7490 + 40);
//     expect((await Product.findById(p._id).lean()).stock).toBe(490);
//   });

//   it("wrong INR order amount, non-INR order currency or junk payment currency are not marked paid", async () => {
//     const { order } = await setup();
//     await fire(success(order, { order_amount: 1 }));
//     await fire(success(order, { order_currency: "USD" }));
//     await fire(success(order, {}, { payment_currency: "US$" }));
//     const o = await Order.findById(order._id).lean();
//     expect(o.paymentStatus).not.toBe("paid");
//     expect(o.paymentIssue).toMatch(/did not match/);
//   });

//   it("invalid or tampered signature is rejected and changes nothing", async () => {
//     const { order } = await setup();
//     expect((await fire(success(order), { badSig: true })).code).toBe(400);
//     expect((await fire(success(order), { tamper: true })).code).toBe(400);
//     expect((await Order.findById(order._id).lean()).paymentStatus).not.toBe(
//       "paid",
//     );
//   });

//   it("failed payment can be retried; a late failure never downgrades a paid order", async () => {
//     const { order } = await setup();
//     await fire({
//       type: "PAYMENT_FAILED_WEBHOOK",
//       data: {
//         order: { order_id: order.orderNumber },
//         payment: { payment_status: "FAILED" },
//       },
//     });
//     expect((await Order.findById(order._id).lean()).paymentStatus).toBe(
//       "failed",
//     );
//     await fire(success(order));
//     expect((await Order.findById(order._id).lean()).paymentStatus).toBe("paid");
//     await fire({
//       type: "PAYMENT_FAILED_WEBHOOK",
//       data: {
//         order: { order_id: order.orderNumber },
//         payment: { payment_status: "FAILED" },
//       },
//     });
//     await fire({
//       type: "PAYMENT_USER_DROPPED_WEBHOOK",
//       data: { order: { order_id: order.orderNumber }, payment: {} },
//     });
//     expect((await Order.findById(order._id).lean()).paymentStatus).toBe("paid");
//   });

//   it("webhook for an unknown order is acknowledged without side effects", async () => {
//     const before = await Order.countDocuments();
//     const r = await fire({
//       type: "PAYMENT_SUCCESS_WEBHOOK",
//       data: {
//         order: { order_id: "NOPE-1", order_amount: 5, order_currency: "INR" },
//         payment: { payment_status: "SUCCESS" },
//       },
//     });
//     expect(r.code).toBe(200);
//     expect(await Order.countDocuments()).toBe(before);
//   });
// });

import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
  vi,
} from "vitest";
import crypto from "crypto";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";

const cf = vi.hoisted(() => ({ created: [] }));
vi.mock("cashfree-pg", () => ({
  CFEnvironment: { SANDBOX: "SANDBOX", PRODUCTION: "PRODUCTION" },
  Cashfree: class {
    PGCreateOrder = async (req) => {
      cf.created.push(req); if(cf.lost) throw Error("mock lost response");
      return {
        data: {
          payment_session_id: `sess-${cf.created.length}`,
          ...req, ...(cf.bad?{order_meta:{payment_methods:"upi"}}:{}),
          order_status: "ACTIVE",
          order_id: req.order_id,
        },
      };
    };
    PGOrderFetchPayments=async()=>({data:[]});
    PGFetchOrder = async (id) => ({
      data: {...cf.created.at(-1), order_id:id, order_status:"ACTIVE",payment_session_id:"sess-1",
        ...(cf.conflict?{order_meta:{}}:{})},
    });
  },
}));

const rules = await import("../utils/internationalRules.js");
const policy = await import("../utils/paymentMethodPolicy.js");
const { validateAddressInput } = await import("../utils/addressRules.js");
const { default: Order } = await import("../models/Order.js");
const { default: Product } = await import("../models/Product.js");
const { default: User } = await import("../models/User.js");
const paymentService = await import("../services/paymentService.js");
const { createOrder: createOrderCtl } =
  await import("../controllers/orderController.js");
const { createSession, handleWebhook } =
  await import("../controllers/paymentController.js");

const SECRET = "cfsk_ma_test_dummy_secret";
const ENV_KEYS = [
  "CASHFREE_INTERNATIONAL_ENABLED",
  "CASHFREE_INTL_CARDS_APPROVED",
  "CASHFREE_PAYPAL_APPROVED",
  "CASHFREE_APPLE_PAY_APPROVED",
  "CASHFREE_APPLE_PAY_DOMAIN_VERIFIED",
  "CASHFREE_SANDBOX_INTL_CARDS_APPROVED",
  "CASHFREE_SANDBOX_PAYPAL_APPROVED",
  "CASHFREE_SANDBOX_APPLE_PAY_APPROVED",
  "CASHFREE_SANDBOX_APPLE_PAY_DOMAIN_VERIFIED",
  "CASHFREE_PROD_INTERNATIONAL_VERIFIED","CASHFREE_PROD_INTERNATIONAL_COUNTRIES",
  "CASHFREE_PROD_INTL_CARDS_APPROVED",
  "CASHFREE_PROD_PAYPAL_APPROVED",
  "CASHFREE_PROD_APPLE_PAY_APPROVED",
  "CASHFREE_PROD_APPLE_PAY_DOMAIN_VERIFIED",
  "CASHFREE_APP_ID",
  "CASHFREE_SECRET_KEY",
  "CASHFREE_ENV",
  "GST_DEFAULT_HSN",
  "GST_DEFAULT_RATE",
  "LUT_EXPORT_ENABLED",
  "LUT_ARN",
  "LUT_VALID_FROM",
  "LUT_VALID_TO",
];
const saved = {};
ENV_KEYS.forEach((k) => (saved[k] = process.env[k]));

let mem;
beforeAll(async () => {
  mem = await MongoMemoryServer.create();
  await mongoose.connect(mem.getUri("test"));
});
afterAll(async () => {
  await mongoose.disconnect();
  await mem.stop();
});
beforeEach(() => {
  cf.created.length = 0;
  cf.bad=cf.lost=cf.conflict=false;
  ENV_KEYS.forEach((k) => delete process.env[k]);
  Object.assign(process.env, {
    CASHFREE_APP_ID: "test_app_id",
    CASHFREE_SECRET_KEY: SECRET,
    CASHFREE_ENV: "SANDBOX",
    GST_DEFAULT_HSN: "621142",
    GST_DEFAULT_RATE: "5",
    CASHFREE_INTERNATIONAL_ENABLED: "false",
    CASHFREE_INTL_CARDS_APPROVED: "false",
    CASHFREE_PAYPAL_APPROVED: "false",
    CASHFREE_APPLE_PAY_APPROVED: "false",
    CASHFREE_APPLE_PAY_DOMAIN_VERIFIED: "false",
    LUT_EXPORT_ENABLED: "true",
    LUT_ARN: "TEST-ARN",
    LUT_VALID_FROM: "2000-01-01",
    LUT_VALID_TO: "2099-12-31",
  });
});
afterEach(() => {
  ENV_KEYS.forEach((k) => {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  });
});

describe("country, postal and phone rules", () => {
  it("recognises countries and aliases, rejects unknown ones", () => {
    expect(rules.canonicalCountry("USA").name).toBe("United States");
    expect(rules.canonicalCountry("u.k.").name).toBe("United Kingdom");
    expect(rules.canonicalCountry("UAE").name).toBe("United Arab Emirates");
    expect(rules.canonicalCountry("india").key).toBe("india");
    expect(rules.canonicalCountry("Narnia")).toBeNull();
    for (const c of [
      "new zealand",
      "netherlands",
      "switzerland",
      "japan",
      "saudi arabia",
      "malaysia",
      "sweden",
      "france",
      "germany",
      "italy",
      "spain",
      "singapore",
      "canada",
      "australia",
    ]) {
      expect(rules.canonicalCountry(c), c).not.toBeNull();
    }
  });

  it("postal codes follow the country", () => {
    const ok = (k, v) => rules.validatePostal(k, v) === "";
    expect(ok("india", "302001")).toBe(true);
    expect(ok("india", "30200")).toBe(false);
    expect(ok("united states", "10001")).toBe(true);
    expect(ok("united states", "10001-1234")).toBe(true);
    expect(ok("united states", "SW1A 1AA")).toBe(false);
    expect(ok("united kingdom", "SW1A 1AA")).toBe(true);
    expect(ok("united kingdom", "10001")).toBe(false);
    expect(ok("canada", "K1A 0B1")).toBe(true);
    expect(ok("australia", "2000")).toBe(true);
    expect(ok("australia", "20000")).toBe(false);
    expect(ok("united arab emirates", "00000")).toBe(true);
  });

  it("contact phone: never adds +91 to an international number", () => {
    expect(rules.validateContactPhone("+1 415 555 2671", false).value).toBe(
      "+14155552671",
    );
    expect(
      rules.validateContactPhone("+44 20 7946 0958", false).error,
    ).toBeUndefined();
    expect(rules.validateContactPhone("4155552671", false).error).toMatch(
      /country code/,
    );
    expect(rules.validateContactPhone("9876543210", true).value).toBe(
      "+919876543210",
    );
    expect(rules.validateContactPhone("1234567890", true).error).toBeDefined();
    expect(rules.validateContactPhone("+91 12345", true).error).toBeDefined();
    expect(rules.validateContactPhone("", false).value).toBe("");
    expect(rules.validateContactPhone("+999999", false).error).toBeDefined();
  });

  it("Cashfree phone: 10 digits for India, +E.164 for others, empty when invalid", () => {
    expect(rules.toCashfreePhone("919876543210")).toBe("9876543210");
    expect(rules.toCashfreePhone("14155552671")).toBe("+14155552671");
    expect(rules.toCashfreePhone("971501234567")).toBe("+971501234567");
    expect(rules.toCashfreePhone("447911123456")).toBe("+447911123456");
    expect(rules.toCashfreePhone("12")).toBe("");
    expect(rules.toCashfreePhone("")).toBe("");
  });

  it("delivery gate: unknown, restricted and not-yet-enabled countries", () => {
    expect(rules.checkDeliverable("India").international).toBe(false);
    expect(rules.checkDeliverable("United States").error).toMatch(
      /not available online/,
    );
    process.env.CASHFREE_INTERNATIONAL_ENABLED = "true";
    expect(rules.checkDeliverable("USA").international).toBe(true);
    expect(rules.checkDeliverable("Russia").error).toMatch(/cannot accept/);
    expect(rules.checkDeliverable("Pakistan").error).toMatch(/cannot accept/);
    expect(rules.checkDeliverable("Narnia").error).toMatch(/valid country/);
  });

  it("address validation stores the canonical country", () => {
    const base = {
      addressLine1: "1 Main St",
      city: "New York",
      state: "New York",
      pincode: "10001",
      country: "usa",
    };
    const r = validateAddressInput(base);
    expect(r.value.country).toBe("United States");
    expect(validateAddressInput({ ...base, pincode: "ABCDE" }).field).toBe(
      "pincode",
    );
    expect(validateAddressInput({ ...base, country: "Cuba" }).field).toBe(
      "country",
    );
    expect(
      validateAddressInput({ ...base, alternatePhone: "4155552671" }).field,
    ).toBe("alternatePhone");
  });
});

describe("R49/R50: payment method eligibility & country enforcement", () => {
  it("India stays unrestricted (paymentMethodsParam is undefined)", () => {
    const r = policy.resolvePaymentMethods({ country: "India" });
    expect(r.ok).toBe(true);
    expect(r.international).toBe(false);
    expect(r.restricted).toBe(false);
    expect(r.paymentMethodsParam).toBeUndefined();
  });

  it("fails safely when international is enabled but no methods are approved", () => {
    process.env.CASHFREE_INTERNATIONAL_ENABLED = "true";
    const r = policy.resolvePaymentMethods({ country: "United States" });
    expect(r.ok).toBe(false);
    expect(r.code).toBe("INTERNATIONAL_PAYMENT_UNAVAILABLE");
  });

  it("restricts international to approved methods and enforces Apple Pay domain + browser hint", () => {
    process.env.CASHFREE_INTERNATIONAL_ENABLED = "true";
    process.env.CASHFREE_INTL_CARDS_APPROVED = "true";
    process.env.CASHFREE_PAYPAL_APPROVED = "true";
    process.env.CASHFREE_APPLE_PAY_APPROVED = "true";
    process.env.CASHFREE_APPLE_PAY_DOMAIN_VERIFIED = "false";

    // Domain not verified -> applepay excluded
    let r = policy.resolvePaymentMethods({ country: "United States" });
    expect(r.ok).toBe(true);
    expect(r.paymentMethodsParam).toBe("cc,dc,paypal");
    expect(r.requiresRedirectForApplePay).toBe(false);

    // Domain verified -> applepay included
    process.env.CASHFREE_APPLE_PAY_DOMAIN_VERIFIED = "true";
    r = policy.resolvePaymentMethods({ country: "United States",clientHints:{applePaySupported:true} });
    expect(r.paymentMethodsParam).toBe("cc,dc,paypal,applepay");
    expect(r.requiresRedirectForApplePay).toBe(true);

    // Non-Safari client hint narrows out applepay
    r = policy.resolvePaymentMethods({
      country: "United States",
      clientHints: { applePaySupported: false },
    });
    expect(r.paymentMethodsParam).toBe("cc,dc,paypal");
    expect(r.requiresRedirectForApplePay).toBe(false);
  });
});

let n = 0;
const makeProduct = () => {
  n += 1;
  return Product.create({
    name: `IP${n}`,
    slug: `intl-p${n}`,
    sku: `ZZ-IP${n}`,
    description: "d",
    price: 749,
    image: "x",
    stock: 500,
  });
};
let phoneSeq = 0;
const PHONE_KINDS = {
  in: (i) => `9198765${String(i).padStart(5, "0")}`,
  us: (i) => `1415555${String(i).padStart(4, "0")}`,
  bad: (i) => `12${String(i).padStart(3, "0")}`,
};
const makeUser = async (kind, address) => {
  phoneSeq += 1;
  const phone = PHONE_KINDS[kind](phoneSeq);
  const _id = new mongoose.Types.ObjectId();
  const addrId = new mongoose.Types.ObjectId();
  await User.collection.insertOne({
    _id,
    name: "Buyer",
    email: `b${n}${Date.now()}@x.com`,
    phone,
    addresses: [{ _id: addrId, label: "Home", isDefault: true, ...address }],
  });
  return { userId: String(_id), addrId: String(addrId), phone };
};
const res = () => ({
  code: 200,
  body: null,
  status(c) {
    this.code = c;
    return this;
  },
  json(b) {
    this.body = b;
    return this;
  },
});
const place = async ({ userId, addrId }, p, extra = {}, quote = false) => {
  const r = res();
  await createOrderCtl(
    {
      body: {
        items: [{ productId: String(p._id), pieces: 10 }],
        shippingAddressId: addrId,
        checkoutId: crypto.randomUUID(),
        buyerPhone: "1111111111",
        ...extra,
      },
      authUser: {
        id: userId,
        role: "customer",
        name: "Buyer",
        email: "b@x.com",
      },
      quoteOnly: quote,
    },
    r,
  );
  return r;
};
const approvedExport = async (u, p) => {
  const { exportCheckout } = await import("./fixtures/exportCheckout.js");
  return exportCheckout(
    u.userId,
    [{ productId: String(p._id), pieces: 10 }],
    US_ADDR,
    u.addrId,
  );
};
const IN_ADDR = {
  addressLine1: "1 Road",
  city: "Jaipur",
  state: "Rajasthan",
  pincode: "302001",
  country: "India",
};
const US_ADDR = {
  addressLine1: "1 Main St",
  city: "New York",
  state: "New York",
  pincode: "10001",
  country: "United States",
};

describe("order controller: Indian and international checkout", () => {
  it("Indian order works, phone comes from the account (not the request body)", async () => {
    const p = await makeProduct();
    const u = await makeUser("in", IN_ADDR);
    const r = await place(u, p);
    expect(r.code).toBe(201);
    expect(r.body.order.totalAmount).toBe(7865);
    expect(r.body.order.buyerPhone).toBe(u.phone);
    expect(r.body.order.tax.treatment).toBe("domestic");
  });

  it("international order is refused while international payments are not switched on", async () => {
    const { updateSettings } = await import("../services/shippingService.js");
    await updateSettings({ internationalEnabled: true }, "test");
    const p = await makeProduct();
    const u = await makeUser("us", US_ADDR);
    const r = await place(u, p);
    expect(r.code).toBe(400);
    expect(r.body.message).toMatch(/not available online/);
    expect(await Order.countDocuments({ userId: u.userId })).toBe(0);
  });

  it("international order is refused before stock hold if no payment methods are approved", async () => {
    process.env.CASHFREE_INTERNATIONAL_ENABLED = "true";
    process.env.CASHFREE_INTL_CARDS_APPROVED = "false";
    const p = await makeProduct();
    const u = await makeUser("us", US_ADDR);
    const r = await place(u, p);
    expect(r.code).toBe(400);
    expect(r.body.code).toBe("INTERNATIONAL_PAYMENT_UNAVAILABLE");
    expect(await Order.countDocuments({ userId: u.userId })).toBe(0);
  });

  it("international order with a valid account phone: zero-rated export, phone kept", async () => {
    process.env.CASHFREE_INTERNATIONAL_ENABLED = "true";
    process.env.CASHFREE_INTL_CARDS_APPROVED = "true";
    const p = await makeProduct();
    const u = await makeUser("us", US_ADDR);
    const { updateSettings } = await import("../services/shippingService.js");
    await updateSettings({ internationalEnabled: false }, "test");
    expect((await place(u, p, {}, true)).code).toBe(400);
    await updateSettings({ internationalEnabled: true }, "test");
    const quote = await place(u, p, {}, true);
    expect(quote.body.quote.treatment).toBe("export_lut");
    expect(quote.body.quote.totalAmount).toBeNull();
    expect(quote.body.quote.productSubtotal).toBe(7490);
    expect((await place(u, p)).code).toBe(409);
    const r = await place(u, p, await approvedExport(u, p));
    expect(r.code).toBe(201);
    expect(r.body.order.tax.customerCountryCode).toBe("US");
    expect(r.body.order.tax.currency).toBe("INR");
    expect(r.body.order.buyerPhone).toBe(u.phone);
  });

  it("rejects bad ZIP, unknown and restricted countries, and an invalid account phone", async () => {
    process.env.CASHFREE_INTERNATIONAL_ENABLED = "true";
    process.env.CASHFREE_INTL_CARDS_APPROVED = "true";
    const p = await makeProduct();
    const badZip = await makeUser("us", { ...US_ADDR, pincode: "SW1A 1AA" });
    expect((await place(badZip, p)).body.message).toMatch(/ZIP/);
    const unknown = await makeUser("us", { ...US_ADDR, country: "Narnia" });
    expect((await place(unknown, p)).body.message).toMatch(/valid country/);
    const russia = await makeUser("us", {
      ...US_ADDR,
      country: "Russia",
      pincode: "101000",
    });
    expect((await place(russia, p)).code).toBe(400);
    const badPhone = await makeUser("bad", US_ADDR);
    const r = await place(badPhone, p);
    expect(r.code).toBe(400);
    expect(r.body.message).toMatch(/phone number/);
  });
});

describe("Cashfree order creation: phone, currency and R50 method enforcement", () => {
  const orderDoc = (over = {}) => ({
    orderNumber: "ORD-X1",
    userId: new mongoose.Types.ObjectId(),
    buyerName: "B",
    buyerEmail: "b@x.com",
    totalAmount: 7490,
    shippingAddress: { country: "United States" },
    tax: { customerCountry: "United States" },
    ...over,
  });

  it("international order sends +E.164, keeps INR, and enforces order_meta.payment_methods", async () => {
    process.env.CASHFREE_INTERNATIONAL_ENABLED = "true";
    process.env.CASHFREE_INTL_CARDS_APPROVED = "true";
    await paymentService.createPaymentSession(
      orderDoc({ buyerPhone: "14155552671" }),
    );
    expect(cf.created[0].customer_details.customer_phone).toBe("+14155552671");
    expect(cf.created[0].order_currency).toBe("INR");
    expect(cf.created[0].order_amount).toBe(7490);
    expect(cf.created[0].order_meta.payment_methods).toBe("cc,dc");
  });

  it("UAE number is not cut to 10 digits", async () => {
    process.env.CASHFREE_INTERNATIONAL_ENABLED = "true";
    process.env.CASHFREE_INTL_CARDS_APPROVED = "true";
    await paymentService.createPaymentSession(
      orderDoc({ buyerPhone: "971501234567" }),
    );
    expect(cf.created[0].customer_details.customer_phone).toBe("+971501234567");
    expect(cf.created[0].order_meta.payment_methods).toBe("cc,dc");
  });

  it("international order with no valid phone is refused, never a dummy number", async () => {
    process.env.CASHFREE_INTERNATIONAL_ENABLED = "true";
    process.env.CASHFREE_INTL_CARDS_APPROVED = "true";
    await expect(
      paymentService.createPaymentSession(orderDoc({ buyerPhone: "12" })),
    ).rejects.toThrow("country code");
    expect(cf.created).toHaveLength(0);
  });

  it("Indian order keeps its 10-digit number and leaves payment_methods unrestricted", async () => {
    const india = {
      shippingAddress: { country: "India" },
      tax: { customerCountry: "India" },
    };
    await paymentService.createPaymentSession(
      orderDoc({ ...india, buyerPhone: "919876543210" }),
    );
    expect(cf.created[0].customer_details.customer_phone).toBe("9876543210");
    expect(cf.created[0].order_meta.payment_methods).toBeUndefined();
    await expect(
      paymentService.createPaymentSession(
        orderDoc({ ...india, buyerPhone: "" }),
      ),
    ).rejects.toThrow(/valid phone/);
    expect(cf.created).toHaveLength(1);
  });

  it("only the bound unexpired international order can initiate Cashfree and ignores frontend overrides", async () => {
    process.env.CASHFREE_INTERNATIONAL_ENABLED = "true";
    process.env.CASHFREE_INTL_CARDS_APPROVED = "true";
    const p = await makeProduct(),
      u = await makeUser("us", US_ADDR);
    const binding = await approvedExport(u, p);
    const placed = await place(u, p, binding);
    expect(placed.code).toBe(201);
    const orderId = placed.body.order._id;
    const { decideAmount } = await import("../services/orderService.js");
    const confirm = {
      revision: 0,
      actualKg: 4,
      charge: 40,
      note: "Quoted parcel",
      action: "confirm",
      totalAmount: 7530,
    };
    const actor = { id: String(new mongoose.Types.ObjectId()), role: "admin" };
    await expect(
      decideAmount(orderId, actor, { ...confirm, charge: 45 }),
    ).rejects.toMatchObject({ statusCode: 409 });
    await decideAmount(orderId, actor, confirm);
    const pay = async () => {
      const reply = res();
      await createSession(
        {
          body: {
            revision: 1,
            amount: 7530,
            paymentMethods: "upi,nb",
            country: "India",
          },
          params: { orderId },
          authUser: { id: u.userId, role: "customer" },
        },
        reply,
      );
      return reply;
    };
    await Order.updateOne(
      { _id: orderId },
      { $unset: { "shipping.checkoutId": 1 } },
    );
    expect((await pay()).code).toBe(409);
    await Order.updateOne(
      { _id: orderId },
      { $set: { "shipping.checkoutId": binding.checkoutId } },
    );
    expect(cf.created).toHaveLength(0);
    const result = await pay();
    expect(result.code, result.body.message).toBe(200);
    expect(cf.created[0].order_amount).toBe(7530);
    expect(cf.created[0].order_meta.payment_methods).toBe("cc,dc");
    await mongoose
      .model("ShippingQuote")
      .updateOne(
        { _id: binding.shippingQuoteId },
        { $set: { validUntil: new Date(0) } },
      );
    expect((await pay()).code).toBe(409);
    expect(cf.created).toHaveLength(1);
  });

  it("payment session is refused for an international order while the switch is off", async () => {
    const p = await makeProduct();
    process.env.CASHFREE_INTERNATIONAL_ENABLED = "true";
    process.env.CASHFREE_INTL_CARDS_APPROVED = "true";
    const u = await makeUser("us", US_ADDR);
    const placed = await place(u, p, await approvedExport(u, p));
    process.env.CASHFREE_INTERNATIONAL_ENABLED = "false";
    const r = res();
    await createSession(
      {
        params: { orderId: placed.body.order._id },
        authUser: { id: u.userId, role: "customer" },
      },
      r,
    );
    expect(r.code).toBe(400);
    expect(cf.created).toHaveLength(0);
  });
});

describe("webhook: signature, currency, idempotency, stock", () => {
  const sign = (raw, ts) =>
    crypto
      .createHmac("sha256", SECRET)
      .update(ts + raw)
      .digest("base64");
  const fire = async (payload, { tamper = false, badSig = false } = {}) => {
    const raw = JSON.stringify(payload);
    const ts = String(Date.now());
    const sig = badSig
      ? "AAAA"
      : sign(tamper ? raw.replace("SUCCESS", "SUCCESS ") : raw, ts);
    const r = res();
    await handleWebhook(
      {
        headers: { "x-webhook-signature": sig, "x-webhook-timestamp": ts },
        rawBody: raw,
      },
      r,
    );
    return r;
  };
  const success = (order, over = {}, pay = {}) => ({
    type: "PAYMENT_SUCCESS_WEBHOOK",
    data: {
      order: {
        order_id: order.orderNumber,
        order_amount: order.totalAmount,
        order_currency: "INR",
        ...over,
      },
      payment: {
        cf_payment_id: 9001,
        payment_status: "SUCCESS",
        payment_amount: order.totalAmount,
        payment_currency: "INR",
        ...pay,
      },
    },
  });
  const setup = async (country = "India") => {
    const p = await makeProduct();
    if (country !== "India") {
      process.env.CASHFREE_INTERNATIONAL_ENABLED = "true";
      process.env.CASHFREE_INTL_CARDS_APPROVED = "true";
    }
    const u = await makeUser(
      country === "India" ? "in" : "us",
      country === "India" ? IN_ADDR : US_ADDR,
    );
    const r = await place(
      u,
      p,
      country === "India" ? {} : await approvedExport(u, p),
    );
    const order = r.body.order;
    await Order.updateOne(
      { _id: order._id },
      { $set: { cfOrderId: order.orderNumber } },
    );
    return { p, order };
  };

  it("Indian payment: marks paid once and deducts stock exactly once (duplicate webhooks)", async () => {
    const { p, order } = await setup();
    expect((await fire(success(order))).code).toBe(200);
    expect((await fire(success(order))).code).toBe(200);
    expect((await fire(success(order))).code).toBe(200);
    const o = await Order.findById(order._id).lean();
    expect(o.paymentStatus).toBe("paid");
    expect(o.taxInvoiceNumber).toMatch(/\/26-27\/|\/\d{2}-\d{2}\//);
    expect((await Product.findById(p._id).lean()).stock).toBe(490);
  });

  it("international payment in the customer's currency is accepted and recorded; INR amount still checked", async () => {
    const { p, order } = await setup("United States");
    const r = await fire(
      success(
        order,
        {},
        {
          payment_amount: 88.12,
          payment_currency: "USD",
          international_payment: true,
        },
      ),
    );
    expect(r.code).toBe(200);
    const o = await Order.findById(order._id).lean();
    expect(o.paymentStatus).toBe("paid");
    expect(o.cfPaymentCurrency).toBe("USD");
    expect(o.cfPaymentAmount).toBe(88.12);
    expect(o.cfInternational).toBe(true);
    expect(o.totalAmount).toBe(7490 + 40);
    expect((await Product.findById(p._id).lean()).stock).toBe(490);
  });

  it("wrong INR order amount, non-INR order currency or junk payment currency are not marked paid", async () => {
    const { order } = await setup();
    await fire(success(order, { order_amount: 1 }));
    await fire(success(order, { order_currency: "USD" }));
    await fire(success(order, {}, { payment_currency: "US$" }));
    const o = await Order.findById(order._id).lean();
    expect(o.paymentStatus).not.toBe("paid");
    expect(o.paymentIssue).toMatch(/did not match/);
  });

  it("invalid or tampered signature is rejected and changes nothing", async () => {
    const { order } = await setup();
    expect((await fire(success(order), { badSig: true })).code).toBe(400);
    expect((await fire(success(order), { tamper: true })).code).toBe(400);
    expect((await Order.findById(order._id).lean()).paymentStatus).not.toBe(
      "paid",
    );
  });

  it("failed payment can be retried; a late failure never downgrades a paid order", async () => {
    const { order } = await setup();
    await fire({
      type: "PAYMENT_FAILED_WEBHOOK",
      data: {
        order: { order_id: order.orderNumber },
        payment: { payment_status: "FAILED" },
      },
    });
    expect((await Order.findById(order._id).lean()).paymentStatus).toBe(
      "failed",
    );
    await fire(success(order));
    expect((await Order.findById(order._id).lean()).paymentStatus).toBe("paid");
    await fire({
      type: "PAYMENT_FAILED_WEBHOOK",
      data: {
        order: { order_id: order.orderNumber },
        payment: { payment_status: "FAILED" },
      },
    });
    await fire({
      type: "PAYMENT_USER_DROPPED_WEBHOOK",
      data: { order: { order_id: order.orderNumber }, payment: {} },
    });
    expect((await Order.findById(order._id).lean()).paymentStatus).toBe("paid");
  });

  it("webhook for an unknown order is acknowledged without side effects", async () => {
    const before = await Order.countDocuments();
    const r = await fire({
      type: "PAYMENT_SUCCESS_WEBHOOK",
      data: {
        order: { order_id: "NOPE-1", order_amount: 5, order_currency: "INR" },
        payment: { payment_status: "SUCCESS" },
      },
    });
    expect(r.code).toBe(200);
    expect(await Order.countDocuments()).toBe(before);
  });
});

const orders=await import("../services/orderService.js");
const admin={id:String(new mongoose.Types.ObjectId()),role:"admin"};
const confirm={revision:0,actualKg:4,charge:40,note:"Quoted parcel",action:"confirm",totalAmount:7530};
const prep=async()=>{
 Object.assign(process.env,{CASHFREE_INTERNATIONAL_ENABLED:"true",CASHFREE_INTL_CARDS_APPROVED:"true"});
 const p=await makeProduct(),u=await makeUser("us",US_ADDR);
 const placed=await place(u,p,await approvedExport(u,p));expect(placed.code,placed.body.message).toBe(201);
 const orderId=placed.body.order._id;
 const pay=async(body={revision:1,amount:7530})=>{
  const r=res();await createSession({body,params:{orderId},authUser:{id:u.userId,role:"customer"}},r);return r;
 };
 return {orderId,u,p,pay};
};
it("R49 no shared approval or partial activation in production",()=>{
 Object.assign(process.env,{CASHFREE_ENV:"PRODUCTION",CASHFREE_INTERNATIONAL_ENABLED:"true",
   CASHFREE_INTL_CARDS_APPROVED:"true",CASHFREE_PROD_INTERNATIONAL_COUNTRIES:"canada"});
 const check=()=>policy.resolvePaymentMethods({country:"Canada"});
 expect(check().ok).toBe(false);
 process.env.CASHFREE_PROD_INTERNATIONAL_VERIFIED="true";
 expect(check().ok).toBe(false);
 process.env.CASHFREE_PROD_INTL_CARDS_APPROVED="true";
 expect(check().methods).toEqual(["cc","dc"]);
 expect(policy.resolvePaymentMethods({country:"United States"}).ok).toBe(false);
 process.env.CASHFREE_INTERNATIONAL_ENABLED="false";
 expect(check().code).toBe("INTERNATIONAL_DISABLED");
 expect(policy.getPublicPaymentCapabilities().methods.internationalCards).toBe(false);
});
it("R50 reuse checks old sessions, changed approvals, current restrictions and revocation",async()=>{
 const {orderId,u,pay}=await prep();await orders.decideAmount(orderId,admin,confirm);
 const verify=async()=>{const r=res();await (await import("../controllers/paymentController.js")).verifyPayment(
 {params:{orderId},authUser:{id:u.userId,role:"customer"}},r);return r.body.canResume;};
 expect((await pay({})).code).toBe(409);
 expect((await pay()).code).toBe(200);
 expect((await pay()).body.resumed).toBe(true);
 expect(await verify()).toBe(true);
 process.env.CASHFREE_INTL_CARDS_APPROVED="false";
 expect((await pay()).code).toBe(400);
 process.env.CASHFREE_PAYPAL_APPROVED="true";
 expect((await pay()).code).toBe(409);
 expect(await verify()).toBe(false);
 process.env.CASHFREE_INTL_CARDS_APPROVED="true";process.env.CASHFREE_PAYPAL_APPROVED="false";
 await Order.updateOne({_id:orderId},{$unset:{paymentPolicy:1}});
 expect((await pay()).code).toBe(409);
 expect(cf.created).toHaveLength(1);
});
it.each(["bad","lost","recover"])("R50 %s create reply checks exact ID without another charge",async(kind)=>{
 const {orderId,pay}=await prep();await orders.decideAmount(orderId,admin,confirm);
 cf.bad=kind==="bad";cf.lost=!cf.bad;cf.conflict=kind==="lost";
 const r=await pay();
 if(kind==="recover") expect(r.body.resumed).toBe(true);
 else {expect(r.code).toBe(409);expect(r.body.paymentSessionId).toBeUndefined();}
 expect(cf.created).toHaveLength(1);
});
it("L7 wallet-only checkout requires a positive device hint",async()=>{
 Object.assign(process.env,{CASHFREE_INTERNATIONAL_ENABLED:"true",CASHFREE_APPLE_PAY_APPROVED:"true",CASHFREE_APPLE_PAY_DOMAIN_VERIFIED:"true"});
 const p=await makeProduct(),u=await makeUser("us",US_ADDR),q=await approvedExport(u,p);
 expect((await place(u,p,{...q,applePaySupported:false})).code).toBe(400);
 expect((await place(u,p,{...q,applePaySupported:true})).code).toBe(201);
});
it("M1 one pending review across fresh checkout IDs, explicit separate purchase",async()=>{
 const p=await makeProduct(),u=await makeUser("in",IN_ADDR);
 const one=await place(u,p),two=await place(u,p);
 expect(one.code).toBe(201);expect(two.code).toBe(200);
 expect(one.body.order._id).toEqual(two.body.order._id);
 expect((await place(u,p,{newPurchase:true})).code).toBe(201);
});
