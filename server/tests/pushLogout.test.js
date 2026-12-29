// // File ->> Server/tests/pushLogout.test.js

// import {
//   describe,
//   it,
//   expect,
//   beforeAll,
//   afterAll,
//   beforeEach,
//   vi,
// } from "vitest";
// import { createRequire } from "module";
// import mongoose from "mongoose";
// import jwt from "jsonwebtoken";
// import { MongoMemoryServer } from "mongodb-memory-server";

// const sent = [];
// let failWith = null;
// vi.mock("web-push", () => ({
//   default: {
//     setVapidDetails: () => {},
//     sendNotification: async (sub, body) => {
//       if (failWith && failWith.endpoints.includes(sub.endpoint)) {
//         const e = new Error("gone");
//         e.statusCode = failWith.status;
//         throw e;
//       }
//       sent.push({ endpoint: sub.endpoint, payload: JSON.parse(body) });
//     },
//   },
// }));

// process.env.AUTH_SECRET = "push-test-secret";
// process.env.VAPID_PUBLIC_KEY = "pub";
// process.env.VAPID_PRIVATE_KEY = "priv";

// const { default: PushSubscription } =
//   await import("../models/PushSubscription.js");
// const { default: User } = await import("../models/User.js");
// const { sendPushToUser, sendPushToAdmins, pushForNotification } =
//   await import("../utils/pushService.js");
// const { subscribe, dropEndpoint } =
//   await import("../controllers/pushController.js");
// const { logout } = await import("../controllers/authController.js");
// const { createRefreshToken } = await import("../utils/authUtils.js");
// const guard = createRequire(import.meta.url)(
//   "../../client/public/push-guard.js",
// );

// let mem;
// beforeAll(async () => {
//   mem = await MongoMemoryServer.create();
//   await mongoose.connect(mem.getUri("test"));
// });
// afterAll(async () => {
//   await mongoose.disconnect();
//   await mem.stop();
// });
// beforeEach(async () => {
//   sent.length = 0;
//   failWith = null;
//   await Promise.all([User.deleteMany({}), PushSubscription.deleteMany({})]);
// });

// let seq = 0;
// const mkUser = async (email, role = "customer", sessionId = `s-${email}`) => {
//   const _id = new mongoose.Types.ObjectId();
//   seq += 1;
//   await User.collection.insertOne({
//     _id,
//     name: email,
//     email,
//     phone: `+9199000${String(seq).padStart(5, "0")}`,
//     role,
//     isActive: true,
//     currentSessionId: sessionId,
//     createdAt: new Date(),
//   });
//   return { id: String(_id), email, role, sessionId };
// };

// const res = () => {
//   const r = { code: 200, body: null };
//   r.status = (c) => ((r.code = c), r);
//   r.json = (b) => ((r.body = b), r);
//   r.clearCookie = () => r;
//   r.cookie = () => r;
//   return r;
// };

// const sub = (endpoint) => ({ endpoint, keys: { p256dh: "p", auth: "a" } });
// const doSubscribe = (authUser, endpoint) => {
//   const r = res();
//   return subscribe(
//     {
//       authUser,
//       body: { subscription: sub(endpoint), userAgent: "t" },
//       headers: {},
//     },
//     r,
//   ).then(() => r);
// };
// const accessToken = (u, expiresIn) =>
//   jwt.sign(
//     {
//       id: u.id,
//       email: u.email,
//       role: u.role,
//       sessionId: u.sessionId,
//       type: "access",
//     },
//     process.env.AUTH_SECRET,
//     { algorithm: "HS256", expiresIn },
//   );
// const doLogout = async ({ cookie, bearer, pushEndpoint }) => {
//   const r = res();
//   await logout(
//     {
//       cookies: cookie ? { refreshToken: cookie } : {},
//       headers: bearer ? { authorization: `Bearer ${bearer}` } : {},
//       body: pushEndpoint ? { pushEndpoint } : {},
//     },
//     r,
//   );
//   return r;
// };

// describe("login: devices are linked to the signed-in session", () => {
//   it("subscribes only with a live session and delivers to it", async () => {
//     const a = await mkUser("a@x.com");
//     expect((await doSubscribe(a, "https://fcm.googleapis.com/fcm/send/a1")).code).toBe(201);
//     expect(
//       (
//         await doSubscribe(
//           { ...a, sessionId: "stale" },
//           "https://fcm.googleapis.com/fcm/send/a2",
//         )
//       ).code,
//     ).toBe(401);
//     const result = await sendPushToUser(a.id, { title: "t" });
//     expect(result.sent).toBe(1);
//     expect(sent[0].endpoint).toBe("https://fcm.googleapis.com/fcm/send/a1");
//   });
// });

// describe("logout", () => {
//   it("stops delivery and removes the device when only the refresh cookie is present", async () => {
//     const a = await mkUser("a@x.com");
//     await doSubscribe(a, "https://fcm.googleapis.com/fcm/send/a1");
//     await doLogout({
//       cookie: createRefreshToken({
//         id: a.id,
//         email: a.email,
//         role: a.role,
//         sessionId: a.sessionId,
//       }),
//       pushEndpoint: "https://fcm.googleapis.com/fcm/send/a1",
//     });
//     expect(
//       await PushSubscription.countDocuments({
//         endpoint: "https://fcm.googleapis.com/fcm/send/a1",
//       }),
//     ).toBe(0);
//     expect((await sendPushToUser(a.id, { title: "t" })).sent).toBe(0);
//     expect(sent).toHaveLength(0);
//   });

//   it("STILL cleans up when the refresh cookie is missing and the access token has expired (the reported bug)", async () => {
//     const a = await mkUser("a@x.com");
//     await doSubscribe(a, "https://fcm.googleapis.com/fcm/send/a1");
//     await doSubscribe(a, "https://fcm.googleapis.com/fcm/send/a-phone");
//     const expired = accessToken(a, -600);
//     await doLogout({
//       bearer: expired,
//       pushEndpoint: "https://fcm.googleapis.com/fcm/send/a1",
//     });
//     expect(await PushSubscription.countDocuments({ userId: a.id })).toBe(0);
//     expect(
//       (await User.collection.findOne({ email: "a@x.com" })).currentSessionId,
//     ).toBeNull();
//     expect((await sendPushToUser(a.id, { title: "private" })).sent).toBe(0);
//     expect(sent).toHaveLength(0);
//   });

//   it("ignores a forged or garbage token and deletes nothing", async () => {
//     const a = await mkUser("a@x.com");
//     await doSubscribe(a, "https://fcm.googleapis.com/fcm/send/a1");
//     const forged = jwt.sign(
//       { id: a.id, sessionId: a.sessionId, type: "access" },
//       "wrong-secret",
//     );
//     const r1 = await doLogout({
//       bearer: forged,
//       pushEndpoint: "https://fcm.googleapis.com/fcm/send/a1",
//     });
//     const r2 = await doLogout({ bearer: "garbage" });
//     expect(r1.code).toBe(200);
//     expect(r2.code).toBe(200);
//     expect(await PushSubscription.countDocuments({ userId: a.id })).toBe(1);
//   });

//   it("never touches another user's valid subscriptions", async () => {
//     const a = await mkUser("a@x.com");
//     const b = await mkUser("b@x.com");
//     await doSubscribe(a, "https://fcm.googleapis.com/fcm/send/a1");
//     await doSubscribe(b, "https://fcm.googleapis.com/fcm/send/b1");
//     await doLogout({
//       bearer: accessToken(a, -60),
//       pushEndpoint: "https://fcm.googleapis.com/fcm/send/b1",
//     });
//     expect(await PushSubscription.countDocuments({ userId: b.id })).toBe(1);
//     expect((await sendPushToUser(b.id, { title: "b" })).sent).toBe(1);
//   });
// });

// describe("account switching on one browser", () => {
//   it("re-assigns the device: the previous account no longer receives, the new one does", async () => {
//     const a = await mkUser("a@x.com");
//     const b = await mkUser("b@x.com");
//     await doSubscribe(a, "https://fcm.googleapis.com/fcm/send/shared");
//     await doSubscribe(b, "https://fcm.googleapis.com/fcm/send/shared");
//     const row = await PushSubscription.findOne({
//       endpoint: "https://fcm.googleapis.com/fcm/send/shared",
//     }).lean();
//     expect(String(row.userId)).toBe(b.id);
//     expect((await sendPushToUser(a.id, { title: "for A" })).sent).toBe(0);
//     expect((await sendPushToUser(b.id, { title: "for B" })).sent).toBe(1);
//     expect(sent.map((s) => s.payload.title)).toEqual(["for B"]);
//   });

//   it("a new login elsewhere (new session id) silences the old device and prunes it", async () => {
//     const a = await mkUser("a@x.com", "customer", "s1");
//     await doSubscribe(a, "https://fcm.googleapis.com/fcm/send/old");
//     await User.collection.updateOne(
//       { email: "a@x.com" },
//       { $set: { currentSessionId: "s2" } },
//     );
//     expect((await sendPushToUser(a.id, { title: "t" })).sent).toBe(0);
//     expect(await PushSubscription.countDocuments({})).toBe(0);
//   });
// });

// describe("delivery safety", () => {
//   it("removes expired (410/404) endpoints only, leaving valid and other users' devices", async () => {
//     const a = await mkUser("a@x.com");
//     const b = await mkUser("b@x.com");
//     await doSubscribe(a, "https://fcm.googleapis.com/fcm/send/a-dead");
//     await doSubscribe(a, "https://fcm.googleapis.com/fcm/send/a-live");
//     await doSubscribe(b, "https://fcm.googleapis.com/fcm/send/b-live");
//     failWith = { status: 410, endpoints: ["https://fcm.googleapis.com/fcm/send/a-dead"] };
//     const r = await sendPushToUser(a.id, { title: "t" });
//     expect(r).toMatchObject({ sent: 1, removed: 1 });
//     const left = (await PushSubscription.find({}).lean())
//       .map((x) => x.endpoint)
//       .sort();
//     expect(left).toEqual([
//       "https://fcm.googleapis.com/fcm/send/a-live",
//       "https://fcm.googleapis.com/fcm/send/b-live",
//     ]);
//     failWith = { status: 404, endpoints: ["https://fcm.googleapis.com/fcm/send/a-live"] };
//     await sendPushToUser(a.id, { title: "t" });
//     expect(
//       await PushSubscription.countDocuments({
//         endpoint: "https://fcm.googleapis.com/fcm/send/b-live",
//       }),
//     ).toBe(1);
//   });

//   it("targets the correct recipient and marks the audience in the payload", async () => {
//     const a = await mkUser("a@x.com");
//     const b = await mkUser("b@x.com");
//     const admin = await mkUser("boss@x.com", "admin");
//     await doSubscribe(a, "https://fcm.googleapis.com/fcm/send/a");
//     await doSubscribe(b, "https://fcm.googleapis.com/fcm/send/b");
//     await doSubscribe(admin, "https://fcm.googleapis.com/fcm/send/admin");
//     await pushForNotification({
//       _id: "n1",
//       type: "order",
//       title: "Your order",
//       message: "m",
//       recipientId: a.id,
//     });
//     expect(sent.map((s) => s.endpoint)).toEqual(["https://fcm.googleapis.com/fcm/send/a"]);
//     expect(sent[0].payload.audience).toEqual({ userId: a.id });
//     sent.length = 0;
//     await pushForNotification({
//       _id: "n2",
//       type: "inquiry",
//       title: "New inquiry",
//       message: "m",
//       isGlobalAdmin: true,
//     });
//     expect(sent.map((s) => s.endpoint)).toEqual(["https://fcm.googleapis.com/fcm/send/admin"]);
//     expect(sent[0].payload.audience).toEqual({ role: "admin" });
//     expect((await sendPushToAdmins({ title: "x" })).sent).toBe(1);
//   });

//   it("drop endpoint removes just that device", async () => {
//     const a = await mkUser("a@x.com");
//     await doSubscribe(a, "https://fcm.googleapis.com/fcm/send/a1");
//     await doSubscribe(a, "https://fcm.googleapis.com/fcm/send/a2");
//     const r = res();
//     await dropEndpoint({ body: { endpoint: "https://fcm.googleapis.com/fcm/send/a1" } }, r);
//     expect(r.code).toBe(200);
//     expect(
//       (await PushSubscription.find({}).lean()).map((x) => x.endpoint),
//     ).toEqual(["https://fcm.googleapis.com/fcm/send/a2"]);
//     await dropEndpoint({ body: { endpoint: { $ne: "" } } }, res());
//     expect(await PushSubscription.countDocuments({})).toBe(1);
//   });
// });

// describe("service worker guard", () => {
//   const { shouldShowPush } = guard;
//   it("shows everything for an older install that never recorded a session", () => {
//     expect(shouldShowPush({ audience: { userId: "1" } }, null).show).toBe(true);
//   });
//   it("hides private notifications after an explicit logout and asks to drop the device", () => {
//     expect(
//       shouldShowPush({ audience: { userId: "1" } }, { loggedOut: true }),
//     ).toEqual({ show: false, drop: true });
//     expect(shouldShowPush({}, { loggedOut: true }).show).toBe(false);
//   });
//   it("account switching: only the matching user sees a private notification", () => {
//     expect(
//       shouldShowPush(
//         { audience: { userId: "1" } },
//         { userId: "1", role: "customer" },
//       ).show,
//     ).toBe(true);
//     const other = shouldShowPush(
//       { audience: { userId: "1" } },
//       { userId: "2", role: "customer" },
//     );
//     expect(other).toEqual({ show: false, drop: false });
//   });
//   it("admin notifications only reach admin/staff sessions", () => {
//     expect(
//       shouldShowPush(
//         { audience: { role: "admin" } },
//         { userId: "", role: "admin" },
//       ).show,
//     ).toBe(true);
//     expect(
//       shouldShowPush(
//         { audience: { role: "admin" } },
//         { userId: "9", role: "staff" },
//       ).show,
//     ).toBe(true);
//     expect(
//       shouldShowPush(
//         { audience: { role: "admin" } },
//         { userId: "9", role: "customer" },
//       ).show,
//     ).toBe(false);
//   });
// });

// File ->> Server/tests/pushLogout.test.js

import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  vi,
} from "vitest";
import { createRequire } from "module";
import mongoose from "mongoose";
import jwt from "jsonwebtoken";
import { MongoMemoryServer } from "mongodb-memory-server";

const sent = [];
let failWith = null;
vi.mock("web-push", () => ({
  default: {
    setVapidDetails: () => {},
    sendNotification: async (sub, body) => {
      if (failWith && failWith.endpoints.includes(sub.endpoint)) {
        const e = new Error("gone");
        e.statusCode = failWith.status;
        throw e;
      }
      sent.push({ endpoint: sub.endpoint, payload: JSON.parse(body) });
    },
  },
}));

process.env.AUTH_SECRET = "push-test-secret";
process.env.VAPID_PUBLIC_KEY = "pub";
process.env.VAPID_PRIVATE_KEY = "priv";

const { default: PushSubscription } =
  await import("../models/PushSubscription.js");
const { default: User } = await import("../models/User.js");
const { sendPushToUser, sendPushToAdmins, pushForNotification } =
  await import("../utils/pushService.js");
const { subscribe, dropEndpoint } =
  await import("../controllers/pushController.js");
const { logout } = await import("../controllers/authController.js");
const { createRefreshToken } = await import("../utils/authUtils.js");
const guard = createRequire(import.meta.url)(
  "../../client/public/push-guard.js",
);

let mem;
beforeAll(async () => {
  mem = await MongoMemoryServer.create();
  await mongoose.connect(mem.getUri("test"));
});
afterAll(async () => {
  await mongoose.disconnect();
  await mem.stop();
});
beforeEach(async () => {
  sent.length = 0;
  failWith = null;
  await Promise.all([User.deleteMany({}), PushSubscription.deleteMany({})]);
});

let seq = 0;
const mkUser = async (email, role = "customer", sessionId = `s-${email}`) => {
  const _id = new mongoose.Types.ObjectId();
  seq += 1;
  await User.collection.insertOne({
    _id,
    name: email,
    email,
    phone: `+9199000${String(seq).padStart(5, "0")}`,
    role,
    isActive: true,
    currentSessionId: sessionId,
    createdAt: new Date(),
  });
  return { id: String(_id), email, role, sessionId };
};

const res = () => {
  const r = { code: 200, body: null };
  r.status = (c) => ((r.code = c), r);
  r.json = (b) => ((r.body = b), r);
  r.clearCookie = () => r;
  r.cookie = () => r;
  return r;
};

const sub = (endpoint) => ({ endpoint, keys: { p256dh: "p", auth: "a" } });
const doSubscribe = (authUser, endpoint) => {
  const r = res();
  return subscribe(
    {
      authUser,
      body: { subscription: sub(endpoint), userAgent: "t" },
      headers: {},
    },
    r,
  ).then(() => r);
};
const accessToken = (u, expiresIn) =>
  jwt.sign(
    {
      id: u.id,
      email: u.email,
      role: u.role,
      sessionId: u.sessionId,
      type: "access",
    },
    process.env.AUTH_SECRET,
    { algorithm: "HS256", expiresIn },
  );
const doLogout = async ({ cookie, bearer, pushEndpoint }) => {
  const r = res();
  await logout(
    {
      cookies: cookie ? { refreshToken: cookie } : {},
      headers: bearer ? { authorization: `Bearer ${bearer}` } : {},
      body: pushEndpoint ? { pushEndpoint } : {},
    },
    r,
  );
  return r;
};

describe("login: devices are linked to the signed-in session", () => {
  it("subscribes only with a live session and delivers to it", async () => {
    const a = await mkUser("a@x.com");
    expect((await doSubscribe(a, "https://fcm.googleapis.com/fcm/send/a1")).code).toBe(201);
    expect(
      (
        await doSubscribe(
          { ...a, sessionId: "stale" },
          "https://fcm.googleapis.com/fcm/send/a2",
        )
      ).code,
    ).toBe(401);
    const result = await sendPushToUser(a.id, { title: "t" });
    expect(result.sent).toBe(1);
    expect(sent[0].endpoint).toBe("https://fcm.googleapis.com/fcm/send/a1");
  });
});

describe("logout", () => {
  it("stops delivery and removes the device when only the refresh cookie is present", async () => {
    const a = await mkUser("a@x.com");
    await doSubscribe(a, "https://fcm.googleapis.com/fcm/send/a1");
    await doLogout({
      cookie: createRefreshToken({
        id: a.id,
        email: a.email,
        role: a.role,
        sessionId: a.sessionId,
      }),
      pushEndpoint: "https://fcm.googleapis.com/fcm/send/a1",
    });
    expect(
      await PushSubscription.countDocuments({
        endpoint: "https://fcm.googleapis.com/fcm/send/a1",
      }),
    ).toBe(0);
    expect((await sendPushToUser(a.id, { title: "t" })).sent).toBe(0);
    expect(sent).toHaveLength(0);
  });

  it("STILL cleans up when the refresh cookie is missing and the access token has expired (the reported bug)", async () => {
    const a = await mkUser("a@x.com");
    await doSubscribe(a, "https://fcm.googleapis.com/fcm/send/a1");
    await doSubscribe(a, "https://fcm.googleapis.com/fcm/send/a-phone");
    const expired = accessToken(a, -600);
    await doLogout({
      bearer: expired,
      pushEndpoint: "https://fcm.googleapis.com/fcm/send/a1",
    });
    expect(await PushSubscription.countDocuments({ userId: a.id })).toBe(0);
    expect(
      (await User.collection.findOne({ email: "a@x.com" })).currentSessionId,
    ).toBeNull();
    expect((await sendPushToUser(a.id, { title: "private" })).sent).toBe(0);
    expect(sent).toHaveLength(0);
  });

  it("ignores a forged or garbage token and deletes nothing", async () => {
    const a = await mkUser("a@x.com");
    await doSubscribe(a, "https://fcm.googleapis.com/fcm/send/a1");
    const forged = jwt.sign(
      { id: a.id, sessionId: a.sessionId, type: "access" },
      "wrong-secret",
    );
    const r1 = await doLogout({
      bearer: forged,
      pushEndpoint: "https://fcm.googleapis.com/fcm/send/a1",
    });
    const r2 = await doLogout({ bearer: "garbage" });
    expect(r1.code).toBe(200);
    expect(r2.code).toBe(200);
    expect(await PushSubscription.countDocuments({ userId: a.id })).toBe(1);
  });

  it("never touches another user's valid subscriptions", async () => {
    const a = await mkUser("a@x.com");
    const b = await mkUser("b@x.com");
    await doSubscribe(a, "https://fcm.googleapis.com/fcm/send/a1");
    await doSubscribe(b, "https://fcm.googleapis.com/fcm/send/b1");
    await doLogout({
      bearer: accessToken(a, -60),
      pushEndpoint: "https://fcm.googleapis.com/fcm/send/b1",
    });
    expect(await PushSubscription.countDocuments({ userId: b.id })).toBe(1);
    expect((await sendPushToUser(b.id, { title: "b" })).sent).toBe(1);
  });
});

describe("logout edge cases", () => {
  it("a still-valid access token without the refresh cookie also cleans up", async () => {
    const a = await mkUser("a@x.com");
    await doSubscribe(a, "https://fcm.googleapis.com/fcm/send/a1");
    await doLogout({
      bearer: accessToken(a, 600),
      pushEndpoint: "https://fcm.googleapis.com/fcm/send/a1",
    });
    expect(await PushSubscription.countDocuments({ userId: a.id })).toBe(0);
    expect(
      (await User.collection.findOne({ email: "a@x.com" })).currentSessionId,
    ).toBeNull();
  });

  it("a stale token from an OLD session cannot sign out or unsubscribe the newer session", async () => {
    const a = await mkUser("a@x.com", "customer", "s-old");
    await doSubscribe(a, "https://fcm.googleapis.com/fcm/send/old-device");
    const staleToken = accessToken(a, -600); // issued for session s-old
    await User.collection.updateOne(
      { email: "a@x.com" },
      { $set: { currentSessionId: "s-new" } },
    );
    await doSubscribe(
      { ...a, sessionId: "s-new" },
      "https://fcm.googleapis.com/fcm/send/new-device",
    );
    await doLogout({ bearer: staleToken, pushEndpoint: "https://fcm.googleapis.com/fcm/send/new-device" });
    expect(
      (await User.collection.findOne({ email: "a@x.com" })).currentSessionId,
    ).toBe("s-new");
    expect(
      await PushSubscription.countDocuments({
        endpoint: "https://fcm.googleapis.com/fcm/send/new-device",
      }),
    ).toBe(1);
    expect((await sendPushToUser(a.id, { title: "t" })).sent).toBe(1);
  });

  it("the env-configured admin (no user row) is cleaned up the same way", async () => {
    await PushSubscription.create({
      ownerEmail: "boss@x.com",
      role: "admin",
      sessionId: "adm-1",
      endpoint: "https://fcm.googleapis.com/fcm/send/admin-1",
      keys: { p256dh: "p", auth: "a" },
    });
    await PushSubscription.create({
      ownerEmail: "other-admin@x.com",
      role: "admin",
      sessionId: "adm-2",
      endpoint: "https://fcm.googleapis.com/fcm/send/admin-2",
      keys: { p256dh: "p", auth: "a" },
    });
    const token = jwt.sign(
      {
        email: "boss@x.com",
        role: "admin",
        sessionId: "adm-1",
        type: "access",
      },
      process.env.AUTH_SECRET,
      { algorithm: "HS256", expiresIn: -600 },
    );
    await doLogout({
      bearer: token,
      pushEndpoint: "https://fcm.googleapis.com/fcm/send/admin-1",
    });
    expect(
      await PushSubscription.countDocuments({ ownerEmail: "boss@x.com" }),
    ).toBe(0);
    expect(
      await PushSubscription.countDocuments({
        ownerEmail: "other-admin@x.com",
      }),
    ).toBe(1);
  });

  it("a logout with no identifiable token still succeeds and deletes nothing", async () => {
    const a = await mkUser("a@x.com");
    await doSubscribe(a, "https://fcm.googleapis.com/fcm/send/a1");
    const r = await doLogout({ pushEndpoint: "https://fcm.googleapis.com/fcm/send/a1" });
    expect(r.code).toBe(200);
    expect(await PushSubscription.countDocuments({ userId: a.id })).toBe(1);
  });
});

describe("account switching on one browser", () => {
  it("re-assigns the device: the previous account no longer receives, the new one does", async () => {
    const a = await mkUser("a@x.com");
    const b = await mkUser("b@x.com");
    await doSubscribe(a, "https://fcm.googleapis.com/fcm/send/shared");
    await doSubscribe(b, "https://fcm.googleapis.com/fcm/send/shared");
    const row = await PushSubscription.findOne({
      endpoint: "https://fcm.googleapis.com/fcm/send/shared",
    }).lean();
    expect(String(row.userId)).toBe(b.id);
    expect((await sendPushToUser(a.id, { title: "for A" })).sent).toBe(0);
    expect((await sendPushToUser(b.id, { title: "for B" })).sent).toBe(1);
    expect(sent.map((s) => s.payload.title)).toEqual(["for B"]);
  });

  it("a new login elsewhere (new session id) silences the old device and prunes it", async () => {
    const a = await mkUser("a@x.com", "customer", "s1");
    await doSubscribe(a, "https://fcm.googleapis.com/fcm/send/old");
    await User.collection.updateOne(
      { email: "a@x.com" },
      { $set: { currentSessionId: "s2" } },
    );
    expect((await sendPushToUser(a.id, { title: "t" })).sent).toBe(0);
    expect(await PushSubscription.countDocuments({})).toBe(0);
  });
});

describe("delivery safety", () => {
  it("removes expired (410/404) endpoints only, leaving valid and other users' devices", async () => {
    const a = await mkUser("a@x.com");
    const b = await mkUser("b@x.com");
    await doSubscribe(a, "https://fcm.googleapis.com/fcm/send/a-dead");
    await doSubscribe(a, "https://fcm.googleapis.com/fcm/send/a-live");
    await doSubscribe(b, "https://fcm.googleapis.com/fcm/send/b-live");
    failWith = { status: 410, endpoints: ["https://fcm.googleapis.com/fcm/send/a-dead"] };
    const r = await sendPushToUser(a.id, { title: "t" });
    expect(r).toMatchObject({ sent: 1, removed: 1 });
    const left = (await PushSubscription.find({}).lean())
      .map((x) => x.endpoint)
      .sort();
    expect(left).toEqual([
      "https://fcm.googleapis.com/fcm/send/a-live",
      "https://fcm.googleapis.com/fcm/send/b-live",
    ]);
    failWith = { status: 404, endpoints: ["https://fcm.googleapis.com/fcm/send/a-live"] };
    await sendPushToUser(a.id, { title: "t" });
    expect(
      await PushSubscription.countDocuments({
        endpoint: "https://fcm.googleapis.com/fcm/send/b-live",
      }),
    ).toBe(1);
  });

  it("targets the correct recipient and marks the audience in the payload", async () => {
    const a = await mkUser("a@x.com");
    const b = await mkUser("b@x.com");
    const admin = await mkUser("boss@x.com", "admin");
    await doSubscribe(a, "https://fcm.googleapis.com/fcm/send/a");
    await doSubscribe(b, "https://fcm.googleapis.com/fcm/send/b");
    await doSubscribe(admin, "https://fcm.googleapis.com/fcm/send/admin");
    await pushForNotification({
      _id: "n1",
      type: "order",
      title: "Your order",
      message: "m",
      recipientId: a.id,
    });
    expect(sent.map((s) => s.endpoint)).toEqual(["https://fcm.googleapis.com/fcm/send/a"]);
    expect(sent[0].payload.audience).toEqual({ userId: a.id });
    sent.length = 0;
    await pushForNotification({
      _id: "n2",
      type: "inquiry",
      title: "New inquiry",
      message: "m",
      isGlobalAdmin: true,
    });
    expect(sent.map((s) => s.endpoint)).toEqual(["https://fcm.googleapis.com/fcm/send/admin"]);
    expect(sent[0].payload.audience).toEqual({ role: "admin" });
    expect((await sendPushToAdmins({ title: "x" })).sent).toBe(1);
  });

  it("delayed drop ignores a live device and removes only its revoked binding", async () => {
    const a = await mkUser("a@x.com");
    await doSubscribe(a, "https://fcm.googleapis.com/fcm/send/a1");
    await doSubscribe(a, "https://fcm.googleapis.com/fcm/send/a2");
    const r = res();
    await dropEndpoint({ body: { endpoint: "https://fcm.googleapis.com/fcm/send/a1" } }, r);
    expect(r.code).toBe(200);
    expect(await PushSubscription.countDocuments({})).toBe(2);
    await User.updateOne({ _id: a.id }, { $set: { currentSessionId: null } });
    await dropEndpoint({ body: { endpoint: "https://fcm.googleapis.com/fcm/send/a1" } }, r);
    expect(
      (await PushSubscription.find({}).lean()).map((x) => x.endpoint),
    ).toEqual(["https://fcm.googleapis.com/fcm/send/a2"]);
    await dropEndpoint({ body: { endpoint: { $ne: "" } } }, res());
    expect(await PushSubscription.countDocuments({})).toBe(1);
  });
});

describe("service worker guard", () => {
  const { shouldShowPush } = guard;
  it("allows only public notifications without a recorded account", () => {
    expect(shouldShowPush({}, null).show).toBe(true);
    expect(shouldShowPush({ audience: { userId: "1" } }, null).show).toBe(false);
    expect(shouldShowPush({ audience: { role: "admin" } }, null).show).toBe(false);
  });
  it("hides private notifications after an explicit logout and asks to drop the device", () => {
    expect(
      shouldShowPush({ audience: { userId: "1" } }, { loggedOut: true }),
    ).toEqual({ show: false, drop: true });
    expect(shouldShowPush({}, { loggedOut: true }).show).toBe(false);
  });
  it("account switching: only the matching user sees a private notification", () => {
    expect(
      shouldShowPush(
        { audience: { userId: "1" } },
        { userId: "1", role: "customer" },
      ).show,
    ).toBe(true);
    const other = shouldShowPush(
      { audience: { userId: "1" } },
      { userId: "2", role: "customer" },
    );
    expect(other).toEqual({ show: false, drop: false });
  });
  it("admin notifications only reach admin/staff sessions", () => {
    expect(
      shouldShowPush(
        { audience: { role: "admin" } },
        { userId: "", role: "admin" },
      ).show,
    ).toBe(true);
    expect(
      shouldShowPush(
        { audience: { role: "admin" } },
        { userId: "9", role: "staff" },
      ).show,
    ).toBe(true);
    expect(
      shouldShowPush(
        { audience: { role: "admin" } },
        { userId: "9", role: "customer" },
      ).show,
    ).toBe(false);
  });
});
