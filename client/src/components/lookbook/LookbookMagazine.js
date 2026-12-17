// FILE: client/src/components/lookbook/LookbookMagazine.js
// Editorial "magazine" view: two-page spreads on desktop, one page on phones.

// Editorial "magazine" view: two-page spreads on desktop, one page on phones.
// Editorial "magazine" view: two-page spreads on desktop, one page on phones.

"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { getImageUrl } from "@/lib/imageUrl";
import {
  isEditorialPage,
  itemCaption,
  itemLabel,
  uniqueDescription,
} from "@/components/lookbook/LookbookGrid";

const fallback = (e) => {
  e.currentTarget.onerror = null;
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
  const ref = useRef(null);
  useEffect(() => {
    const el = ref.current;
    if (el && el.complete && el.naturalWidth > 0) setLoaded(true);
  }, [src]);
  return (
    <img
      ref={ref}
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
  const [perView, setPerView] = useState(1);
  const [spread, setSpread] = useState(0);
  const swipe = useRef(null);
  const positioned = useRef(false);

  // Direction of the last page turn (drives the animation only).
  const prevSpread = useRef(spread);
  const turnClass =
    spread === prevSpread.current
      ? ""
      : spread > prevSpread.current
        ? "lbx-turn-next"
        : "lbx-turn-prev";
  useEffect(() => {
    prevSpread.current = spread;
  }, [spread]);

  useEffect(() => {
    const mq = window.matchMedia("(min-width: 900px)");
    const apply = () => setPerView(mq.matches ? 2 : 1);
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, []);

  // Real-book layout: on wide screens the cover (page 1) stands alone, then
  // pages face each other as 2-3, 4-5 ... On phones every page is its own spread.
  const rangeOf = (s) => {
    if (perView === 1) return [s, s + 1];
    if (s === 0) return [0, 1];
    const start = 1 + (s - 1) * 2;
    return [start, start + 2];
  };
  const spreadOf = (at) =>
    perView === 1 ? at : at === 0 ? 0 : 1 + Math.floor((at - 1) / 2);
  const spreads =
    perView === 1
      ? Math.max(items.length, 1)
      : Math.max(1 + Math.ceil(Math.max(items.length - 1, 0) / 2), 1);

  // Open at the design the customer was last on (grid -> magazine switch).
  useEffect(() => {
    if (positioned.current || !focusId) return;
    const at = items.findIndex((i) => i._id === focusId);
    if (at >= 0) {
      positioned.current = true;
      setSpread(spreadOf(at));
    }
  }, [focusId, items, perView]);

  // Reset to the first page ONLY when the list of designs really changes
  // (filter/search/category) - never because a design was selected.
  const listKey = useMemo(() => items.map((i) => i._id).join(","), [items]);
  const firstRun = useRef(true);
  useEffect(() => {
    if (firstRun.current) {
      firstRun.current = false;
      return;
    }
    setSpread(0);
  }, [listKey]);
  useEffect(() => setSpread((s) => Math.min(s, spreads - 1)), [spreads]);

  // Keep the shared "current position" in step with page turns.
  const spreadMounted = useRef(false);
  useEffect(() => {
    if (!spreadMounted.current) {
      spreadMounted.current = true;
      return;
    }
    const lead = items[rangeOf(spread)[0]];
    if (lead && onFocus) onFocus(lead._id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spread]);

  const go = (next) => setSpread(Math.min(Math.max(next, 0), spreads - 1));

  useEffect(() => {
    if (!keysEnabled) return undefined;
    const onKey = (e) => {
      if (isTyping(document.activeElement)) return;
      if (e.key === "ArrowRight")
        setSpread((s) => Math.min(s + 1, spreads - 1));
      if (e.key === "ArrowLeft") setSpread((s) => Math.max(s - 1, 0));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [keysEnabled, spreads]);

  const current = items.slice(...rangeOf(spread));

  // Warm the next spread so page turns feel instant.
  useEffect(() => {
    items.slice(...rangeOf(spread + 1)).forEach((it) => {
      const img = new Image();
      img.src = getImageUrl(it.display || it.image);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, spread, perView]);

  if (!items.length) return null;
  const first = rangeOf(spread)[0] + 1;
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
