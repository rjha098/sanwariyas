import { validEndpoint, pushAgent } from "./browserPush.js";
// // FILE: server/utils/pushService.js
// // Sends Web Push messages to phones / browsers that enabled notifications.
// // Needs 3 env vars in server/.env: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT.
// // If they are missing the app keeps working — push is simply skipped.
// //
// // OWNERSHIP RULE: a subscription only receives a push while
// //   1. its owner (userId) still exists and is active, and
// //   2. the owner's current login session (User.currentSessionId) is the same
// //      session the device was linked under (PushSubscription.sessionId).
// // Logout, a login on another device, or account switching all change/clear
// // currentSessionId, so stale devices stop receiving that account's alerts.
// import webpush from "web-push";
// import PushSubscription from "../models/PushSubscription.js";
// import User from "../models/User.js";
// import AdminSession from "../models/AdminSession.js";

// // IMPORTANT: the keys are read lazily (on first use), NOT when this file is
// // imported. index.js calls dotenv.config() after its imports run, so reading
// // process.env at the top of this file would always see empty values.
// let state = null; // { configured: boolean, publicKey?: string }

// const init = () => {
//   if (state) return state;
//   const publicKey = (process.env.VAPID_PUBLIC_KEY || "").trim();
//   const privateKey = (process.env.VAPID_PRIVATE_KEY || "").trim();
//   const subject =
//     (process.env.VAPID_SUBJECT || "").trim() ||
//     `mailto:${process.env.ADMIN_EMAIL || "hrsanwariyas@gmail.com"}`;

//   if (!publicKey || !privateKey) {
//     console.warn(
//       "[push] VAPID keys not set — push notifications are disabled.",
//     );
//     state = { configured: false };
//     return state;
//   }
//   try {
//     webpush.setVapidDetails(subject, publicKey, privateKey);
//     state = { configured: true, publicKey };
//     console.log("[push] Web Push is ready.");
//   } catch (err) {
//     console.error("[push] Invalid VAPID keys.");
//     state = { configured: false };
//   }
//   return state;
// };

// export const isPushConfigured = () => init().configured;
// export const getPublicKey = () => (init().configured ? state.publicKey : null);

// // Keeps only subscriptions whose owner is active AND still on the session the
// // device was linked under (and, when roles are given, still has that role).
// // Subscriptions whose session is definitively superseded are removed.
// // Owners are database users (userId) or the pure-ENV admin (ownerEmail, checked
// // against AdminSession because that admin has no User row).
// const keepOwnedSubscriptions = async (subs, allowedRoles) => {
//   if (!subs.length) return [];

//   const dbSubs = subs.filter((s) => s.userId);
//   const emailSubs = subs.filter((s) => !s.userId && s.ownerEmail);
//   const orphanSubs = subs.filter((s) => !s.userId && !s.ownerEmail);

//   const keep = [];
//   const superseded = orphanSubs.map((s) => s._id);

//   if (dbSubs.length) {
//     const ownerIds = [...new Set(dbSubs.map((s) => String(s.userId)))];
//     const owners = await User.find({ _id: { $in: ownerIds } })
//       .select("currentSessionId isActive role")
//       .lean();
//     const byId = new Map(owners.map((u) => [String(u._id), u]));

//     for (const s of dbSubs) {
//       const owner = byId.get(String(s.userId));
//       if (!owner) {
//         superseded.push(s._id);
//         continue;
//       }
//       if (!s.sessionId) continue; // legacy row: skipped until the device re-links on next login
//       if (!owner.currentSessionId || owner.currentSessionId !== s.sessionId) {
//         superseded.push(s._id);
//         continue;
//       }
//       if (owner.isActive === false) continue;
//       if (allowedRoles && !allowedRoles.includes(owner.role)) continue;
//       keep.push(s);
//     }
//   }

//   if (emailSubs.length) {
//     const emails = [...new Set(emailSubs.map((s) => s.ownerEmail))];
//     const sessions = await AdminSession.find({ _id: { $in: emails } }).lean();
//     const byEmail = new Map(sessions.map((d) => [d._id, d.sessionId]));

//     for (const s of emailSubs) {
//       const active = byEmail.get(s.ownerEmail);
//       if (!s.sessionId || !active || active !== s.sessionId) {
//         superseded.push(s._id);
//         continue;
//       }
//       if (allowedRoles && !allowedRoles.includes(s.role)) continue;
//       keep.push(s);
//     }
//   }

//   if (superseded.length) {
//     await PushSubscription.deleteMany({ _id: { $in: superseded } }).catch(
//       () => {},
//     );
//   }
//   return keep;
// };

// const sendToSubscriptions = async (subs, payload) => {
//   if (!init().configured || !subs.length) return { sent: 0, removed: 0 };
//   const body = JSON.stringify(payload);
//   let sent = 0;
//   const dead = [];

//   await Promise.allSettled(
//     subs.map(async (s) => {
//       try {
//         await webpush.sendNotification(
//           {
//             endpoint: s.endpoint,
//             keys: { p256dh: s.keys.p256dh, auth: s.keys.auth },
//           },
//           body,
//           { TTL: 60 * 60 * 24, urgency: "high", timeout: 10000 },
//         );
//         sent += 1;
//       } catch (err) {
//         // 404 / 410 = the user uninstalled the app or revoked permission
//         if (err.statusCode === 404 || err.statusCode === 410) dead.push(s._id);
//         else
//           console.error("[push] send failed:", err.statusCode || err.message);
//       }
//     }),
//   );

//   if (dead.length) await PushSubscription.deleteMany({ _id: { $in: dead } });
//   return { sent, removed: dead.length };
// };

// export const sendPushToUser = async (userId, payload) => {
//   const subs = await PushSubscription.find({ userId }).lean();
//   return sendToSubscriptions(await keepOwnedSubscriptions(subs), payload);
// };

// export const sendPushToAdmins = async (payload) => {
//   const subs = await PushSubscription.find({
//     role: { $in: ["admin", "staff"] },
//   }).lean();
//   return sendToSubscriptions(
//     await keepOwnedSubscriptions(subs, ["admin", "staff"]),
//     payload,
//   );
// };

// // Called automatically for EVERY new Notification document (see models/Notification.js),
// // so new inquiries, lookbook inquiries, orders, replies and status updates all
// // reach the phone without touching those services.
// export const pushForNotification = async (n) => {
//   if (!n || !init().configured) return;
//   const payload = {
//     title: n.title,
//     body: n.message,
//     url: n.link || "/",
//     tag: `${n.type}-${n._id}`,
//   };
//   try {
//     if (n.isGlobalAdmin) await sendPushToAdmins(payload);
//     else if (n.recipientId) await sendPushToUser(n.recipientId, payload);
//   } catch (err) {
//     console.error("[push] notification push failed.");
//   }
// };

// FILE: server/utils/pushService.js
// Sends Web Push messages to phones / browsers that enabled notifications.
// Needs 3 env vars in server/.env: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT.
// If they are missing the app keeps working — push is simply skipped.
//
// OWNERSHIP RULE: a subscription only receives a push while
//   1. its owner (userId) still exists and is active, and
//   2. the owner's current login session (User.currentSessionId) is the same
//      session the device was linked under (PushSubscription.sessionId).
// Logout, a login on another device, or account switching all change/clear
// currentSessionId, so stale devices stop receiving that account's alerts.
import webpush from "web-push";
import PushSubscription from "../models/PushSubscription.js";
import User from "../models/User.js";
import AdminSession from "../models/AdminSession.js";

// IMPORTANT: the keys are read lazily (on first use), NOT when this file is
// imported. index.js calls dotenv.config() after its imports run, so reading
// process.env at the top of this file would always see empty values.
let state = null; // { configured: boolean, publicKey?: string }

const init = () => {
  if (state) return state;
  const publicKey = (process.env.VAPID_PUBLIC_KEY || "").trim();
  const privateKey = (process.env.VAPID_PRIVATE_KEY || "").trim();
  const subject =
    (process.env.VAPID_SUBJECT || "").trim() ||
    `mailto:${process.env.ADMIN_EMAIL || "hrsanwariyas@gmail.com"}`;

  if (!publicKey || !privateKey) {
    console.warn(
      "[push] VAPID keys not set — push notifications are disabled.",
    );
    state = { configured: false };
    return state;
  }
  try {
    webpush.setVapidDetails(subject, publicKey, privateKey);
    state = { configured: true, publicKey };
    console.log("[push] Web Push is ready.");
  } catch (err) {
    console.error("[push] Invalid VAPID keys.");
    state = { configured: false };
  }
  return state;
};

export const isPushConfigured = () => init().configured;
export const getPublicKey = () => (init().configured ? state.publicKey : null);

// Keeps only subscriptions whose owner is active AND still on the session the
// device was linked under (and, when roles are given, still has that role).
// Subscriptions whose session is definitively superseded are removed.
// Owners are database users (userId) or the pure-ENV admin (ownerEmail, checked
// against AdminSession because that admin has no User row).
const keepOwnedSubscriptions = async (subs, allowedRoles) => {
  if (!subs.length) return [];

  const dbSubs = subs.filter((s) => s.userId);
  const emailSubs = subs.filter((s) => !s.userId && s.ownerEmail);
  const orphanSubs = subs.filter((s) => !s.userId && !s.ownerEmail);

  const keep = [];
  const superseded = orphanSubs.map(subscriptionMatch);

  if (dbSubs.length) {
    const ownerIds = [...new Set(dbSubs.map((s) => String(s.userId)))];
    const owners = await User.find({ _id: { $in: ownerIds } })
      .select("currentSessionId isActive role")
      .lean();
    const byId = new Map(owners.map((u) => [String(u._id), u]));

    for (const s of dbSubs) {
      const owner = byId.get(String(s.userId));
      if (!owner) {
        superseded.push(subscriptionMatch(s));
        continue;
      }
      if (!s.sessionId) continue; // legacy row: skipped until the device re-links on next login
      if (!owner.currentSessionId || owner.currentSessionId !== s.sessionId) {
        superseded.push(subscriptionMatch(s));
        continue;
      }
      if (owner.isActive === false || (owner.role === "staff" && !staffAccessEnabled())) continue;
      if (allowedRoles && !allowedRoles.includes(owner.role)) continue;
      keep.push(s);
    }
  }

  if (emailSubs.length) {
    const emails = [...new Set(emailSubs.map((s) => s.ownerEmail))];
    const sessions = await AdminSession.find({ _id: { $in: emails } }).lean();
    const byEmail = new Map(sessions.map((d) => [d._id, d.sessionId]));

    for (const s of emailSubs) {
      const active = byEmail.get(s.ownerEmail);
      if (!s.sessionId || !active || active !== s.sessionId || s.ownerEmail !== process.env.ADMIN_EMAIL?.trim().toLowerCase()) {
        superseded.push(subscriptionMatch(s));
        continue;
      }
      if (allowedRoles && !allowedRoles.includes(s.role)) continue;
      keep.push(s);
    }
  }

  if (superseded.length) {
    await PushSubscription.deleteMany({ $or: superseded }).catch(
      () => {},
    );
  }
  return keep;
};

function subscriptionMatch(s) {
  return { _id: s._id, endpoint: s.endpoint, sessionId: s.sessionId ?? null,
    userId: s.userId ?? null, ownerEmail: s.ownerEmail ?? null };
}

import { staffAccessEnabled } from "../config/staffAccess.js";
const sendToSubscriptions = async (subs, payload) => {
  if (!init().configured || !subs.length) return { sent: 0, removed: 0 };
  const body = JSON.stringify(payload);
  let sent = 0;
  const dead = [];

  await Promise.allSettled(
    subs.map(async (s) => {
      if (s.role === "staff" && !staffAccessEnabled()) return;
      if (!validEndpoint(s.endpoint)) return;
      try {
        await webpush.sendNotification(
          {
            endpoint: s.endpoint,
            keys: { p256dh: s.keys.p256dh, auth: s.keys.auth },
          },
          body,
          { agent:pushAgent, TTL: 60 * 60 * 24, urgency: "high", timeout: 10000 },
        );
        sent += 1;
      } catch (err) {
        // 404 / 410 = the user uninstalled the app or revoked permission
        if (err.statusCode === 404 || err.statusCode === 410) dead.push(subscriptionMatch(s));
        else
          console.error("[push] delivery failed");
      }
    }),
  );

  const removed = dead.length ? (await PushSubscription.deleteMany({ $or: dead })).deletedCount : 0;
  return { sent, removed };
};

export const sendPushToUser = async (userId, payload) => {
  const subs = await PushSubscription.find({ userId }).lean();
  return sendToSubscriptions(await keepOwnedSubscriptions(subs), payload);
};

export const sendPushToAdmins = async (payload) => {
  const subs = await PushSubscription.find({
    role: { $in: ["admin", "staff"] },
  }).lean();
  return sendToSubscriptions(
    await keepOwnedSubscriptions(subs, ["admin", "staff"]),
    payload,
  );
};

// Called automatically for EVERY new Notification document (see models/Notification.js),
// so new inquiries, lookbook inquiries, orders, replies and status updates all
// reach the phone without touching those services.
export const pushForNotification = async (n) => {
  if (!n || !init().configured) return;
  // `audience` lets the browser's service worker refuse to show a private notification
  // when the person now signed in on that browser is not the intended recipient.
  const payload = {
    title: n.title,
    body: n.message,
    url: n.link || "/",
    tag: `${n.type}-${n._id}`,
    audience: n.isGlobalAdmin
      ? { role: "admin" }
      : n.recipientId
        ? { userId: String(n.recipientId) }
        : undefined,
  };
  try {
    if (n.isGlobalAdmin) await sendPushToAdmins(payload);
    else if (n.recipientId) await sendPushToUser(n.recipientId, payload);
  } catch (err) {
    console.error("[push] notification push failed.");
  }
};
