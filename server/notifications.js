import { notifyCampus } from "./push.js";
import { isStaff, now, rows, run, uid } from "./common.js";

function isMissingNotificationsTable(err) {
  if (!err) return false;
  if (err.code === "42P01" || err.code === "42501") return true;
  const msg = String(err.message || "");
  return /no such table:\s*campus_notifications|relation .*campus_notifications.* does not exist|permission denied for (?:table|relation) .*campus_notifications/i.test(
    msg,
  );
}

export async function emitCampusNotification(db, env, opts = {}) {
  try {
    const {
      audience = "user",
      userId = null,
      batchId = null,
      courseId = null,
      kind = "update",
      title = "",
      body = "",
      linkTab = "",
      entityId = "",
      pushTarget = null,
    } = opts || {};

    const cleanTitle = String(title || "").trim().slice(0, 240);
    if (!db || !cleanTitle) return null;

    const notifId = uid();
    const createdAt = now();
    const cleanAudience = String(audience || "user").trim();
    const cleanKind = String(kind || "update").trim().slice(0, 80);
    const cleanBody = String(body || "").trim().slice(0, 600);
    const cleanTab = String(linkTab || "").trim().slice(0, 60);
    const cleanEntity = String(entityId || "").trim().slice(0, 160);

    try {
      await run(
        db,
        "INSERT INTO campus_notifications (id, audience, user_id, batch_id, course_id, kind, title, body, link_tab, entity_id, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        notifId,
        cleanAudience,
        userId ? String(userId) : null,
        batchId ? String(batchId) : null,
        courseId ? String(courseId) : null,
        cleanKind,
        cleanTitle,
        cleanBody,
        cleanTab,
        cleanEntity,
        createdAt,
      );
    } catch (err) {
      if (isMissingNotificationsTable(err)) {
        try {
          const fallbackPayload = JSON.stringify({
            id: notifId,
            audience: cleanAudience,
            user_id: userId ? String(userId) : null,
            batch_id: batchId ? String(batchId) : null,
            course_id: courseId ? String(courseId) : null,
            kind: cleanKind,
            title: cleanTitle,
            body: cleanBody,
            link_tab: cleanTab,
            entity_id: cleanEntity,
            created: createdAt,
          });
          await run(
            db,
            "INSERT INTO audit (id, actor, action, entity, created) VALUES (?, ?, ?, ?, ?)",
            notifId,
            userId ? String(userId) : "system",
            "notify:" + cleanKind,
            fallbackPayload,
            createdAt,
          );
        } catch {}
      }
    }

    if (pushTarget && env) {
      try {
        await notifyCampus(env, pushTarget);
      } catch {}
    }

    return notifId;
  } catch {
    return null;
  }
}

export async function listUserNotifications(db, user, opts = {}) {
  if (!db || !user) return [];
  const batchIds = [...new Set((opts.batchIds || []).filter(Boolean))];
  const courseIds = [...new Set((opts.courseIds || []).filter(Boolean))];
  const staffUser = isStaff(user);
  const limit = Math.max(
    1,
    Math.min(100, Number(opts.limit) || (staffUser ? 30 : 25)),
  );

  try {
    if (staffUser) {
      if (user.role === "admin") {
        return await rows(
          db,
          "SELECT id, audience, user_id, batch_id, course_id, kind, title, body, link_tab, entity_id, created FROM campus_notifications WHERE (audience = 'user' AND user_id = ?) OR audience = 'staff' ORDER BY created DESC LIMIT ?",
          user.id,
          limit,
        );
      }
      if (batchIds.length) {
        const placeholders = batchIds.map(() => "?").join(",");
        return await rows(
          db,
          `SELECT id, audience, user_id, batch_id, course_id, kind, title, body, link_tab, entity_id, created FROM campus_notifications WHERE (audience = 'user' AND user_id = ?) OR (audience = 'staff' AND batch_id IN (${placeholders})) ORDER BY created DESC LIMIT ?`,
          user.id,
          ...batchIds,
          limit,
        );
      }
      return await rows(
        db,
        "SELECT id, audience, user_id, batch_id, course_id, kind, title, body, link_tab, entity_id, created FROM campus_notifications WHERE audience = 'user' AND user_id = ? ORDER BY created DESC LIMIT ?",
        user.id,
        limit,
      );
    }

    const studentClauses = [];
    const args = [user.id];
    if (batchIds.length) {
      studentClauses.push(`batch_id IN (${batchIds.map(() => "?").join(",")})`);
      args.push(...batchIds);
    }
    if (courseIds.length) {
      studentClauses.push(
        `(batch_id IS NULL AND course_id IN (${courseIds.map(() => "?").join(",")}))`,
      );
      args.push(...courseIds);
    }
    const whereSql = studentClauses.length
      ? `(audience = 'user' AND user_id = ?) OR (audience = 'student' AND (${studentClauses.join(" OR ")}))`
      : `audience = 'user' AND user_id = ?`;
    args.push(limit);

    return await rows(
      db,
      `SELECT id, audience, user_id, batch_id, course_id, kind, title, body, link_tab, entity_id, created FROM campus_notifications WHERE ${whereSql} ORDER BY created DESC LIMIT ?`,
      ...args,
    );
  } catch (err) {
    if (!isMissingNotificationsTable(err)) return [];
    try {
      const fallbackRows = await rows(
        db,
        "SELECT id, actor, action, entity, created FROM audit WHERE action LIKE 'notify:%' ORDER BY created DESC LIMIT 100",
      );
      const batchSet = new Set(batchIds);
      const courseSet = new Set(courseIds);
      const matched = [];
      for (const r of fallbackRows) {
        let parsed;
        try {
          parsed = JSON.parse(r.entity || "{}");
        } catch {
          continue;
        }
        if (!parsed || !parsed.title) continue;
        const item = {
          id: parsed.id || r.id,
          audience: parsed.audience || "user",
          user_id: parsed.user_id || null,
          batch_id: parsed.batch_id || null,
          course_id: parsed.course_id || null,
          kind: parsed.kind || r.action.replace(/^notify:/, ""),
          title: parsed.title,
          body: parsed.body || "",
          link_tab: parsed.link_tab || "",
          entity_id: parsed.entity_id || "",
          created: parsed.created || r.created,
        };
        if (item.audience === "user" && item.user_id === user.id) {
          matched.push(item);
        } else if (staffUser && item.audience === "staff") {
          if (user.role === "admin" || (item.batch_id && batchSet.has(item.batch_id))) {
            matched.push(item);
          }
        } else if (!staffUser && item.audience === "student") {
          if (
            (item.batch_id && batchSet.has(item.batch_id)) ||
            (!item.batch_id && item.course_id && courseSet.has(item.course_id))
          ) {
            matched.push(item);
          }
        }
        if (matched.length >= limit) break;
      }
      return matched;
    } catch {
      return [];
    }
  }
}
