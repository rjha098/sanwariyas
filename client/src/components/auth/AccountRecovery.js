"use client";

import { useEffect, useState } from "react";
import { useAuth } from "@/hooks/useAuth";
import api from "@/lib/api";

const field = "mt-1 block w-full rounded-lg border border-[#bba98c] px-3 py-2.5 bg-white text-base text-[#432f23]";
const button = "min-h-11 px-4 py-2 rounded-lg bg-[#513526] text-white font-semibold disabled:opacity-60";
const receipt = "sanwariyas_recovery_deadline";
const deadline = (date) => new Date(date).toLocaleString(undefined, { dateStyle: "long", timeStyle: "long" });

function Code({ value, change }) {
  return <label className="block font-medium">Email code
    <input className={field} value={value} onChange={e => change(e.target.value)}
      required autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} />
  </label>;
}

export function DeleteAccount() {
  const { token, logout } = useAuth();
  const [sent, setSent] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function submit(remove) {
    if (busy || !token) return;
    setBusy(true);
    const cfg = { headers: { Authorization: "Bearer " + token }, skipRateLimitRetry: true };
    try {
      if (!remove) {
        const { data } = await api.post("/auth/delete-account/code", {}, cfg);
        setSent(true);
        setCode("");
        setMessage(data.message);
        return;
      }
      const { data } = await api.delete("/auth/delete-account", { ...cfg, data: { code, confirm: true } });
      if (!data?.success || !data.dueAt) throw new Error();
      try { sessionStorage.setItem(receipt, data.dueAt); }
      catch { window.alert(data.message + " " + deadline(data.dueAt)); }
      logout();
    } catch (e) {
      setMessage(e.response?.data?.message || "Could not confirm the result. Check your account or contact support.");
    } finally { setBusy(false); }
  }
  return (
    <section className="space-y-4 rounded-xl border border-red-200 bg-white p-6 text-sm leading-relaxed text-brand-coffee">
      <h2 className="font-display text-2xl text-brand-african">Delete account</h2>
      <p>This immediately signs you out and disables sign-in, purchases and account notifications.
        Your existing orders and refunds continue.</p>
      <p>To recover access, open Forgot password on the sign-in page and verify your registered email
        within <strong>30 days</strong>. After that, access cannot be restored. Eligible personal data
        is scheduled for removal or anonymization. Records needed for tax, invoices, disputes or ongoing service are retained.</p>
      <p><a href="/privacy" className="underline">Read the privacy policy</a></p>
      <button type="button" className={button} disabled={busy} onClick={() => submit(false)}>
        {sent ? "Request another code" : "Send deletion code"}
      </button>
      {sent && <form className="space-y-4" onSubmit={e => { e.preventDefault(); submit(true); }}>
        <Code value={code} change={setCode} />
        <label className="flex items-start gap-2">
          <input type="checkbox" required className="mt-1" />
          I understand that my account will be disabled now and recovery ends after 30 days.
        </label>
        <button className={button + " !bg-red-800"} disabled={busy}>Confirm account deletion</button>
        <button type="button" className="ml-3 underline" disabled={busy} onClick={() => {
          setSent(false); setCode(""); setMessage("");
        }}>Cancel</button>
      </form>}
      <p role="status">{message}</p>
    </section>
  );
}

export default function AccountRecovery({ offered }) {
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [due, setDue] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [restored, setRestored] = useState(false);
  useEffect(() => {
    // Consume the one-use receipt only on the surviving mount.
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      try {
        const value = sessionStorage.getItem(receipt);
        if (value && Date.parse(value) > Date.now()) setDue(value);
        sessionStorage.removeItem(receipt);
      } catch {}
    });
    return () => { active = false; };
  }, []);
  if (!offered && !due) return null;
  async function submit(verify) {
    if (busy) return;
    setBusy(true);
    try {
      const { data } = await api.post("/auth/recovery/" + (verify ? "verify" : "start"),
        verify ? { email, code } : { email }, { skipRateLimitRetry: true });
      setMessage(data.message);
      setCode("");
      setSent(true);
      if (verify) { setRestored(true); setEmail(""); }
    } catch (e) {
      setMessage(e.response?.data?.message || "Recovery unavailable. Please try again.");
    } finally { setBusy(false); }
  }
  if (restored) return <p className="mt-4 text-sm" role="status">{message} <a href="/login" className="underline">Sign in</a></p>;
  return (
    <div className="mt-5 text-sm leading-relaxed text-[#4b3527]">
      {due && <p role="status" className="mb-3 rounded-lg bg-[#fff5dc] p-4">
        Your account is disabled. Recover it before <strong>{deadline(due)}</strong>.
      </p>}
      <details className="rounded-xl border border-[#d8c6a5] bg-[#fffcf6] px-4">
        <summary className="cursor-pointer py-3 font-semibold">Recover a deleted account</summary>
        <form onSubmit={e => { e.preventDefault(); submit(sent); }} className="space-y-3 pb-4">
          <p>Within 30 days of requesting deletion, you can restore your account using a code sent to your verified email. Never share it.</p>
          <label className="block font-medium">Registered email
            <input type="email" className={field} required disabled={busy} autoComplete="email"
              value={email} onChange={e => { setEmail(e.target.value); setMessage(""); setSent(false); setCode(""); }} />
          </label>
          {sent && <Code value={code} change={setCode} />}
          <button className={button} type="submit" disabled={busy}>{sent ? "Verify and recover account" : "Send recovery code"}</button>
          {sent && <button className="ml-3 underline" type="button" disabled={busy} onClick={() => submit(false)}>Resend code</button>}
          <p role="status">{message}</p>
        </form>
      </details>
    </div>
  );
}
