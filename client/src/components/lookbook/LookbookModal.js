// FILE: client/src/components/lookbook/LookbookModal.js


"use client";

import NextImage from "next/image";

import { useEffect, useRef, useState } from "react";
import { getImageUrl } from "@/lib/imageUrl";
import {
  isEditorialPage,
  itemLabel,
  LookbookCardInfo,
} from "@/components/lookbook/LookbookGrid";

const fallback = (e) => {
  if (e.currentTarget.dataset.fallback) return;
  e.currentTarget.dataset.fallback = "1";
  e.currentTarget.src = "/images/placeholder.png";
};

const MODAL_CSS = `
.lbx-spinner{position:absolute;top:50%;left:50%;width:34px;height:34px;margin:-17px 0 0 -17px;
  border:3px solid rgba(184,155,101,.3);border-top-color:#B89B65;border-radius:50%;
  animation:lbx-spin .8s linear infinite;pointer-events:none;z-index:1}
.lbx-modal-img{opacity:0;transition:opacity .35s ease}
.lbx-modal-img.is-loaded{opacity:1;animation:lbx-slide-in .35s ease}
.lbx-progress{position:absolute;left:0;top:0;height:3px;background:#B89B65;
  transition:width .3s ease;z-index:5;pointer-events:none}
.lbx-hint{font-size:11px;letter-spacing:.08em;opacity:.55}
@keyframes lbx-spin{to{transform:rotate(360deg)}}
@keyframes lbx-slide-in{from{transform:translateY(8px) scale(.985)}to{transform:none}}
@media (max-width:640px){.lbx-hint{display:none}}
@media (prefers-reduced-motion:reduce){
  .lbx-modal-img,.lbx-progress{transition:none}
  .lbx-modal-img.is-loaded{animation:none}
  .lbx-spinner{animation-duration:2s}
}
`;

export default function LookbookModal({
  items,
  index,
  selectedSet,
  selectable = true,
  onIndex,
  onClose,
  onToggle,
}) {
  const [zoom, setZoom] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const dialogRef = useRef(null);
  const closeRef = useRef(null);
  const swipeStart = useRef(null);
  const count = items.length;
  const item = items[index];

  const prev = () => onIndex((index - 1 + count) % count);
  const next = () => onIndex((index + 1) % count);

  const [shownIndex, setShownIndex] = useState(index);
  if (shownIndex !== index) {
    setShownIndex(index);
    setZoom(false);
    setLoaded(false);
  }
  const changeZoom = (value) => {
    setLoaded(false);
    setZoom(value);
  };

  // focus management + scroll lock
  useEffect(() => {
    const opener = document.activeElement;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeRef.current?.focus();
    return () => {
      document.body.style.overflow = prevOverflow;
      if (opener && typeof opener.focus === "function") opener.focus();
    };
  }, []);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === "Escape") return onClose();
      if (e.key === "ArrowRight") return next();
      if (e.key === "ArrowLeft") return prev();
      if (e.key === "Tab" && dialogRef.current) {
        const f = dialogRef.current.querySelectorAll(
          "button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex='-1'])",
        );
        if (!f.length) return;
        const firstEl = f[0];
        const lastEl = f[f.length - 1];
        if (e.shiftKey && document.activeElement === firstEl) {
          e.preventDefault();
          lastEl.focus();
        } else if (!e.shiftKey && document.activeElement === lastEl) {
          e.preventDefault();
          firstEl.focus();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // preload neighbours
  useEffect(() => {
    [items[(index + 1) % count], items[(index - 1 + count) % count]]
      .filter(Boolean)
      .forEach((it) => {
        const img = new Image();
        img.src = getImageUrl(it.display || it.image);
      });
  }, [items, index, count]);

  if (!item) return null;
  const selected = !isEditorialPage(item) && selectedSet.has(item._id);
  const code = itemLabel(item);

  const onPointerDown = (e) => {
    swipeStart.current = zoom ? null : e.clientX;
  };
  const onPointerUp = (e) => {
    if (swipeStart.current == null) return;
    const dx = e.clientX - swipeStart.current;
    swipeStart.current = null;
    if (Math.abs(dx) > 60 && count > 1) (dx < 0 ? next : prev)();
  };

  return (
    <div
      ref={dialogRef}
      className="lb-root lb-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={`Design ${code}`}
    >
      <style>{MODAL_CSS}</style>
      <div
        className="lbx-progress"
        style={{ width: `${((index + 1) / Math.max(count, 1)) * 100}%` }}
        aria-hidden="true"
      />

      <div className="lb-lightbox-top">
        <span className="lb-count" aria-live="polite">
          {index + 1} / {count}
        </span>
        <span className="lbx-hint" aria-hidden="true">
          ← → to browse · Esc to close
        </span>
        <div className="lb-tools">
          <button
            type="button"
            className="lb-btn lb-btn--sm"
            onClick={() => changeZoom(!zoom)}
            aria-pressed={zoom}
          >
            {zoom ? "Fit to screen" : "Zoom in"}
          </button>
          <button
            ref={closeRef}
            type="button"
            className="lb-icon-btn"
            onClick={onClose}
            aria-label="Close viewer"
          >
            ✕
          </button>
        </div>
      </div>

      <div
        className={`lb-stage${zoom ? " is-zoomed" : ""}`}
        onPointerDown={onPointerDown}
        onPointerUp={onPointerUp}
        onClick={() => zoom && changeZoom(false)}
      >
        {!loaded && <span className="lbx-spinner" aria-hidden="true" />}
        {count > 1 && !zoom && (
          <>
            <button
              type="button"
              className="lb-icon-btn lb-nav lb-nav--prev"
              onClick={(e) => {
                e.stopPropagation();
                prev();
              }}
              aria-label="Previous design"
            >
              ‹
            </button>
            <button
              type="button"
              className="lb-icon-btn lb-nav lb-nav--next"
              onClick={(e) => {
                e.stopPropagation();
                next();
              }}
              aria-label="Next design"
            >
              ›
            </button>
          </>
        )}
        <NextImage unoptimized width={1200} height={1600} loading="eager"
          key={`${item._id}-${zoom}`}
          ref={(el) => {
            if (el && el.complete && el.naturalWidth > 0 && !loaded) {
              setLoaded(true);
            }
          }}
          className={`w-auto h-auto lbx-modal-img${loaded ? " is-loaded" : ""}`}
          src={getImageUrl(
            zoom ? item.full || item.image : item.display || item.image,
          )}
          alt={item.title || code}
          draggable={false}
          decoding="async"
          onLoad={() => setLoaded(true)}
          onError={(e) => {
            fallback(e);
            setLoaded(true);
          }}
        />
      </div>

      <div className="lb-lightbox-bottom">
        <LookbookCardInfo item={item} />
        {selectable && !item.unselectable && !isEditorialPage(item) && (
          <button
            type="button"
            className={`lb-btn${selected ? " lb-btn--accent" : ""}`}
            aria-pressed={selected}
            onClick={() => onToggle(item._id)}
          >
            {selected ? "✓ Selected" : "Select this design"}
          </button>
        )}
      </div>
    </div>
  );
}


