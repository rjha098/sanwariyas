// FILE: client/src/components/home/CategoriesSection.js
import ArchMarquee from "./ArchMarquee";

const categories = [
  {
    name: "Straight 3 Piece",
    slug: "straight-3piece-suit",
    image: "/images/suits/Straight3piece/3-piece-suit1.png",
    count: "Kurta • Pant • Dupatta",
    seoKeyword: "Ladies Cotton Suit Manufacturer",
  },
  {
    name: "A-Line Suits",
    slug: "a-line-suit",
    image: "/images/suits/A-Line/a-line1.png",
    count: "A-Line • Party • Festive",
    seoKeyword: "Jaipur Ethnic Wear Manufacturer",
  },
  {
    name: "Anarkali Kurtis",
    slug: "anarkali-kurti",
    image: "/images/suits/Anarkali/anarkali2.png",
    count: "Anarkali • Festive • Designer",
    seoKeyword: "Wholesale Ethnic Wear Supplier India",
  },
  {
    name: "Co-Ord Sets",
    slug: "co-ord-sets",
    image: "/images/suits/cordset/co-ordsets1.png",
    count: "Matching Sets • Trendy • Modern",
    seoKeyword: "Designer Co-Ord Set Manufacturer",
  },

  {
    name: "Short Kurtis",
    slug: "short-kurti",
    image: "/images/suits/short-Kurtis/short-kurtis1.png",
    count: "Casual • Printed • Daily Wear",
    seoKeyword: "Wholesale Cotton Kurti Supplier",
  },
  {
    name: "Long Kurtis",
    slug: "long-kurti",
    image: "/images/suits/LongKurtis/long-kurtis1.png",
    count: "Straight • Ethnic • Elegant",
    seoKeyword: "Indian Ethnic Wear Manufacturer",
  },
];

const marqueeItems = categories.map((cat) => ({
  id: cat.slug,
  name: cat.name,
  note: cat.count,
  src: cat.image,
  href: "/contact",
  alt: `${cat.name} - ${cat.seoKeyword}`,
}));

export default function CategoriesSection() {
  return (
    <>
      {/*  SEO FIX: Enriched ItemList Schema with 'Thing' entities and Image URLs for better Knowledge Graph integration */}
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify({
            "@context": "https://schema.org",
            "@type": "ItemList",
            name: "SANWARIYAS Wholesale Ethnic Wear Collections",
            description:
              "Signature ethnic wear collections manufactured in Jaipur including Cotton Suits, Kurtis, and Co-ord Sets.",
            itemListElement: categories.map((cat, index) => ({
              "@type": "ListItem",
              position: index + 1,
              item: {
                "@type": "Thing",
                name: cat.name,
                image: `https://sanwariyas.com${cat.image}`,
              },
            })),
          }),
        }}
      />
      <section
        aria-labelledby="categories-heading"
        className="py-24 md:py-32 relative overflow-hidden"
        style={{
          background:
            "linear-gradient(160deg,#FDF7F2 0%,#F5E8D8 50%,#F2D9C3 100%)",
        }}
      >
        {/* Dot grid */}
        <div
          aria-hidden="true"
          className="absolute inset-0 opacity-[0.045]"
          style={{
            backgroundImage: "radial-gradient(#7A3D2A 1.8px,transparent 1.8px)",
            backgroundSize: "30px 30px",
          }}
        />

        {/* Top / bottom rules */}
        <div
          aria-hidden="true"
          className="absolute top-0 inset-x-0 h-px bg-gradient-to-r from-transparent via-brand-terracotta/30 to-transparent"
        />
        <div
          aria-hidden="true"
          className="absolute bottom-0 inset-x-0 h-px bg-gradient-to-r from-transparent via-brand-terracotta/30 to-transparent"
        />

        <div className="relative max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          {/* Header */}
          <div className="text-center mb-16 md:mb-20">
            {/* <p className="font-sans text-[10px] md:text-xs tracking-[0.7em] uppercase text-brand-terracotta font-bold mb-4">
              Wholesale Collections
            </p> */}
            <h2
              id="categories-heading"
              className="font-display text-4xl md:text-5xl lg:text-6xl text-brand-rust leading-tight drop-shadow-sm font-bold"
            >
              Our Signature Collections
              {/*  SEO FIX: Mapped to #1 Priority B2B Keyword */}
              <span className="sr-only">
                {" "}
                - Wholesale Ethnic Wear Supplier India
              </span>
            </h2>
            <div
              aria-hidden="true"
              className="flex items-center justify-center gap-4 mt-6"
            >
              <div className="h-[2px] w-16 md:w-20 bg-gradient-to-r from-transparent to-brand-terracotta" />
              <span className="text-brand-terracotta text-lg animate-pulse">
                ✦
              </span>
              <div className="h-[2px] w-16 md:w-20 bg-gradient-to-l from-transparent to-brand-terracotta" />
            </div>
            <p className="font-serif italic text-brand-tan mt-6 text-sm md:text-lg max-w-xl mx-auto font-medium">
              Handpicked styles from Jaipur&apos;s finest looms — sourced directly
              for your store.
            </p>
          </div>
        </div>

        <ArchMarquee
          items={marqueeItems}
          label="SANWARIYAS wholesale collections"
          ctaLabel="Inquire"
          direction="left"
          tilt
        />
      </section>
    </>
  );
}
