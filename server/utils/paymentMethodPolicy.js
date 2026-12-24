// FILE: server/utils/paymentMethodPolicy.js
// PURPOSE: R49 (International Payment Method Eligibility) & R50 (Country-Based Payment Enforcement).
// Pure server-side policy. Never trusts browser-submitted country or payment methods.

import { checkDeliverable } from "./internationalRules.js";

const envBool = (key) =>
  String(process.env[key] || "")
    .trim()
    .toLowerCase() === "true";

// Mode-aware env lookup: checks SANDBOX/PROD key first, then shared key.
// Example: CASHFREE_SANDBOX_INTL_CARDS_APPROVED or CASHFREE_INTL_CARDS_APPROVED
const getModePrefix = () =>
  (process.env.CASHFREE_ENV || "SANDBOX").trim().toUpperCase() === "PRODUCTION"
    ? "CASHFREE_PROD_"
    : "CASHFREE_SANDBOX_";

const readFlag = (suffix) => {
  const modeKey = `${getModePrefix()}${suffix}`;
  if (
    process.env[modeKey] !== undefined &&
    String(process.env[modeKey]).trim() !== ""
  ) {
    return envBool(modeKey);
  }
  return envBool(`CASHFREE_${suffix}`);
};

export const getInternationalMethodFlags = () => {
  const intlCards = readFlag("INTL_CARDS_APPROVED");
  const paypal = readFlag("PAYPAL_APPROVED");
  const applePayApproved = readFlag("APPLE_PAY_APPROVED");
  const applePayDomainVerified = readFlag("APPLE_PAY_DOMAIN_VERIFIED");

  return {
    intlCards,
    paypal,
    applePay: applePayApproved && applePayDomainVerified,
    applePayApproved,
    applePayDomainVerified,
  };
};

// Safe public flags for /api/payments/config (booleans only, no secrets).
export const getPublicPaymentCapabilities = () => {
  const flags = getInternationalMethodFlags();
  return {
    internationalEnabled: envBool("CASHFREE_INTERNATIONAL_ENABLED"),
    methods: {
      internationalCards: flags.intlCards,
      paypal: flags.paypal,
      applePay: flags.applePay,
    },
  };
};

// Boot-time config check (called from paymentService.logPaymentConfigAtBoot).
export const getPaymentPolicyBootWarnings = () => {
  const warnings = [];
  if (!envBool("CASHFREE_INTERNATIONAL_ENABLED")) return warnings;

  const flags = getInternationalMethodFlags();
  if (flags.applePayApproved && !flags.applePayDomainVerified) {
    warnings.push(
      "Apple Pay is marked approved, but APPLE_PAY_DOMAIN_VERIFIED is not true — Apple Pay will stay disabled.",
    );
  }
  if (!flags.intlCards && !flags.paypal && !flags.applePay) {
    warnings.push(
      "CASHFREE_INTERNATIONAL_ENABLED=true, but no international payment methods are approved in .env — international orders will be blocked safely.",
    );
  }
  return warnings;
};

/**
 * Resolves eligible Cashfree payment methods for an order.
 * Client hints can ONLY narrow (e.g. hide Apple Pay on non-Safari), never expand.
 */
export const resolvePaymentMethods = ({
  country,
  currency = "INR",
  clientHints = {},
} = {}) => {
  const delivery = checkDeliverable(country);
  if (delivery.error) {
    return {
      ok: false,
      code: "COUNTRY_NOT_DELIVERABLE",
      statusCode: 400,
      error: delivery.error,
    };
  }

  if (String(currency || "").toUpperCase() !== "INR") {
    return {
      ok: false,
      code: "UNSUPPORTED_ORDER_CURRENCY",
      statusCode: 409,
      error: "Orders must be priced in INR.",
    };
  }

  // Domestic (India): completely unchanged — do not send order_meta.payment_methods.
  if (!delivery.international) {
    return {
      ok: true,
      international: false,
      country: delivery.country,
      restricted: false,
      methods: [],
      paymentMethodsParam: undefined,
      requiresRedirectForApplePay: false,
    };
  }

  // International: strictly enforce server-approved methods only.
  const flags = getInternationalMethodFlags();
  const methods = [];

  if (flags.intlCards) {
    methods.push("cc", "dc");
  }
  if (flags.paypal) {
    methods.push("paypal");
  }
  if (flags.applePay && clientHints?.applePaySupported !== false) {
    methods.push("applepay");
  }

  if (methods.length === 0) {
    return {
      ok: false,
      code: "INTERNATIONAL_PAYMENT_UNAVAILABLE",
      statusCode: 400,
      error:
        "International online payment methods are not available right now. Please contact us to place an export order.",
    };
  }

  return {
    ok: true,
    international: true,
    country: delivery.country,
    restricted: true,
    methods,
    paymentMethodsParam: methods.join(","),
    requiresRedirectForApplePay: methods.includes("applepay"),
  };
};
