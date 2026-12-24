// Client:\src\components\ui\NOtificationBell.js

"use client";

import { useEffect, useEffectEvent, useState, useRef } from "react";
import { useRouter } from "next/navigation";
import {
  fetchUnreadCount,
  fetchNotifications,
  markNotificationsRead,
  clearReadNotifications,
} from "@/lib/api";
import { useAuth } from "@/hooks/useAuth";

export default function NotificationBell({ showMuteToggle = false }) {
  const { token, user, isAuthenticated } = useAuth();
  if (!isAuthenticated || !token || !user) return null;
  return <SessionBell key={user.id || user._id || user.email} token={token} showMuteToggle={showMuteToggle} />;
}

function SessionBell({ token, showMuteToggle }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [count, setCount] = useState(0);
  const [notifications, setNotifications] = useState([]);
  const [isMuted, setIsMuted] = useState(() => {
    try { return localStorage.getItem("admin_muted") === "true"; }
    catch { return false; }
  });
  const poll = useRef(null);
  const dropdownRef = useRef(null);
  const prevCountRef = useRef(0);

  const audioCtxRef = useRef(null);

  const playBeep = () => {
    try {
      if (!audioCtxRef.current) {
        audioCtxRef.current = new (
          window.AudioContext || window.webkitAudioContext
        )();
      }
      const ctx = audioCtxRef.current;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.type = "sine";
      osc.frequency.setValueAtTime(880, ctx.currentTime);
      gain.gain.setValueAtTime(0.1, ctx.currentTime);

      osc.start();
      gain.gain.exponentialRampToValueAtTime(0.00001, ctx.currentTime + 0.3);
      osc.stop(ctx.currentTime + 0.3);
    } catch (e) {
      // AudioContext fails gracefully
    }
  };

  const toggleMute = () => {
    const muted = !isMuted;
    setIsMuted(muted);
    try { localStorage.setItem("admin_muted", String(muted)); } catch {}
  };

  const receive = useEffectEvent((next, list) => {
    if (next > prevCountRef.current && !isMuted) playBeep();
    prevCountRef.current = next;
    setCount(next);
    setNotifications(list);
  });

  useEffect(() => {
    const load = async () => {
      if (poll.current) return;
      const request = new AbortController();
      poll.current = request;
      try {
        const [badge, list] = await Promise.all([
          fetchUnreadCount(token, request.signal),
          fetchNotifications(token, request.signal),
        ]);
        if (!request.signal.aborted) receive(badge.count || 0, list.notifications || []);
      } catch {
        request.abort(); // Keep the last complete snapshot until the next poll.
      } finally {
        if (poll.current === request) poll.current = null;
      }
    };
    const sync = () => {
      poll.current?.abort();
      poll.current = null;
      load();
    };
    const initial = setTimeout(load, 0);
    const interval = setInterval(() => {
      load();
      window.dispatchEvent(new Event("global_60s_sync"));
    }, 60000);
    window.addEventListener("notifications_read", sync);
    return () => {
      clearTimeout(initial);
      clearInterval(interval);
      window.removeEventListener("notifications_read", sync);
      poll.current?.abort();
      poll.current = null;
      audioCtxRef.current?.close().catch(() => {});
      audioCtxRef.current = null;
    };
  }, [token]);

  //  Instantly set offline on Tab Close / Hide
  useEffect(() => {
    if (!token) return;

    const handleSetOffline = () => {
      const rawApiUrl =
        process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000/api";
      const API_URL = rawApiUrl.endsWith("/api")
        ? rawApiUrl
        : `${rawApiUrl.replace(/\/+$/, "")}/api`;

      fetch(`${API_URL}/auth/offline`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        keepalive: true,
      }).catch(() => {});
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        handleSetOffline();
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("beforeunload", handleSetOffline);

    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("beforeunload", handleSetOffline);
    };
  }, [token]);

  useEffect(() => {
    const handleClickOutside = (event) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const handleOpen = async () => {
    const nextOpen = !open;
    setOpen(nextOpen);
    if (nextOpen && count > 0) {
      try {
        await markNotificationsRead(token);
        poll.current?.abort();
        setNotifications(rows => rows.map(row => ({...row, isRead: true})));
        setCount(0);
        prevCountRef.current = 0;
      } catch (err) {
        // console.error(err);
      }
    }
  };

  const handleNotificationClick = (n) => {
    setOpen(false);
    if (typeof n.link !== "string" || !/^\/(?![\/\\])/.test(n.link) ||
        /[\u0000-\u001f\\]/.test(n.link)) return;
    const target = new URL(n.link, window.location.origin);
    if (target.origin === window.location.origin && !target.pathname.startsWith("//"))
      router.push(target.pathname + target.search + target.hash);
  };

  const handleClearAll = async () => {
    if (!token || notifications.length === 0) return;
    try {
      await markNotificationsRead(token);
      await clearReadNotifications(token);
      poll.current?.abort();
      setNotifications([]);
      setCount(0);
      prevCountRef.current = 0;
    } catch (err) {
      // console.error("Failed to clear notifications:", err);
    }
  };


  return (
    <div className="relative flex items-center gap-2" ref={dropdownRef}>
      {/*  Admin Mute Toggle Button */}
      {showMuteToggle && (
        <button
          onClick={toggleMute}
          title={isMuted ? "Unmute Notifications" : "Mute Notifications"}
          className="text-[#A67C52] hover:text-brand-rust transition-colors p-1"
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 24 24"
            width="22"
            height="22"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            focusable="false"
          >
            <path d="M11 5 6 9H2v6h4l5 4V5Z" />
            {isMuted ? (
              <>
                <line x1="22" y1="9" x2="16" y2="15" />
                <line x1="16" y1="9" x2="22" y2="15" />
              </>
            ) : (
              <>
                <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
              </>
            )}
          </svg>
        </button>
      )}

      <button
        onClick={handleOpen}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={`${count} unread notifications. Toggle notification panel.`}
        className="relative flex items-center justify-center focus:outline-none focus:ring-2 focus:ring-[#A67C52] rounded-full"
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          fill="none"
          viewBox="0 0 24 24"
          strokeWidth={1.8}
          stroke="currentColor"
          className="w-6 h-6 text-[#A67C52]"
          aria-hidden="true"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M14.857 17.082a23.848 23.848 0 005.454-1.31A8.967 8.967 0 0018 9.75V9A6 6 0 006 9v.75a8.967 8.967 0 00-2.311 6.022 23.848 23.848 0 005.454 1.31m5.714 0a24.255 24.255 0 01-5.714 0m5.714 0a3 3 0 11-5.714 0"
          />
        </svg>
        {count > 0 && (
          <span
            aria-hidden="true"
            className="absolute -top-2 -right-2 min-w-[18px] h-[18px] rounded-full bg-red-600 text-white text-[10px] flex items-center justify-center font-bold"
          >
            {count}
          </span>
        )}
      </button>

      {open && (
        <div className="absolute right-0 top-10 mt-3 w-80 bg-white border shadow-xl rounded-lg z-50 max-h-96 overflow-y-auto">
          <div className="p-3 border-b flex justify-between items-center bg-brand-linen/30">
            <span className="font-semibold text-sm text-brand-bark">
              Notifications
            </span>
            {notifications.length > 0 && (
              <button
                onClick={handleClearAll}
                aria-label="Clear all notifications"
                className="text-[10px] font-bold text-red-600 hover:text-red-800 transition-colors uppercase tracking-wider bg-red-50 hover:bg-red-100/50 px-2 py-1 rounded"
              >
                Clear All
              </button>
            )}
          </div>

          {notifications.length === 0 ? (
            <div
              role="status"
              aria-live="polite"
              className="p-4 text-sm text-gray-500 text-center italic"
            >
              No notifications
            </div>
          ) : (
            <ul className="list-none p-0 m-0" aria-label="Notification list">
              {notifications.map((n) => (
                <li
                  key={n._id}
                  onClick={() => handleNotificationClick(n)}
                  className={`p-3 border-b transition-colors ${
                    n.link
                      ? "cursor-pointer hover:bg-brand-linen"
                      : "hover:bg-gray-50"
                  } ${!n.isRead ? "bg-[#FEF9F0] border-l-4 border-l-brand-honey" : ""}`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex-1">
                      <p className="font-medium text-sm text-gray-900">
                        {n.title}
                      </p>
                      <p className="text-xs text-gray-600 mt-1">{n.message}</p>
                      <p className="text-[10px] text-gray-400 mt-1">
                        {new Date(n.createdAt).toLocaleDateString("en-IN", {
                          day: "numeric",
                          month: "short",
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </p>
                    </div>
                    {n.link && (
                      <span className="text-brand-honey text-xs mt-1">→</span>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
