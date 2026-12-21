// FILE: client/src/components/layout/Navbar.js

"use client";
import NotificationBell from "@/components/ui/NotificationBell";
import { useState, useEffect } from "react";
import Link from "next/link";
import Image from "next/image";
import { usePathname, useRouter } from "next/navigation";
import { useAuth } from "@/hooks/useAuth";
import ConfirmDialog from "@/components/ui/ConfirmDialog";

import { useCart } from "@/hooks/useCart";
import { SHOP_ENABLED } from "@/lib/shopConfig";

// "View Catalogue" popup kitni der baad aaye (milliseconds).
// 12 sec = 12000, 30 sec = 30000
const CATALOGUE_HINT_DELAY = 12000;
const CATALOGUE_HINT_KEY = "sw_cat_hint_seen";

const navLinks = [
  {
    href: "/",
    label: "Home",
    title: "SANWARIYAS Wholesale Ethnic Wear Manufacturer",
  },

  {
    href: "/products",
    label: "Products",
    title: "SANWARIYAS Wholesale Products - Ethnic Wear Manufacturer",
  },
  {
    href: "/lookbook",
    label: "Catalogues",
    title: "SANWARIYAS Catalogues | Wholesale Ethnic Wear Collections",
  },
  {
    id: "discover",
    type: "megamenu",
    label: "Discover ▾",
    title: "Discover More",
    columns: [
      {
        title: "Company",
        links: [
          {
            href: "/about",
            label: "About Us",
            title: "About SANWARIYAS Manufacturer",
          },
          {
            href: "/contact",
            label: "Inquire",
            title: "Contact Sanwariyas - Send an Inquiry",
          },
        ],
      },
      {
        title: "Collections & Media",
        links: [
          { href: "/lookbook", label: "View Catalogue" },
          { href: "/blog", label: "Journal & Blog" },
          {
            href: "/exportdocs",
            label: "Export",
            title: "SANWARIYAS Wholesale Export Documents & Guidelines",
          },
        ],
      },
      {
        title: "Support",
        links: [
          { href: "/faq", label: "FAQs" },
          { href: "/terms", label: "Terms & Conditions" },
        ],
      },
    ],
  },
];

export default function Navbar() {
  const [menuOpen, setMenuOpen] = useState(false);
  const [mobMegaOpen, setMobMegaOpen] = useState(false);
  const [hoveredLink, setHoveredLink] = useState(null);
  const [logoHovered, setLogoHovered] = useState(false);
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);
  const [showCatHint, setShowCatHint] = useState(false);

  const pathname = usePathname();
  const router = useRouter();

  // Auth context and state
  const { isAuthenticated, isCustomer, user, logout } = useAuth();

  // Cart count for the header icon (the cart works for guests too).
  const { itemCount: cartItemCount } = useCart();

  useEffect(() => {
    setMenuOpen(false);
    setMobMegaOpen(false);
  }, [pathname]);

  // "View Catalogue" hint: ek hi baar timer chalta hai (page change par reset nahi hota).
  useEffect(() => {
    try {
      if (sessionStorage.getItem(CATALOGUE_HINT_KEY)) return;
    } catch {}

    const timer = setTimeout(() => setShowCatHint(true), CATALOGUE_HINT_DELAY);
    return () => clearTimeout(timer);
  }, []);

  const dismissCatHint = () => {
    setShowCatHint(false);
    try {
      sessionStorage.setItem(CATALOGUE_HINT_KEY, "1");
    } catch {}
  };

  // Admin / staff ko aur catalogue page par ye hint nahi dikhana
  const isStaffUser = user?.role === "admin" || user?.role === "staff";
  const canShowCatHint =
    showCatHint && pathname !== "/lookbook" && !isStaffUser;

  const handleLogout = () => {
    setMenuOpen(false);
    setShowLogoutConfirm(true);
  };

  const confirmLogout = () => {
    setShowLogoutConfirm(false);
    logout();
    router.push("/login");
  };

  // /login reads ?mode= only on first load, so when we are already on the
  // login page do a full navigation to make Log In / Register switch tabs.
  const goToAuth = (e, mode) => {
    setMenuOpen(false);
    if (pathname === "/login") {
      e.preventDefault();
      window.location.assign(
        mode === "signup" ? "/login?mode=signup" : "/login",
      );
    }
  };

  const getDashboardLink = () => {
    if (user?.role === "admin" || user?.role === "staff")
      return "/operations-center";
    return "/dashboard";
  };

  return (
    <>
      <ConfirmDialog
        open={showLogoutConfirm}
        title="Log out?"
        message="Are you sure you want to log out of your account?"
        confirmLabel="Log out"
        cancelLabel="Stay logged in"
        onConfirm={confirmLogout}
        onCancel={() => setShowLogoutConfirm(false)}
      />
      <style>{`
        .sw-nav-ul {
          position: absolute; bottom: -4px; left: 0;
          height: 2px; width: 0%; border-radius: 99px;
          background: linear-gradient(90deg, #BE6E5B, #8C4535);
          transition: width 0.3s ease;
        }
        .sw-nav-link:hover .sw-nav-ul,
        .sw-nav-link.active .sw-nav-ul { width: 100%; }

        .sw-nav-link { font-weight: 600 !important; }
.sw-cta-btn { transition: all 0.3s ease; }
        .sw-cta-btn:hover {
          transform: translateY(-2px);
          box-shadow: 0 10px 25px rgba(190,110,91,0.45) !important;
        }
        .sw-cta-btn:active { transform: scale(0.96); }

        /* Auth Link Style */
        .sw-auth-link {
          font-family: var(--font-jost), sans-serif;
          font-size: 12px;
          font-weight: 600;
          letter-spacing: 0.14em;
          text-transform: uppercase;
          color: #C07F4A;
          text-decoration: none;
          transition: color 0.3s ease;
          display: flex;
          align-items: center;
          gap: 6px;
          background: transparent;
          border: none;
          cursor: pointer;
        }
        .sw-auth-link:hover { color: #7A3D2A; }

        .sw-auth-box {
          padding: 7px 14px;
          border: 1px solid rgba(190,110,91,0.55);
          border-radius: 4px;
          color: #7A3D2A;
        }
        .sw-auth-box:hover {
          background: rgba(190,110,91,0.12);
          border-color: #BE6E5B;
        }

        .sw-nav-link:focus-visible,
        .sw-auth-link:focus-visible,
        .sw-cta-btn:focus-visible,
        .sw-mob-link:focus-visible {
          outline: 2px solid #7A3D2A;
          outline-offset: 4px;
          border-radius: 2px;
        }

        .sw-hbar {
          display: block; height: 2px;
          border-radius: 2px;
          transition: all 0.3s ease;
        }

        .sw-mob-link { transition: all 0.2s ease; }
        .sw-mob-link:hover { color: #BE6E5B !important; padding-left: 8px; }
      `}</style>

      <header
        role="banner"
        style={{
          position: "fixed",
          top: 0,
          left: 0,
          right: 0,
          zIndex: 50,
          background: "rgba(255, 245, 240, 0.97)",
          backdropFilter: "blur(16px)",
          WebkitBackdropFilter: "blur(16px)",
          borderBottom: "1px solid rgba(190,110,91,0.25)",
          boxShadow: "0 4px 20px rgba(190,110,91,0.12)",
        }}
      >
        {/* Main Nav Row */}
        <div
          style={{
            maxWidth: "1280px",
            margin: "0 auto",
            padding: "6px 24px",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          {/* LOGO */}
          <Link
            href="/"
            aria-label="SANWARIYAS Wholesale Homepage"
            onMouseEnter={() => setLogoHovered(true)}
            onMouseLeave={() => setLogoHovered(false)}
            style={{
              display: "flex",
              alignItems: "center",
              gap: "10px",
              textDecoration: "none",
            }}
          >
            <div
              style={{
                position: "relative",
                width: "70px",
                height: "70px",
                flexShrink: 0,
              }}
            >
              <Image
                src="/images/logooo.png"
                alt="SANWARIYAS Ethnic Wear Manufacturer Logo"
                fill
                className="object-contain"
                priority
              />
            </div>

            <div
              style={{
                display: "flex",
                flexDirection: "column",
                justifyContent: "center",
              }}
            >
              <span
                className="font-display text-2xl tracking-widest"
                style={{
                  lineHeight: "1",
                  color: logoHovered ? "#AE5C49" : "#C07F4A",
                  transition: "color 0.3s ease",
                }}
              >
                SANWARIYAS
              </span>

              <span
                style={{
                  fontFamily: "var(--font-jost), sans-serif",
                  fontSize: "9px",
                  letterSpacing: "0.28em",
                  textTransform: "uppercase",
                  marginTop: "4px",
                  color: logoHovered ? "#AE5C49" : "#C07F4A",
                  transition: "color 0.3s ease",
                }}
              >
                A True Story Of Elegance
              </span>
            </div>
          </Link>

          {/* DESKTOP NAV */}

          <nav
            aria-label="Main Navigation"
            className="hidden xl:flex"
            style={{
              alignItems: "center",
              gap: "clamp(16px, 1.5vw, 24px)",
              height: "100%",
            }}
          >
            {navLinks.map((link) => {
              const isActive = pathname === link.href;
              const isHovered = hoveredLink === (link.href || link.id);

              // MEGA MENU RENDERING (Desktop)
              if (link.type === "megamenu") {
                return (
                  <div
                    key={link.id}
                    className="group relative flex items-center"
                    onMouseEnter={() => setHoveredLink(link.id)}
                    onMouseLeave={() => setHoveredLink(null)}
                    style={{ height: "40px" }}
                  >
                    <button
                      className={`sw-nav-link ${isHovered ? "active" : ""}`}
                      style={{
                        position: "relative",
                        fontFamily: "var(--font-jost), sans-serif",
                        fontSize: "13px",
                        letterSpacing: "0.14em",
                        textTransform: "uppercase",
                        fontWeight: "500",
                        textDecoration: "none",
                        padding: "0",
                        background: "none",
                        border: "none",
                        cursor: "pointer",
                        color: isHovered ? "#BE6E5B" : "#C07F4A",
                        transition: "color 0.2s ease",
                        display: "flex",
                        alignItems: "center",
                      }}
                    >
                      {link.label}
                      <span aria-hidden="true" className="sw-nav-ul" />
                    </button>

                    {/* Dropdown Container */}
                    <div className="absolute top-[40px] left-1/2 -translate-x-1/2 w-max bg-brand-linen border border-brand-sand shadow-[0_10px_40px_rgba(87,67,37,0.15)] rounded-xl p-8 opacity-0 invisible group-hover:opacity-100 group-hover:visible transition-all duration-300 transform translate-y-3 group-hover:translate-y-0 z-[100] flex gap-12">
                      {link.columns.map((col, idx) => (
                        <div key={idx} className="flex flex-col min-w-[160px]">
                          <h3 className="font-sans text-[12px] font-semibold tracking-[0.15em] uppercase text-brand-rust mb-4 pb-2 border-b border-brand-sand/50">
                            {col.title}
                          </h3>
                          <ul className="flex flex-col gap-3">
                            {col.links.map((sublink) => (
                              <li key={sublink.href}>
                                <Link
                                  href={sublink.href}
                                  title={sublink.label}
                                  className="font-sans text-[13px] tracking-[0.08em] text-[#C07F4A] hover:text-brand-terracotta transition-colors flex items-center gap-2"
                                >
                                  <span className="w-1 h-1 rounded-full bg-brand-sand block"></span>
                                  {sublink.label}
                                </Link>
                              </li>
                            ))}
                          </ul>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              }

              // Normal Links
              return (
                <Link
                  key={link.href}
                  href={link.href}
                  title={link.title}
                  aria-current={isActive ? "page" : undefined}
                  className={`sw-nav-link${isActive ? " active" : ""}`}
                  onMouseEnter={() => setHoveredLink(link.href)}
                  onMouseLeave={() => setHoveredLink(null)}
                  style={{
                    position: "relative",
                    fontFamily: "var(--font-jost), sans-serif",
                    fontSize: "13px",
                    letterSpacing: "0.14em",
                    textTransform: "uppercase",
                    fontWeight: isActive ? "600" : "500",
                    textDecoration: "none",
                    padding: "0",
                    color: isActive
                      ? "#7A3D2A"
                      : isHovered
                        ? "#BE6E5B"
                        : "#C07F4A",
                    transition: "color 0.2s ease",
                    display: "flex",
                    alignItems: "center",
                  }}
                >
                  {link.label}
                  <span aria-hidden="true" className="sw-nav-ul" />
                </Link>
              );
            })}
          </nav>

          {/* AUTH, CTA + HAMBURGER */}
          <div style={{ display: "flex", alignItems: "center", gap: "16px" }}>
            {/* Desktop Auth */}
            <div className="hidden xl:flex items-center gap-4 mr-2 border-r border-brand-terracotta/20 pr-5">
              {isAuthenticated ? (
                <>
                  <Link
                    href={getDashboardLink()}
                    className="sw-auth-link"
                    aria-label="Dashboard"
                  >
                    Dashboard
                  </Link>
                  {/* 
                  {isCustomer && (
                    <Link
                      href="/dashboard?tab=orders"
                      className="sw-auth-link"
                      aria-label="My Orders"
                    >
                      My Orders
                    </Link>
                  )} */}

                  <button
                    onClick={handleLogout}
                    className="sw-auth-link"
                    aria-label="Log Out"
                  >
                    Log Out
                  </button>
                </>
              ) : (
                <>
                  <Link
                    href="/login"
                    onClick={(e) => goToAuth(e, "signin")}
                    className="sw-auth-link sw-auth-box"
                    aria-label="Log In"
                  >
                    Log In
                  </Link>
                  <Link
                    href="/login?mode=signup"
                    onClick={(e) => goToAuth(e, "signup")}
                    className="sw-auth-link sw-auth-box"
                    aria-label="Register for a new account"
                  >
                    Register
                  </Link>
                </>
              )}
            </div>

            {/* Cart icon — visible to everyone, guests included, since
                items can be added to the cart before logging in. */}
            {SHOP_ENABLED && (
              <Link
                href="/cart"
                aria-label={`Cart, ${cartItemCount} item${cartItemCount === 1 ? "" : "s"}`}
                className="hidden xl:flex"
                style={{
                  position: "relative",
                  alignItems: "center",
                  justifyContent: "center",
                  width: "36px",
                  height: "36px",
                  color: "#C07F4A",
                  transition: "color 0.2s ease",
                }}
              >
                <svg
                  aria-hidden="true"
                  focusable="false"
                  width="22"
                  height="22"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <circle cx="9" cy="21" r="1"></circle>
                  <circle cx="20" cy="21" r="1"></circle>
                  <path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6"></path>
                </svg>
                {cartItemCount > 0 && (
                  <span
                    aria-hidden="true"
                    style={{
                      position: "absolute",
                      top: "-4px",
                      right: "-6px",
                      minWidth: "16px",
                      height: "16px",
                      padding: "0 4px",
                      borderRadius: "999px",
                      background: "#BE6E5B",
                      color: "#FFFFFF",
                      fontSize: "10px",
                      fontWeight: "700",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      lineHeight: 1,
                    }}
                  >
                    {cartItemCount > 99 ? "99+" : cartItemCount}
                  </span>
                )}
              </Link>
            )}

            {/* CTA Button */}
            <Link
              href="/contact"
              className="sw-cta-btn hidden md:inline-flex"
              title="Send an Inquiry"
              aria-label="Inquire Now"
              style={{
                alignItems: "center",
                gap: "8px",
                padding: "10px 24px",
                borderRadius: "4px",
                background: "linear-gradient(135deg, #a07f61 0%, #BE6E5B 100%)",
                color: "#FFFFFF",
                fontFamily: "var(--font-jost), sans-serif",
                fontSize: "12px",
                fontWeight: "600",
                letterSpacing: "0.16em",
                textTransform: "uppercase",
                textDecoration: "none",
                border: "1px solid #8C4535",
                boxShadow: "0 4px 15px rgba(190,110,91,0.35)",
              }}
            >
              <span aria-hidden="true" style={{ fontSize: "12px" }}>
                ✦
              </span>{" "}
              Inquire Now
            </Link>

            {isAuthenticated && (
              <div className="hidden xl:block">
                <NotificationBell />
              </div>
            )}

            {/* HAMBURGER */}
            <button
              className="flex xl:hidden"
              onClick={() => setMenuOpen((o) => !o)}
              aria-expanded={menuOpen}
              aria-controls="sw-mobile-menu"
              aria-label={menuOpen ? "Close menu" : "Open menu"}
              style={{
                flexDirection: "column",
                gap: "6px",
                padding: "8px",
                background: "none",
                border: "none",
                cursor: "pointer",
              }}
            >
              <span
                className="sw-hbar"
                style={{
                  width: "24px",
                  transform: menuOpen
                    ? "rotate(45deg) translateY(8px)"
                    : "none",
                  background: menuOpen ? "#BE6E5B" : "#C07F4A",
                }}
              />
              <span
                className="sw-hbar"
                style={{
                  width: menuOpen ? "0" : "24px",
                  opacity: menuOpen ? 0 : 1,
                  background: "#C07F4A",
                }}
              />
              <span
                className="sw-hbar"
                style={{
                  width: "24px",
                  transform: menuOpen
                    ? "rotate(-45deg) translateY(-8px)"
                    : "none",
                  background: menuOpen ? "#BE6E5B" : "#C07F4A",
                }}
              />
            </button>
          </div>
        </div>

        {/* MOBILE MENU */}
        <nav
          id="sw-mobile-menu"
          aria-label="Mobile Navigation"
          aria-hidden={!menuOpen}
          className="xl:hidden"
          style={{
            maxHeight: menuOpen ? "100vh" : "0",
            opacity: menuOpen ? 1 : 0,
            visibility: menuOpen ? "visible" : "hidden",
            overflowY: "auto",
            transition: "all 0.5s ease-in-out",
            background: "linear-gradient(180deg, #FFF0EB 0%, #FFE8DF 100%)",
          }}
        >
          <div style={{ padding: "24px 32px", paddingBottom: "40px" }}>
            {navLinks.map((link) => {
              const isActive = pathname === link.href;

              // MEGA MENU RENDERING (Mobile Accordion)
              if (link.type === "megamenu") {
                return (
                  <div
                    key={link.id}
                    className="flex flex-col"
                    style={{ borderBottom: "1px solid rgba(190,110,91,0.2)" }}
                  >
                    <button
                      onClick={() => setMobMegaOpen(!mobMegaOpen)}
                      className="sw-mob-link"
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        padding: "16px 0",
                        color: mobMegaOpen ? "#7A3D2A" : "#C07F4A",
                        fontFamily: "var(--font-jost), sans-serif",
                        fontSize: "14px",
                        fontWeight: mobMegaOpen ? "600" : "500",
                        letterSpacing: "0.16em",
                        textTransform: "uppercase",
                        background: "none",
                        border: "none",
                      }}
                    >
                      <span>{link.label.replace(" ▾", "")}</span>
                      <span
                        aria-hidden="true"
                        style={{
                          color: mobMegaOpen ? "#7A3D2A" : "#BE6E5B",
                          fontSize: "18px",
                          transform: mobMegaOpen ? "rotate(90deg)" : "none",
                          transition: "transform 0.3s ease",
                        }}
                      >
                        ›
                      </span>
                    </button>
                    {/* Mobile Nested Links */}
                    <div
                      className={`overflow-hidden transition-all duration-300 ${mobMegaOpen ? "max-h-[800px] pb-4" : "max-h-0"}`}
                    >
                      {link.columns.map((col, idx) => (
                        <div
                          key={idx}
                          className="mb-4 pl-4 border-l border-brand-terracotta/20"
                        >
                          <h4 className="font-sans text-brand-rust text-[12px] font-semibold uppercase tracking-[0.16em] mb-2">
                            {col.title}
                          </h4>
                          <div className="flex flex-col gap-3 pl-2">
                            {col.links.map((sub) => (
                              <Link
                                key={sub.href}
                                href={sub.href}
                                title={sub.label}
                                onClick={() => setMenuOpen(false)}
                                className="font-sans text-[#C07F4A] text-[13px] uppercase tracking-wider hover:text-brand-terracotta transition-colors"
                              >
                                {sub.label}
                              </Link>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              }

              return (
                <Link
                  key={link.href}
                  href={link.href}
                  title={link.title}
                  onClick={() => setMenuOpen(false)}
                  className="sw-mob-link"
                  aria-current={isActive ? "page" : undefined}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    padding: "16px 0",
                    borderBottom: "1px solid rgba(190,110,91,0.2)",
                    color: isActive ? "#7A3D2A" : "#C07F4A",
                    fontFamily: "var(--font-jost), sans-serif",
                    fontSize: "14px",
                    fontWeight: isActive ? "600" : "500",
                    letterSpacing: "0.16em",
                    textTransform: "uppercase",
                    textDecoration: "none",
                  }}
                >
                  <span>{link.label}</span>
                  <span
                    aria-hidden="true"
                    style={{
                      color: isActive ? "#7A3D2A" : "#BE6E5B",
                      fontSize: "18px",
                    }}
                  >
                    ›
                  </span>
                </Link>
              );
            })}

            {/* Mobile Auth */}

            {SHOP_ENABLED && (
              <Link
                href="/cart"
                onClick={() => setMenuOpen(false)}
                className="sw-mob-link"
                aria-label={`Cart, ${cartItemCount} item${cartItemCount === 1 ? "" : "s"}`}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  padding: "16px 0",
                  borderBottom: "1px solid rgba(190,110,91,0.2)",
                  color: "#C07F4A",
                  fontFamily: "var(--font-jost), sans-serif",
                  fontSize: "14px",
                  fontWeight: "500",
                  letterSpacing: "0.16em",
                  textTransform: "uppercase",
                  textDecoration: "none",
                }}
              >
                <span>
                  Cart{cartItemCount > 0 ? ` (${cartItemCount})` : ""}
                </span>
                <span
                  aria-hidden="true"
                  style={{ color: "#BE6E5B", fontSize: "18px" }}
                >
                  ›
                </span>
              </Link>
            )}

            {isAuthenticated ? (
              <>
                <Link
                  href={getDashboardLink()}
                  onClick={() => setMenuOpen(false)}
                  className="sw-mob-link"
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    padding: "16px 0",
                    borderBottom: "1px solid rgba(190,110,91,0.2)",
                    color: "#C07F4A",
                    fontFamily: "var(--font-jost), sans-serif",
                    fontSize: "14px",
                    fontWeight: "500",
                    letterSpacing: "0.16em",
                    textTransform: "uppercase",
                    textDecoration: "none",
                  }}
                >
                  <span>Dashboard</span>
                  <span
                    aria-hidden="true"
                    style={{ color: "#BE6E5B", fontSize: "18px" }}
                  >
                    ›
                  </span>
                </Link>
                {isCustomer && (
                  <Link
                    href="/dashboard?tab=orders"
                    onClick={() => setMenuOpen(false)}
                    className="sw-mob-link"
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      padding: "16px 0",
                      borderBottom: "1px solid rgba(190,110,91,0.2)",
                      color: "#C07F4A",
                      fontFamily: "var(--font-jost), sans-serif",
                      fontSize: "14px",
                      fontWeight: "500",
                      letterSpacing: "0.16em",
                      textTransform: "uppercase",
                      textDecoration: "none",
                    }}
                  >
                    <span>My Orders</span>
                    <span
                      aria-hidden="true"
                      style={{ color: "#BE6E5B", fontSize: "18px" }}
                    >
                      ›
                    </span>
                  </Link>
                )}

                <button
                  onClick={handleLogout}
                  className="sw-mob-link"
                  style={{
                    width: "100%",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    padding: "16px 0",
                    borderBottom: "1px solid rgba(190,110,91,0.2)",
                    color: "#C07F4A",
                    fontFamily: "var(--font-jost), sans-serif",
                    fontSize: "14px",
                    fontWeight: "500",
                    letterSpacing: "0.16em",
                    textTransform: "uppercase",
                    background: "none",
                    border: "none",
                    cursor: "pointer",
                  }}
                >
                  <span>Log Out</span>
                  <span
                    aria-hidden="true"
                    style={{ color: "#BE6E5B", fontSize: "18px" }}
                  >
                    ›
                  </span>
                </button>
              </>
            ) : (
              <>
                <Link
                  href="/login"
                  onClick={(e) => goToAuth(e, "signin")}
                  className="sw-mob-link"
                  aria-label="Log In"
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    padding: "16px 0",
                    borderBottom: "1px solid rgba(190,110,91,0.2)",
                    color: "#C07F4A",
                    fontFamily: "var(--font-jost), sans-serif",
                    fontSize: "14px",
                    fontWeight: "500",
                    letterSpacing: "0.16em",
                    textTransform: "uppercase",
                    textDecoration: "none",
                  }}
                >
                  <span>Log In</span>
                  <span
                    aria-hidden="true"
                    style={{ color: "#BE6E5B", fontSize: "18px" }}
                  >
                    ›
                  </span>
                </Link>
                <Link
                  href="/login?mode=signup"
                  onClick={(e) => goToAuth(e, "signup")}
                  className="sw-mob-link"
                  aria-label="Register for a new account"
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    padding: "16px 0",
                    borderBottom: "1px solid rgba(190,110,91,0.2)",
                    color: "#7A3D2A",
                    fontFamily: "var(--font-jost), sans-serif",
                    fontSize: "14px",
                    fontWeight: "600",
                    letterSpacing: "0.16em",
                    textTransform: "uppercase",
                    textDecoration: "none",
                  }}
                >
                  <span>Register</span>
                  <span
                    aria-hidden="true"
                    style={{ color: "#BE6E5B", fontSize: "18px" }}
                  >
                    ›
                  </span>
                </Link>
              </>
            )}

            {/* Mobile CTA */}
            <Link
              href="/contact"
              onClick={() => setMenuOpen(false)}
              aria-label="Send Inquiry"
              style={{
                display: "block",
                textAlign: "center",
                marginTop: "32px",
                padding: "14px",
                borderRadius: "6px",
                background: "linear-gradient(135deg, #a07f61 0%, #BE6E5B 100%)",
                color: "#FFFFFF",
                fontFamily: "var(--font-jost), sans-serif",
                fontSize: "13px",
                fontWeight: "600",
                letterSpacing: "0.16em",
                textTransform: "uppercase",
                textDecoration: "none",
                border: "1px solid #8C4535",
                boxShadow: "0 8px 20px rgba(190,110,91,0.3)",
              }}
            >
              <span aria-hidden="true">✦ </span>
              Send Inquiry
              <span aria-hidden="true"> ✦</span>
            </Link>
          </div>
        </nav>
      </header>

      {/* VIEW CATALOGUE HINT (12 sec baad, sirf ek baar per session) */}
      {canShowCatHint && (
        <div
          role="status"
          style={{
            position: "fixed",
            right: "20px",
            bottom: "20px",
            zIndex: 60,
            maxWidth: "320px",
            padding: "16px 18px",
            borderRadius: "10px",
            background: "#FFF5F0",
            border: "1px solid rgba(190,110,91,0.35)",
            boxShadow: "0 10px 30px rgba(190,110,91,0.25)",
            fontFamily: "var(--font-jost), sans-serif",
          }}
        >
          <button
            onClick={dismissCatHint}
            aria-label="Close"
            style={{
              position: "absolute",
              top: "6px",
              right: "10px",
              background: "none",
              border: "none",
              cursor: "pointer",
              color: "#C07F4A",
              fontSize: "18px",
            }}
          >
            ×
          </button>
          <p
            style={{
              margin: 0,
              color: "#7A3D2A",
              fontSize: "14px",
              fontWeight: 600,
            }}
          >
            Explore our latest collections
          </p>
          <p
            style={{ margin: "4px 0 12px", color: "#C07F4A", fontSize: "13px" }}
          >
            Click below to browse our wholesale catalogues.
          </p>
          <Link
            href="/lookbook"
            onClick={dismissCatHint}
            style={{
              display: "inline-block",
              padding: "9px 18px",
              borderRadius: "4px",
              background: "linear-gradient(135deg, #a07f61 0%, #BE6E5B 100%)",
              color: "#fff",
              fontSize: "12px",
              fontWeight: 600,
              letterSpacing: "0.14em",
              textTransform: "uppercase",
              textDecoration: "none",
            }}
          >
            View Catalogue
          </Link>
        </div>
      )}
    </>
  );
}
