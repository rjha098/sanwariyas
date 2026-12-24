// FILE: client/src/lib/imageUrl.js
// PURPOSE: Resolve product image paths to a working URL, whether they come
// from the old Unsplash-seeded data (already absolute) or the new
// directory-upload system (relative "/uploads/products/xxx.jpg" — only
// exists on the backend server, not the Next.js frontend origin).

const BACKEND_URL = (
  process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000/api"
).replace(/\/api\/?$/, "");

export function getImageUrl(path) {
  if (!path) return "/images/placeholder.png";
  if (path.startsWith("http")) return path; // already absolute (e.g. Unsplash seed data)
  return `${BACKEND_URL}${path}`; // relative upload path — prefix with backend origin
}
export function productPhotos(product,colour="") {
  const unique = items => [...new Set(items.filter(url => typeof url==="string" &&
    /^(?:https?:\/\/[^/]|\/(?!\/))/i.test(url) && !/[\u0000-\u001f\\]/.test(url)))];
  const key = s => String(s||"").trim().toLowerCase();
  const base = unique([product.image,...(product.images||[])]);
  const groups = (product.colourImages||[]).map(c=>({name:key(c.colour),urls:unique(c.images||[])}));
  const plain = base.filter(url=>!groups.some(g=>g.urls.includes(url)));
  if(colour){
    const match=groups.find(g=>g.name===key(colour));
    return match?.urls.length ? match.urls : plain;
  }
  const hero=groups.find(g=>g.urls.includes(base[0]));
  if(hero)return unique([base[0],...hero.urls,...plain]);
  if(plain.length)return plain;
  const available=new Set((product.setConfigs||[]).flatMap(s=>s.colours.filter(c=>c.canOrder).map(c=>key(c.colour))));
  return groups.find(g=>g.urls.length&&available.has(g.name))?.urls || groups.find(g=>g.urls.length)?.urls || [];
}

// Resize only unsigned, public catalogue and blog assets on configured origins.
// Leave private links, custom R2 domains and arbitrary third-party URLs direct.
export function canResizePublicImage(src) {
  if (typeof src !== "string" || /[?#\\]/.test(src)) return false;
  if (/^\/images\/[\w.-]+\.(?:jpe?g|png|webp)$/i.test(src)) return true;
  try {
    const url = new URL(src);
    if (url.protocol !== "https:" || url.username || url.password ||
        !/\.(?:jpe?g|png|webp)$/i.test(url.pathname)) return false;
    if (url.origin === "https://images.sanwariyas.com")
      return url.pathname.startsWith("/products/");
    return url.origin === new URL(BACKEND_URL).origin &&
      /^\/uploads\/(products|blogs)\//.test(url.pathname);
  } catch {
    return false;
  }
}
