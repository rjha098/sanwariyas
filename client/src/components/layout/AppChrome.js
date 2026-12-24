// FILE: client/src/components/layout/AppChrome.js
"use client";

import CookieSettings from "@/components/layout/CookieSettings";
import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { registerSignInRouter } from "@/lib/api";
import Navbar from "@/components/layout/Navbar";
import WhatsAppWidget from "@/components/ui/WhatsAppWidget";
import InquiryWidget from "@/components/ui/InquiryWidget";
import InquiryModal from "@/components/ui/InquiryModal";
import PushNotificationPrompt from "@/components/ui/PushNotificationPrompt";
import DiwaliGreeting from "@/components/festival/DiwaliGreeting";
import MinOrderTicker from "@/components/layout/MinOrderTicker";

export default function AppChrome({ children }) {
  const pathname = usePathname();
  const router = useRouter();
  useEffect(() => registerSignInRouter(path => router.replace(path)), [pathname, router]);
  const isAdminRoute = pathname?.startsWith("/operations-center");
  const isConversationPage = /^\/my-inquiries\/[^/]+/.test(pathname || "");

  if (isAdminRoute) {
    // Operations Center renders its own AdminHeader + NotificationBell.
    return (
      <>
        <CookieSettings path={pathname} />
        {children}
        <PushNotificationPrompt />
      </>
    );
  }

  return (
    <>
      <CookieSettings path={pathname} />
      <Navbar />
      <div className="flex-grow pt-[80px] pb-[var(--sw-ticker-total)]">
        {children}
      </div>{" "}
      {!isConversationPage && <WhatsAppWidget />}
      {!isConversationPage && <InquiryWidget />}
      <InquiryModal />
      <PushNotificationPrompt />
      <DiwaliGreeting />
      <MinOrderTicker />
    </>
  );
}
