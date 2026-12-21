// FILE: client/src/app/dashboard/page.js

"use client";
import { formatPhone } from "@/utils/formatPhone";

import {
  useState,
  useEffect,
  useCallback,
  useRef,
  useLayoutEffect,
} from "react";

import { useAuth } from "@/hooks/useAuth";
import { useRouter } from "next/navigation";
import api, {
  deleteNotificationByInquiry,
  createPaymentSession,
} from "@/lib/api";
import { runPaymentFlow } from "@/lib/payFlow";
import PaymentModal from "@/components/payment/PaymentModal";
import WishlistPanel from "@/components/wishlist/WishlistPanel";
import Toast from "@/components/ui/Toast";
import ConfirmDialog from "@/components/ui/ConfirmDialog";
import PhoneInput from "@/components/ui/PhoneInput";
import { countryCodes } from "@/utils/countryCodes";
import SampleImageGallery from "@/components/ui/SampleImageGallery";

const Icon = {
  order: () => (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      className="w-5 h-5"
    >
      <path d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4" />
    </svg>
  ),
  inquiry: () => (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      className="w-5 h-5"
    >
      <path d="M8 10h.01M12 10h.01M16 10h.01M9 16H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-5l-5 5v-5z" />
    </svg>
  ),
  reply: () => (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      className="w-5 h-5"
    >
      <path d="M3 10h10a8 8 0 018 8v2M3 10l6 6m-6-6l6-6" />
    </svg>
  ),
  profile: () => (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      className="w-5 h-5"
    >
      <path d="M20 21v-2a4 4 0 00-4-4H8a4 4 0 00-4 4v2" />
      <circle cx="12" cy="7" r="4" />
    </svg>
  ),
  logout: () => (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      className="w-5 h-5"
    >
      <path d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" />
    </svg>
  ),
  bell: () => (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      className="w-5 h-5"
    >
      <path d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9" />
    </svg>
  ),
  send: () => (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      className="w-5 h-5"
    >
      <path d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8" />
    </svg>
  ),
  chevron: () => (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      className="w-4 h-4"
    >
      <path d="M9 18l6-6-6-6" />
    </svg>
  ),
  home: () => (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      className="w-5 h-5"
    >
      <path d="M3 9l9-7 9 7v11a2 2 0 01-2 2H5a2 2 0 01-2-2z" />
      <polyline points="9 22 9 12 15 12 15 22" />
    </svg>
  ),
  clock: () => (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      className="w-4 h-4"
    >
      <circle cx="12" cy="12" r="10" />
      <path d="M12 6v6l4 2" />
    </svg>
  ),
};

// ── Status Badge ──────────────────────────────────────────────────────────────
function StatusBadge({ status }) {
  const map = {
    pending: {
      label: "Pending",
      cls: "bg-amber-50 text-amber-700 border-amber-200",
    },
    contacted: {
      label: "In Review",
      cls: "bg-blue-50 text-blue-700 border-blue-200",
    },
    resolved: {
      label: "Resolved",
      cls: "bg-green-50 text-green-700 border-green-200",
    },
    confirmed: {
      label: "Confirmed",
      cls: "bg-blue-50 text-blue-700 border-blue-200",
    },
    processing: {
      label: "Processing",
      cls: "bg-purple-50 text-purple-700 border-purple-200",
    },
    shipped: {
      label: "Shipped",
      cls: "bg-indigo-50 text-indigo-700 border-indigo-200",
    },
    delivered: {
      label: "Delivered",
      cls: "bg-green-50 text-green-700 border-green-200",
    },
    cancelled: {
      label: "Cancelled",
      cls: "bg-red-50 text-red-700 border-red-200",
    },
  };

  const { label, cls } = map[status] || {
    label: status,
    cls: "bg-gray-50 text-gray-600 border-gray-200",
  };
  return (
    <span
      className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[10px] font-semibold tracking-widest uppercase border ${cls}`}
    >
      {label}
    </span>
  );
}

// ── Inquiry Card ──────────────────────────────────────────────────────────────
function InquiryCard({ inquiry, onReply, onSelect, isSelected }) {
  const hasReplies = inquiry.replies?.length > 0;
  const adminReplies =
    inquiry.replies?.filter((r) => r.role === "admin" || r.role === "staff") ||
    [];
  const lastReply = adminReplies[adminReplies.length - 1];

  return (
    <div
      onClick={() => onSelect(inquiry)}
      className={`cursor-pointer rounded-xl border transition-all duration-200 hover:shadow-md ${
        isSelected
          ? "border-brand-coffee shadow-md"
          : "border-brand-lightgold/60 hover:border-brand-coffee/40"
      } ${!inquiry.isViewedByUser && hasReplies ? "bg-brand-cream" : "bg-white"}`}
    >
      <div className="p-5">
        <div className="flex items-start justify-between gap-3 mb-3">
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 mb-1">
              {!inquiry.isViewedByUser && hasReplies && (
                <span className="w-2 h-2 rounded-full bg-brand-coffee flex-shrink-0 animate-pulse" />
              )}
              {/*  ADDED: Flex styling and mini-badge for the sidebar list */}
              <h3 className="font-sans font-semibold text-brand-african text-sm truncate flex items-center gap-2">
                {inquiry.productCategory ||
                  inquiry.productName ||
                  "General Inquiry"}

                {!inquiry.isViewedByUser && hasReplies && (
                  <span className="text-[8px] bg-brand-coffee text-white px-1.5 py-0.5 rounded-full font-sans font-bold tracking-[0.1em] shadow-sm flex-shrink-0">
                    NEW
                  </span>
                )}

                {inquiry.isAdminOnline && (
                  <span className="text-[8px] bg-green-100 border border-green-200 text-green-700 px-1.5 py-0.5 rounded-full inline-flex items-center gap-1 font-sans font-bold tracking-[0.1em] shadow-sm flex-shrink-0">
                    <span className="w-1 h-1 rounded-full bg-green-500 animate-pulse"></span>{" "}
                    ONLINE
                  </span>
                )}
              </h3>
            </div>
            <p className="font-sans text-xs text-brand-coffee/70 line-clamp-2">
              {inquiry.message}
            </p>
          </div>
          <div className="flex-shrink-0 flex flex-col items-end gap-2">
            <StatusBadge status={inquiry.status} />
            {adminReplies.length > 0 && (
              <span className="font-sans text-[10px] text-brand-coffee font-semibold bg-brand-coffee/10 px-2 py-0.5 rounded-full">
                {adminReplies.length}{" "}
                {adminReplies.length === 1 ? "reply" : "replies"}
              </span>
            )}
          </div>
        </div>

        {lastReply && (
          <div className="mt-3 pt-3 border-t border-brand-lightgold/50">
            <p className="font-sans text-[11px] text-brand-coffee/60 mb-1 uppercase tracking-wider">
              Latest reply
            </p>
            <p className="font-sans text-xs text-brand-african line-clamp-2 italic">
              "{lastReply.message}"
            </p>
          </div>
        )}

        <div className="flex items-center gap-1 mt-3 text-brand-coffee/50">
          <Icon.clock />
          <span className="font-sans text-[11px]">
            {new Date(inquiry.createdAt).toLocaleDateString("en-IN", {
              day: "numeric",
              month: "short",
              year: "numeric",
            })}
          </span>
        </div>
      </div>
    </div>
  );
}

// ── Inquiry Detail Panel ──────────────────────────────────────────────────────

function InquiryDetail({ inquiry, token, onClose, onRefresh }) {
  const [replyMsg, setReplyMsg] = useState("");
  const [sending, setSending] = useState(false);
  const router = useRouter();

  // Ref for the scrollable messages container
  const chatContainerRef = useRef(null);
  const messagesEndRef = useRef(null);

  const allMessages = [
    {
      role: "customer",

      message: inquiry.message,
      sampleImages: inquiry.sampleImages,
      createdAt: inquiry.createdAt,
      name: inquiry.name,
    },
    ...(inquiry.replies || []),
  ].sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));

  //  TASK 1: useLayoutEffect — robust scroll, fires after DOM paint, no setTimeout
  useLayoutEffect(() => {
    if (chatContainerRef.current) {
      chatContainerRef.current.scrollTop =
        chatContainerRef.current.scrollHeight;
    }
  }, [allMessages.length]);

  //  TASK 1: Scroll on inquiry switch (when user clicks a different inquiry card)
  useLayoutEffect(() => {
    if (inquiry && chatContainerRef.current) {
      chatContainerRef.current.scrollTop =
        chatContainerRef.current.scrollHeight;
    }
  }, [inquiry?._id]);

  const handleSend = async () => {
    if (!replyMsg.trim()) return;
    setSending(true);
    try {
      await api.post(
        `/inquiry/${inquiry._id}/reply`,
        { message: replyMsg.trim() },
        { headers: { Authorization: `Bearer ${token}` } },
      );
      setReplyMsg("");
      onRefresh();
    } catch (err) {
      // console.error("Reply failed", err);
    } finally {
      setSending(false);
    }
  };

  useEffect(() => {
    if (inquiry && !inquiry.isViewedByUser) {
      api
        .patch(
          `/inquiry/${inquiry._id}/viewed`,
          {},
          { headers: { Authorization: `Bearer ${token}` } },
        )
        .catch(() => {});
      deleteNotificationByInquiry(token, inquiry._id)
        .then(() => onRefresh())
        .catch(() => {});
    }
  }, [inquiry?._id, token]);

  return (
    <div className="bg-white rounded-xl border border-brand-lightgold/60 flex flex-col h-[550px] max-h-[75vh]">
      {/* Header — same as before, no changes */}
      <div className="px-6 py-4 border-b border-brand-lightgold/50 flex items-center justify-between">
        <div>
          {/*  ADDED: Added flex classes to position the badge next to the title */}
          <h3 className="font-display text-lg text-brand-african flex items-center flex-wrap gap-3">
            {inquiry.productCategory ||
              inquiry.productName ||
              "General Inquiry"}

            {/*  ADDED: The specific Support Online Badge you requested */}
            {inquiry.isAdminOnline && (
              <span className="text-[10px] bg-green-100 border border-green-200 text-green-700 px-2.5 py-1 rounded-full inline-flex items-center gap-1.5 font-sans font-bold tracking-[0.1em] shadow-sm">
                <span className="w-1.5 h-1.5 rounded-full bg-green-500 animate-pulse"></span>{" "}
                SUPPORT ONLINE
              </span>
            )}
          </h3>
          <div className="flex items-center gap-3 mt-1">
            <StatusBadge status={inquiry.status} />
            <span className="font-sans text-[11px] text-brand-coffee/50">
              {new Date(inquiry.createdAt).toLocaleDateString("en-IN", {
                day: "numeric",
                month: "long",
                year: "numeric",
              })}
            </span>
          </div>
        </div>
        <div className="flex items-center gap-4">
          <button
            onClick={() => router.push(`/my-inquiries/${inquiry._id}`)}
            aria-label="Maximize inquiry details"
            title="Open in full page"
            className="text-brand-coffee/40 hover:text-brand-gold transition-colors"
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              className="w-5 h-5"
            >
              <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
            </svg>
          </button>
          <button
            onClick={onClose}
            aria-label="Close inquiry details"
            title="Close details"
            className="text-brand-coffee/40 hover:text-red-500 transition-colors"
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              className="w-5 h-5"
            >
              <path d="M18 6L6 18M6 6l12 12" />
            </svg>
          </button>
        </div>
      </div>

      {/* Details strip */}
      <div className="px-6 py-3 bg-brand-cream/50 border-b border-brand-lightgold/30 grid grid-cols-2 gap-2 text-xs font-sans flex-shrink-0">
        <span>
          <span className="text-brand-coffee/50 uppercase tracking-wider text-[10px]">
            Qty:{" "}
          </span>
          <span className="text-brand-african font-semibold">
            {inquiry.quantity} pcs
          </span>
        </span>
        <span>
          <span className="text-brand-coffee/50 uppercase tracking-wider text-[10px]">
            Budget:{" "}
          </span>
          <span className="text-brand-african font-semibold">
            {inquiry.budgetRange || "Not specified"}
          </span>
        </span>
        <span>
          <span className="text-brand-coffee/50 uppercase tracking-wider text-[10px]">
            Country:{" "}
          </span>
          <span className="text-brand-african font-semibold">
            {inquiry.country}
          </span>
        </span>
        <span>
          <span className="text-brand-coffee/50 uppercase tracking-wider text-[10px]">
            WhatsApp:{" "}
          </span>
          <span className="text-brand-african font-semibold">
            {formatPhone(inquiry.whatsapp)}{" "}
          </span>
        </span>
      </div>

      {/*  TASK 1: chatContainerRef attached here */}
      <div
        ref={chatContainerRef}
        className="flex-1 overflow-y-auto px-6 py-4 space-y-4 bg-brand-cream"
      >
        {allMessages.map((msg, idx) => {
          const isAdmin = msg.role === "admin" || msg.role === "staff";
          return (
            <div
              key={idx}
              className={`flex ${isAdmin ? "justify-start" : "justify-end"}`}
            >
              <div
                className={`max-w-[85%] px-4 py-3 rounded-2xl font-sans text-sm ${
                  isAdmin
                    ? "bg-white border border-brand-lightgold/60 text-brand-african rounded-tl-sm"
                    : "bg-brand-coffee text-white rounded-tr-sm"
                }`}
              >
                <p className="text-[10px] uppercase tracking-wider opacity-50 mb-1">
                  {isAdmin ? "Sanwariyas Team" : "You"}
                </p>
                <p className="whitespace-pre-wrap leading-relaxed">
                  {msg.message}
                </p>

                {msg.sampleImages?.length > 0 && (
                  <SampleImageGallery
                    images={msg.sampleImages}
                    size="sm"
                    className="mt-3"
                  />
                )}

                <p className="text-[10px] opacity-40 mt-1.5 text-right">
                  {new Date(msg.createdAt).toLocaleDateString("en-IN", {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                </p>
              </div>
            </div>
          );
        })}
        {/* Sentinel */}
        <div ref={messagesEndRef} />
      </div>

      {/* Reply input */}
      <div className="px-6 py-4 border-t border-brand-lightgold/40 bg-white flex-shrink-0">
        <div className="flex gap-3">
          <textarea
            value={replyMsg}
            onChange={(e) => setReplyMsg(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                handleSend();
              }
            }}
            placeholder="Type your message... (Enter to send)"
            rows={2}
            className="flex-1 p-3 border border-brand-lightgold/60 rounded-xl focus:outline-none focus:border-brand-coffee font-sans text-sm resize-none"
          />
          <button
            onClick={handleSend}
            disabled={sending || !replyMsg.trim()}
            className="px-4 py-2 bg-brand-coffee text-white rounded-xl hover:bg-brand-african disabled:opacity-40 transition-colors flex-shrink-0 self-end"
          >
            <Icon.send />
          </button>
        </div>
      </div>
    </div>
  );
}

// Countries that own the (locked) phone number's dial code, e.g. 918229868864 -> ["India"].
const countriesForPhone = (phone) => {
  const digits = String(phone || "").replace(/\D/g, "");
  if (!digits) return [];
  let best = "";
  for (const c of countryCodes) {
    const d = String(c.code || "").replace(/\D/g, "");
    if (d && digits.startsWith(d) && d.length > best.length) best = d;
  }
  if (!best) return [];
  return countryCodes
    .filter((c) => String(c.code || "").replace(/\D/g, "") === best)
    .map((c) => c.name);
};

// Payment state of an order: Paid / Payment pending / Payment failed
function PaymentBadge({ paymentStatus }) {
  const map = {
    paid: { label: "Paid", cls: "bg-green-50 text-green-700 border-green-200" },
    pending: {
      label: "Payment pending",
      cls: "bg-amber-50 text-amber-700 border-amber-200",
    },
    failed: {
      label: "Payment failed",
      cls: "bg-red-50 text-red-700 border-red-200",
    },
  };
  const { label, cls } = map[paymentStatus] || map.pending;
  return (
    <span
      className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[10px] font-semibold tracking-widest uppercase border ${cls}`}
    >
      {label}
    </span>
  );
}

// ── Main Dashboard ────────────────────────────────────────────────────────────
export default function UserDashboard() {
  const { token, user, isAuthenticated, authChecking, logout } = useAuth();
  const router = useRouter();

  const [activeTab, setActiveTab] = useState("inquiries"); // Temporary default tab  is  the  inquiries

  const [inquiries, setInquiries] = useState([]);
  const [orders, setOrders] = useState([]);
  const [ordersLoading, setOrdersLoading] = useState(false);
  const [ordersError, setOrdersError] = useState("");
  const [retryingOrderId, setRetryingOrderId] = useState(null);
  const [loading, setLoading] = useState(false);
  const [selectedInquiry, setSelectedInquiry] = useState(null);
  const [toast, setToast] = useState({
    isVisible: false,
    message: "",
    type: "success",
  });
  const [sidebarOpen, setSidebarOpen] = useState(false);

  // ── Profile States ──
  const [isEditingProfile, setIsEditingProfile] = useState(false);
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileData, setProfileData] = useState({
    name: "",
    phone: "",
    company: "",
    country: "",
  });

  // ── Delete Account States ──
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  const showToast = (message, type = "success") =>
    setToast({ isVisible: true, message, type });
  const hideToast = () => setToast((t) => ({ ...t, isVisible: false }));

  useEffect(() => {
    if (!authChecking && !isAuthenticated) router.replace("/login");
  }, [authChecking, isAuthenticated, router]);

  const loadOrders = useCallback(async () => {
    if (!token) return;
    setOrdersLoading(true);
    setOrdersError("");
    try {
      const res = await api.get("/orders/my-orders", {
        headers: { Authorization: `Bearer ${token}` },
      });
      setOrders(res.data.orders || []);
    } catch (err) {
      // Show the failure (and a Retry button) instead of a misleading "No orders yet".
      setOrdersError(
        err.response?.data?.message ||
          "Could not load your orders. Please try again.",
      );
    } finally {
      setOrdersLoading(false);
    }
  }, [token]);

  // Retry a failed / unpaid payment using the existing server retry logic.
  const [pay, setPay] = useState(null);

  const handleRetryPayment = async (order) => {
    if (retryingOrderId) return;
    setRetryingOrderId(order._id);
    try {
      const { paymentSessionId } = await createPaymentSession(token, order._id);
      setPay({ status: "opening" });
      const final = await runPaymentFlow({
        token,
        orderId: order._id,
        paymentSessionId,
        onUpdate: setPay,
      });
      if (final === "paid") {
        showToast("Payment received. Check your order for admin confirmation.", "success");
        setPay(null);
        loadOrders();
      }
    } catch (err) {
      if (err.response?.data?.paymentStatus === "paid") {
        showToast("This order is already paid.", "success");
        loadOrders();
      } else {
        showToast(
          err.response?.data?.message ||
            "Could not start payment right now. Please try again.",
          "error",
        );
      }
      setRetryingOrderId(null);
    }
  };

  const loadInquiries = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    try {
      const res = await api.get("/inquiry/my-inquiries", {
        headers: { Authorization: `Bearer ${token}` },
      });
      setInquiries(res.data.inquiries || []);
    } catch (err) {
      showToast("Failed to load inquiries.", "error");
    } finally {
      setLoading(false);
    }
  }, [token]);

  const silentRefreshInquiries = useCallback(async () => {
    if (!token) return;
    try {
      const res = await api.get("/inquiry/my-inquiries", {
        headers: { Authorization: `Bearer ${token}` },
      });
      setInquiries(res.data.inquiries || []);

      setSelectedInquiry((prev) => {
        if (!prev) return null;
        const fresh = (res.data.inquiries || []).find(
          (i) => i._id === prev._id,
        );
        return fresh || prev;
      });
    } catch (err) {}
  }, [token]);

  // Open the tab named in the URL (e.g. /dashboard?tab=orders from the menu link).
  useEffect(() => {
    const tab = new URLSearchParams(window.location.search).get("tab");
    if (
      tab === "orders" ||
      tab === "profile" ||
      tab === "inquiries" ||
      tab === "wishlist"
    ) {
      setActiveTab(tab);
    }
  }, []);

  // Always show fresh order/payment status when the Orders tab is opened.
  useEffect(() => {
    if (activeTab === "orders" && token) loadOrders();
  }, [activeTab, token, loadOrders]);

  useEffect(() => {
    if (token) {
      loadInquiries();
      loadOrders();

      // NEW: Listen to global sync
      window.addEventListener("global_60s_sync", silentRefreshInquiries);

      return () =>
        window.removeEventListener("global_60s_sync", silentRefreshInquiries);
    }
  }, [token, loadInquiries, silentRefreshInquiries]);

  // Fetch Profile Data from DB
  const fetchProfile = useCallback(async () => {
    if (!token) return;
    setProfileLoading(true);
    try {
      const res = await api.get("/auth/me", {
        headers: { Authorization: `Bearer ${token}` },
      });
      const userData = res.data.user || res.data.data || res.data;
      setProfileData({
        name: userData.name || user?.name || "",
        phone: userData.phone || "",
        company: userData.company || "",
        country: userData.country || "",
      });
    } catch (err) {
      // console.error("Failed to fetch profile details", err);

      setProfileData({
        name: user?.name || "",
        phone: user?.phone || "",
        company: user?.company || "",
        country: user?.country || "",
      });
    } finally {
      setProfileLoading(false);
    }
  }, [token, user]);

  useEffect(() => {
    if (activeTab === "profile" && token) {
      fetchProfile();
    }
  }, [activeTab, token, fetchProfile]);

  // Update Profile Data
  const handleUpdateProfile = async (e) => {
    e.preventDefault();
    setProfileLoading(true);
    try {
      const allowedCountries = countriesForPhone(profileData.phone);
      const payload = {
        ...profileData,
        country:
          allowedCountries.length === 1
            ? allowedCountries[0]
            : profileData.country,
      };
      await api.put("/auth/profile", payload, {
        headers: { Authorization: `Bearer ${token}` },
      });
      showToast("Profile updated successfully!", "success");
      setIsEditingProfile(false);
      fetchProfile();
    } catch (err) {
      showToast(
        err.response?.data?.message || "Failed to update profile.",
        "error",
      );
    } finally {
      setProfileLoading(false);
    }
  };

  const handleLogout = () => setShowLogoutConfirm(true);

  const confirmLogout = () => {
    setShowLogoutConfirm(false);
    logout();
    router.replace("/login");
  };

  //  Account Deletion Function
  const handleDeleteAccount = async () => {
    setIsDeleting(true);
    try {
      const res = await api.delete("/auth/delete-account", {
        headers: { Authorization: `Bearer ${token}` },
      });
      showToast(res.data.message || "Account deleted successfully.", "success");
      setShowDeleteModal(false);

      // Auto logout and redirect after successful deletion
      setTimeout(() => {
        logout();
        router.replace("/");
      }, 2000);
    } catch (err) {
      showToast(
        err.response?.data?.message || "Failed to delete account.",
        "error",
      );
      setIsDeleting(false);
      setShowDeleteModal(false);
    }
  };

  const unreadCount = inquiries.filter(
    (i) =>
      !i.isViewedByUser &&
      i.replies?.some((r) => r.role === "admin" || r.role === "staff"),
  ).length;
  const pendingCount = inquiries.filter((i) => i.status === "pending").length;
  const resolvedCount = inquiries.filter((i) => i.status === "resolved").length;

  const navItems = [
    { key: "profile", label: "My Profile", icon: <Icon.profile /> },
    {
      key: "inquiries",
      label: "My Inquiries",
      icon: <Icon.inquiry />,
      badge: unreadCount,
    },
    { key: "orders", label: "My Orders", icon: <Icon.order /> },
    { key: "wishlist", label: "Wishlist", icon: <Icon.order /> },
  ];

  if (authChecking) {
    return (
      <div className="min-h-screen bg-brand-cream flex items-center justify-center">
        <p className="font-sans text-xs tracking-[0.3em] uppercase text-brand-coffee/50">
          Loading...
        </p>
      </div>
    );
  }

  const inputCls =
    "w-full px-4 py-2.5 border border-brand-lightgold/60 rounded-lg font-sans text-sm text-brand-african placeholder-brand-coffee/50 focus:outline-none focus:border-brand-coffee transition-colors bg-brand-cream/50";
  const labelCls =
    "block font-sans text-[11px] tracking-[0.2em] uppercase text-brand-coffee mb-2 font-semibold";

  return (
    <>
      {/*  SEO FIX: Injected NoIndex tag and Metadata for Private Dashboard Route */}
      <PaymentModal state={pay} orderId={null} onClose={() => setPay(null)} />

      <ConfirmDialog
        open={showLogoutConfirm}
        title="Log out?"
        message="Are you sure you want to log out of your account?"
        confirmLabel="Log out"
        cancelLabel="Stay logged in"
        onConfirm={confirmLogout}
        onCancel={() => setShowLogoutConfirm(false)}
      />
      <Toast
        isVisible={toast.isVisible}
        message={toast.message}
        type={toast.type}
        onClose={hideToast}
      />

      {/*  DELETION CONFIRMATION MODAL */}
      {showDeleteModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-brand-african/55 backdrop-blur-sm p-4 sw-fade-in">
          <div className="sw-modal border border-brand-lightgold p-6 max-w-md w-full">
            <h3 className="font-display text-xl text-red-600 mb-2">
              Delete Account?
            </h3>
            <p className="font-sans text-sm text-brand-coffee mb-6 leading-relaxed">
              Are you completely sure? This action is permanent. All your
              personal data and wholesale inquiries will be deleted and cannot
              be recovered.
            </p>
            <div className="flex gap-3 justify-end">
              <button
                onClick={() => setShowDeleteModal(false)}
                disabled={isDeleting}
                className="px-5 py-2 font-sans text-xs tracking-widest uppercase text-brand-african border border-brand-lightgold rounded-lg hover:bg-brand-cream transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={handleDeleteAccount}
                disabled={isDeleting}
                className="px-5 py-2 font-sans text-xs tracking-widest uppercase bg-red-600 text-white rounded-lg hover:bg-red-700 transition-colors disabled:opacity-50"
              >
                {isDeleting ? "Deleting..." : "Yes, Delete Permanently"}
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="sw-page min-h-screen">
        {/* Top bar */}
        <div className="bg-white border-b border-brand-lightgold/60 sticky top-[83px] z-30 shadow-sm">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between">
            <div className="flex items-center gap-4">
              {/*  SEO FIX: Descriptive aria-label for accessibility */}
              <button
                onClick={() => setSidebarOpen((o) => !o)}
                aria-label="Toggle Dashboard Sidebar Navigation"
                title="Open Sidebar"
                className="lg:hidden text-brand-coffee p-1"
              >
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  className="w-5 h-5"
                >
                  <path d="M4 6h16M4 12h16M4 18h16" />
                </svg>
              </button>
              <div>
                <p className="font-sans text-[10px] tracking-[0.4em] uppercase text-brand-gold">
                  Sanwariyas
                </p>
                <p className="font-display text-sm text-brand-african">
                  My Account
                </p>
              </div>
            </div>
            <div className="flex items-center gap-4">
              {unreadCount > 0 && (
                <button
                  onClick={() => setActiveTab("inquiries")}
                  aria-label={`You have ${unreadCount} unread inquiries`}
                  className="relative text-brand-coffee hover:text-brand-african transition-colors"
                  title={`You have unread replies in ${unreadCount} inquiry topic(s)`}
                >
                  <Icon.bell />
                  <span className="absolute -top-1.5 -right-1.5 w-4 h-4 bg-brand-coffee text-white text-[9px] font-bold rounded-full flex items-center justify-center">
                    {unreadCount}
                  </span>
                </button>
              )}
              {/*  SEO FIX: Added titles for accessibility */}
              <button
                onClick={() => router.push("/")}
                aria-label="Return to SANWARIYAS Home"
                title="Return to Homepage"
                className="text-brand-coffee hover:text-brand-african transition-colors"
              >
                <Icon.home />
              </button>
              <div
                className="w-8 h-8 rounded-full bg-brand-coffee flex items-center justify-center"
                title="User Profile"
              >
                <span className="font-sans text-white text-xs font-semibold">
                  {user?.name?.[0]?.toUpperCase() || "U"}
                </span>
              </div>
            </div>
          </div>
        </div>

        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 flex gap-6">
          {/* Sidebar */}
          <aside
            className={`
            fixed top-[83px] bottom-0 left-0 z-40 w-64 overflow-y-auto bg-white border-r border-brand-lightgold/60 transform transition-transform lg:static lg:overflow-visible lg:translate-x-0 lg:h-auto lg:z-auto
            ${sidebarOpen ? "translate-x-0" : "-translate-x-full"}
          `}
          >
            {/* User info */}
            <div className="p-6 border-b border-brand-lightgold/40">
              <div className="flex items-center gap-3">
                <div className="w-12 h-12 rounded-full bg-gradient-to-br from-brand-gold to-brand-coffee flex items-center justify-center flex-shrink-0">
                  <span className="font-display text-white text-lg">
                    {user?.name?.[0]?.toUpperCase() || "U"}
                  </span>
                </div>
                <div className="min-w-0">
                  <p className="font-sans text-sm font-semibold text-brand-african truncate">
                    {user?.name || "Customer"}
                  </p>
                  <p className="font-sans text-[11px] text-brand-coffee/60 truncate">
                    {user?.email || ""}
                  </p>
                </div>
              </div>

              {/* Quick stats */}
              <div className="mt-4 grid grid-cols-3 gap-2">
                {[
                  { label: "Total", value: inquiries.length },
                  { label: "Pending", value: pendingCount },
                  { label: "Done", value: resolvedCount },
                ].map((s) => (
                  <div
                    key={s.label}
                    className="text-center bg-brand-cream rounded-lg py-2"
                  >
                    <p className="font-display text-lg text-brand-african">
                      {s.value}
                    </p>
                    <p className="font-sans text-[10px] text-brand-coffee/50 uppercase tracking-wider">
                      {s.label}
                    </p>
                  </div>
                ))}
              </div>
            </div>

            {/* Nav */}
            <nav className="p-4 space-y-1">
              {navItems.map((item) => (
                <button
                  key={item.key}
                  onClick={() => {
                    setActiveTab(item.key);
                    setSidebarOpen(false);
                  }}
                  className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl font-sans text-sm transition-all duration-150 ${
                    activeTab === item.key
                      ? "bg-brand-coffee text-white shadow-sm"
                      : "text-brand-coffee hover:bg-brand-cream hover:text-brand-african"
                  }`}
                >
                  <span
                    className={
                      activeTab === item.key ? "text-white" : "text-brand-gold"
                    }
                  >
                    {item.icon}
                  </span>
                  <span className="flex-1 text-left">{item.label}</span>
                  {item.badge > 0 && (
                    <span className="w-5 h-5 bg-white text-brand-coffee text-[10px] font-bold rounded-full flex items-center justify-center">
                      {item.badge}
                    </span>
                  )}
                </button>
              ))}
            </nav>

            {/* Logout */}
            <div className="p-4 border-t border-brand-lightgold/40 absolute bottom-0 w-full lg:static">
              {/*  SEO FIX: Descriptive title attribute */}
              <button
                onClick={handleLogout}
                title="Securely log out of your wholesale account"
                className="w-full flex items-center gap-3 px-4 py-3 rounded-xl font-sans text-sm text-red-600 hover:bg-red-50 transition-colors"
              >
                <Icon.logout />
                Sign Out
              </button>
            </div>
          </aside>

          {/* Overlay for mobile */}
          {sidebarOpen && (
            <div
              className="fixed inset-0 bg-black/30 z-30 lg:hidden"
              onClick={() => setSidebarOpen(false)}
            />
          )}

          {/* Main content */}
          <main className="flex-1 min-w-0">
            {activeTab === "wishlist" && (
              <section aria-label="Wishlist">
                <h2
                  className="font-display text-2xl text-brand-african"
                  style={{ marginBottom: 16 }}
                >
                  My Wishlist
                </h2>
                <WishlistPanel />
              </section>
            )}

            {activeTab === "orders" && (
              <div>
                <div className="flex items-center justify-between mb-6">
                  <div>
                    <h1 className="font-display text-2xl text-brand-african">
                      My Orders
                    </h1>
                    <p className="font-sans text-xs text-brand-coffee/60 mt-0.5">
                      {orders.length} total orders
                    </p>
                  </div>
                  <button
                    onClick={() => router.push("/products")}
                    className="sw-btn sw-btn--primary"
                  >
                    Browse Catalog
                  </button>
                </div>

                {ordersLoading ? (
                  <div className="space-y-3">
                    {[1, 2, 3].map((i) => (
                      <div key={i} className="h-28 sw-skeleton" />
                    ))}
                  </div>
                ) : ordersError ? (
                  <div className="bg-red-50 border border-red-200 rounded-xl p-6 text-center">
                    <p className="font-sans text-sm text-red-700 mb-3">
                      {ordersError}
                    </p>
                    <button
                      type="button"
                      onClick={loadOrders}
                      className="font-sans text-xs tracking-[0.2em] uppercase bg-brand-coffee text-white px-5 py-2.5 rounded-lg hover:bg-brand-african transition-colors"
                    >
                      Try again
                    </button>
                  </div>
                ) : orders.length === 0 ? (
                  <div className="sw-empty sw-fade-in">
                    <div className="w-16 h-16 rounded-full bg-brand-cream flex items-center justify-center mx-auto mb-4 text-brand-gold">
                      <Icon.order />
                    </div>
                    <h3 className="font-display text-xl text-brand-african mb-2">
                      No orders yet.
                    </h3>
                    <p className="font-sans text-sm text-brand-coffee/60 mb-6">
                      You haven't placed any wholesale orders yet.
                    </p>
                    <button
                      onClick={() => router.push("/products")}
                      className="sw-btn sw-btn--primary"
                    >
                      Start Shopping
                    </button>
                  </div>
                ) : (
                  <div className="grid gap-4 grid-cols-1 md:grid-cols-2">
                    {orders.map((order) => (
                      <div
                        key={order._id}
                        className="bg-white rounded-xl border border-brand-lightgold/60 p-5 hover:shadow-md transition-all hover:border-brand-coffee/40 flex flex-col justify-between"
                      >
                        <div>
                          <div className="flex justify-between items-start mb-3">
                            <div>
                              <h3 className="font-sans font-bold text-brand-african text-base">
                                {order.orderNumber}
                              </h3>
                              <p className="font-sans text-[11px] text-brand-coffee/60 mt-1 uppercase tracking-wider">
                                {new Date(order.createdAt).toLocaleDateString(
                                  "en-IN",
                                  {
                                    day: "numeric",
                                    month: "short",
                                    year: "numeric",
                                  },
                                )}
                              </p>
                            </div>
                            {order.status === "pending" && order.paymentStatus === "paid"
                              ? <span className="text-sm font-medium text-brand-rust">Awaiting admin confirmation</span>
                              : <StatusBadge status={order.status} />}
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 mt-2">
                          <PaymentBadge paymentStatus={order.paymentStatus} />
                          <span className="font-sans text-[11px] text-brand-coffee/70">
                            {order.totalPieces} pieces
                          </span>
                        </div>
                        <div className="flex justify-between items-end gap-3 mt-4 pt-4 border-t border-brand-lightgold/30">
                          <div>
                            <p className="font-sans text-[10px] uppercase tracking-widest text-brand-coffee/50">
                              Amount Payable
                            </p>
                            <p className="font-display text-lg text-brand-african font-bold mt-0.5">
                              ₹{order.totalAmount?.toLocaleString("en-IN")}
                            </p>
                          </div>
                          <div className="flex flex-wrap justify-end gap-2">
                            {order.paymentStatus !== "paid" &&
                              order.status !== "cancelled" && (
                                <button
                                  type="button"
                                  onClick={() => handleRetryPayment(order)}
                                  disabled={retryingOrderId === order._id}
                                  className="font-sans text-[10px] tracking-widest uppercase text-white bg-brand-african px-3 py-1.5 rounded-md hover:bg-brand-african transition-colors disabled:opacity-50"
                                >
                                  {retryingOrderId === order._id
                                    ? "Opening..."
                                    : order.paymentStatus === "failed"
                                      ? "Retry payment"
                                      : "Pay now"}
                                </button>
                              )}
                            <button
                              type="button"
                              onClick={() =>
                                router.push(`/my-orders/${order._id}`)
                              }
                              className="font-sans text-[10px] tracking-widest uppercase text-brand-coffee border border-brand-coffee/30 px-3 py-1.5 rounded-md hover:bg-brand-cream transition-colors"
                            >
                              {order.paymentStatus === "paid"
                                ? "View / Invoice"
                                : "View Details"}
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Inquiries Tab */}
            {activeTab === "inquiries" && (
              <div>
                <div className="flex items-center justify-between mb-6">
                  <div>
                    <h1 className="font-display text-2xl text-brand-african">
                      My Inquiries
                    </h1>
                    <p className="font-sans text-xs text-brand-coffee/60 mt-0.5">
                      {inquiries.length} total · {unreadCount} unread{" "}
                      {unreadCount > 0 ? "🔔" : ""}
                    </p>
                  </div>
                  {/*  SEO FIX: Descriptive title attribute */}
                  <button
                    onClick={() => router.push("/contact")}
                    title="Submit a new B2B Wholesale Inquiry"
                    className="sw-btn sw-btn--primary"
                  >
                    + New Inquiry
                  </button>
                </div>

                {loading ? (
                  <div className="space-y-3">
                    {[1, 2, 3].map((i) => (
                      <div key={i} className="h-28 sw-skeleton" />
                    ))}
                  </div>
                ) : inquiries.length === 0 ? (
                  <div className="sw-empty sw-fade-in">
                    <div className="w-16 h-16 rounded-full bg-brand-cream flex items-center justify-center mx-auto mb-4">
                      <Icon.inquiry />
                    </div>
                    <h3 className="font-display text-xl text-brand-african mb-2">
                      No inquiries yet.
                    </h3>
                    <p className="font-sans text-sm text-brand-coffee/60 mb-6">
                      Submit your first wholesale inquiry to get started.
                    </p>
                    <button
                      onClick={() => router.push("/contact")}
                      title="Submit a new B2B Wholesale Inquiry"
                      className="sw-btn sw-btn--primary"
                    >
                      Submit Inquiry
                    </button>
                  </div>
                ) : (
                  <div
                    className={`grid gap-4 ${selectedInquiry ? "lg:grid-cols-2" : "grid-cols-1"}`}
                  >
                    <div className="space-y-3">
                      {inquiries.map((inq) => (
                        <InquiryCard
                          key={inq._id}
                          inquiry={inq}
                          onSelect={(i) =>
                            setSelectedInquiry((prev) =>
                              prev?._id === i._id ? null : i,
                            )
                          }
                          isSelected={selectedInquiry?._id === inq._id}
                          onReply={() => {}}
                        />
                      ))}
                    </div>

                    {selectedInquiry && (
                      <div className="sticky top-24">
                        <InquiryDetail
                          inquiry={selectedInquiry}
                          token={token}
                          onClose={() => setSelectedInquiry(null)}
                          onRefresh={() => {
                            loadInquiries();
                            api
                              .get("/inquiry/my-inquiries", {
                                headers: { Authorization: `Bearer ${token}` },
                              })
                              .then((r) => {
                                const fresh = (r.data.inquiries || []).find(
                                  (i) => i._id === selectedInquiry._id,
                                );
                                if (fresh) setSelectedInquiry(fresh);
                              })
                              .catch(() => {});
                          }}
                        />
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Profile Tab */}
            {activeTab === "profile" && (
              <div>
                <div className="flex items-center justify-between mb-6">
                  <h1 className="font-display text-2xl text-brand-african">
                    My Profile
                  </h1>
                  <div className="flex items-center gap-3">
                    <a
                      href="/account/security"
                      className="font-sans text-xs tracking-[0.2em] uppercase border border-brand-coffee text-brand-coffee px-5 py-2.5 hover:bg-brand-coffee hover:text-white transition-colors rounded-lg"
                    >
                      Account Security
                    </a>
                    {!isEditingProfile && (
                      <button
                        onClick={() => setIsEditingProfile(true)}
                        className="sw-btn sw-btn--primary"
                      >
                        Edit Profile
                      </button>
                    )}
                  </div>
                </div>

                <div className="bg-white rounded-xl border border-brand-lightgold/60 p-6 md:p-8">
                  {profileLoading ? (
                    <div className="animate-pulse space-y-4">
                      <div className="h-10 w-full sw-skeleton"></div>
                      <div className="h-10 w-full sw-skeleton"></div>
                      <div className="h-10 w-full sw-skeleton"></div>
                    </div>
                  ) : isEditingProfile ? (
                    <form onSubmit={handleUpdateProfile} className="space-y-5">
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                        <div>
                          <label className={labelCls}>Full Name *</label>
                          <input
                            type="text"
                            value={profileData.name}
                            onChange={(e) =>
                              setProfileData({
                                ...profileData,
                                name: e.target.value,
                              })
                            }
                            className={inputCls}
                            required
                          />
                        </div>

                        <div>
                          <label className={labelCls}>Email Address</label>
                          <input
                            type="email"
                            value={user?.email || ""}
                            disabled
                            className="w-full px-4 py-2.5 border border-brand-lightgold/60 rounded-lg font-sans text-sm text-brand-african bg-brand-cream/50 opacity-60 cursor-not-allowed outline-none"
                          />
                        </div>

                        <div>
                          <label className={labelCls}>Phone Number</label>
                          <PhoneInput
                            value={profileData.phone}
                            onChange={() => {}}
                            disabled
                            readOnly
                            className="flex items-stretch w-full border border-brand-lightgold/60 rounded-lg overflow-hidden bg-brand-cream/50 text-sm opacity-60 cursor-not-allowed outline-none"
                            textClassName="text-brand-african"
                            verticalPadding="py-2.5"
                          />
                          <p className="mt-1.5 font-sans text-[11px] text-brand-coffee italic">
                            Phone number is locked for security. Contact support
                            to change it.
                          </p>
                        </div>

                        <div>
                          <label className={labelCls}>Company / Boutique</label>
                          <input
                            type="text"
                            value={profileData.company}
                            onChange={(e) =>
                              setProfileData({
                                ...profileData,
                                company: e.target.value,
                              })
                            }
                            placeholder="Your Business Name"
                            className={inputCls}
                          />
                        </div>
                        {/* <div className="md:col-span-2">
                          <label className={labelCls}>Country</label>
                          <input
                            type="text"
                            value={profileData.country}
                            onChange={(e) =>
                              setProfileData({
                                ...profileData,
                                country: e.target.value,
                              })
                            }
                            placeholder="e.g. United States, India, UK"
                            className={inputCls}
                          />
                        </div> */}

                        <div className="md:col-span-2">
                          <label className={labelCls}>Country</label>
                          {(() => {
                            const allowed = countriesForPhone(
                              profileData.phone,
                            );
                            if (allowed.length === 1) {
                              return (
                                <>
                                  <input
                                    type="text"
                                    value={allowed[0]}
                                    disabled
                                    readOnly
                                    className="w-full px-4 py-2.5 border border-brand-lightgold/60 rounded-lg font-sans text-sm text-brand-african bg-brand-cream/50 opacity-60 cursor-not-allowed outline-none"
                                  />
                                  <p className="mt-1.5 font-sans text-[11px] text-brand-coffee italic">
                                    Country follows your phone number. Contact
                                    support to change it.
                                  </p>
                                </>
                              );
                            }
                            if (allowed.length > 1) {
                              return (
                                <select
                                  value={
                                    allowed.includes(profileData.country)
                                      ? profileData.country
                                      : allowed[0]
                                  }
                                  onChange={(e) =>
                                    setProfileData({
                                      ...profileData,
                                      country: e.target.value,
                                    })
                                  }
                                  className={inputCls}
                                >
                                  {allowed.map((name) => (
                                    <option key={name} value={name}>
                                      {name}
                                    </option>
                                  ))}
                                </select>
                              );
                            }
                            return (
                              <input
                                type="text"
                                value={profileData.country}
                                onChange={(e) =>
                                  setProfileData({
                                    ...profileData,
                                    country: e.target.value,
                                  })
                                }
                                placeholder="e.g. United States, India, UK"
                                className={inputCls}
                              />
                            );
                          })()}
                        </div>
                      </div>

                      <div className="flex items-center gap-3 pt-6 mt-6 border-t border-brand-lightgold/40">
                        <button
                          type="button"
                          onClick={() => {
                            setIsEditingProfile(false);
                            fetchProfile(); // Reset fields to DB data if cancelled
                          }}
                          className="font-sans text-xs tracking-[0.2em] uppercase px-5 py-2.5 text-brand-coffee hover:bg-brand-cream rounded-lg transition-colors border border-brand-lightgold/60"
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          className="font-sans text-xs tracking-[0.2em] uppercase bg-brand-coffee text-white px-6 py-2.5 hover:bg-brand-african transition-colors rounded-lg"
                        >
                          Save Changes
                        </button>
                      </div>
                    </form>
                  ) : (
                    <div className="space-y-6">
                      <div className="space-y-2">
                        {[
                          {
                            label: "Full Name",
                            value: profileData.name || user?.name,
                          },
                          { label: "Email", value: user?.email },
                          {
                            label: "Phone",
                            value: profileData.phone
                              ? formatPhone(profileData.phone)
                              : "Not Provided",
                          },
                          {
                            label: "Company",
                            value: profileData.company || "Not Provided",
                          },
                          {
                            label: "Country",
                            value: profileData.country || "Not Provided",
                          },
                          {
                            label: "Account Type",
                            value: "Wholesale Customer",
                          },
                        ].map((f) => (
                          <div
                            key={f.label}
                            className="flex flex-col sm:flex-row sm:items-center py-4 border-b border-brand-lightgold/30 last:border-0 gap-1 sm:gap-4"
                          >
                            <span className="font-sans text-[10px] sm:text-[11px] uppercase tracking-widest text-brand-coffee/50 w-32 flex-shrink-0">
                              {f.label}
                            </span>
                            <span className="font-sans text-[13px] sm:text-sm text-brand-african font-medium">
                              {f.value}
                            </span>
                          </div>
                        ))}
                      </div>

                      {/*  DELETE ACCOUNT BUTTON */}

                      <div className="pt-6 mt-6 border-t border-red-100 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                        <div>
                          <h4 className="font-sans text-sm font-semibold text-red-600">
                            Danger Zone
                          </h4>
                          <p className="font-sans text-xs text-brand-coffee/60 mt-1">
                            Permanently delete your account and all associated
                            inquiries.
                          </p>
                        </div>
                        <button
                          onClick={() => setShowDeleteModal(true)}
                          className="font-sans text-xs tracking-widest uppercase px-5 py-2.5 text-red-600 bg-red-50 hover:bg-red-600 hover:text-white rounded-lg transition-colors"
                        >
                          Delete Account
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}
          </main>
        </div>
      </div>
    </>
  );
}
