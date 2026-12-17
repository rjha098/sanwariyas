// Backend that serves locally-uploaded product images (/uploads/...). Without this,
// next/image refuses those images on Vercel (only localhost:5000 was allowed).
const apiImagePatterns = (() => {
  try {
    const u = new URL(process.env.NEXT_PUBLIC_API_URL || "");
    return [
      {
        protocol: u.protocol.replace(":", ""),
        hostname: u.hostname,
        ...(u.port ? { port: u.port } : {}),
        pathname: "/uploads/**",
      },
    ];
  } catch {
    return [];
  }
})();

/** @type {import('next').NextConfig} */
const nextConfig = {
  images: {
    remotePatterns: [
      { protocol: "http", hostname: "localhost", port: "5000", pathname: "/uploads/**" },
      { protocol: "http", hostname: "127.0.0.1", port: "5000", pathname: "/uploads/**" },
      { protocol: "https", hostname: "images.unsplash.com" },
      { protocol: "https", hostname: "plus.unsplash.com" },
      // Cloudflare R2 product images (bulk import)
      { protocol: "https", hostname: "images.sanwariyas.com" },
      { protocol: "https", hostname: "**.r2.dev" },
      // production backend (from NEXT_PUBLIC_API_URL at build time) for /uploads images
      ...apiImagePatterns,
      // any other custom R2 domain set in R2_PUBLIC_HOST at build time
      ...(process.env.R2_PUBLIC_HOST
        ? [{ protocol: "https", hostname: process.env.R2_PUBLIC_HOST }]
        : []),
    ],
  },

  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-XSS-Protection", value: "1; mode=block" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
        ],
      },
    ];
  },
};

module.exports = nextConfig;