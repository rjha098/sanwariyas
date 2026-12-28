// FILE: client/src/components/lookbook/LookbookGrid.js

"use client";

import { memo, useEffect, useMemo, useRef, useState } from "react";
import { getImageUrl } from "@/lib/imageUrl";

export const isEditorialPage = (item) =>
  ["cover", "thank-you"].includes(item.pageType);

export const itemLabel = (item) =>
  item.pageType === "cover"
    ? item.cataloguePdfName || item.catalogueTitle || "Catalogue"
    : item.pageType === "thank-you"
      ? "Thank you"
      : item.extractedDetails?.productCode ||
        item.styleNumber ||
        item.title ||
        "Design";

const normalize = (value) =>
  String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");

export function uniqueDescription(item) {
  const d = item.extractedDetails || {};
  const sizes = Array.isArray(d.sizes) ? d.sizes.map(String) : [];
  const duplicates = new Set(
    [
      normalize(d.fabric),
      normalize(d.productCode || item.styleNumber),
      normalize(sizes.join(",")),
      ...sizes.map(normalize),
      ...(sizes.length > 1
        ? [
            normalize(`${sizes[0]} to ${sizes.at(-1)}`),
            normalize(`${sizes[0]}-${sizes.at(-1)}`),
          ]
        : []),
    ].filter(Boolean),
  );
  return String(d.description || item.detailText || "")
    .split(/[/;|\n]+/)
    .map((part) => part.trim())
    .filter(
      (part) =>
        part &&
        !/^(?:colou?r|price|mrp|rate)\s*:/i.test(part) &&
        !duplicates.has(
          normalize(
            part.replace(
              /^(?:fabric|(?:available )?sizes?|style(?: no\.?)?|product code)\s*:\s*/i,
              "",
            ),
          ),
        ),
    )
    .join(" / ");
}

export function LookbookDetails({ item }) {
  if (isEditorialPage(item)) return null;
  const d = item.extractedDetails || {};
  const sizes = Array.isArray(d.sizes)
    ? [...new Set(d.sizes.filter(Boolean))]
    : [];
  const description = uniqueDescription(item);
  return (
    <div className="mt-2 space-y-2.5 text-xs leading-relaxed break-words">
      {d.fabric && (
        <div>
          <p className="text-[10px] font-medium uppercase tracking-[0.18em] opacity-60">
            Fabric
          </p>
          <p className="mt-0.5 font-medium">{d.fabric}</p>
        </div>
      )}
      {sizes.length > 0 && (
        <div>
          <p className="mb-1 text-[10px] font-medium uppercase tracking-[0.18em] opacity-60">
            Available sizes
          </p>
          <div className="flex flex-wrap gap-1.5">
            {sizes.map((size) => (
              <span
                key={size}
                className="rounded-full border border-[#B89B65]/50 bg-[#B89B65]/5 px-2.5 py-0.5 text-[11px] font-semibold"
              >
                {size}
              </span>
            ))}
          </div>
        </div>
      )}
      {description && (
        <p className="leading-relaxed opacity-85">{description}</p>
      )}
    </div>
  );
}

export function LookbookCardInfo({ item }) {
  return (
    <div className="min-w-0 w-full break-words">
      {item.pageType === "cover" ? (
        <p className="text-base font-semibold leading-snug tracking-wide">
          {itemLabel(item)}
        </p>
      ) : item.pageType !== "thank-you" ? (
        <>
          {(item.extractedDetails?.productCode || item.styleNumber) && (
            <>
              <p className="text-[10px] font-medium uppercase tracking-[0.18em] opacity-60">
                Style no.
              </p>
              <p className="lb-code text-sm font-semibold tracking-wide">
                {itemLabel(item)}
              </p>
            </>
          )}
          <LookbookDetails item={item} />
        </>
      ) : null}
      <p className="lb-meta mt-3 border-t border-[#B89B65]/30 pt-2 text-xs tracking-wide opacity-80">
        {itemCaption(item)}
      </p>
    </div>
  );
}

const CHUNK = 24;

const fallback = (e) => {
  if (e.currentTarget.dataset.fallback) return;
  e.currentTarget.dataset.fallback = "1";
  e.currentTarget.parentElement.querySelector("source")?.removeAttribute("srcset");
  e.currentTarget.src = "/images/placeholder.png";
};

// The catalogue name is shown only on the first page (the cover); every other
// page shows just its page number.
export const itemCaption = (item) =>
  item.pageNumber
    ? `Page ${item.pageNumber}`
    : item.catalogueTitle || item.category || "";

/* ------------------------------------------------------------------ */
/* Grid styles (own classes -> fully controlled, no clash with old CSS) */
/* ------------------------------------------------------------------ */
const GRID_CSS = `
.lbx-bg{position:relative;padding:22px 16px 44px;border-radius:26px;
  background:
    radial-gradient(900px 420px at 8% -6%,rgba(184,155,101,.28),transparent 60%),
    radial-gradient(800px 480px at 100% 8%,rgba(181,105,79,.16),transparent 62%),
    radial-gradient(rgba(184,155,101,.16) 1px,transparent 1.4px) 0 0/22px 22px,
    linear-gradient(180deg,#FFF9EA 0%,#F6E9CE 100%);
  box-shadow:inset 0 0 0 1px rgba(184,155,101,.35)}
ul.lbx-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));
  gap:20px;list-style:none;margin:0 auto;padding:0;max-width:1400px}
@media (max-width:640px){
  .lbx-bg{padding:14px 10px 32px;border-radius:18px}
  ul.lbx-grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
}
li.lbx-card{position:relative;display:flex;flex-direction:column;min-width:0;
  background:#FFFCF4;border:1px solid rgba(184,155,101,.4);border-radius:18px;overflow:hidden;
  box-shadow:0 6px 18px -10px rgba(80,50,20,.35);
  transition:transform .28s ease,box-shadow .28s ease,border-color .28s ease}
li.lbx-card:hover{transform:translateY(-5px);border-color:#B89B65;
  box-shadow:0 18px 34px -14px rgba(80,50,20,.45),0 0 0 1px #B89B65}
li.lbx-card:focus-within{outline:2px solid #B89B65;outline-offset:2px}
li.lbx-card.is-selected{border-color:#B89B65;
  box-shadow:0 0 0 3px #B89B65,0 20px 36px -14px rgba(184,155,101,.8);
  background:linear-gradient(180deg,#FFF6DC,#FFFCF4)}
.lbx-thumb{position:relative;display:block;width:100%;aspect-ratio:5/7;padding:0;border:0;
  background:#F3E6C8;cursor:zoom-in;overflow:hidden}
.lbx-thumb.is-loading::before{content:"";position:absolute;inset:0;z-index:0;
  background:linear-gradient(100deg,rgba(184,155,101,.08) 20%,rgba(184,155,101,.28) 40%,rgba(184,155,101,.08) 60%);
  background-size:200% 100%;animation:lbx-shimmer 1.3s linear infinite}
.lbx-thumb picture{display:block;width:100%;height:100%}
.lbx-thumb img{position:relative;z-index:1;width:100%;height:100%;object-fit:contain;
  opacity:0;transition:opacity .45s ease,transform .55s ease}
.lbx-thumb img.is-loaded{opacity:1}
li.lbx-card:hover .lbx-thumb img.is-loaded{transform:scale(1.04)}
.lbx-thumb::after{content:"";position:absolute;inset:auto 0 0 0;height:38%;z-index:2;
  background:linear-gradient(0deg,rgba(40,22,10,.45),transparent);opacity:0;transition:opacity .3s;pointer-events:none}
li.lbx-card:hover .lbx-thumb::after{opacity:1}
.lbx-zoom{position:absolute;left:50%;bottom:12px;z-index:3;transform:translate(-50%,10px);
  padding:5px 14px;border-radius:999px;background:rgba(255,249,234,.95);color:#5a3a1f;
  font-size:11px;font-weight:600;letter-spacing:.12em;text-transform:uppercase;
  opacity:0;transition:all .3s ease;pointer-events:none}
li.lbx-card:hover .lbx-zoom{opacity:1;transform:translate(-50%,0)}
.lbx-check{position:absolute;top:10px;right:10px;z-index:4;width:36px;height:36px;border-radius:50%;
  display:grid;place-items:center;font-size:18px;font-weight:700;line-height:1;cursor:pointer;
  background:rgba(255,252,244,.92);color:#7a5a2a;border:1.5px solid #B89B65;
  box-shadow:0 4px 12px rgba(0,0,0,.18);transition:all .2s ease}
.lbx-check:hover{transform:scale(1.12);background:#fff}
.lbx-check.is-on{background:linear-gradient(135deg,#C9A96A,#A9823F);color:#fff;border-color:#fff}
.lbx-badge{position:absolute;top:10px;left:10px;z-index:4;padding:3px 10px;border-radius:999px;
  background:linear-gradient(135deg,#B5694F,#8E4A36);color:#fff;font-size:10px;font-weight:700;
  letter-spacing:.14em;text-transform:uppercase;box-shadow:0 4px 10px rgba(0,0,0,.2)}
.lbx-body{display:flex;flex-direction:column;gap:6px;padding:10px 12px 12px;min-width:0;
  border-top:1px solid rgba(184,155,101,.35)}
.lbx-row{display:flex;align-items:baseline;justify-content:space-between;gap:8px}
.lbx-code{margin:0;font-size:14px;font-weight:700;letter-spacing:.05em;color:#3b2a1a;
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.lbx-page{flex:none;font-size:10.5px;letter-spacing:.1em;text-transform:uppercase;color:#9a7b45;font-weight:600}
.lbx-fabric{margin:0;font-size:12px;color:#5b4631;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.lbx-sizes{display:flex;flex-wrap:wrap;gap:4px}
.lbx-sizes span{padding:1px 8px;border-radius:999px;font-size:10.5px;font-weight:600;color:#6b4e22;
  border:1px solid rgba(184,155,101,.6);background:rgba(184,155,101,.1)}
.lbx-sentinel{height:40px}
@keyframes lbx-shimmer{from{background-position:200% 0}to{background-position:-200% 0}}
@media (prefers-reduced-motion:reduce){
  li.lbx-card,.lbx-thumb img,.lbx-zoom,.lbx-check{transition:none}
  .lbx-thumb.is-loading::before{animation:none}
  li.lbx-card:hover{transform:none}
}
`;

const GridCard = memo(function GridCard({
  item,
  selected,
  selectable,
  priority,
  onToggle,
  onOpen,
}) {
  const [loaded, setLoaded] = useState(false);
  const imgRef = useRef(null);
  const thumb = getImageUrl(item.thumb || item.image);
  const display = getImageUrl(item.display || item.image);
  const code = itemLabel(item);
  const editorial = isEditorialPage(item);
  const d = item.extractedDetails || {};
  const sizes = Array.isArray(d.sizes)
    ? [...new Set(d.sizes.filter(Boolean))]
    : [];

  // image may already be cached before hydration
  useEffect(() => {
    const el = imgRef.current;
    if (el && el.complete && el.naturalWidth > 0) setLoaded(true);
  }, [thumb]);

  return (
    <li
      className={`lbx-card${selected ? " is-selected" : ""}`}
      data-item-id={item._id}
    >
      <button
        type="button"
        className={`lbx-thumb${loaded ? "" : " is-loading"}`}
        onClick={() => onOpen(item._id)}
        aria-label={`View ${code} full screen`}
      >
        <picture>
          {thumb !== display && (
            <source srcSet={`${thumb} 560w, ${display} 1400w`}
              sizes="(max-width: 640px) 50vw, 240px" />
          )}
          <img
            ref={imgRef}
            className={loaded ? "is-loaded" : ""}
            src={thumb}
            alt={item.title || code}
            loading={priority ? "eager" : "lazy"}
            fetchPriority={priority ? "high" : undefined}
            decoding="async"
            onLoad={() => setLoaded(true)}
            onError={(e) => {
              fallback(e);
              setLoaded(true);
            }}
          />
        </picture>
        <span className="lbx-zoom" aria-hidden="true">
          ⤢ View
        </span>
      </button>
      {!editorial && item.badge && item.badge !== "None" && (
        <span className="lbx-badge">{item.badge}</span>
      )}
      {selectable && (
        <button
          type="button"
          role="checkbox"
          aria-checked={selected}
          aria-label={`Select design ${code}`}
          className={`lbx-check${selected ? " is-on" : ""}`}
          onClick={() => onToggle(item._id)}
        >
          {selected ? "✓" : "+"}
        </button>
      )}
      <div className="lbx-body">
        <div className="lbx-row">
          <p className="lbx-code" title={code}>
            {code}
          </p>
          <span className="lbx-page">{itemCaption(item)}</span>
        </div>
        {!editorial && d.fabric && <p className="lbx-fabric">{d.fabric}</p>}
        {!editorial && sizes.length > 0 && (
          <div className="lbx-sizes">
            {sizes.map((size) => (
              <span key={size}>{size}</span>
            ))}
          </div>
        )}
      </div>
    </li>
  );
});

export default function LookbookGrid({
  items,
  selectedSet,
  selectable = true,
  focusId = null,
  onToggle,
  onOpen,
}) {
  // Start far enough down to include the design the customer was last on
  // (e.g. when switching back from Magazine view).
  const [visible, setVisible] = useState(() => {
    const at = focusId ? items.findIndex((i) => i._id === focusId) : -1;
    return at >= 0 ? Math.min(items.length, at + CHUNK) : CHUNK;
  });
  const sentinel = useRef(null);
  const listRef = useRef(null);
  const restored = useRef(false);

  // Only collapse the window when the LIST OF DESIGNS really changes
  // (filter/search/category) - never because of a selection change.
  const listKey = useMemo(() => items.map((i) => i._id).join(","), [items]);
  const firstRun = useRef(true);
  useEffect(() => {
    if (firstRun.current) {
      firstRun.current = false;
      return;
    }
    setVisible(CHUNK);
  }, [listKey]);

  useEffect(() => {
    if (restored.current || !focusId) return;
    restored.current = true;
    const node = listRef.current?.querySelector(`[data-item-id="${focusId}"]`);
    if (node) node.scrollIntoView({ block: "center" });
  }, [focusId]);

  useEffect(() => {
    const node = sentinel.current;
    if (!node || visible >= items.length) return undefined;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible((v) => Math.min(v + CHUNK, items.length));
        }
      },
      { rootMargin: "600px 0px" },
    );
    io.observe(node);
    return () => io.disconnect();
  }, [visible, items.length]);

  return (
    <div className="lbx-bg">
      <style>{GRID_CSS}</style>
      <ul className="lbx-grid" aria-label="Catalogue designs" ref={listRef}>
        {items.slice(0, visible).map((item, i) => (
          <GridCard
            key={item._id}
            item={item}
            selected={!isEditorialPage(item) && selectedSet.has(item._id)}
            selectable={
              selectable && !item.unselectable && !isEditorialPage(item)
            }
            priority={i < 6}
            onToggle={onToggle}
            onOpen={onOpen}
          />
        ))}
      </ul>
      {visible < items.length && (
        <div ref={sentinel} className="lbx-sentinel lb-sentinel" />
      )}
    </div>
  );
}