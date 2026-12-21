// FILE: client/src/app/page.js

import Footer from "@/components/layout/Footer";
import HeroSection from "@/components/home/HeroSection";
import MarqueeTicker from "@/components/home/MarqueeTicker";
import TrustBadges from "@/components/home/TrustBadges";
import CategoriesSection from "@/components/home/CategoriesSection";
// import FeaturedProductsSection from "@/components/home/FeaturedProductsSection";
import InstagramReelsSection from "@/components/home/InstagramReelsSection";
import ManufacturingInfoSections from "@/components/home/ManufacturingInfoSections";
import WhyUsSection from "@/components/home/WhyUsSection";
import InquiryCTASection from "@/components/home/InquiryCTASection";
import DiwaliBanner from "@/components/festival/DiwaliBanner";
import LookbookTeaser from "@/components/home/LookbookTeaser";

// import { fetchProducts } from "@/lib/api";

//  Highly optimized Metadata for E-commerce B2B Homepage
export const metadata = {
  title: "Wholesale Ethnic Wear Manufacturer in Jaipur | SANWARIYAS",
  description:
    "SANWARIYAS is a premier wholesale ethnic wear manufacturer and B2B exporter in Jaipur, Rajasthan. We supply premium cotton suits, kurtis, muslin, organza, and silk collections for global boutiques and retailers.",
  keywords: [
    "wholesale ethnic wear manufacturer Jaipur",
    "B2B ethnic wear exporter India",
    "cotton suit manufacturer Jaipur",
    "wholesale kurti supplier India",
    "bulk ethnic clothing manufacturer",
    "premium muslin and organza wholesale",
  ],
  alternates: { canonical: "https://sanwariyas.com/" },
  openGraph: {
    type: "website",
    locale: "en_IN",
    url: "https://sanwariyas.com/",
    siteName: "SANWARIYAS Wholesale",
    title: "SANWARIYAS — Wholesale Ethnic Wear Manufacturer",
    description:
      "B2B ethnic wear manufacturer. Low MOQ, custom OEM manufacturing, and global shipping for fashion boutiques.",
    images: [
      {
        url: "/images/og-home.png",
        width: 1200,
        height: 630,
        alt: "SANWARIYAS Wholesale Ethnic Wear",
      },
    ],
  },
  robots: { index: true, follow: true },
};

const homepageSchema = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "Organization",
      "@id": "https://sanwariyas.com/#organization",
      name: "SANWARIYAS",
      url: "https://sanwariyas.com/",
      logo: "https://sanwariyas.com/images/og-home.png",
      description:
        "Premier wholesale ethnic wear manufacturer and B2B exporter in Jaipur, Rajasthan.",
      contactPoint: {
        "@type": "ContactPoint",
        contactType: "customer service",
        availableLanguage: ["English", "Hindi"],
      },
    },
    {
      "@type": "WebSite",
      "@id": "https://sanwariyas.com/#website",
      url: "https://sanwariyas.com/",
      name: "SANWARIYAS Wholesale",
      publisher: {
        "@id": "https://sanwariyas.com/#organization",
      },
    },
  ],
};

// async function getFeaturedProducts() {
//   try {
//     const data = await fetchProducts({ featured: "true", limit: 4 });
//     return data.products || [];
//   } catch {
//     return [];
//   }
// }

export default async function HomePage() {
  // const featuredProducts = await getFeaturedProducts();

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(homepageSchema) }}
      />
      {/* <Navbar /> */}
      <main id="main-content">
        <HeroSection />

        <LookbookTeaser />

        <MarqueeTicker />
        {/* <FeaturedProductsSection products={featuredProducts} /> */}
        <InstagramReelsSection />
        <ManufacturingInfoSections />
        <TrustBadges />

        <WhyUsSection />
        <CategoriesSection />
        <InquiryCTASection />
      </main>
      <Footer />
    </>
  );
}
