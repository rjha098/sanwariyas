// FILE: client/src/components/admin/AdminGuard.js
"use client";

import { useEffect, Suspense } from "react";
import { orderSignIn } from "@/lib/tokenStorage";
import { notFound, usePathname, useSearchParams, useRouter } from "next/navigation";
import { useAuth } from "@/hooks/useAuth";

// Only mailed order links offer sign-in to guests. Other private routes retain their 404.
export default function AdminGuard({ children }) {
  return <Suspense fallback={null}><Gate>{children}</Gate></Suspense>;
}

function Gate({ children }) {
  const path = usePathname();
  const search = useSearchParams();
  const router = useRouter();
  const login = orderSignIn(path, search);
  const invited = path.startsWith("/operations-center/orders/") && login !== "/login";
  const { authChecking, isAuthenticated, isAdmin, isStaff } = useAuth();

  const needsLogin = !authChecking && !isAuthenticated && invited;
  useEffect(() => {
    if (needsLogin) router.replace(login);
  }, [needsLogin, login, router]);
  const isAuthorizedTeamMember = isAuthenticated && (isAdmin || (isStaff && !invited));

  // NOTE: the heartbeat is NOT sent here any more. AuthProvider (mounted in the
  // root layout via AppProviders) already pings /auth/heartbeat every 60s for
  // every signed-in user on every page, so a second timer here only doubled
  // the requests for admin/staff.

  if (authChecking || needsLogin) {
    return (
      <div className="min-h-screen bg-[#f8f4ec] flex items-center justify-center">
        <p className="font-sans text-sm tracking-[0.3em] uppercase text-brand-coffee/60">
          Checking session...
        </p>
      </div>
    );
  }

  if (!isAuthorizedTeamMember) {
    notFound();
  }

  return children;
}


