// FILE: client/src/components/lookbook/LookbookMagazine.js
// Editorial "magazine" view: two-page spreads on desktop, one page on phones.

// Editorial "magazine" view: two-page spreads on desktop, one page on phones.
// Editorial "magazine" view: two-page spreads on desktop, one page on phones.

"use client";

import { useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore } from "react";
import NextImage from "next/image";
import { getImageUrl } from "@/lib/imageUrl";
import {
  isEditorialPage,
  itemCaption,
  itemLabel,
  uniqueDescription,
} from "@/components/lookbook/LookbookGrid";

const fallback = (e) => {
  if (e.currentTarget.getAttribute("src") !== "/images/placeholder.png")
    e.currentTarget.src = "/images/placeholder.png";
};

const isTyping = (el) =>
  el && ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName);

const MAG_CSS = `
.lbx-mag{position:relative;margin:0 auto;padding:20px 16px 14px;border-radius:26px;color:#F3E3BF;
  background:
    radial-gradient(ellipse 70% 55% at 50% -5%,rgba(255,206,120,.30),transparent 65%),
    radial-gradient(rgba(255,214,140,.07) 1px,transparent 1.4px) 0 0/24px 24px,
    linear-gradient(160deg,#4a2c1c 0%,#2c180f 55%,#1c0f09 100%);
  box-shadow:inset 0 0 120px rgba(0,0,0,.5),0 18px 40px -18px rgba(40,20,10,.6)}
.lbx-book{position:relative;display:flex;justify-content:center;align-items:stretch;
  height:clamp(460px,calc(100dvh - 340px),860px);max-width:1120px;margin:0 auto;perspective:1800px}
.lbx-turn-next{animation:lbx-turn-next .5s cubic-bezier(.22,.8,.3,1)}
.lbx-turn-prev{animation:lbx-turn-prev .5s cubic-bezier(.22,.8,.3,1)}
.lbx-leaf{position:relative;flex:1 1 0;min-width:0;max-width:540px;display:flex;flex-direction:column;
  margin:0;overflow:hidden;color:#3b2a1a;background:#FFF9EA;
  border-radius:14px;box-shadow:0 20px 40px -16px rgba(0,0,0,.7);
  transition:box-shadow .3s ease}
.lbx-book.is-double .lbx-leaf:first-child:not(:last-child){border-radius:14px 3px 3px 14px}
.lbx-book.is-double .lbx-leaf:last-child:not(:first-child){border-radius:3px 14px 14px 3px}
.lbx-leaf.is-selected{box-shadow:0 0 0 3px #D9B76A,0 0 38px 4px rgba(217,183,106,.55),0 20px 40px -16px rgba(0,0,0,.7)}
.lbx-book.is-double::after{content:"";position:absolute;top:0;bottom:0;left:50%;width:70px;
  transform:translateX(-50%);pointer-events:none;z-index:5;
  background:linear-gradient(90deg,transparent,rgba(30,15,5,.28) 46%,rgba(20,10,3,.5) 50%,rgba(30,15,5,.28) 54%,transparent)}
.lbx-leaf-img{position:relative;flex:1 1 0;min-height:0;width:100%;display:block;padding:0;border:0;
  background:#F4E7C9;cursor:zoom-in;overflow:hidden}
.lbx-leaf-img img{width:100%;height:100%;object-fit:contain;display:block;opacity:0;transition:opacity .4s ease}
.lbx-leaf-img img.is-loaded{opacity:1}
.lbx-ribbon{position:absolute;top:12px;right:12px;z-index:6;padding:4px 12px;border-radius:999px;
  background:linear-gradient(135deg,#D9B76A,#A9823F);color:#fff;font-size:11px;font-weight:700;
  letter-spacing:.12em;text-transform:uppercase;box-shadow:0 4px 12px rgba(0,0,0,.35)}
.lbx-info{flex:none;display:flex;flex-direction:column;gap:5px;padding:10px 14px 12px;
  background:linear-gradient(180deg,#FFF9EA,#F8ECD0);border-top:2px solid #C9A96A}
.lbx-row{display:flex;align-items:baseline;justify-content:space-between;gap:8px}
.lbx-code{margin:0;font-size:15px;font-weight:700;letter-spacing:.05em;
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.lbx-pg{flex:none;font-size:11px;font-weight:600;letter-spacing:.12em;text-transform:uppercase;color:#9a7b45}
.lbx-fabric{margin:0;font-size:12.5px;color:#5b4631}
.lbx-fabric b{font-size:10px;letter-spacing:.16em;text-transform:uppercase;color:#9a7b45;margin-right:6px;font-weight:600}
.lbx-sizes{display:flex;flex-wrap:wrap;gap:4px}
.lbx-sizes span{padding:1px 9px;border-radius:999px;font-size:11px;font-weight:600;color:#6b4e22;
  border:1px solid rgba(184,155,101,.7);background:rgba(184,155,101,.12)}
.lbx-desc{margin:0;font-size:11.5px;line-height:1.4;color:#6c553b;
  display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.lbx-select{margin-top:3px;width:100%;padding:8px 12px;border-radius:10px;cursor:pointer;
  font-size:13px;font-weight:700;letter-spacing:.06em;color:#6b4e22;background:transparent;
  border:1.5px solid #B89B65;transition:all .2s ease}
.lbx-select:hover{background:rgba(184,155,101,.18)}
.lbx-select.is-on{color:#fff;border-color:transparent;background:linear-gradient(135deg,#C9A96A,#A9823F);
  box-shadow:0 6px 16px -6px rgba(169,130,63,.9)}
.lbx-pager{display:flex;align-items:center;gap:10px;max-width:780px;margin:16px auto 0}
.lbx-pbtn{flex:none;width:38px;height:38px;border-radius:50%;display:grid;place-items:center;
  font-size:20px;line-height:1;cursor:pointer;color:#F3E3BF;background:rgba(255,255,255,.07);
  border:1.5px solid rgba(217,183,106,.6);transition:all .2s ease}
.lbx-pbtn:hover:not(:disabled){background:#D9B76A;color:#2c180f;transform:scale(1.08)}
.lbx-pbtn:disabled{opacity:.3;cursor:not-allowed}
.lbx-pager input[type=range]{flex:1;min-width:0;accent-color:#D9B76A;cursor:pointer}
.lbx-plabel{flex:none;min-width:84px;text-align:center;font-size:13px;font-weight:600;letter-spacing:.06em;color:#F3E3BF}
.lbx-hint{margin:8px 0 0;text-align:center;font-size:11px;letter-spacing:.1em;color:rgba(243,227,191,.55)}
@keyframes lbx-turn-next{from{opacity:0;transform:translateX(34px) rotateY(-8deg)}to{opacity:1;transform:none}}
@keyframes lbx-turn-prev{from{opacity:0;transform:translateX(-34px) rotateY(8deg)}to{opacity:1;transform:none}}
@media (max-width:899px){
  .lbx-mag{padding:12px 10px;border-radius:18px}
  .lbx-book{height:clamp(440px,calc(100dvh - 320px),780px)}
  .lbx-leaf{max-width:100%}
  .lbx-desc,.lbx-hint{display:none}
  .lbx-pbtn{width:34px;height:34px}
}
@media (max-height:760px){.lbx-desc{display:none}}
@media (prefers-reduced-motion:reduce){
  .lbx-turn-next,.lbx-turn-prev{animation:none}
  .lbx-leaf-img img,.lbx-leaf,.lbx-pbtn,.lbx-select{transition:none}
}
`;

// One page image with a fade-in once loaded.
function PageImage({ src, alt, eager }) {
  const [loaded, setLoaded] = useState(false);
  return (
    <NextImage
      fill unoptimized
      className={loaded ? "is-loaded" : ""}
      src={src}
      alt={alt}
      loading={eager ? "eager" : "lazy"}
      fetchPriority={eager ? "high" : undefined}
      decoding="async"
      onLoad={() => setLoaded(true)}
      onError={(e) => {
        fallback(e);
        setLoaded(true);
      }}
    />
  );
}

// Compact caption shown under each page so the whole spread fits one screen.
function PageInfo({ item, selected, canSelect, onToggle }) {
  const editorial = isEditorialPage(item);
  const d = item.extractedDetails || {};
  const sizes = Array.isArray(d.sizes)
    ? [...new Set(d.sizes.filter(Boolean))]
    : [];
  const description = editorial ? "" : uniqueDescription(item);
  return (
    <div className="lbx-info">
      <div className="lbx-row">
        <p className="lbx-code" title={itemLabel(item)}>
          {itemLabel(item)}
        </p>
        <span className="lbx-pg">{itemCaption(item)}</span>
      </div>
      {!editorial && d.fabric && (
        <p className="lbx-fabric">
          <b>Fabric</b>
          {d.fabric}
        </p>
      )}
      {!editorial && sizes.length > 0 && (
        <div className="lbx-sizes">
          {sizes.map((s) => (
            <span key={s}>{s}</span>
          ))}
        </div>
      )}
      {description && <p className="lbx-desc">{description}</p>}
      {canSelect && (
        <button
          type="button"
          className={`lbx-select${selected ? " is-on" : ""}`}
          aria-pressed={selected}
          onClick={() => onToggle(item._id)}
        >
          {selected ? "✓ Selected" : "Select design"}
        </button>
      )}
    </div>
  );
}

// Pages of one catalogue stay together and run in PDF page order; pages of
// different catalogues are never interleaved. Items without a page number keep
// their original relative position after numbered pages.
export const orderPages = (items) => {
  const groupOrder = new Map();
  items.forEach((it) => {
    const g = it.catalogueId || "legacy";
    if (!groupOrder.has(g)) groupOrder.set(g, groupOrder.size);
  });
  return items
    .map((it, i) => ({ it, i }))
    .sort((a, b) => {
      const ga = groupOrder.get(a.it.catalogueId || "legacy");
      const gb = groupOrder.get(b.it.catalogueId || "legacy");
      if (ga !== gb) return ga - gb;
      const pa = a.it.pageNumber || Number.MAX_SAFE_INTEGER;
      const pb = b.it.pageNumber || Number.MAX_SAFE_INTEGER;
      if (pa !== pb) return pa - pb;
      return a.i - b.i;
    })
    .map((x) => x.it);
};

const wide = () => window.matchMedia("(min-width: 900px)").matches;
function subscribeWidth(changed) {
  const mq = window.matchMedia("(min-width: 900px)");
  mq.addEventListener("change", changed);
  return () => mq.removeEventListener("change", changed);
}

const pageStart = (spread, perView) =>
  perView === 1 || !spread ? spread : 2 * spread - 1;

export default function LookbookMagazine({
  items: rawItems,
  selectedSet,
  selectable = true,
  keysEnabled = true,
  focusId = null,
  onFocus,
  onToggle,
  onOpen,
}) {
  const items = useMemo(() => orderPages(rawItems), [rawItems]);
  const perView = useSyncExternalStore(subscribeWidth, wide, () => false) ? 2 : 1;
  const swipe = useRef(null);
  // Store the page, not the screen number, so resizing keeps the design in view.
  const listKey = JSON.stringify(items.map(item => item._id));
  const [turn, setTurn] = useState(() => ({
    listKey, page: Math.max(0, items.findIndex(item => item._id === focusId)), direction: "",
  }));
  if (turn.listKey !== listKey) {
    const page = turn.listKey === "[]" ? items.findIndex(item => item._id === focusId) : 0;
    setTurn({ listKey, page: Math.max(0, page), direction: "" });
  }
  const spreads = perView === 1 ? Math.max(1, items.length) : 1 + Math.ceil((items.length - 1) / 2);
  const spread = perView === 1 ? turn.page : Math.ceil(turn.page / 2);
  const turnClass = turn.direction;
  const start = pageStart(spread, perView);
  const end = pageStart(spread + 1, perView);
  const current = items.slice(start, end);
  const go = next => {
    const target = Math.min(Math.max(next, 0), spreads - 1);
    if (target !== spread) setTurn({
      listKey, page: pageStart(target, perView),
      direction: target > spread ? "lbx-turn-next" : "lbx-turn-prev",
    });
  };

  const lead = current[0]?._id;
  useEffect(() => {
    if (lead) onFocus?.(lead);
  }, [lead, onFocus]);

  const onKey = useEffectEvent(e => {
    if (isTyping(document.activeElement)) return;
    if (e.key === "ArrowRight") go(spread + 1);
    if (e.key === "ArrowLeft") go(spread - 1);
  });
  useEffect(() => {
    if (!keysEnabled) return;
    const handler = e => onKey(e);
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [keysEnabled]);

  // Preload the same direct display URLs used by the magazine.
  useEffect(() => {
    items.slice(end, end + perView).forEach(it => {
      const img = new Image();
      img.src = getImageUrl(it.display || it.image);
    });
  }, [items, end, perView]);

  if (!items.length) return null;
  const first = start + 1;
  const last = Math.min(first + current.length - 1, items.length);

  const onTouchStart = (e) => {
    const t = e.touches[0];
    swipe.current = { x: t.clientX, y: t.clientY };
  };
  const onTouchEnd = (e) => {
    const start = swipe.current;
    swipe.current = null;
    if (!start) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    if (Math.abs(dx) < 50 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    go(dx < 0 ? spread + 1 : spread - 1);
  };

  return (
    <section className="lbx-mag" aria-label="Magazine view">
      <style>{MAG_CSS}</style>
      <div
        key={spread}
        className={`lbx-book${perView === 2 && current.length > 1 ? " is-double" : ""} ${turnClass}`}
        onTouchStart={onTouchStart}
        onTouchEnd={onTouchEnd}
      >
        {current.map((item, i) => {
          const selected = !isEditorialPage(item) && selectedSet.has(item._id);
          const code = itemLabel(item);
          const canSelect =
            selectable && !item.unselectable && !isEditorialPage(item);
          return (
            <figure
              key={item._id}
              className={`lbx-leaf${selected ? " is-selected" : ""}`}
              style={{ touchAction: "pan-y" }}
            >
              {selected && <span className="lbx-ribbon">✓ Selected</span>}
              <button
                type="button"
                className="lbx-leaf-img"
                onClick={() => onOpen(item._id)}
                aria-label={`View ${code} full screen`}
              >
                <PageImage
                  key={item.display || item.image}
                  src={getImageUrl(item.display || item.image)}
                  alt={item.title || code}
                  eager={i === 0}
                />
              </button>
              <figcaption style={{ display: "contents" }}>
                <PageInfo
                  item={item}
                  selected={selected}
                  canSelect={canSelect}
                  onToggle={onToggle}
                />
              </figcaption>
            </figure>
          );
        })}
      </div>

      <div className="lbx-pager">
        <button
          type="button"
          className="lbx-pbtn"
          onClick={() => go(0)}
          disabled={spread === 0}
          aria-label="First pages"
        >
          «
        </button>
        <button
          type="button"
          className="lbx-pbtn"
          onClick={() => go(spread - 1)}
          disabled={spread === 0}
          aria-label="Previous pages"
        >
          ‹
        </button>
        <input
          type="range"
          min={1}
          max={spreads}
          value={spread + 1}
          onChange={(e) => go(Number(e.target.value) - 1)}
          aria-label="Go to page"
        />
        <span className="lbx-plabel" aria-live="polite">
          {first === last ? `${first}` : `${first}–${last}`} of {items.length}
        </span>
        <button
          type="button"
          className="lbx-pbtn"
          onClick={() => go(spread + 1)}
          disabled={spread >= spreads - 1}
          aria-label="Next pages"
        >
          ›
        </button>
        <button
          type="button"
          className="lbx-pbtn"
          onClick={() => go(spreads - 1)}
          disabled={spread >= spreads - 1}
          aria-label="Last pages"
        >
          »
        </button>
      </div>
      <p className="lbx-hint" aria-hidden="true">
       Use the ← → arrow keys or swipe to turn pages.
      </p>
    </section>
  );
}
