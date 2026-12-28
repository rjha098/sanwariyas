// FILE: client/src/components/ui/InquiryModal.js

"use client";
import { formatPhone } from "@/utils/formatPhone";
import { useState, useEffect, useRef } from "react";
import { useAuth } from "@/hooks/useAuth";
import { useRouter, usePathname } from "next/navigation";
import api from "@/lib/api";
import Toast from "@/components/ui/Toast";
import PhoneInput from "@/components/ui/PhoneInput";
import FieldError from "@/components/ui/FieldError";
import QuantityInput, { getQuantityError } from "@/components/ui/QuantityInput";
import CountrySelect from "@/components/ui/CountrySelect";
import {
  validatePhoneLocal,
  validateCountry,
  validateCountryMatchesDial,
} from "@/utils/phoneRules";
import SampleImageUpload, {
  useSampleImages,
  buildInquiryFormData,
} from "@/components/ui/SampleImageUpload";

// ── Styled input wrapper ──
function StyledInput({
  id,
  name,
  type = "text",
  value,
  onChange,
  onBlur,
  required,
  readOnly,
  placeholder,
  min,
  error,
  success,
  className = "",
  ...rest
}) {
  const borderCls = error
    ? "border-red-400 focus:border-red-500 bg-red-50/30"
    : success
      ? "border-green-400 focus:border-green-500 bg-green-50/20"
      : "border-brand-tan/30 focus:border-brand-terracotta bg-[#f8f4ec]";

  return (
    <input
      type={type}
      id={id}
      name={name}
      value={value}
      onChange={onChange}
      onBlur={onBlur}
      required={required}
      readOnly={readOnly}
      placeholder={placeholder}
      min={min}
      aria-invalid={error ? "true" : undefined}
      className={`w-full px-4 py-3 border text-sm text-brand-rust focus:outline-none transition-all duration-300 ${borderCls} ${readOnly ? "cursor-not-allowed opacity-70" : ""} ${className}`}
      {...rest}
    />
  );
}

// ── Login prompt banner ──
function LoginPromptBanner({ router, closeModal }) {
  return (
    <div className="relative overflow-hidden rounded-xl border border-brand-honey/40 bg-gradient-to-br from-brand-linen to-brand-blush p-5 shadow-sm">
      <div className="absolute top-0 left-0 right-0 h-[2px] bg-gradient-to-r from-brand-honey via-brand-terracotta to-brand-honey" />
      <div className="flex items-start gap-4">
        <div className="flex-shrink-0 w-10 h-10 rounded-full bg-brand-honey/15 border border-brand-honey/30 flex items-center justify-center">
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="#C9A84C"
            strokeWidth="1.8"
            className="w-5 h-5"
          >
            <path d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9" />
          </svg>
        </div>
        <div className="flex-1 min-w-0">
          <p className="font-sans text-[11px] tracking-[0.3em] uppercase text-brand-honey font-semibold mb-1">
            Track Your Inquiry
          </p>
          {/* ✅ FIX: Clear instruction text — both fields required together */}
          <p className="font-sans text-sm text-brand-bark leading-relaxed">
            Your inquiry has been submitted! Please log in or create an account
            using the <strong>exact same Email AND Phone Number</strong> you
            entered below, to track its status and view admin responses.
          </p>
          <div className="flex flex-col sm:flex-row gap-2 mt-4">
            <button
              onClick={() => {
                closeModal();
                router.push("/login");
              }}
              className="flex-1 py-2.5 px-4 bg-[#6F4E37] text-white font-sans text-xs tracking-[0.2em] uppercase hover:bg-brand-bark transition-colors rounded-lg"
            >
              Sign In
            </button>
            <button
              onClick={() => {
                closeModal();
                router.push("/login?mode=signup");
              }}
              className="flex-1 py-2.5 px-4 border border-brand-honey/50 text-brand-bark font-sans text-xs tracking-[0.2em] uppercase hover:bg-brand-honey/10 transition-colors rounded-lg"
            >
              Create Account
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Logged in info banner ──
function LoggedInBanner({ user, router, closeModal }) {
  return (
    <div className="relative overflow-hidden rounded-xl border border-[#6F4E37]/20 bg-brand-linen p-4 mb-6">
      <div className="absolute top-0 left-0 right-0 h-[2px] bg-gradient-to-r from-[#6F4E37] to-brand-honey" />
      <div className="flex items-center gap-3">
        <div className="w-8 h-8 rounded-full bg-[#6F4E37] flex items-center justify-center flex-shrink-0">
          <span className="font-sans text-white text-xs font-bold">
            {user?.name?.[0]?.toUpperCase() || "U"}
          </span>
        </div>
        <div className="flex-1 min-w-0">
          <p className="font-sans text-xs font-semibold text-brand-bark">
            Signed in as <span className="text-[#6F4E37]">{user?.name}</span>
          </p>
          <p className="font-sans text-[11px] text-[#70543E]/60">
            Responses will appear in your{" "}
            <button
              onClick={() => {
                closeModal();
                router.push("/dashboard");
              }}
              className="text-[#6F4E37] underline hover:text-brand-bark transition-colors"
            >
              dashboard
            </button>
          </p>
        </div>
        <button
          onClick={() => {
            closeModal();
            router.push("/dashboard");
          }}
          className="flex-shrink-0 font-sans text-[10px] tracking-[0.2em] uppercase text-[#6F4E37] border border-[#6F4E37]/30 px-3 py-1.5 rounded-lg hover:bg-[#6F4E37]/10 transition-colors"
        >
          Dashboard
        </button>
      </div>
    </div>
  );
}

// ── MAIN MODAL COMPONENT ──
const STATE_RE = /^[\p{L}\p{M}][\p{L}\p{M}\s.'&-]*$/u;

export default function InquiryModal() {
  const [isVisible, setIsVisible] = useState(false);
  const [isSuccess, setIsSuccess] = useState(false);

  // Snapshot of the email/phone the user actually submitted with — needed
  // because formData gets reset to blank right after a successful submit,
  // and the success screen (shown below) needs these values.
  const [submittedContact, setSubmittedContact] = useState({
    email: "",
    phone: "",
  });

  const { isAuthenticated, user, token } = useAuth();
  const router = useRouter();
  const pathname = usePathname();

  const [loading, setLoading] = useState(false);
  const [showLoginPrompt, setShowLoginPrompt] = useState(false);
  const [validationErrors, setFieldErrors] = useState({});
  const [touchedFields, setTouchedFields] = useState({});
  const formTopRef = useRef(null);
  const promptRef = useRef(null);

  const [toastConfig, setToastConfig] = useState({
    isVisible: false,
    message: "",
    type: "success",
  });

  const [draft, setFormData] = useState({
    name: "",
    email: "",
    whatsapp: "",
    country: "",
    state: "",
    companyName: "",
    productCategory: "",
    quantity: "",
    message: "",
    userId: "",
  });


  // Optional product sample images (max 2, validated inside the hook)
  const sampleImages = useSampleImages();

  // ── WhatsApp number <-> Country consistency (same rules as /contact) ──
  const [phoneParts, setPhoneParts] = useState({ dial: "91", local: "" });
  const [countryManual, setCountryManual] = useState(false);
  const [fullProfile, setFullProfile] = useState(null);
  const account = isAuthenticated ? user : null;
  const accountId = account?.id || account?._id || account?.email || "";
  const [owner, setOwner] = useState(accountId);
  if (owner !== accountId) {
    setOwner(accountId);
    setFullProfile(null);
    if (owner) {
      setFormData(prev => ({ ...prev, name: "", email: "", userId: "",
        whatsapp: "", companyName: "", country: "" }));
      setPhoneParts({ dial: "91", local: "" });
      setCountryManual(false);
    }
  }
  const formData = account ? {
    ...draft,
    name: account.name || draft.name || account.username || "",
    email: account.email || draft.email,
    userId: account.id || account._id || "",
  } : draft;
  const phoneLocked = isAuthenticated && !!fullProfile?.phone;
  const countryLocked = isAuthenticated && !!fullProfile?.country;

  const getPhoneError = (parts) =>
    phoneLocked || !parts.local
      ? ""
      : validatePhoneLocal(parts.dial, parts.local);

  const getCountryError = (country, parts) => {
    if (countryLocked || !String(country || "").trim()) return "";
    const base = validateCountry(country);
    if (base) return base;
    if (phoneLocked || !parts.local) return "";
    return validateCountryMatchesDial(country, parts.dial);
  };

  const setFieldError = (key, msg) =>
    setFieldErrors((prev) => {
      if (msg) return prev[key] === msg ? prev : { ...prev, [key]: msg };
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });

  const handleWhatsappParts = (parts) => {
    setPhoneParts(parts);
    setFieldError("whatsapp", getPhoneError(parts));
  };

  const autoSetCountry = (name) => {
    setFormData((prev) => ({ ...prev, country: name }));
  };

  const handleWhatsappCountry = (name) => {
    if (!countryManual) autoSetCountry(name);
  };

  const handleWhatsappDetect = ({ countries, ambiguous }) => {
    if (ambiguous || !countries?.length) return;
    if (!countryManual) autoSetCountry(countries[0]);
  };

  const handleCountryPick = (name) => {
    setCountryManual(true);
    setFormData((prev) => ({ ...prev, country: name }));
  };

  const fieldErrors = {
    ...validationErrors,
    country: getCountryError(formData.country, phoneParts),
  };

  // ── Timer Logic ──
  useEffect(() => {
    if (pathname === "/contact" || pathname.startsWith("/operations-center"))
      return;

    const isClosed = sessionStorage.getItem("inquiry_modal_closed");
    if (!isClosed) {
      const timer = setTimeout(() => {
        setIsVisible(true);
      }, 10000);
      return () => clearTimeout(timer);
    }
  }, [pathname]);

  const handleCloseModal = () => {
    setIsVisible(false);
    setIsSuccess(false);
    sessionStorage.setItem("inquiry_modal_closed", "true");
  };

  // ── Auto-fill Logic ──
  useEffect(() => {
    if (!accountId || !token || !isVisible || isSuccess) return;
    const controller = new AbortController();
    const { signal } = controller;
    api.get("/auth/session", {
      headers: { Authorization: `Bearer ${token}` }, signal,
    }).then((res) => {
      if (signal.aborted) return;
      const data = res.data.user || res.data.data || res.data;
      if (!data) return;
      setFullProfile(data);
      setFormData(prev => ({
        ...prev,
        whatsapp: data.phone || data.whatsapp || prev.whatsapp,
        companyName: data.company || prev.companyName,
        country: data.country || prev.country,
      }));
    }).catch(() => { /* Manual entry remains available. */ });
    return () => controller.abort();
  }, [accountId, token, isVisible, isSuccess]);

  // ── Validation & Submission ──
  const handleChange = (e) => {
    const { name, value } = e.target;
    setFormData((prev) => ({ ...prev, [name]: value }));
    if (fieldErrors[name]) setFieldErrors((prev) => ({ ...prev, [name]: "" }));
  };

  const handleBlur = (e) => {
    const { name, value } = e.target;
    setTouchedFields((prev) => ({ ...prev, [name]: true }));
    validateField(name, value);
  };

  const validateField = (name, value) => {
    let error = "";
    if (name === "name" && !value.trim()) error = "Full name is required.";
    if (name === "email") {
      if (!value.trim()) error = "Email address is required.";
      else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value))
        error = "Please enter a valid email address.";
    }
    if (name === "state" && !STATE_RE.test(value.trim()))
      error = "Please enter your state.";
    if (name === "message" && !value.trim())
      error = "Please describe your requirements.";
    if (name === "quantity") {
      error = getQuantityError(
        value,
        10,
        "Minimum order quantity is 10 pieces (2 Sets).",
      );
    }
    setFieldErrors((prev) => ({ ...prev, [name]: error }));
    return error;
  };

  const validateAll = () => {
    const errors = {};
    if (!formData.name.trim()) errors.name = "Full name is required.";
    if (!formData.email.trim()) errors.email = "Email address is required.";
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(formData.email))
      errors.email = "Please enter a valid email address.";
    if (!STATE_RE.test(formData.state.trim()))
      errors.state = "Please enter your state.";
    if (!formData.message.trim())
      errors.message = "Please describe your requirements.";
    const quantityErr = getQuantityError(
      formData.quantity,
      10,
      "Minimum order quantity is 10 pieces (2 Sets).",
    );
    if (quantityErr) errors.quantity = quantityErr;

    const whatsappErr = getPhoneError(phoneParts);
    if (whatsappErr) errors.whatsapp = whatsappErr;
    const countryErr = getCountryError(formData.country, phoneParts);
    if (countryErr) errors.country = countryErr;
    setFieldErrors(errors);
    setTouchedFields({
      name: true,
      email: true,
      state: true,
      message: true,
      quantity: true,
    });
    return Object.keys(errors).length === 0;
  };

  const closeToast = () =>
    setToastConfig((prev) => ({ ...prev, isVisible: false }));

  const handleSubmit = async (e) => {
    e.preventDefault();

    // Field-level errors are shown inline next to each field (no toast).
    if (!validateAll()) {
      closeToast();
      setTimeout(() => {
        const firstInvalid = document.querySelector(
          'form [aria-invalid="true"]',
        );
        if (firstInvalid) {
          firstInvalid.focus();
        } else {
          formTopRef.current?.scrollIntoView({
            behavior: "smooth",
            block: "start",
          });
        }
      }, 0);
      return;
    }

    setLoading(true);
    closeToast();

    try {
      const headers =
        isAuthenticated && token ? { Authorization: `Bearer ${token}` } : {};
      // multipart/form-data. "Content-Type": undefined is REQUIRED: the shared
      // axios instance defaults to application/json, which would JSON-stringify
      // the FormData and drop the images.
      await api.post(
        "/inquiry",
        buildInquiryFormData(formData, sampleImages.files),
        { headers: { ...headers, "Content-Type": undefined } },
      );

      setIsSuccess(true);

      // Snapshot the submitted email/phone before we blank the form below.
      setSubmittedContact({
        email: formData.email,
        phone: formData.whatsapp,
      });

      setFormData({
        name: "",
        email: "",
        whatsapp: "",
        country: "",
        state: "",
        companyName: "",
        productCategory: "",
        quantity: "",
        message: "",
        userId: "",
      });
      setFieldErrors({});
      setTouchedFields({});
      setPhoneParts({ dial: "91", local: "" });
      setCountryManual(false);
      sampleImages.reset();

      if (isAuthenticated) {
        setTimeout(() => handleCloseModal(), 3000);
      }
    } catch (error) {
      let rawError =
        error.response?.data?.message ||
        "Failed to submit inquiry. Please try again.";
      let cleanError = rawError;
      if (rawError.includes("validation failed")) {
        if (rawError.includes("quantity") && rawError.includes("minimum"))
          cleanError = "Quantity must be at least 10.";
        else
          cleanError =
            "Please check your form inputs. Some required fields are empty or contain invalid data.";
      }
      setToastConfig({ isVisible: true, type: "error", message: cleanError });
    } finally {
      setLoading(false);
    }
  };

  if (!isVisible) return null;

  return (
    <div className="fixed inset-0 z-[99999] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="absolute top-4 z-[100000] w-full max-w-md px-4 pointer-events-none">
        <Toast
          isVisible={toastConfig.isVisible}
          message={toastConfig.message}
          type={toastConfig.type}
          onClose={closeToast}
        />
      </div>

      <div className="bg-white w-full max-w-2xl rounded-2xl shadow-2xl relative flex flex-col max-h-[90vh] overflow-hidden">
        <button
          onClick={handleCloseModal}
          className="absolute top-4 right-4 z-20 w-8 h-8 flex items-center justify-center rounded-full bg-[#f8f4ec] text-brand-rust hover:bg-red-100 hover:text-red-600 transition-colors border border-brand-terracotta/30 shadow-sm"
          aria-label="Close"
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            className="w-4 h-4"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M6 18L18 6M6 6l12 12"
            />
          </svg>
        </button>

        {isSuccess ? (
          <div className="p-8 md:p-12 text-center flex flex-col items-center justify-center overflow-y-auto">
            <div className="w-20 h-20 bg-green-100 rounded-full flex items-center justify-center mb-6 border-4 border-green-50 shadow-sm">
              <svg
                className="w-10 h-10 text-green-500"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="3"
                  d="M5 13l4 4L19 7"
                />
              </svg>
            </div>

            <h2 className="font-display text-3xl text-brand-rust font-bold mb-2">
              Inquiry Submitted!
            </h2>

            {!isAuthenticated ? (
              <>
                <div className="bg-gradient-to-br from-brand-linen to-brand-blush border border-brand-honey/40 rounded-xl p-5 mb-8 w-full max-w-sm shadow-sm mt-4">
                  <p className="font-sans text-sm text-brand-rust font-bold tracking-[0.1em] uppercase">
                    Sign in to view admin response
                  </p>
                  {/*  FIX: Clear instruction text — shows the exact
                      email + phone the customer just typed, since BOTH
                      must match exactly when they sign up or log in. */}
                  <p className="font-sans text-xs text-brand-tan mt-2 leading-relaxed">
                    To track this inquiry, log in or create an account using{" "}
                    <strong>both</strong> of these — exactly as typed:
                  </p>
                  <div className="mt-3 bg-white/60 border border-brand-honey/30 rounded-lg px-3 py-2 space-y-1">
                    <p className="font-sans text-xs text-brand-bark">
                      <span className="text-brand-tan">Email: </span>
                      <strong>{submittedContact.email}</strong>
                    </p>
                    <p className="font-sans text-xs text-brand-bark">
                      <span className="text-brand-tan">Phone: </span>
                      <strong>{formatPhone(submittedContact.phone)}</strong>
                    </p>
                  </div>
                  <p className="font-sans text-[11px] text-brand-tan mt-2 leading-relaxed">
                    Using a different email or phone number will not show this
                    inquiry in your dashboard.
                  </p>
                </div>

                <div className="flex flex-col sm:flex-row gap-3 w-full max-w-sm">
                  <button
                    onClick={() => {
                      handleCloseModal();
                      router.push("/login");
                    }}
                    className="flex-1 py-3 px-4 bg-brand-rust text-white font-sans text-[11px] font-bold tracking-[0.2em] uppercase hover:bg-[#5C2E1F] transition-all rounded-xl shadow-sm"
                  >
                    Sign In
                  </button>
                  <button
                    onClick={() => {
                      handleCloseModal();
                      router.push("/login?mode=signup");
                    }}
                    className="flex-1 py-3 px-4 border border-brand-honey/50 text-brand-rust font-sans text-[11px] font-bold tracking-[0.2em] uppercase hover:bg-brand-honey/10 transition-all rounded-xl"
                  >
                    Create Account
                  </button>
                </div>
              </>
            ) : (
              <p className="font-sans text-sm text-brand-tan max-w-md leading-relaxed mt-4">
                Thank you, {user?.name}! We will get back to you shortly.
                Responses will appear in your dashboard.
              </p>
            )}

            <button
              onClick={handleCloseModal}
              className="mt-8 font-sans text-xs tracking-widest text-gray-400 hover:text-gray-600 underline underline-offset-4 transition-colors"
            >
              Close this window
            </button>
          </div>
        ) : (
          /* ── FORM SCREEN ── */
          <>
            <div className="p-6 md:p-8 bg-gradient-to-b from-brand-linen to-white border-b border-brand-terracotta/10 shrink-0">
              <p className="font-sans text-[10px] tracking-[0.4em] uppercase text-brand-terracotta font-bold mb-2">
                Trade Inquiry
              </p>
              <h2 className="font-display text-2xl md:text-3xl text-brand-rust font-bold">
                Send Your Bulk Inquiry
              </h2>
              <p className="font-sans text-xs md:text-sm text-brand-tan mt-2">
                Fill in the form below and our export team will get back to you
                with custom pricing and availability.
              </p>
            </div>

            <div className="p-6 md:p-8 overflow-y-auto w-full">
              {isAuthenticated && (
                <LoggedInBanner
                  user={user}
                  router={router}
                  closeModal={handleCloseModal}
                />
              )}
              {showLoginPrompt && !isAuthenticated && (
                <div ref={promptRef} className="mb-6">
                  <LoginPromptBanner
                    router={router}
                    closeModal={handleCloseModal}
                  />
                </div>
              )}

              <div ref={formTopRef} />

              <form
                onSubmit={handleSubmit}
                noValidate
                className="space-y-5 font-sans"
              >
                <div>
                  <label
                    htmlFor="modal-name"
                    className="block text-xs font-bold tracking-widest uppercase text-brand-rust mb-2"
                  >
                    Full Name *
                  </label>
                  <StyledInput
                    id="modal-name"
                    name="name"
                    value={formData.name}
                    onChange={handleChange}
                    onBlur={handleBlur}
                    required
                    readOnly={isAuthenticated && !!user?.name}
                    aria-describedby={
                      fieldErrors.name ? "modal-error-name" : undefined
                    }
                    error={!!fieldErrors.name}
                    success={
                      touchedFields.name &&
                      !fieldErrors.name &&
                      formData.name.trim()
                    }
                  />
                  <FieldError
                    id="modal-error-name"
                    message={fieldErrors.name}
                  />
                </div>

                <div>
                  <label
                    htmlFor="modal-email"
                    className="block text-xs font-bold tracking-widest uppercase text-brand-rust mb-2"
                  >
                    Email Address *
                  </label>
                  <StyledInput
                    id="modal-email"
                    name="email"
                    type="email"
                    value={formData.email}
                    onChange={handleChange}
                    onBlur={handleBlur}
                    required
                    readOnly={isAuthenticated}
                    aria-describedby={
                      fieldErrors.email ? "modal-error-email" : undefined
                    }
                    error={!!fieldErrors.email}
                    success={
                      touchedFields.email &&
                      !fieldErrors.email &&
                      formData.email.trim()
                    }
                  />
                  <FieldError
                    id="modal-error-email"
                    message={fieldErrors.email}
                  />
                </div>

                {/* WhatsApp + Country */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                  <div>
                    <label
                      htmlFor="modal-whatsapp"
                      className="block text-xs font-bold tracking-widest uppercase text-brand-rust mb-2"
                    >
                      WhatsApp Number
                    </label>
                    <PhoneInput
                      id="modal-whatsapp"
                      value={formData.whatsapp}
                      onChange={(combined) =>
                        setFormData((prev) => ({
                          ...prev,
                          whatsapp: combined,
                        }))
                      }
                      onPartsChange={handleWhatsappParts}
                      onCountryChange={handleWhatsappCountry}
                      onDetect={handleWhatsappDetect}
                      error={!!fieldErrors.whatsapp}
                      readOnly={phoneLocked}
                      className="flex items-stretch w-full border text-sm transition-colors duration-200 border-brand-tan/30 focus-within:border-brand-terracotta bg-[#f8f4ec]"
                      textClassName="text-brand-rust"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="modal-country"
                      className="block text-xs font-bold tracking-widest uppercase text-brand-rust mb-2"
                    >
                      Country
                    </label>
                    {countryLocked ? (
                      <StyledInput
                        id="modal-country"
                        name="country"
                        value={formData.country}
                        onChange={handleChange}
                        readOnly
                      />
                    ) : (
                      <CountrySelect
                        errorId="modal-error-country"
                        id="modal-country"
                        value={formData.country}
                        onChange={handleCountryPick}
                        error={!!fieldErrors.country}
                        className="w-full px-4 py-3 border text-sm text-brand-rust border-brand-tan/30 bg-[#f8f4ec] focus:outline-none focus:border-brand-terracotta transition-colors duration-200"
                        placeholder="Select country"
                      />
                    )}
                  </div>
                  {(fieldErrors.whatsapp || fieldErrors.country) && (
                    <div className="md:col-span-2 -mt-3">
                      <FieldError
                        id="modal-error-whatsapp"
                        message={fieldErrors.whatsapp}
                      />
                      <FieldError
                        id="modal-error-country"
                        message={fieldErrors.country}
                      />
                    </div>
                  )}
                </div>

                {/* Company + Category */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                  <div>
                    <label
                      htmlFor="modal-companyName"
                      className="block text-xs font-bold tracking-widest uppercase text-brand-rust mb-2"
                    >
                      Company Name
                    </label>
                    <StyledInput
                      id="modal-companyName"
                      name="companyName"
                      value={formData.companyName}
                      onChange={handleChange}
                      readOnly={isAuthenticated && !!fullProfile?.company}
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="modal-productCategory"
                      className="block text-xs font-bold tracking-widest uppercase text-brand-rust mb-2"
                    >
                      Product Category
                    </label>
                    <StyledInput
                      id="modal-productCategory"
                      name="productCategory"
                      placeholder="e.g. Cotton Suits, Kurtis"
                      value={formData.productCategory}
                      onChange={handleChange}
                    />
                  </div>
                </div>

                {/* State */}
                <div>
                  <label
                    htmlFor="modal-state"
                    className="block text-xs font-bold tracking-widest uppercase text-brand-rust mb-2"
                  >
                    State
                  </label>
                  <StyledInput
                    id="modal-state"
                    name="state"
                    value={formData.state}
                    onChange={handleChange}
                    onBlur={handleBlur}
                    maxLength={80}
                    placeholder="e.g. Rajasthan"
                    error={!!fieldErrors.state}
                    aria-describedby={
                      fieldErrors.state ? "modal-error-state" : undefined
                    }
                  />
                  <FieldError
                    id="modal-error-state"
                    message={fieldErrors.state}
                  />
                </div>

                {/* Quantity */}
                <div>
                  <label
                    htmlFor="modal-quantity"
                    className="block text-xs font-bold tracking-widest uppercase text-brand-rust mb-2"
                  >
                    Estimated Quantity{" "}
                    <span className="text-brand-terracotta">
                      (Min. 10 Pieces / 2 Sets)
                    </span>
                  </label>
                  <QuantityInput
                    id="modal-quantity"
                    name="quantity"
                    value={formData.quantity}
                    onChange={handleChange}
                    onBlur={handleBlur}
                    min={10}
                    error={!!fieldErrors.quantity}
                    errorId={
                      fieldErrors.quantity ? "modal-error-quantity" : undefined
                    }
                    success={
                      !!(
                        touchedFields.quantity &&
                        !fieldErrors.quantity &&
                        formData.quantity &&
                        parseInt(formData.quantity, 10) >= 10
                      )
                    }
                  />
                  <FieldError
                    id="modal-error-quantity"
                    message={fieldErrors.quantity}
                  />
                  {!fieldErrors.quantity && (
                    <p className="font-sans text-[11px] text-brand-tan mt-1.5">
                      Minimum wholesale order is 10 Pieces (2 Sets).
                    </p>
                  )}
                </div>

                {/* Message */}
                <div>
                  <label
                    htmlFor="modal-message"
                    className="block text-xs font-bold tracking-widest uppercase text-brand-rust mb-2"
                  >
                    Your Message *
                  </label>
                  <textarea
                    id="modal-message"
                    name="message"
                    value={formData.message}
                    onChange={handleChange}
                    onBlur={handleBlur}
                    required
                    aria-invalid={fieldErrors.message ? "true" : undefined}
                    aria-describedby={
                      fieldErrors.message ? "modal-error-message" : undefined
                    }
                    rows={4}
                    className={`w-full px-4 py-3 border text-sm text-brand-rust focus:outline-none transition-colors duration-200 resize-none ${fieldErrors.message ? "border-red-400 bg-red-50/30" : touchedFields.message && formData.message.trim() ? "border-green-400 bg-green-50/20" : "border-brand-tan/30 bg-[#f8f4ec] focus:border-brand-terracotta"}`}
                    placeholder="Describe your requirements, preferred fabrics, delivery timeline, etc."
                  />
                  <FieldError
                    id="modal-error-message"
                    message={fieldErrors.message}
                  />
                </div>

                {/* Product sample images — optional */}
                <SampleImageUpload images={sampleImages} disabled={loading} />

                <p className="my-3 text-xs leading-relaxed text-brand-coffee">We use these details to respond to your inquiry. <a href="/privacy" className="underline" target="_blank" rel="noopener noreferrer">Privacy policy</a></p>
                <button
                  type="submit"
                  disabled={loading}
                  className="w-full py-4 mt-2 bg-brand-rust text-white text-[11px] font-bold tracking-[0.25em] uppercase hover:bg-[#5C2E1F] transition-all disabled:opacity-50 disabled:cursor-not-allowed rounded-xl shadow-md"
                >
                  {loading ? "Sending..." : "Submit Inquiry"}
                </button>
              </form>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
