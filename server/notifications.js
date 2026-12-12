import { notifyCampus } from "./push.js";
import { fail, hasRequiredBatchGroupMembership, isBatchAssignedToTrainer, isStaff, json, now, one, rows, run, staff, uid } from "./common.js";
import { ALERT_PRIORITIES } from "../shared/notifications.js";

export async function campusInbox(db, user) {
  const batches = isStaff(user)
    ? (await rows(db, "SELECT id,config,course_id FROM batches"))
      .filter((batch) => isBatchAssignedToTrainer(batch, user, false))
    : await rows(db, "SELECT b.id,b.config,b.course_id FROM batches b JOIN enrollments e ON b.id=e.batch_id WHERE e.user_id=?", user.id);
  const allowed = [];
  for (const batch of batches) {
    if (isStaff(user) || await hasRequiredBatchGroupMembership(db, user, batch)) allowed.push(batch);
  }
  return listUserNotifications(db, user, {
    batchIds: allowed.map((batch) => batch.id),
    courseIds: allowed.map((batch) => batch.course_id),
  });
}

export async function sendStaffAlert(db, env, user, draft) {
  staff(user);
  const { request_id, scope, priority } = draft;
  const title = typeof draft.title === "string" ? draft.title.trim() : "";
  const body = typeof draft.message === "string" ? draft.message.trim() : "";
  if (!title || title.length > 160 || !body || body.length > 600)
    fail(400, "Enter a title of up to 160 characters and a message of up to 600 characters.");
  if (!Object.hasOwn(ALERT_PRIORITIES, priority)) fail(400, "Choose a notification priority.");
  if (!["all", "batch", "students"].includes(scope)) fail(400, "Choose who should receive the alert.");
  if (typeof request_id !== "string" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(request_id))
    fail(400, "Invalid alert request.");
  const auditId = `alert:${user.id}:${request_id}`;
  const sent = () => one(db, "SELECT entity FROM audit WHERE id=? AND actor=? AND action='send:staff-alert'", auditId, user.id);
  const replay = await sent();
  if (replay) return json({ ok: true, count: JSON.parse(replay.entity).count });
  const selection = scope === "students" && Array.isArray(draft.student_ids) ? [...new Set(draft.student_ids)] : [];
  if (scope === "students" && (!selection.length || selection.length > 100 ||
      selection.some((id) => typeof id !== "string" || !id || id.length > 160)))
    fail(400, "Select 1–100 students.");
  const batchId = scope === "batch" ? draft.batch_id : null;
  if (scope === "batch" && (typeof batchId !== "string" || !batchId || batchId.length > 160))
    fail(400, "Choose a batch.");
  const batches = await rows(db, "SELECT id,config FROM batches");
  const allowed = new Map(batches.filter((batch) => isBatchAssignedToTrainer(batch, user, false)).map((batch) => [batch.id, batch]));
  if (batchId && !allowed.has(batchId)) fail(403, "You cannot send alerts to that batch.");
  const filters = batchId ? "AND e.batch_id=?" : selection.length
    ? `AND u.id IN (${selection.map(() => "?").join(",")})` : "";
  const enrolled = await rows(db, `SELECT u.id,u.email,e.batch_id FROM enrollments e
    JOIN users u ON u.id=e.user_id WHERE u.active=1 AND u.role='student' ${filters}`,
    ...(batchId ? [batchId] : selection));
  const recipients = new Set();
  for (const person of enrolled) {
    const batch = allowed.get(person.batch_id);
    if (batch && !recipients.has(person.id) && await hasRequiredBatchGroupMembership(db, person, batch))
      recipients.add(person.id);
  }
  if (selection.some((id) => !recipients.has(id))) fail(403, "Select active students in your permitted batches.");
  if (!recipients.size) fail(400, "There are no eligible students in that audience.");
  const created = now();
  const ids = [...recipients];
  const statements = [db.prepare("INSERT INTO audit (id,actor,action,entity,created) VALUES (?,?,'send:staff-alert',?,?)")
    .bind(auditId, user.id, JSON.stringify({ scope, batch_id: batchId, priority, count: ids.length }), created)];
  for (let start = 0; start < ids.length; start += 24) {
    const group = ids.slice(start, start + 24);
    statements.push(db.prepare(`INSERT INTO campus_notifications
      (id,audience,user_id,batch_id,kind,title,body,created)
      VALUES ${group.map(() => "(?,'user',?,?,?,?,?,?)").join(",")}`)
      .bind(...group.flatMap((id) => [uid(), id, batchId, `staff_alert_${priority}`, title, body, created])));
  }
  try {
    await db.batch(statements);
  } catch (error) {
    const committed = await sent();
    if (committed) return json({ ok: true, count: JSON.parse(committed.entity).count });
    throw error;
  }
  await notifyCampus(env, { userIds: ids }, { id: request_id, title, body, priority });
  return json({ ok: true, count: ids.length });
}

export async function announcePublishedResources(db, env, { batchId, courseId, resources }) {
  if (!resources.length) return;
  const first = resources[0];
  const single = resources.length === 1;
  const linkTab = resources.every((resource) => resource.kind === first.kind)
    ? ({ live: "live", recording: "recording", project: "projects", lab: "lab", sop: "sop" }[first.kind] || "resources")
    : "resources";
  return emitCampusNotification(db, env, {
    audience: "student",
    batchId,
    courseId,
    kind: "material_published",
    title: single ? `New resource: ${first.title}` : `${resources.length} new resources published`,
    body: single ? "" : resources.slice(0, 4).map((resource) => resource.title).join(" · "),
    linkTab,
    entityId: single ? first.id : "",
    pushTarget: batchId ? { batchId } : { courseId },
  });
}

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
        const details = cleanKind === "material_published" || cleanKind === "test_published"
          ? { id: notifId, title: cleanTitle, body: cleanBody } : undefined;
        await notifyCampus(env, pushTarget, details);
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
