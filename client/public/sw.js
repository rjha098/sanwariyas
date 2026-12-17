// File :-  clien/public/sw.js
/* SANWARIYAS service worker — receives Web Push messages and shows them as
   phone / desktop notifications, even when the site or app is closed.
   It does NOT cache anything, so it can never serve stale pages. */

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) =>
  event.waitUntil(self.clients.claim()),
);

importScripts("/push-guard.js");

/* The page tells this worker who is signed in (see syncPushSession in pushClient.js).
   It is kept in IndexedDB because a service worker has no localStorage. */
const DB_NAME = "sanwariyas-push";
const STORE = "session";

const openDb = () =>
  new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

const readSession = async () => {
  try {
    const db = await openDb();
    return await new Promise((resolve) => {
      const r = db.transaction(STORE).objectStore(STORE).get("current");
      r.onsuccess = () => resolve(r.result || null);
      r.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
};

let sessionWrites = Promise.resolve();
const writeSession = async (session) => {
  const db = await openDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(session, "current");
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
};

self.addEventListener("message", (event) => {
  const data = event.data || {};
  if (data.type !== "SESSION") return;
  const apiBase = typeof data.apiBase === "string" ? data.apiBase : "";
  const session =
    data.session && !data.session.loggedOut
      ? {
          userId: String(data.session.userId || ""),
          role: data.session.role || "",
          apiBase,
        }
      : { loggedOut: true, apiBase };
  sessionWrites = sessionWrites
    .catch(() => {})
    .then(async () => {
      const last = await readSession();
      await writeSession(session);
      if (
        session.loggedOut ||
        last?.userId !== session.userId ||
        last?.role !== session.role
      ) {
        for (const notice of await self.registration.getNotifications())
          notice.close();
      }
    });
  event.waitUntil(sessionWrites);
});

/* Browser says the subscription changed/expired: nothing to show; the page re-subscribes
   on its next visit while signed in. */
self.addEventListener("pushsubscriptionchange", () => {});

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : "" };
  }

  event.waitUntil(
    (async () => {
      await sessionWrites;
      if (!data || typeof data !== "object") return;
      const session = await readSession();
      const verdict = self.SWPushGuard.shouldShowPush(data, session);
      if (!verdict.show) {
        // Logged out on this browser: stop this device receiving anything further.
        if (verdict.drop) {
          try {
            const sub = await self.registration.pushManager.getSubscription();
            if (sub) {
              if (session && session.apiBase) {
                await fetch(
                  session.apiBase.replace(/\/$/, "") +
                    "/notification/push/drop",
                  {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ endpoint: sub.endpoint }),
                  },
                ).catch(() => {});
              }
              // A newer login may already own this endpoint. Only the page unsubscribes.
              return;
            }
          } catch {
            /* best effort */
          }
        }
        return;
      }
      await self.registration.showNotification(data.title || "SANWARIYAS", {
        body: data.body || "",
        icon: "/icons/icon-192.png",
        badge: "/icons/badge-72.png",
        tag: data.tag || undefined,
        renotify: Boolean(data.tag),
        data: { url: data.url || "/", audience: data.audience || null },
      });
    })(),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const info = event.notification.data;
  event.waitUntil(
    (async () => {
      await sessionWrites;
      if (
        !info ||
        !Object.hasOwn(info, "audience") ||
        !self.SWPushGuard.shouldShowPush(info, await readSession()).show
      )
        return;
      let url;
      try {
        url = new URL(info.url || "/", self.location.origin);
      } catch {
        return;
      }
      if (
        url.origin !== self.location.origin ||
        url.protocol !== self.location.protocol ||
        url.username ||
        url.password
      )
        return;
      const target = url.href;
      return self.clients
        .matchAll({ type: "window", includeUncontrolled: true })
        .then(async (list) => {
          for (const client of list) {
            if (
              new URL(client.url).origin === self.location.origin &&
              "focus" in client
            ) {
              try {
                await client.navigate(target);
              } catch {
                /* some browsers block navigate — focusing is enough */
              }
              return client.focus();
            }
          }
          return self.clients.openWindow(target);
        });
    })(),
  );
});
