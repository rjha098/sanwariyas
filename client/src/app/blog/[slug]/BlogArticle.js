"use client";
import NextImage from "next/image";
import { canResizePublicImage } from "@/lib/imageUrl";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useAuth } from "@/hooks/useAuth";
import api from "@/lib/api";

export function DraftPreview({ slug, imageBase }) {
  const { token, user, authChecking } = useAuth();
  const [result, setResult] = useState(null);
  const allowed = user?.role === "admin" && !!token;
  useEffect(() => {
    if (!allowed) return;
    const controller = new AbortController();
    api
      .get("/blogs/" + encodeURIComponent(slug), {
        headers: { Authorization: "Bearer " + token },
        params: { preview: true },
        signal: controller.signal,
      })
      .then(({ data }) => {
        if (!controller.signal.aborted)
          setResult({ token, slug, blog: data.data });
      })
      .catch(() => {
        if (!controller.signal.aborted) setResult({ token, slug, blog: null });
      });
    return () => controller.abort();
  }, [token, slug, allowed]);
  if (
    authChecking ||
    (allowed && (result?.token !== token || result?.slug !== slug))
  )
    return <p>Loading preview...</p>;
  if (!allowed || !result?.blog) return <p>Preview unavailable.</p>;
  return (
    <BlogArticle
      blog={result.blog}
      slug={slug}
      imageBase={imageBase}
      isPreview
    />
  );
}

export function BlogArticle({
  blog,
  slug,
  imageBase: IMAGE_URL,
  isPreview = false,
}) {
  const plainText = (blog.content || "").replace(/<[^>]*>/g, " ");
  const wordCount = plainText.trim().split(/\s+/).filter(Boolean).length;
  const readingTime = Math.max(1, Math.round(wordCount / 200));

  // YAHAN NAYA LOGIC HAI: Agar banner image hai toh wo dikhao, warna fallback purani wali image dikhao
  const displayImage = blog.bannerImage || blog.featuredImage;

  return (
    <article className="min-h-screen bg-brand-linen pb-24 overflow-x-hidden">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify([
            {
              "@context": "https://schema.org",
              "@type": "BlogPosting",
              mainEntityOfPage: {
                "@type": "WebPage",
                "@id": `https://sanwariyas.com/blog/${slug}`,
              },
              headline: blog.title,
              image: displayImage ? [`${IMAGE_URL}${displayImage}`] : [],
              datePublished: blog.createdAt,
              dateModified: blog.updatedAt || blog.createdAt,
              author: {
                "@type": "Organization",
                name: "SANWARIYAS Editorial Team",
              },
              publisher: {
                "@type": "Organization",
                name: "SANWARIYAS",
                logo: {
                  "@type": "ImageObject",
                  url: "https://sanwariyas.com/images/logooo.png",
                },
              },
            },
            {
              "@context": "https://schema.org",
              "@type": "BreadcrumbList",
              itemListElement: [
                {
                  "@type": "ListItem",
                  position: 1,
                  name: "Home",
                  item: "https://sanwariyas.com/",
                },
                {
                  "@type": "ListItem",
                  position: 2,
                  name: "Journal",
                  item: "https://sanwariyas.com/blog",
                },
                {
                  "@type": "ListItem",
                  position: 3,
                  name: blog.title,
                  item: `https://sanwariyas.com/blog/${slug}`,
                },
              ],
            },
          ]).replace(/</g, "\\u003c"),
        }}
      />

      {/* Hero Header */}
      <header className="sw-anim-hero relative max-w-3xl mx-auto px-5 pt-16 md:pt-24 pb-8 md:pb-10 text-center">
        <div
          aria-hidden="true"
          className="flex items-center justify-center gap-2 mb-6"
        >
          <span className="h-px w-8 bg-gradient-to-r from-transparent to-brand-terracotta/50" />
          <span className="w-1.5 h-1.5 rounded-full bg-brand-terracotta" />
          <span className="h-px w-8 bg-gradient-to-l from-transparent to-brand-terracotta/50" />
        </div>

        <div className="flex flex-wrap items-center justify-center gap-2.5 mb-6">
          <Link
            href="/blog"
            title="SANWARIYAS Ethnic Wear Manufacturer Blog"
            className="font-sans text-[10px] tracking-[0.2em] uppercase text-brand-tan hover:text-brand-terracotta transition-colors"
          >
            Journal
          </Link>
          <span className="w-1 h-1 rounded-full bg-brand-sand"></span>
          <span className="px-2.5 py-1 rounded-full bg-brand-terracotta/10 font-sans text-[10px] tracking-[0.2em] uppercase text-brand-terracotta font-semibold">
            {blog.category?.name || "Uncategorized"}
          </span>
          {isPreview && blog.status === "draft" && (
            <>
              <span className="w-1 h-1 rounded-full bg-brand-sand"></span>
              <span className="inline-flex items-center gap-1.5 font-sans text-[10px] tracking-[0.2em] uppercase text-red-600 font-bold border border-red-200 bg-red-50 px-2.5 py-1 rounded-full">
                <span className="sw-live-dot w-1.5 h-1.5 rounded-full bg-red-500" />
                Draft Preview
              </span>
            </>
          )}
        </div>

        <h1 className="font-display text-3xl sm:text-4xl md:text-5xl lg:text-6xl text-brand-bark leading-[1.12] mb-6">
          {blog.title}
        </h1>

        <p className="font-sans text-xs md:text-sm text-brand-tan uppercase tracking-widest">
          Published on{" "}
          {new Date(blog.createdAt).toLocaleDateString("en-US", {
            month: "long",
            day: "numeric",
            year: "numeric",
          })}
          <span className="mx-2 text-brand-sand">•</span>
          {readingTime} min read
        </p>

        <div
          aria-hidden="true"
          className="mx-auto mt-7 h-[2px] w-14 rounded-full bg-gradient-to-r from-transparent via-brand-terracotta to-transparent"
        />
      </header>

      {/* Featured/Banner image — NAYA FIX: Lamba container jisme landscape photo mast lagegi */}
      {displayImage && (
        <div className="sw-anim-image max-w-5xl mx-auto px-5 mb-14 md:mb-20">
          <div className="relative rounded-[28px] p-3 md:p-5 bg-gradient-to-br from-white via-[#FBF4E7] to-[#F3E4C8] ring-1 ring-brand-sand/70 shadow-[0_25px_70px_-20px_rgba(87,67,37,0.35)]">
            <span aria-hidden="true" className="sw-corner sw-corner-tl" />
            <span aria-hidden="true" className="sw-corner sw-corner-br" />
            <NextImage width={1280} height={720} fetchPriority="high" sizes="(max-width: 1024px) 100vw, 1100px" unoptimized={isPreview || !canResizePublicImage(IMAGE_URL + displayImage)}
              src={`${IMAGE_URL}${displayImage}`}
              alt={`${blog.title} - SANWARIYAS Ethnic Wear Manufacturer Journal`}
              loading="eager"
              decoding="async"
              className="relative z-[1] w-full max-h-[60vh] object-cover rounded-2xl mx-auto"
            />
          </div>
        </div>
      )}

      {/* Blog Content */}
      <div className="sw-anim-content max-w-3xl mx-auto px-5">
        <div
          className="sw-article-content"
          dangerouslySetInnerHTML={{ __html: blog.content }}
        />

        <div className="mt-16 pt-8 border-t border-brand-sand/40 flex flex-col gap-8">
          {blog.tags && blog.tags.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-sans text-xs tracking-widest uppercase text-brand-tan mr-1">
                Tags
              </span>
              {blog.tags.map((tag) => (
                <span
                  key={tag}
                  className="px-3 py-1.5 bg-white border border-brand-sand rounded-full font-sans text-xs text-[#70543E] hover:border-brand-terracotta hover:text-brand-terracotta transition-colors"
                >
                  #{tag}
                </span>
              ))}
            </div>
          )}

          <div className="flex justify-center">
            <Link
              href="/blog"
              className="inline-flex items-center gap-2 font-sans text-xs tracking-[0.2em] uppercase font-bold text-brand-rust border border-brand-sand rounded-full px-6 py-3 hover:bg-brand-rust hover:text-white hover:border-brand-rust transition-colors"
            >
              <span aria-hidden="true">←</span> Back to Journal
            </Link>
          </div>
        </div>
      </div>
    </article>
  );
}
