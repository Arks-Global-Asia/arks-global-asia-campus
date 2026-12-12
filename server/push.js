import { buildPushPayload } from "@block65/webcrypto-web-push";
import {
  fail,
  hasRequiredBatchGroupMembership,
  isBatchAssignedToTrainer,
  json,
  one,
  rows,
  run,
} from "./common.js";

function config(env) {
  if (!env.PUSH_PUBLIC_KEY || !env.PUSH_PRIVATE_KEY || !env.PUSH_SUBJECT)
    return null;
  return {
    publicKey: env.PUSH_PUBLIC_KEY,
    privateKey: env.PUSH_PRIVATE_KEY,
    subject: env.PUSH_SUBJECT,
  };
}

function pushEndpoint(raw) {
  try {
    const url = new URL(raw);
    const host = url.hostname;
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port ||
      url.hash ||
      url.href.length > 2048
    )
      return "";
    return [
      "fcm.googleapis.com",
      "updates.push.services.mozilla.com",
      "push.services.mozilla.com",
      "web.push.apple.com",
    ].includes(host) ||
      host.endsWith(".notify.windows.com") ||
      host.endsWith(".push.apple.com")
      ? url.href
      : "";
  } catch {
    return "";
  }
}

export async function pushRoutes(p, req, env, user) {
  const settings = config(env);
  if (p === "/api/push/config" && req.method === "GET")
    return json({ public_key: settings?.publicKey || "" });
  if (p !== "/api/push/subscription" || req.method !== "POST") return;
  const d = await req.json();
  const endpoint = pushEndpoint(d.endpoint || d.subscription?.endpoint);
  if (!endpoint) fail(400, "Unsupported push service.");
  if (d.check === true) {
    const saved = settings && await one(env.DB,
      "SELECT endpoint FROM push_subscriptions WHERE endpoint=? AND user_id=?",
      endpoint, user.id);
    return json({ enabled: Boolean(saved) });
  }
  if (d.remove === true) {
    await run(
      env.DB,
      "DELETE FROM push_subscriptions WHERE endpoint=? AND user_id=?",
      endpoint,
      user.id,
    );
    return json({ ok: true });
  }
  if (!settings) fail(503, "Device notifications are unavailable.");
  const keys = d.subscription?.keys;
  if (
    !/^[A-Za-z0-9_-]{22}$/.test(keys?.auth || "") ||
    !/^[A-Za-z0-9_-]{87}$/.test(keys?.p256dh || "")
  )
    fail(400, "Invalid device subscription.");
  await run(
    env.DB,
    "INSERT INTO push_subscriptions(endpoint,user_id,subscription) VALUES (?,?,?) ON CONFLICT(endpoint) DO UPDATE SET user_id=excluded.user_id,subscription=excluded.subscription",
    endpoint,
    user.id,
    JSON.stringify({
      endpoint,
      keys,
      expirationTime: d.subscription.expirationTime ?? null,
    }),
  );
  return json({ ok: true });
}

export async function notifyCampus(env, target, notification) {
  const settings = config(env);
  if (!settings) return;
  const db = env.DB;
  try {
    let recipients;
    if (target.userId) {
      recipients = await rows(
        db,
        "SELECT s.* FROM push_subscriptions s JOIN users u ON u.id=s.user_id WHERE u.active=1 AND u.id=?",
        target.userId,
      );
    } else if (target.userIds?.length) {
      recipients = [];
      for (let start = 0; start < target.userIds.length; start += 100) {
        const ids = target.userIds.slice(start, start + 100);
        recipients.push(...await rows(db, `SELECT s.* FROM push_subscriptions s JOIN users u ON u.id=s.user_id
          WHERE u.active=1 AND u.id IN (${ids.map(() => "?").join(",")})`, ...ids));
      }
    } else if (target.staffBatchId) {
      const batch = await one(
        db,
        "SELECT * FROM batches WHERE id=?",
        target.staffBatchId,
      );
      if (!batch) return;
      recipients = (
        await rows(
          db,
          "SELECT s.*,u.role FROM push_subscriptions s JOIN users u ON u.id=s.user_id WHERE u.active=1 AND u.role IN ('trainer','admin')",
        )
      ).filter((entry) =>
        isBatchAssignedToTrainer(batch, {
          id: entry.user_id,
          role: entry.role,
        }, false),
      );
    } else {
      const enrolled = await rows(
        db,
        "SELECT s.*,u.email,b.id AS batch_id,b.config AS batch_config FROM push_subscriptions s JOIN enrollments e ON e.user_id=s.user_id JOIN batches b ON b.id=e.batch_id JOIN users u ON u.id=s.user_id WHERE u.active=1 AND u.role='student' AND (b.id=? OR b.course_id=?)",
        target.batchId || "",
        target.courseId || "",
      );
      const devices = new Map();
      for (const row of enrolled) {
        if (!devices.has(row.endpoint) && await hasRequiredBatchGroupMembership(
          db, row, { id: row.batch_id, config: row.batch_config },
        )) devices.set(row.endpoint, row);
      }
      recipients = [...devices.values()];
    }
    const title = String(notification?.title || "").trim().slice(0, 160);
    const data = title ? {
      type: "campus-update",
      id: notification.id,
      title,
      body: String(notification.body || "").trim().slice(0, 320),
      priority: notification.priority,
    } : { type: "campus-update" };
    const options = title
      ? { ttl: 86400, urgency: notification.priority === "urgent" ? "high" : "normal" }
      : { ttl: 3600, topic: "campus-update" };
    async function send(row) {
      if (!pushEndpoint(row.endpoint)) return;
      const subscription = JSON.parse(row.subscription);
      const payload = await buildPushPayload(
        { data, options },
        { ...subscription, endpoint: row.endpoint },
        settings,
      );
      const response = await fetch(row.endpoint, {
        ...payload,
        redirect: "error",
        signal: AbortSignal.timeout(3000),
      });
      await response.body?.cancel();
      if (response.status === 404 || response.status === 410)
        await run(
          db,
          "DELETE FROM push_subscriptions WHERE endpoint=? AND subscription=?",
          row.endpoint,
          row.subscription,
        );
    }
    const deliver = async () => {
      for (let index = 0; index < recipients.length; index += 16)
        await Promise.allSettled(recipients.slice(index, index + 16).map(send));
    };
    if (!recipients.length) return;
    if (env.waitUntil) env.waitUntil(deliver());
    else await deliver();
  } catch {
    // A notification failure must not roll back a campus update.
  }
}
