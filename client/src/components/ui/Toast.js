// FILE: client/src/components/ui/Toast.js
// Presentational toast. Backward compatible: same props as before
// (message, type, isVisible, onClose) plus optional `duration` and an "info" type.
"use client";
import { useEffect, useEffectEvent, useState } from "react";

const STYLES = {
  success: {
    box: "bg-brand-blush/95 border-brand-terracotta/20 text-brand-espresso",
    bar: "bg-gradient-to-r from-brand-terracotta to-brand-rust",
    icon: "border-brand-terracotta/20 bg-brand-terracotta/10 text-brand-rust",
    close:
      "text-brand-rust/60 hover:text-brand-rust hover:bg-brand-terracotta/10",
    glyph: "✓",
  },
  info: {
    box: "bg-[#FAF6EC]/95 border-brand-honey/30 text-brand-bark",
    bar: "bg-gradient-to-r from-brand-honey to-brand-tan",
    icon: "border-brand-honey/30 bg-brand-honey/10 text-[#7A5A1E]",
    close: "text-brand-bark/60 hover:text-brand-bark hover:bg-brand-honey/10",
    glyph: "i",
  },
  error: {
    box: "bg-[#FFF5F5]/95 border-[#8C3B3B]/20 text-[#8C3B3B]",
    bar: "bg-gradient-to-r from-[#8C3B3B] to-[#A52A2A]",
    icon: "border-[#8C3B3B]/20 bg-[#8C3B3B]/10 text-[#8C3B3B]",
    close: "text-[#8C3B3B]/60 hover:text-[#8C3B3B] hover:bg-[#8C3B3B]/10",
    glyph: "⚠",
  },
};

export default function Toast({
  message,
  type = "success",
  isVisible,
  onClose,
  duration = 6000,
}) {
  const [mounted, setMounted] = useState(isVisible);

  const dismiss = useEffectEvent(() => onClose?.());
  if (isVisible && !mounted) setMounted(true);

  useEffect(() => {
    if (isVisible) {
      const timer = setTimeout(() => dismiss(), duration);
      return () => clearTimeout(timer);
    } else if (mounted) {
      const t = setTimeout(() => setMounted(false), 500); // let the exit animation play
      return () => clearTimeout(t);
    }
  }, [isVisible, duration, mounted, message, type]);

  if (!mounted) return null;

  const s = STYLES[type] || STYLES.error;
  const polite = type === "success" || type === "info";

  return (
    <div
      role={polite ? "status" : "alert"}
      aria-live={polite ? "polite" : "assertive"}
      aria-atomic="true"
      data-toast={type}
      className={`fixed top-4 right-4 left-4 md:left-auto md:top-8 md:right-8 z-[9999]
        w-auto md:min-w-[340px] md:max-w-sm
        flex items-center gap-4
        px-6 py-4
        rounded-xl border
        backdrop-blur-md
        shadow-[0_20px_50px_rgba(0,0,0,0.15)]
        transition-all duration-500
        ease-[cubic-bezier(0.16,1,0.3,1)]
        transform
        ${isVisible ? "translate-x-0 opacity-100" : "translate-x-[120%] opacity-0"} ${s.box}`}
    >
      <div
        aria-hidden="true"
        className={`absolute top-0 left-0 right-0 h-[3px] rounded-t-xl ${s.bar}`}
      />

      <div
        aria-hidden="true"
        className={`flex-shrink-0 flex items-center justify-center w-10 h-10 rounded-full border ${s.icon}`}
      >
        <span className="text-lg font-black leading-none">{s.glyph}</span>
      </div>

      <p className="font-sans text-[13px] font-bold tracking-wide flex-1 leading-tight break-words">
        {message}
      </p>

      <button
        type="button"
        onClick={onClose}
        aria-label="Close notification"
        className={`flex-shrink-0 w-8 h-8 rounded-full flex items-center justify-center transition-all duration-300 text-sm ${s.close}`}
      >
        <span aria-hidden="true">✕</span>
      </button>
    </div>
  );
}
