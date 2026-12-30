"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";

const KEY = "sanwariyas_privacy";
const VERSION = 1;
const LIFETIME = 180 * 86400000;
const change = "sanwariyas:privacy";
const open = "sanwariyas:settings";
let memory;
function current() {
  if (typeof window === "undefined") return "";
  let raw = memory;
  try { raw ??= localStorage.getItem(KEY); } catch {}
  try {
    const v = JSON.parse(raw);
    const age = Date.now() - v.saved;
    if (v.version === VERSION && Number.isSafeInteger(v.saved) && age >= 0 && age < LIFETIME &&
        typeof v.functional === "boolean" && typeof v.analytics === "boolean") return raw;
  } catch {}
  return "";
}
function subscribe(notify) {
  const sync = e => {
    if (e.type === "storage" && e.key !== KEY && e.key !== null) return;
    if (e.type === "storage") memory = undefined;
    notify();
  };
  const events = ["storage", change, "pageshow", "focus", "visibilitychange"];
  events.forEach(event => window.addEventListener(event, sync));
  return () => events.forEach(event => window.removeEventListener(event, sync));
}
const empty = () => null;
function useChoice() {
  return useSyncExternalStore(subscribe, current, empty);
}
export const functionalAllowed = () => !!JSON.parse(current() || "{}").functional;
export function useFunctional() {
  return !!JSON.parse(useChoice() || "{}").functional;
}
export function useAnalytics() {
  return !!JSON.parse(useChoice() || "{}").analytics;
}

export function CookieButton() {
  return <button type="button" className="min-h-11 underline" onClick={() => window.dispatchEvent(new Event(open))}>
    Cookie settings
  </button>;
}
const action = "min-h-11 rounded-lg border border-[#795637] px-2 py-2 text-[13px] font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 sm:px-4";

function removeOptional(functional, analytics) {
  try {
    localStorage.removeItem("sanwariyas_lookbook_contact");
    if (!functional) {
      for (const key of Object.keys(localStorage))
        if (key.startsWith("sanwariyas_lookbook_")) localStorage.removeItem(key);
    }
    if (!analytics) localStorage.removeItem("sanwariyas_presence");
  } catch {}
  if (analytics) return;
  try {
    const parts = location.hostname.split(".");
    for (const cookie of document.cookie.split(";")) {
      const key = cookie.split("=")[0].trim();
      if (!/^(_ga(?:_[\w-]+)?|_gid|_gat(?:_[\w-]+)?)$/.test(key)) continue;
      const clear = key + "=; Max-Age=0; Path=/";
      document.cookie = clear;
      for (let i = 0; i < parts.length - 1; i++)
        document.cookie = clear + "; Domain=" + parts.slice(i).join(".");
    }
  } catch {}
}

// Isolate the tag from the storefront DOM, tokens, URL, referrer and storage.
// Only fixed public sections can generate a page view. Unmount on withdrawal.
function PublicAnalytics({ path }) {
  if (!["/", "/products", "/about", "/lookbook", "/blog", "/faq"].includes(path)) return null;
  const html = `<!doctype html><meta name="referrer" content="no-referrer">
    <base href="https://sanwariyas.com${path}">
    <script>
    window.dataLayer=[];
    function gtag(){dataLayer.push(arguments)}
    gtag("consent","default",{ad_storage:"denied",ad_user_data:"denied",ad_personalization:"denied",analytics_storage:"granted"});
    gtag("js",new Date());
    gtag("config","G-X1KK3VPQ9G",{page_location:"https://sanwariyas.com${path}",page_title:"${path}",page_referrer:"",allow_google_signals:false,allow_ad_personalization_signals:false,send_page_view:false});
    gtag("event","page_view");
    const tag=document.createElement("script");
    tag.async=true;
    tag.referrerPolicy="no-referrer";
    tag.src="https://www.googletagmanager.com/gtag/js?id=G-X1KK3VPQ9G";
    window.addEventListener("load",()=>document.head.appendChild(tag),{once:true});
    </script>`;
  return <iframe key={path} title="Analytics" hidden sandbox="allow-scripts" referrerPolicy="no-referrer"
    srcDoc={html} />;
}

const fontLinks = new Map();
export function OptionalFonts({ href }) {
  const allowed = useFunctional();
  useEffect(() => {
    if (!allowed) return;
    let record = fontLinks.get(href);
    if (!record) {
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.referrerPolicy = "no-referrer";
      link.href = href;
      document.head.appendChild(link);
      record = { link, users: 0 };
      fontLinks.set(href, record);
    }
    record.users++;
    return () => {
      if (--record.users === 0) {
        record.link.remove();
        fontLinks.delete(href);
      }
    };
  }, [allowed, href]);
  return null;
}

export default function CookieSettings({ path }) {
  const raw = useChoice();
  const choice = JSON.parse(raw || "{}");
  const [reopen, setReopen] = useState(false);
  const banner = useRef(null);
  const trigger = useRef(null);
  const visible = reopen || (raw === "" && !path?.startsWith("/operations-center"));
  useEffect(() => {
    if (reopen) banner.current?.focus({ preventScroll: true });
  }, [reopen]);
  useEffect(() => {
    if (raw === null) return;
    const stored = JSON.parse(raw || "{}");
    removeOptional(stored.functional, stored.analytics);
    const show = () => {
      trigger.current = document.activeElement;
      setReopen(true);
      banner.current?.focus({ preventScroll: true });
    };
    window.addEventListener(open, show);
    let timer;
    function expire() {
      const left = stored.saved + LIFETIME - Date.now();
      if (left <= 0) window.dispatchEvent(new Event(change));
      else timer = setTimeout(expire, Math.min(left, 86400000));
    }
    if (raw) expire();
    const close = e => { if (!e.key || e.key === KEY) setReopen(false); };
    window.addEventListener("storage", close);
    return () => {
      clearTimeout(timer);
      window.removeEventListener(open, show);
      window.removeEventListener("storage", close);
    };
  }, [raw]);
  function save(allow) {
    const text = JSON.stringify({ version: VERSION, saved: Date.now(), functional: allow, analytics: allow });
    try { localStorage.setItem(KEY, text); memory = undefined; }
    catch { memory = text; }
    setReopen(false);
    window.dispatchEvent(new Event(change));
    trigger.current?.focus({ preventScroll: true });
    trigger.current = null;
  }
  return <>
    {choice.analytics && <PublicAnalytics path={path} />}
    <OptionalFonts href={"https://fonts.googleapis.com/css2?family=Cormorant+Garamond:ital,wght@0,300;0,400;0,500;0,600;0,700;1,300;1,400;1,600;1,700&family=Jost:wght@300;400;500;600&family=Playfair+Display:ital,wght@0,400;0,600;0,700;1,400;1,600&display=swap"} />
    {visible && (
      <aside ref={banner} aria-label="Cookie settings" tabIndex={-1}
        className="fixed inset-x-3 bottom-[max(12px,env(safe-area-inset-bottom))] z-[99998] mx-auto flex max-h-[65dvh] max-w-[40rem] flex-col gap-3 overflow-auto rounded-2xl border border-[#d6c3a7] bg-[#fffcf6] p-3 text-[#432f23] shadow-xl sm:flex-row sm:items-center sm:px-4">
        <p className="text-[13px] leading-5">
          <strong>Essential cookies stay on.</strong> Optional cookies enable preferences and analytics.
        </p>
        <div className="grid shrink-0 grid-cols-2 gap-2">
          <button className={action + " bg-[#513526] text-white hover:bg-[#39261b]"} type="button" onClick={() => save(true)}>Accept All</button>
          <button className={action + " bg-white text-[#432f23] hover:bg-[#f5e8cf]"} type="button" onClick={() => save(false)}>Reject Optional</button>
        </div>
      </aside>
    )}
  </>;
}
