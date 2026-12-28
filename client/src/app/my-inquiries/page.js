// FILE: client/src/app/my-inquiries/page.js

"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/hooks/useAuth";
import api from "@/lib/api";
// import Navbar from "@/components/layout/Navbar";
import Footer from "@/components/layout/Footer";

const STATUS_MAP = {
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
};

export default function MyInquiriesPage() {
  const { token, isAuthenticated, authChecking } = useAuth();
  const router = useRouter();
  const [inquiries, setInquiries] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!authChecking && !isAuthenticated) {
      router.replace("/login?mode=signin&redirect=%2Fmy-inquiries");
    }
  }, [authChecking, isAuthenticated, router]);

  useEffect(() => {
    if (!token) return;
    api
      .get("/inquiry/my-inquiries", {
        headers: { Authorization: `Bearer ${token}` },
      })
      .then((res) => setInquiries(res.data.inquiries || []))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [token]);

  if (authChecking || loading) {
    return (
      <>
        {/* <Navbar /> */}
        <div className="min-h-screen bg-brand-linen flex items-center justify-center">
          <p className="font-sans text-xs tracking-[0.3em] uppercase text-[#70543E]/50">
            Loading...
          </p>
        </div>
        <Footer />
      </>
    );
  }

  return (
    <>
      {/* <Navbar /> */}
      <main className="min-h-screen bg-brand-linen pt-8 pb-28 sm:pt-32 sm:pb-20 px-4">
        <div className="max-w-3xl mx-auto">
          {/*  Back to Dashboard button */}
          <button
            onClick={() => router.push("/dashboard")}
            className="mb-6 font-sans text-[10px] tracking-widest uppercase text-[#70543E] hover:text-brand-bark border-b border-[#70543E] pb-1 transition-colors"
          >
            ← Back to Dashboard
          </button>

          <h1 className="font-display text-3xl text-brand-bark mb-3">
            My Inquiries
          </h1>

          <div className="font-sans text-xs text-[#70543E] mb-8 flex flex-wrap items-center gap-x-4 gap-y-2">
            <span>Sent an inquiry before you had an account?</span>
            <button
              type="button"
              onClick={() => router.push("/account/security#claim")}
              className="underline hover:text-brand-bark text-left"
            >
              Add it to this account
            </button>
            <button
              type="button"
              onClick={() => router.push("/account/security")}
              className="underline hover:text-brand-bark text-left"
            >
              Account security
            </button>
          </div>

          {inquiries.length === 0 ? (
            <div className="text-center py-20 bg-white rounded-xl border border-brand-sand/40">
              <p className="font-sans text-sm text-brand-tan">
                No inquiries yet.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {inquiries.map((inq) => {
                const status = STATUS_MAP[inq.status] || {
                  label: inq.status,
                  cls: "bg-gray-50 text-gray-600 border-gray-200",
                };
                const hasUnread =
                  !inq.isViewedByUser && inq.replies?.length > 0;

                return (
                  <div
                    key={inq._id}
                    onClick={() => router.push(`/my-inquiries/${inq._id}`)}
                    className={`cursor-pointer bg-white rounded-xl border p-4 sm:p-5 hover:shadow-md transition-all ${
                      hasUnread
                        ? "border-brand-honey bg-[#FEF9F0]"
                        : "border-brand-sand/40"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 mb-1">
                          {hasUnread && (
                            <span className="w-2 h-2 rounded-full bg-brand-honey flex-shrink-0 animate-pulse" />
                          )}
                          <h3 className="font-sans font-semibold text-brand-bark text-sm flex flex-wrap items-center gap-x-2 min-w-0 break-words">
                            {inq.productCategory ||
                              inq.productName ||
                              "General Inquiry"}
                            {hasUnread && (
                              <span className="text-[8px] bg-brand-honey text-white px-1.5 py-0.5 rounded-full font-sans font-bold tracking-[0.1em] shadow-sm flex-shrink-0">
                                NEW
                              </span>
                            )}
                          </h3>
                        </div>
                        <p className="font-sans text-xs text-[#70543E]/70 line-clamp-2 break-words">
                          {inq.message}
                        </p>
                        <p className="font-sans text-[10px] text-brand-tan mt-2">
                          {new Date(inq.createdAt).toLocaleDateString("en-IN", {
                            day: "numeric",
                            month: "short",
                            year: "numeric",
                          })}
                        </p>
                      </div>
                      <div className="flex flex-col items-end gap-2 flex-shrink-0">
                        <span
                          className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[10px] font-semibold tracking-widest uppercase border ${status.cls}`}
                        >
                          {status.label}
                        </span>
                        {inq.replies?.length > 0 && (
                          <span className="font-sans text-[10px] text-[#6F4E37] bg-[#6F4E37]/10 px-2 py-0.5 rounded-full">
                            {inq.replies.length} replies
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </main>
      <Footer />
    </>
  );
}
