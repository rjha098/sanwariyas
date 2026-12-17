/* SANWARIYAS push guard (classic script so the service worker can importScripts it).
   Decides whether a received push may be shown, from the session the page last recorded.

   session = null                      -> no verified owner: public messages only
   session = { loggedOut: true }       -> explicit logout: never show private notifications
   session = { userId, role }          -> show only what is addressed to this account/role   */
(function (root) {
  function shouldShowPush(payload, session) {
    if (session && session.loggedOut) return { show: false, drop: true };
    var audience = payload && payload.audience;
    if (audience == null) return { show: true };
    if (!session || typeof audience !== "object") return { show: false, drop: false };
    if (audience.userId) {
      return session.userId &&
        String(session.userId) === String(audience.userId)
        ? { show: true }
        : { show: false, drop: false };
    }
    if (audience.role === "admin") {
      return session.role === "admin" || session.role === "staff"
        ? { show: true }
        : { show: false, drop: false };
    }
    return { show: false, drop: false };
  }
  var api = { shouldShowPush: shouldShowPush };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.SWPushGuard = api;
})(typeof self !== "undefined" ? self : this);
