// FILE: client/src/app/order-view/[token]/page.js
"use client";

import { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import { useAuth } from "@/hooks/useAuth";
import { fetchOrderByLink } from "@/lib/api";
import { orderSignIn } from "@/lib/tokenStorage";
import "./order-view.css";

// Old URLs are locators, never sign-in credentials. Keep the original token out
// of login URLs, including when two emails are opened in different tabs.
export default function OrderViewPage() {
  const { token } = useParams();
  const router = useRouter();
  const { token: access, authChecking, isAuthenticated, isAdmin } = useAuth();
  const [problem, setProblem] = useState("");

  useEffect(() => {
    if (authChecking) return;
    let stopped = false;
    async function resolve() {
      const resume = /^resume-[a-f0-9-]{36}$/.test(token);
      const key = "order:" + token;
      const secret = resume ? sessionStorage.getItem(key) : token;
      if (!/^[A-Za-z0-9_-]{43}$/.test(secret || "")) throw Error();
      if (!isAuthenticated) {
        const handle = resume ? token : "resume-" + crypto.randomUUID();
        if (!resume) sessionStorage.setItem("order:" + handle, secret);
        router.replace(orderSignIn("/order-view/" + handle));
        return;
      }
      const { orderId } = await fetchOrderByLink(secret, access);
      if (stopped) return;
      if (!/^[a-f0-9]{24}$/.test(orderId)) throw Error();
      if (resume) sessionStorage.removeItem(key);
      router.replace(isAdmin ? "/operations-center/orders/" + orderId + "?from=email"
        : "/my-orders/" + orderId + "?view=summary");
    }
    resolve().catch((err) => {
      if (stopped) return;
      if (/^resume-/.test(token) && [403, 404].includes(err.response?.status)) {
        try { sessionStorage.removeItem("order:" + token); } catch {}
      }
      setProblem(err?.response?.status >= 500 || err?.isAxiosError && !err.response
        ? "Could not reach the store. Please retry."
        : "Check the account, reopen the original link or find the order in My Orders. The link may have expired.");
    });
    return () => { stopped = true; };
  }, [token, access, authChecking, isAuthenticated, isAdmin, router]);

  return (
    <main className="sw-page ov-wrap">
      <meta name="robots" content="noindex, nofollow" />
      <meta name="referrer" content="no-referrer" />
      {problem ? <>
        <h1 className="ov-title">Order link unavailable</h1>
        <p role="alert" className="mb-5">{problem}</p>
        <Link href={isAdmin ? "/operations-center/orders" : "/my-orders"} className="sw-btn sw-btn--primary">
          {isAdmin ? "Orders" : "My Orders"}
        </Link>
      </> : <p>Checking your order link…</p>}
    </main>
  );
}
