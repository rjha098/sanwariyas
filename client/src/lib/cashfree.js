// FILE: client/src/lib/cashfree.js
// Loads Cashfree's checkout script once and returns a ready-to-use `cashfree` instance.

let sdkLoadPromise = null;

const loadScript = () =>
  new Promise((resolve, reject) => {
    if (window.Cashfree) {
      resolve();
      return;
    }
    const script = document.createElement("script");
    script.src = "https://sdk.cashfree.com/js/v3/cashfree.js";
    script.async = true;
    const fail = () => {
      clearTimeout(timer);
      script.onload=script.onerror=null;
      script.remove?.();
      reject(new Error("Could not load payment SDK. Check your connection."));
    };
    const timer=setTimeout(fail,15000);
    script.onload=()=>{
      if(typeof window.Cashfree!=="function") return fail();
      clearTimeout(timer);
      script.onload=script.onerror=null;
      resolve();
    };
    script.onerror=fail;
    try {document.body.appendChild(script);} catch {fail();}
  });

// The SERVER decides the Cashfree mode and tells us, so the browser SDK can never
// disagree with the backend that created the payment session.
// Never guess the gateway mode when configuration is unavailable.
let modePromise = null;
const getPaymentMode = () => {
  if (!modePromise) {
    const rawApi = (
      process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000/api"
    ).replace(/\/+$/, "");
    const api = rawApi.endsWith("/api") ? rawApi : `${rawApi}/api`;

    modePromise = fetch(`${api}/payments/config`, { cache: "no-store",signal:AbortSignal.timeout(10000) })
      .then((r) =>
        r.ok ? r.json() : Promise.reject(new Error("config unavailable")),
      )
      .then((d) => (d.mode === "production" ? "production" : "sandbox"))
      .catch(() => {
        modePromise = null; // try again next time
        throw new Error("Could not verify checkout mode.");
      });
  }
  return modePromise;
};

export const getCashfree = async () => {
  if (typeof window === "undefined") {
    throw new Error("Cashfree checkout can only run in the browser.");
  }
  if (!sdkLoadPromise) {
    sdkLoadPromise = loadScript().catch(error=>{sdkLoadPromise=null;throw error;});
  }
  await sdkLoadPromise;

  const mode = await getPaymentMode();
  return window.Cashfree({ mode });
};

// Opens Cashfree's checkout as an in-page popup (redirectTarget "_modal") so the customer
// stays on SANWARIYAS. Resolves to { kind }:
//   "completed"  the popup finished (this is NOT proof of payment: the server must verify)
//   "error"      payment failed, was cancelled or the popup was closed (message may be set)
//   "redirect"   the SDK chose to redirect the browser instead (some banks / UPI apps)
// Throws when the SDK cannot open at all, so the caller can fall back to a full redirect.
export const openCashfreeModal = async (paymentSessionId) => {
  const cashfree = await getCashfree();
  let result;
  try {
    result = await cashfree.checkout({ paymentSessionId, redirectTarget: "_modal" });
  } catch {
    // The SDK may have opened before rejecting. Verify before offering another attempt.
    return { kind: "error" };
  }
  if (result?.error) {
    return { kind: "error", message: String(result.error.message || "") };
  }
  if (result?.redirect) return { kind: "redirect" };
  return { kind: "completed" };
};

// Redirects the browser to Cashfree's hosted checkout page. Confirmation always
// comes from the server, never from this redirect alone.
export const redirectToCashfreeCheckout = async (paymentSessionId) => {
  const cashfree = await getCashfree();
  return cashfree.checkout({
    paymentSessionId,
    redirectTarget: "_self",
  });
};
