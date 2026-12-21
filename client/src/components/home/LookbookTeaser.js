// FILE: client/src/components/home/LookbookTeaser.js
import Link from "next/link";

export default function LookbookTeaser() {
  return (
    <section
      aria-label="Brand Lookbook"
      className="bg-gradient-to-r from-brand-blush to-brand-peach py-8 border-b border-brand-terracotta/20"
    >
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 flex flex-col md:flex-row items-center justify-between gap-6 text-center md:text-left">
        <div>
          <p className="font-sans text-[10px] tracking-[0.4em] uppercase text-brand-terracotta font-bold mb-2">
            Our Brand Story
          </p>
          <h2 className="font-display text-2xl md:text-3xl text-brand-rust font-bold">
            Explore Our Manufacturing & Seasonal Collections
          </h2>
        </div>
        <Link
          href="/lookbook"
          title="Explore SANWARIYAS Wholesale Lookbook"
          className="inline-flex items-center gap-2 px-8 py-3.5 bg-brand-rust text-brand-blush rounded-sm font-sans text-[10px] tracking-[0.2em] uppercase hover:bg-brand-terracotta transition-colors shadow-md"
        >
          View Lookbook <span aria-hidden="true">→</span>
        </Link>
      </div>
    </section>
  );
}
