// FILE: client/src/app/blog/[slug]/page.js

import { BlogArticle, DraftPreview } from "./BlogArticle";
import { notFound } from "next/navigation";
import { headers } from "next/headers";

export const dynamic = "force-dynamic";

const BACKEND_URL = (
  process.env.BACKEND_URL ||
  process.env.NEXT_PUBLIC_API_URL ||
  "http://127.0.0.1:5000/api"
).replace(/\/api\/?$/, "");

const IMAGE_URL = (
  process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000/api"
).replace(/\/api\/?$/, "");

async function getBlog(slug) {
  try {
    const url = `${BACKEND_URL}/api/blogs/${encodeURIComponent(slug)}`;
    const res = await fetch(url, { cache: "no-store" });

    if (!res.ok) {
      return null;
    }

    const data = await res.json();
    return data?.data || null;
  } catch (err) {
    return null;
  }
}

export async function generateMetadata({ params, searchParams }) {
  const { slug } = await params;
  if ((await searchParams)?.preview === "true")
    return { title: "Admin preview", robots: { index: false, follow: false } };
  const blog = await getBlog(slug);
  if (!blog || blog.status !== "published") {
    return {
      title: "Story Not Found | SANWARIYAS",
      robots: { index: false, follow: false },
    };
  }

  // Use bannerImage for SEO OG graph if available, else fallback to featuredImage
  const seoImage = blog.bannerImage ? `${IMAGE_URL}${blog.bannerImage}` : (blog.featuredImage ? `${IMAGE_URL}${blog.featuredImage}` : "/images/og-blog.png");

  return {
    title: `${blog.title} | SANWARIYAS Wholesale Ethnic Wear Journal`,
    description: blog.excerpt || `Read ${blog.title} on SANWARIYAS Journal.`,
    alternates: { canonical: `/blog/${slug}` },
    openGraph: {
      url: `https://sanwariyas.com/blog/${slug}`,
      title: `${blog.title} | SANWARIYAS B2B Journal`,
      description: blog.excerpt || `Read ${blog.title} on SANWARIYAS Journal.`,
      type: "article",
      images: seoImage ? [seoImage] : [],
    },
    twitter: {
      card: "summary_large_image",
      title: `${blog.title} | SANWARIYAS B2B Journal`,
      images: seoImage ? [seoImage] : [],
    },
  };
}

const ARTICLE_STYLES = `
  @import url('https://fonts.googleapis.com/css2?family=Cormorant+Garamond:ital,wght@0,400;0,600;0,700;1,400;1,600&family=Jost:wght@300;400;500;600&display=swap');

  @keyframes swFadeUp {
    from { opacity: 0; transform: translateY(18px); }
    to   { opacity: 1; transform: translateY(0); }
  }
  @keyframes swLiveDot {
    0%, 100% { opacity: 1; transform: scale(1); }
    50%      { opacity: 0.4; transform: scale(1.4); }
  }

  .sw-anim-hero    { animation: swFadeUp 0.7s cubic-bezier(0.22,1,0.36,1) both; }
  .sw-anim-image   { animation: swFadeUp 0.8s cubic-bezier(0.22,1,0.36,1) 0.1s both; }
  .sw-anim-content { animation: swFadeUp 0.8s cubic-bezier(0.22,1,0.36,1) 0.18s both; }
  .sw-live-dot     { animation: swLiveDot 1.6s ease-in-out infinite; }

  .sw-corner { position: absolute; width: 26px; height: 26px; opacity: 0.65; pointer-events: none; }
  .sw-corner-tl { top: -8px; left: -8px; border-top: 2px solid #BE6E5B; border-left: 2px solid #BE6E5B; border-radius: 8px 0 0 0; }
  .sw-corner-br { bottom: -8px; right: -8px; border-bottom: 2px solid #BE6E5B; border-right: 2px solid #BE6E5B; border-radius: 0 0 8px 0; }

  .sw-article-content {
    font-family: 'Jost', sans-serif;
    color: #70543E;
    font-size: clamp(15.5px, 1.6vw, 17.5px);
    line-height: 1.9;
  }
  .sw-article-content > *:first-child { margin-top: 0; }
  .sw-article-content > *:last-child  { margin-bottom: 0; }

  .sw-article-content p { margin: 0 0 1.6em; }
  .sw-article-content > p:first-of-type::first-letter {
    font-family: 'Cormorant Garamond', serif;
    font-weight: 700;
    font-size: 3.6em;
    line-height: 0.8;
    float: left;
    padding: 0.06em 0.12em 0 0;
    color: #BE6E5B;
  }

  .sw-article-content h1,
  .sw-article-content h2,
  .sw-article-content h3,
  .sw-article-content h4,
  .sw-article-content h5,
  .sw-article-content h6 {
    font-family: 'Cormorant Garamond', serif;
    color: #574325;
    font-weight: 700;
    line-height: 1.25;
    margin: 1.9em 0 0.7em;
  }
  .sw-article-content h2 { font-size: clamp(1.55rem, 3vw, 2.1rem); }
  .sw-article-content h3 { font-size: clamp(1.3rem, 2.4vw, 1.65rem); }
  .sw-article-content h4 {
    font-family: 'Jost', sans-serif;
    font-size: 0.95rem;
    letter-spacing: 0.12em;
    text-transform: uppercase;
    color: #BE6E5B;
  }

  .sw-article-content a {
    color: #BE6E5B;
    text-decoration: underline;
    text-underline-offset: 3px;
    text-decoration-thickness: 1px;
    transition: color 0.2s ease;
  }
  .sw-article-content a:hover { color: #7A3D2A; }

  .sw-article-content strong { color: #574325; font-weight: 700; }
  .sw-article-content em { font-style: italic; }

  .sw-article-content ul,
  .sw-article-content ol {
    margin: 0 0 1.6em;
    padding-left: 1.4em;
  }
  .sw-article-content li { margin-bottom: 0.6em; }
  .sw-article-content li::marker { color: #BE6E5B; }

  .sw-article-content blockquote {
    margin: 2em 0;
    padding: 0.4em 0 0.4em 1.3em;
    border-left: 3px solid #E8D5A3;
    font-family: 'Cormorant Garamond', serif;
    font-style: italic;
    font-size: 1.2em;
    color: #8a6a4a;
  }

  .sw-article-content img {
    display: block;
    max-width: 100%;
    height: auto;
    margin: 2.2em auto;
    border-radius: 1rem;
    box-shadow: 0 20px 45px -18px rgba(87,67,37,0.35);
  }

  .sw-article-content hr {
    border: 0;
    border-top: 1px solid #E8D5A3;
    margin: 3em 0;
  }

  .sw-article-content code {
    background: #FAF3E8;
    color: #7A3D2A;
    padding: 0.15em 0.45em;
    border-radius: 0.35em;
    font-size: 0.9em;
  }
  .sw-article-content pre {
    background: #574325;
    color: #FAF3E8;
    padding: 1.2em 1.4em;
    border-radius: 0.9em;
    overflow-x: auto;
    margin: 2em 0;
  }
  .sw-article-content pre code { background: transparent; color: inherit; padding: 0; }

  .sw-article-content table {
    width: 100%;
    border-collapse: collapse;
    margin: 2em 0;
    font-size: 0.92em;
  }
  .sw-article-content th,
  .sw-article-content td {
    text-align: left;
    padding: 0.7em 0.9em;
    border-bottom: 1px solid rgba(232,213,163,0.6);
  }
  .sw-article-content th {
    font-family: 'Cormorant Garamond', serif;
    color: #574325;
    font-weight: 700;
  }
`;

export default async function SingleBlogPage({ params, searchParams }) {
  const { slug } = await params;
  const preview = (await searchParams)?.preview === "true";
  const blog = preview ? null : await getBlog(slug);
  if (!preview && blog?.status !== "published") notFound();
  return <>
    <style dangerouslySetInnerHTML={{ __html: ARTICLE_STYLES }} />
    {preview ? <DraftPreview slug={slug} imageBase={IMAGE_URL} />
      : <BlogArticle blog={blog} slug={slug} imageBase={IMAGE_URL} />}
  </>;
}

