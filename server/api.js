import { publicationCoverage, reconcilePublishedDays } from "./coverage.js";
import { materialTimes, releasedAt } from "./material-time.js";
import { pushRoutes, notifyCampus } from "./push.js";
import { announcePublishedResources, campusInbox, emitCampusNotification, listUserNotifications, sendStaffAlert } from "./notifications.js";
import {
  detectResourceFormat,
  expectedLabFileName,
  matchesLabFileName,
  sanitizeStudentFolderName,
} from "../shared/formats.js";
import { hasDirectDeepSeek, dispatchDirectEngineJob } from "./deepseek.js";
import {
  assessmentPerformance,
  studentBatchPerformance,
} from "./performance.js";
import { assessmentInterruptions, attemptOverview, checkExamLease, examRoutes, isMissingExamColumn, markInterrupted, sessionCutoff } from "./exam.js";
import {
  validQuestion,
  normalizeQuestions,
  publicQuestion,
  validAnswer,
  written,
  objectiveCorrect,
} from "../shared/assessment.js";
import {
  member,
  admin,
  staff,
  isStaff,
  isBatchAssignedToTrainer,
  hasRequiredBatchGroupMembership,
  verifyOrigin,
  restoreDriveEnrollment,
} from "./common.js";
import { authRoutes, sessionUser } from "./auth.js";
import {
  featureRoutes,
  savedAssessment,
  queueJob,
  wakeEngine,
  sanitizeSummary,
  safeConfig,
  ensureUnassignedCourse,
  ensureDefaultBatchGroup,
} from "./features.js";
import {
  serviceAutomation,
  adminAutomation,
  saveSource,
} from "./automation.js";
import { seed } from "./seed.js";
import { advancesCoverage, namedClassDay, projectAssetKind } from "../shared/classroom.js";

// Expose the file format for link-only imports without exposing their Drive folder paths.
const testPublication = "(SELECT MAX(a.created) FROM audit a WHERE a.action='publish:tests' AND a.entity=tests.id) AS published_at";
const importedResourceMime = `CASE WHEN c.kind IN ('recording','project') THEN (
  SELECT CASE
    WHEN c.kind='project' AND LOWER(i.source_path) LIKE '%.zip' THEN 'application/zip'
    WHEN c.kind='project' AND LOWER(i.source_path) LIKE '%.pdf' THEN 'application/pdf'
    ELSE i.mime END
  FROM import_items i WHERE i.content_id=c.id AND i.status='published' ORDER BY i.reviewed_at DESC LIMIT 1
) END AS source_mime`;

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const fail = (s, m) => {
    throw new HttpError(s, m);
  },
  id = () => crypto.randomUUID(),
  now = () => new Date().toISOString();
const json = (data, status = 200, extraHeaders = {}) =>
  Response.json(data, {
    status,
    headers: { "Cache-Control": "no-store", ...extraHeaders },
  });
const rows = async (db, sql, ...args) =>
  (
    await db
      .prepare(sql)
      .bind(...args)
      .all()
  ).results;
const one = (db, sql, ...args) =>
  db
    .prepare(sql)
    .bind(...args)
    .first();
const run = (db, sql, ...args) =>
  db
    .prepare(sql)
    .bind(...args)
    .run();
const required = (v, name, max = 200) => {
  if (typeof v !== "string" || !v.trim() || v.length > max)
    fail(400, `${name} is required (maximum ${max} characters).`);
  return v.trim();
};
const integer = (v, name, min = 0, max = 100000000) => {
  v = Number(v);
  if (!Number.isSafeInteger(v) || v < min || v > max)
    fail(400, `Invalid ${name}.`);
  return v;
};
const url = (v) => {
  if (!v) return "";
  try {
    const u = new URL(v);
    if (u.protocol !== "https:") throw 0;
    return u.href;
  } catch {
    fail(400, "Use a valid HTTPS URL.");
  }
};
export function grade(questions, answers) {
  return questions.reduce(
    (s, q, i) => s + (answers[i] === q.answer ? 1 : 0),
    0,
  );
}
export function publicQuestions(qs) {
  return qs.map(publicQuestion);
}
export async function syncEnrollmentFeesToCourse(db) {
  const rowsToSync = await rows(
    db,
    "SELECT e.id, c.fee FROM enrollments e JOIN batches b ON b.id=e.batch_id JOIN courses c ON c.id=b.course_id WHERE b.course_id<>'unassigned' AND c.fee>0 AND e.fee<>c.fee",
  );
  for (const r of rowsToSync) {
    await run(db, "UPDATE enrollments SET fee=? WHERE id=?", r.fee, r.id);
  }
  const invitesToSync = await rows(
    db,
    "SELECT i.id, c.fee FROM invitations i JOIN batches b ON b.id=i.batch_id JOIN courses c ON c.id=b.course_id WHERE b.course_id<>'unassigned' AND c.fee>0 AND i.fee<>c.fee",
  );
  for (const r of invitesToSync) {
    await run(db, "UPDATE invitations SET fee=? WHERE id=?", r.fee, r.id);
  }
}
export async function cascadeDeleteBatch(db, targetId) {
  const sources = await rows(
    db,
    "SELECT id FROM automation_sources WHERE batch_id=?",
    targetId,
  );
  for (const s of sources) {
    await run(db, "DELETE FROM import_items WHERE source_id=?", s.id);
    await run(db, "DELETE FROM import_runs WHERE source_id=?", s.id);
  }
  await run(db, "DELETE FROM automation_sources WHERE batch_id=?", targetId);
  const groups = await rows(
    db,
    "SELECT id FROM access_groups WHERE batch_id=?",
    targetId,
  );
  for (const g of groups) {
    await run(db, "DELETE FROM group_members WHERE group_id=?", g.id);
  }
  await run(db, "DELETE FROM access_groups WHERE batch_id=?", targetId);
  await run(db, "DELETE FROM completions WHERE batch_id=?", targetId);
  await run(db, "DELETE FROM submissions WHERE batch_id=?", targetId);
  await run(db, "DELETE FROM tickets WHERE batch_id=?", targetId);
  await run(db, "DELETE FROM attempts WHERE batch_id=?", targetId);
  await run(db, "DELETE FROM engine_jobs WHERE batch_id=?", targetId);
  await run(db, "DELETE FROM invitations WHERE batch_id=?", targetId);
  await run(db, "DELETE FROM enrollments WHERE batch_id=?", targetId);
  await run(db, "DELETE FROM content WHERE batch_id=?", targetId);
  await run(db, "DELETE FROM tests WHERE batch_id=?", targetId);
  try {
    await run(db, "DELETE FROM campus_notifications WHERE batch_id=?", targetId);
  } catch {}
  await run(db, "DELETE FROM batches WHERE id=?", targetId);
}
export async function purgeTestSandboxBatchIfRealBatchExists(db) {
  const realCount = await one(
    db,
    "SELECT COUNT(*) n FROM batches WHERE id<>'sandbox'",
  );
  if (Number(realCount?.n) <= 0) return;
  const sandboxRow = await one(
    db,
    "SELECT id,config FROM batches WHERE id='sandbox'",
  );
  if (!sandboxRow) return;
  if (
    typeof JSON === "object" &&
    String(sandboxRow.config || "").includes("trainer_id")
  ) {
    try {
      if (JSON.parse(sandboxRow.config || "{}").trainer_id) return;
    } catch {}
  }
  const paidCount = await one(
    db,
    "SELECT COUNT(*) n FROM payments p JOIN enrollments e ON e.id=p.enrollment_id WHERE e.batch_id='sandbox'",
  );
  if (Number(paidCount?.n) > 0) return;
  const studentEnrCount = await one(
    db,
    "SELECT COUNT(*) n FROM enrollments e JOIN users u ON u.id=e.user_id WHERE e.batch_id='sandbox' AND u.role='student'",
  );
  if (Number(studentEnrCount?.n) > 0) return;
  await cascadeDeleteBatch(db, "sandbox");
}
async function log(db, u, action, entity) {
  await run(
    db,
    "INSERT INTO audit (id,actor,action,entity,created) VALUES (?,?,?,?,?)",
    id(),
    u.id,
    action,
    entity,
    now(),
  );
}
async function visibleContent(db, u, cid, batch) {
  const b = await member(db, u, batch);
  const c = await one(db, "SELECT * FROM content WHERE id=?", cid);
  if (
    !c ||
    c.course_id !== b.course_id ||
    (c.batch_id && c.batch_id !== batch) ||
    ((!c.published || detectResourceFormat(c).group === "form") && !isStaff(u))
  )
    fail(404, "Resource not found.");
  return c;
}
async function identity(req, db, env, headers) {
  const signedIn = await sessionUser(req, env, headers);
  if (signedIn) return signedIn;
  if (env.AUTH_MODE === "google" || env.LOCAL_DEV_OWNER !== "true")
    fail(401, "Sign in to access your campus.");
  const uid = req.headers.get("oai-authenticated-user-id"),
    email = req.headers.get("oai-authenticated-user-email")?.toLowerCase();
  if (!uid || !email) fail(401, "Sign in to access your campus.");
  await run(
    db,
    "INSERT OR IGNORE INTO settings (key,value) VALUES ('owner',?)",
    uid,
  );
  const owner = await one(db, "SELECT value FROM settings WHERE key='owner'");
  let name =
    req.headers.get("oai-authenticated-user-full-name") || email.split("@")[0];
  if (
    req.headers.get("oai-authenticated-user-full-name-encoding") ===
    "percent-encoded-utf-8"
  ) {
    try {
      name = decodeURIComponent(name);
    } catch {}
  }
  await run(
    db,
    "INSERT OR IGNORE INTO users (id,email,name,role,created) VALUES (?,?,?,?,?)",
    uid,
    email,
    name,
    owner.value === uid ? "admin" : "student",
    now(),
  );
  let u =
    (await one(db, "SELECT * FROM users WHERE id=?", uid)) ||
    (await one(db, "SELECT * FROM users WHERE email=?", email));
  const resolvedId = u.id;
  const invites = await rows(
    db,
    "SELECT * FROM invitations WHERE email=?",
    email,
  );
  for (const invite of invites) {
    await run(
      db,
      "INSERT OR IGNORE INTO enrollments (id,user_id,batch_id,fee,created) VALUES (?,?,?,?,?)",
      id(),
      resolvedId,
      invite.batch_id,
      invite.fee,
      now(),
    );
    if (invite.role === "admin")
      await run(db, "UPDATE users SET role='admin' WHERE id=?", resolvedId);
    else if (invite.role === "trainer" && u.role !== "admin")
      await run(db, "UPDATE users SET role='trainer' WHERE id=?", resolvedId);
  }
  u = await one(db, "SELECT * FROM users WHERE id=?", resolvedId);
  if (!u || !u.active) fail(403, "Your account is disabled.");
  return u;
}
export async function api(req, env) {
  try {
    return await handle(req, env);
  } catch (e) {
    if (e instanceof SyntaxError)
      e = new HttpError(400, "Invalid request data.");
    if (new URL(req.url).pathname.startsWith("/api/tests/") && isMissingExamColumn(e))
      e = new HttpError(503, "Assessments are temporarily unavailable while the campus database is being updated.");
    if (!e.status) console.error(e);
    const headers = !e.status
      ? { "X-Arks-Err": String(e?.code || e?.name || "ERR").slice(0, 32) }
      : {};
    return json(
      {
        error: e.status
          ? e.message
          : "The request could not be completed. Please try again.",
      },
      e.status || 500,
      headers,
    );
  }
}
async function handle(req, env) {
  const p = new URL(req.url).pathname,
    db = env.DB;
  if (!db) fail(503, "Database is not configured.");
  verifyOrigin(req, env);
  if (p.startsWith("/api/automation/")) return serviceAutomation(req, env);
  if (p.startsWith("/api/auth/")) {
    const response = await authRoutes(req, env);
    if (response) return response;
    fail(404, "Authentication endpoint not found.");
  }
  const sessionHeaders = {};
  const u = await identity(req, db, env, sessionHeaders);
  if (p === "/api/notifications" && req.method === "GET")
    return json({ notifications: await campusInbox(db, u) });
  const push = await pushRoutes(p, req, env, u);
  if (push) return push;
  const exam = await examRoutes(p, req, db, u, env);
  if (exam) return exam;
  const enhanced = await featureRoutes(req, env, u);
  if (enhanced) return enhanced;
  if (p.startsWith("/api/admin/automation/"))
    return adminAutomation(req, env, u);
  if (p === "/api/bootstrap" && req.method === "GET") {
    if (
      isStaff(u) &&
      !(await one(db, "SELECT value FROM settings WHERE key='seeded'"))
    ) {
      await seed(db);
      await run(
        db,
        "INSERT OR IGNORE INTO settings (key,value) VALUES ('seeded','1')",
      );
      await run(
        db,
        "INSERT OR IGNORE INTO enrollments (id,user_id,batch_id,fee,created) VALUES (?,?,?,?,?)",
        id(),
        u.id,
        "sandbox",
        0,
        now(),
      );
    }
    await purgeTestSandboxBatchIfRealBatchExists(db);
    await syncEnrollmentFeesToCourse(db);
    const staffUser = isStaff(u);
    if (u.role === "admin") await reconcilePublishedDays(db);
    let batches = staffUser
      ? await rows(db, "SELECT * FROM batches ORDER BY start_date DESC")
      : await rows(
          db,
          "SELECT b.* FROM batches b JOIN enrollments e ON e.batch_id=b.id WHERE e.user_id=? ORDER BY b.start_date DESC",
          u.id,
        );
    if (u.role === "trainer") {
      batches = batches.filter((b) => isBatchAssignedToTrainer(b, u));
    }
    const pendingGroupBatches = [];
    if (!staffUser) {
      const permitted = [];
      for (const b of batches) {
        if (await hasRequiredBatchGroupMembership(db, u, b)) permitted.push(b);
        else pendingGroupBatches.push({ id: b.id, name: b.name });
      }
      batches = permitted;
    }
    const courses = staffUser
      ? await rows(db, "SELECT * FROM courses")
      : await rows(
          db,
          "SELECT DISTINCT c.* FROM courses c JOIN batches b ON b.course_id=c.id JOIN enrollments e ON e.batch_id=b.id WHERE e.user_id=?",
          u.id,
        );
    return json({ user: u, batches, courses, pending_group_batches: pendingGroupBatches }, 200, sessionHeaders);
  }
  if (p === "/api/profile" && req.method === "POST") {
    const d = await req.json();
    await run(
      db,
      "UPDATE users SET name=?,phone=?,goal=?,onboarded=1 WHERE id=?",
      required(d.name, "Name", 100),
      String(d.phone || "").slice(0, 30),
      String(d.goal || "").slice(0, 1000),
      u.id,
    );
    return json({ ok: true });
  }
  if (p === "/api/campus" && req.method === "GET") {
    await syncEnrollmentFeesToCourse(db);
    const batch = new URL(req.url).searchParams.get("batch");
    const b = await member(db, u, batch);
    const content = await rows(
      db,
      `SELECT c.*, i.class_date, ${releasedAt} AS published_at, f.name AS file_name, f.mime AS file_mime,
        ${importedResourceMime}
        FROM content c ${materialTimes} LEFT JOIN files f ON f.id = c.file_id WHERE c.course_id=? AND (c.batch_id IS NULL OR c.batch_id=?) AND c.published=1 ORDER BY c.topic_order, c.created`,
      b.course_id,
      batch,
    );
    const overview = await attemptOverview(db, { userId: u.id, batchId: batch });
    const tests = await rows(
      db,
      `SELECT id,title,kind,topic_order,duration,ai_generated,batch_id, ${testPublication} FROM tests WHERE course_id=? AND published=1 AND (batch_id IS NULL OR batch_id=?)`,
      b.course_id,
      batch,
    );
    return json({
      content: content.filter((c) => isStaff(u) || detectResourceFormat(c).group !== "form").map((c) =>
        c.kind === "test_link" && c.topic_order > b.covered
          ? { ...c, url: "", file_id: null }
          : c,
      ),
      tests: tests.map((t) => ({ ...t, locked: t.topic_order > b.covered })),
      completions: await rows(
        db,
        "SELECT * FROM completions WHERE user_id=? AND batch_id=?",
        u.id,
        batch,
      ),
      submissions: await rows(
        db,
        "SELECT s.*, f.name AS file_name, f.mime AS file_mime FROM submissions s LEFT JOIN files f ON f.id = s.file_id WHERE s.user_id=? AND s.batch_id=? ORDER BY s.created DESC",
        u.id,
        batch,
      ),
      tickets: await rows(
        db,
        "SELECT * FROM tickets WHERE user_id=? AND batch_id=? ORDER BY created DESC",
        u.id,
        batch,
      ),
      attempts: overview.attempts,
      assessment_schema_ready: overview.ready,
      enrollment: await one(
        db,
        "SELECT * FROM enrollments WHERE user_id=? AND batch_id=?",
        u.id,
        batch,
      ),
      payments: await rows(
        db,
        "SELECT p.* FROM payments p JOIN enrollments e ON e.id=p.enrollment_id WHERE e.user_id=? AND e.batch_id=? ORDER BY paid_at DESC",
        u.id,
        batch,
      ),
      notifications: await listUserNotifications(db, u, {
        batchIds: [batch],
        courseIds: [b.course_id],
        limit: 25,
      }),
    });
  }
  if (p === "/api/complete" && req.method === "POST") {
    const d = await req.json();
    const c = await visibleContent(db, u, d.content_id, d.batch_id);
    if (!["notes", "slides", "recording", "guide", "image"].includes(c.kind))
      fail(400, "This item cannot be self-completed.");
    if (d.complete)
      await run(
        db,
        "INSERT OR IGNORE INTO completions (id,user_id,batch_id,content_id,created) VALUES (?,?,?,?,?)",
        id(),
        u.id,
        d.batch_id,
        c.id,
        now(),
      );
    else
      await run(
        db,
        "DELETE FROM completions WHERE user_id=? AND batch_id=? AND content_id=?",
        u.id,
        d.batch_id,
        c.id,
      );
    return json({ ok: true });
  }
  if (p === "/api/submissions" && req.method === "POST") {
    const d = await req.json();
    const c = await visibleContent(db, u, d.content_id, d.batch_id);
    if (c.kind !== "lab") fail(400, "Select a lab.");
    await checkFile(db, u, d.file_id);
    const submissionBatch = await member(db, u, d.batch_id);
    let standardizedName = "";
    if (d.file_id) {
      const f = await one(db, "SELECT * FROM files WHERE id=?", d.file_id);
      if (!f || !/\.(pdf|docx)$/i.test(f.name))
        fail(400, "Lab submissions require PDF or DOCX.");
      const ext = /\.docx$/i.test(f.name) ? "docx" : "pdf";
      standardizedName = expectedLabFileName(
        u.name,
        c.topic_order,
        c.topic || c.title,
        ext,
      );
      if (
        !matchesLabFileName(f.name, u.name, c.topic_order, c.topic || c.title) &&
        d.auto_rename !== true
      ) {
        fail(
          400,
          `Please name your file "${standardizedName}" (or select auto-rename) before submitting.`,
        );
      }
      await run(
        db,
        "UPDATE files SET name=? WHERE id=?",
        standardizedName,
        f.id,
      );
    }
    const submissionId = id();
    await run(
      db,
      "INSERT INTO submissions (id,content_id,user_id,batch_id,body,file_id,created) VALUES (?,?,?,?,?,?,?)",
      submissionId,
      c.id,
      u.id,
      d.batch_id,
      required(
        d.body || (d.file_id ? "Attached lab solution" : ""),
        "Your answer",
        20000,
      ),
      d.file_id || null,
      now(),
    );
    if (d.file_id) {
      const destFolder =
        JSON.parse(submissionBatch.config || "{}").submission_folder ||
        (
          await one(
            db,
            "SELECT folder_id FROM automation_sources WHERE batch_id=? AND enabled=1",
            d.batch_id,
          )
        )?.folder_id ||
        "";
      if (destFolder) {
        await queueJob(db, "drive_submission", d.batch_id, submissionId, {
          student_name: u.name,
          student_folder: sanitizeStudentFolderName(u.name),
          standardized_name: standardizedName,
          folder_id: destFolder,
        });
        await run(
          db,
          "UPDATE submissions SET drive_status='pending' WHERE id=?",
          submissionId,
        );
        if (env.AZURE_ENGINE_URL) {
          try {
            await wakeEngine(env);
          } catch {}
        }
      }
    }
    await emitCampusNotification(db, env, {
      audience: "staff",
      batchId: d.batch_id,
      courseId: submissionBatch.course_id,
      kind: "lab_submitted",
      title: `Lab submitted by ${u.name}: ${c.title}`,
      body: d.file_id
        ? `${standardizedName} · Ready for review.`
        : "Lab solution submitted for review.",
      linkTab: "submissions",
      entityId: submissionId,
      pushTarget: { staffBatchId: d.batch_id },
    });
    return json({ ok: true, id: submissionId, file_name: standardizedName || null });
  }
  if (p === "/api/tickets" && req.method === "POST") {
    const d = await req.json();
    if (d.ticket_id) {
      const t = await one(
        db,
        "SELECT * FROM tickets WHERE id=? AND user_id=?",
        d.ticket_id,
        u.id,
      );
      if (!t) fail(404, "Query not found.");
      await member(db, u, t.batch_id);
      const messageBody = required(d.body, "Message", 10000);
      let msgs = [];
      try {
        msgs = JSON.parse(t.messages || "[]");
      } catch {}
      if (!msgs.length && t.body) {
        msgs.push({
          id: id(),
          author_id: t.user_id,
          author_name: "Student",
          role: "student",
          body: t.body,
          created: t.created,
        });
      }
      msgs.push({
        id: id(),
        author_id: u.id,
        author_name: u.name,
        role: u.role,
        body: messageBody,
        created: now(),
      });
      await run(
        db,
        "UPDATE tickets SET messages=?,status='open' WHERE id=?",
        JSON.stringify(msgs),
        t.id,
      );
      return json({ ok: true, id: t.id });
    }
    await member(db, u, d.batch_id);
    const category = [
      "academic",
      "lab",
      "assessment",
      "fees",
      "technical",
    ].includes(d.category)
      ? d.category
      : "academic";
    const subject = required(d.subject, "Subject");
    const bodyText = required(d.body, "Message", 10000);
    const createdAt = now();
    const ticketId = id();
    const initialMessages = JSON.stringify([
      {
        id: id(),
        author_id: u.id,
        author_name: u.name,
        role: u.role,
        body: bodyText,
        created: createdAt,
      },
    ]);
    await run(
      db,
      "INSERT INTO tickets (id,user_id,batch_id,subject,body,category,messages,created) VALUES (?,?,?,?,?,?,?,?)",
      ticketId,
      u.id,
      d.batch_id,
      subject,
      bodyText,
      category,
      initialMessages,
      createdAt,
    );
    return json({ ok: true, id: ticketId });
  }
  if (p === "/api/tests/start" && req.method === "POST") {
    const d = await req.json();
    const b = await member(db, u, d.batch_id);
    const t = await one(
      db,
      "SELECT * FROM tests WHERE id=? AND course_id=? AND published=1 AND (batch_id IS NULL OR batch_id=?)",
      d.test_id,
      b.course_id,
      b.id,
    );
    if (!t) fail(404, "Test not found.");
    if (t.topic_order > b.covered)
      fail(403, "Your instructor has not yet released this topic.");
    await rows(db, "SELECT exam_session,exam_seen,interruption,retry_status,retry_explanation FROM attempts WHERE 1=0");
    const studentExam = !isStaff(u);
    const session = studentExam ? required(d.session, "Assessment session", 80) : null;
    const existing = await one(
      db,
      "SELECT * FROM attempts WHERE test_id=? AND user_id=? AND batch_id=? AND submitted IS NULL ORDER BY started DESC LIMIT 1",
      t.id,
      u.id,
      b.id,
    );
    let a = existing;
    if (a && studentExam) {
      const snapshot = JSON.stringify({ questions: normalizeQuestions(JSON.parse(t.questions)), duration: t.duration });
      if (a.retry_status === "approved") {
        await run(db, "UPDATE attempts SET started=?,snapshot=?,answers='[]',exam_session=?,exam_seen=?,interruption=NULL,retry_status=NULL WHERE id=? AND retry_status='approved' AND submitted IS NULL",
          now(), snapshot, session, now(), a.id);
      } else if (!a.exam_session && !a.interruption) {
        await run(db, "UPDATE attempts SET exam_session=?,exam_seen=? WHERE id=? AND exam_session IS NULL AND submitted IS NULL",
          session, now(), a.id);
      } else if (a.exam_session !== session) {
        await markInterrupted(db, a.id, assessmentInterruptions.connection, " AND exam_seen<?", sessionCutoff());
      }
      a = await one(db, "SELECT * FROM attempts WHERE id=?", a.id);
      if (!a) fail(409, "This assessment changed. Refresh and try again.");
      await checkExamLease(db, a, session);
    }
    if (!a) {
      const n = await one(
        db,
        "SELECT COUNT(*) n FROM attempts WHERE test_id=? AND user_id=? AND batch_id=?",
        t.id,
        u.id,
        b.id,
      );
      if (n.n >= 1) fail(400, "You have already attempted this assessment.");
      a = {
        id: id(),
        started: now(),
        snapshot: JSON.stringify({
          questions: normalizeQuestions(JSON.parse(t.questions)),
          duration: t.duration,
        }),
      };
      await run(
        db,
        "INSERT INTO attempts (id,test_id,user_id,batch_id,started,snapshot,exam_session,exam_seen) SELECT ?,?,?,?,?,?,?,? WHERE (SELECT COUNT(*) FROM attempts WHERE test_id=? AND user_id=? AND batch_id=?)<1 ON CONFLICT DO NOTHING",
        a.id,
        t.id,
        u.id,
        b.id,
        a.started,
        a.snapshot,
        session,
        session ? now() : null,
        t.id,
        u.id,
        b.id,
      );
      a = await one(
        db,
        "SELECT * FROM attempts WHERE test_id=? AND user_id=? AND batch_id=? AND submitted IS NULL ORDER BY started DESC LIMIT 1",
        t.id,
        u.id,
        b.id,
      );
      if (!a) fail(400, "You have already attempted this assessment.");
    }
    await checkExamLease(db, a, session);
    const snap = JSON.parse(a.snapshot);
    return json({
      session,
      id: a.id,
      title: t.title,
      questions: publicQuestions(snap.questions),
      answers: JSON.parse(a.answers || "[]"),
      expires_at: new Date(
        new Date(a.started).getTime() + snap.duration * 60000,
      ).toISOString(),
    });
  }
  if (p === "/api/tests/save" && req.method === "POST") {
    const d = await req.json(),
      a = await one(
        db,
        "SELECT * FROM attempts WHERE id=? AND user_id=? AND submitted IS NULL",
        d.attempt_id,
        u.id,
      );
    if (!a) fail(409, "This attempt is already submitted or unavailable.");
    await member(db, u, a.batch_id);
    await checkExamLease(db, a, d.session);
    const snap = JSON.parse(a.snapshot);
    if (Date.now() > Date.parse(a.started) + snap.duration * 60000)
      fail(409, "The test timer has expired.");
    if (
      !Array.isArray(d.answers) ||
      d.answers.length > snap.questions.length ||
      d.answers.some((v, i) => !validAnswer(snap.questions[i], v))
    )
      fail(400, "Invalid answers.");
    const saved = await run(db, "UPDATE attempts SET answers=? WHERE id=? AND submitted IS NULL AND interruption IS NULL AND (exam_session IS NULL OR exam_session=?)",
      JSON.stringify(d.answers), a.id, d.session || null);
    if (!saved.meta?.changes) fail(409, "This assessment session ended.");
    return json({ ok: true });
  }
  if (p === "/api/tests/submit" && req.method === "POST") {
    const d = await req.json();
    const a = await one(
      db,
      "SELECT * FROM attempts WHERE id=? AND user_id=?",
      d.attempt_id,
      u.id,
    );
    if (!a) fail(404, "Attempt not found.");
    await member(db, u, a.batch_id);
    await checkExamLease(db, a, d.session);
    if (!isStaff(u) && !a.exam_session && !a.submitted) fail(409, "Open the assessment again to start a supervised session.");
    const snap = JSON.parse(a.snapshot),
      qs = snap.questions;
    if (a.submitted)
      return json({
        id: a.id,
        started: a.started,
        submitted: a.submitted,
        grading_status: a.grading_status,
        feedback: JSON.parse(a.feedback || "[]"),
        summary: JSON.parse(a.summary || "{}"),
        score: a.score,
        total: a.total,
        questions: qs,
        answers: JSON.parse(a.answers),
      });
    if (
      !Array.isArray(d.answers) ||
      d.answers.length > qs.length ||
      d.answers.some((v, i) => !validAnswer(qs[i], v))
    )
      fail(400, "Invalid answers.");
    const expired =
      Date.now() >
      new Date(a.started).getTime() + snap.duration * 60000 + 10000;
    const answers = expired ? [] : d.answers,
      score =
        Math.round(
          qs.reduce(
            (sum, q, i) =>
              sum + (objectiveCorrect(q, answers[i]) ? q.marks : 0),
            0,
          ) * 100,
        ) / 100;
    const baselineFeedback = qs.map((q, i) => ({
      marks: objectiveCorrect(q, answers[i]) ? q.marks : 0,
      max_marks: q.marks,
      feedback:
        q.explanation ||
        (objectiveCorrect(q, answers[i]) ? "Correct answer." : "Review this topic."),
    }));
    const baselineSummary = sanitizeSummary({}, qs, baselineFeedback);
    const assessment = await one(
      db,
      "SELECT ai_generated FROM tests WHERE id=?",
      a.test_id,
    );
    const hasAiEngine = Boolean(
      hasDirectDeepSeek(env) || (env.AZURE_ENGINE_URL && env.AZURE_ENGINE_KEY),
    );
    const needsAsyncScore = Boolean(assessment?.ai_generated || qs.some(written));
    const evaluate = Boolean(needsAsyncScore || hasAiEngine);
    const initialGradingStatus = evaluate ? "pending" : "complete";
    const submitted = now();
    const statements = [db.prepare(
      "UPDATE attempts SET submitted=?,answers=?,score=?,total=100,summary=?,feedback=?,grading_status=? WHERE id=? AND submitted IS NULL AND interruption IS NULL AND (exam_session IS NULL OR exam_session=?)",
    ).bind(submitted, JSON.stringify(answers), score, JSON.stringify(baselineSummary),
      JSON.stringify(baselineFeedback), initialGradingStatus, a.id, d.session || null)];
    if (evaluate) statements.push(db.prepare(
      "INSERT INTO engine_jobs(id,kind,batch_id,entity_id,payload,created) SELECT ?,'evaluate_test',?,?,'{}',? WHERE EXISTS (SELECT 1 FROM attempts WHERE id=? AND submitted=?) ON CONFLICT DO NOTHING",
    ).bind("evaluation-" + a.id, a.batch_id, a.id, submitted, a.id, submitted));
    await db.batch(statements);
    let saved = await one(db, "SELECT * FROM attempts WHERE id=?", a.id);
    if (!saved?.submitted) fail(409, "This assessment session ended before submission.");
    if (evaluate && saved.submitted === submitted) {
      let woke = false;
      if (env.AZURE_ENGINE_URL && env.AZURE_ENGINE_KEY) {
        try {
          woke = await wakeEngine(env);
        } catch {}
      }
      if (!woke && hasDirectDeepSeek(env)) {
        await dispatchDirectEngineJob(db, env, "evaluation-" + a.id);
        saved = (await one(db, "SELECT * FROM attempts WHERE id=?", a.id)) || saved;
      }
    }
    return json({
      id: a.id,
      started: saved.started,
      submitted: saved.submitted,
      grading_status: saved.grading_status,
      score: saved.score,
      total: saved.total,
      feedback: JSON.parse(saved.feedback || "[]"),
      summary: JSON.parse(saved.summary || "{}"),
      questions: qs,
      answers: JSON.parse(saved.answers),
      expired,
    });
  }
  if (p === "/api/student/performance" && req.method === "GET") {
    const urlObj = new URL(req.url);
    return studentBatchPerformance(
      db,
      u,
      urlObj.searchParams.get("batch"),
      urlObj.searchParams.get("user_id") || null,
    );
  }
  if (p.startsWith("/api/performance/") && req.method === "GET")
    return assessmentPerformance(db, u, p.split("/").pop());
  if (p.startsWith("/api/results/") && req.method === "GET") {
    const a = await one(
      db,
      "SELECT * FROM attempts WHERE id=?",
      p.split("/").pop(),
    );
    if (!a || (!isStaff(u) && a.user_id !== u.id))
      fail(404, "Result not found.");
    await member(db, u, a.batch_id);
    if (!a.submitted) fail(400, "Test not submitted yet.");
    return json({
      id: a.id,
      started: a.started,
      submitted: a.submitted,
      feedback: JSON.parse(a.feedback || "[]"),
      summary: JSON.parse(a.summary || "{}"),
      grading_status: a.grading_status,
      score: a.score,
      total: a.total,
      questions: JSON.parse(a.snapshot).questions,
      answers: JSON.parse(a.answers),
    });
  }
  if (p === "/api/upload" && req.method === "POST") {
    if (!env.BUCKET) fail(503, "File storage unavailable.");
    const form = await req.formData(),
      file = form.get("file");
    if (
      !file ||
      typeof file === "string" ||
      file.size === 0 ||
      file.size > 20 * 1024 * 1024
    )
      fail(400, "Choose a file between 1 byte and 20 MB.");
    const allowed = [
      "pdf",
      "png",
      "jpg",
      "jpeg",
      "webp",
      "svg",
      "txt",
      "md",
      "zip",
      "docx",
      "doc",
      "pptx",
      "ppt",
      "xlsx",
      "csv",
      "yaml",
      "yml",
      "sh",
      "py",
      "json",
    ];
    if (!allowed.includes(file.name.split(".").pop().toLowerCase()))
      fail(400, "Supported: PDF, images, text, YAML/scripts, ZIP, Office and CSV.");
    const fid = id();
    await env.BUCKET.put(fid, await file.arrayBuffer());
    try {
      await run(
        db,
        "INSERT INTO files (id,owner_id,name,mime,size,created) VALUES (?,?,?,?,?,?)",
        fid,
        u.id,
        file.name.slice(0, 200),
        file.type || "application/octet-stream",
        file.size,
        now(),
      );
    } catch (e) {
      await env.BUCKET.delete(fid);
      throw e;
    }
    return json({ id: fid, name: file.name });
  }
  if (p.startsWith("/api/files/") && req.method === "GET") {
    const fid = p.split("/").pop(),
      f = await one(db, "SELECT * FROM files WHERE id=?", fid);
    if (!f) fail(404, "File not found.");
    if (u.role === "trainer" && f.owner_id !== u.id) {
      const candidates = await rows(db,
        "SELECT DISTINCT b.id,b.config FROM batches b WHERE EXISTS (SELECT 1 FROM content c WHERE c.course_id=b.course_id AND (c.batch_id IS NULL OR c.batch_id=b.id) AND (c.file_id=? OR c.preview_file_id=?)) OR EXISTS (SELECT 1 FROM submissions s WHERE s.batch_id=b.id AND s.file_id=?) OR EXISTS (SELECT 1 FROM import_items i JOIN automation_sources src ON src.id=i.source_id WHERE src.batch_id=b.id AND i.file_id=?)",
        fid, fid, fid, fid);
      if (!candidates.some((batch) => isBatchAssignedToTrainer(batch, u))) fail(403, "File access denied.");
    }
    if (f.owner_id !== u.id && !isStaff(u)) {
      const candidates = await rows(
        db,
        "SELECT DISTINCT b.id FROM content c JOIN batches b ON b.course_id=c.course_id JOIN enrollments e ON e.batch_id=b.id WHERE (c.file_id=? OR c.preview_file_id=?) AND c.published=1 AND e.user_id=? AND (c.batch_id IS NULL OR c.batch_id=b.id)",
        fid,
        fid,
        u.id,
      );
      let allowed = false;
      for (const b of candidates) {
        try {
          await member(db, u, b.id);
          allowed = true;
          break;
        } catch {}
      }
      if (!allowed) fail(403, "File access denied.");
    }
    const obj = await env.BUCKET.get(fid);
    if (!obj) fail(404, "File unavailable.");
    const isInline = new URL(req.url).searchParams.has("inline");
    let contentType = "application/octet-stream";
    let inlineAllowed = false;
    let csp =
      "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox";
    if (/\.pptx$/i.test(f.name)) {
      contentType =
        "application/vnd.openxmlformats-officedocument.presentationml.presentation";
    } else if (/\.ppt$/i.test(f.name)) {
      contentType = "application/vnd.ms-powerpoint";
    } else if (/\.zip$/i.test(f.name)) {
      contentType = "application/zip";
    }
    if (isInline) {
      if (/\.pdf$/i.test(f.name)) {
        contentType = "application/pdf";
        inlineAllowed = true;
        csp = "default-src 'none'; frame-ancestors 'self'";
      } else if (/\.png$/i.test(f.name)) {
        contentType = "image/png";
        inlineAllowed = true;
        csp = "default-src 'none'; img-src 'self' data:; frame-ancestors 'self'";
      } else if (/\.jpe?g$/i.test(f.name)) {
        contentType = "image/jpeg";
        inlineAllowed = true;
        csp = "default-src 'none'; img-src 'self' data:; frame-ancestors 'self'";
      } else if (/\.webp$/i.test(f.name)) {
        contentType = "image/webp";
        inlineAllowed = true;
        csp = "default-src 'none'; img-src 'self' data:; frame-ancestors 'self'";
      } else if (/\.gif$/i.test(f.name)) {
        contentType = "image/gif";
        inlineAllowed = true;
        csp = "default-src 'none'; img-src 'self' data:; frame-ancestors 'self'";
      } else if (/\.svg$/i.test(f.name)) {
        contentType = "image/svg+xml";
        inlineAllowed = true;
        csp =
          "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox";
      } else if (/\.(txt|md|ya?ml|sh|py|json|csv)$/i.test(f.name)) {
        contentType = "text/plain; charset=utf-8";
        inlineAllowed = true;
      }
    }
    return new Response(obj.body, {
      headers: {
        "Content-Type": contentType,
        "Content-Disposition": `${inlineAllowed ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(f.name)}`,
        "Content-Security-Policy": csp,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
      },
    });
  }
  if (p.startsWith("/api/admin")) {
    staff(u);
    return adminApi(req, db, u, p, env);
  }
  fail(404, "Endpoint not found.");
}
async function checkFile(db, u, fid) {
  if (
    fid &&
    !(await one(
      db,
      "SELECT id FROM files WHERE id=? AND (owner_id=? OR ?=1)",
      fid,
      u.id,
      isStaff(u) ? 1 : 0,
    ))
  )
    fail(400, "Upload a valid file first.");
}
async function requireTeachingScope(db, u, entity) {
  if (entity.batch_id) {
    const batch = await member(db, u, entity.batch_id);
    if (batch.course_id !== entity.course_id) fail(400, "Batch and course must match.");
  } else admin(u);
}

async function recordedPayment(db, reference) {
  const row = await one(db, `SELECT p.*,e.batch_id,e.fee,u.name AS student_name,b.name AS batch_name,c.currency,
    (SELECT SUM(other.amount) FROM payments other WHERE other.enrollment_id=e.id) AS paid_total
    FROM payments p JOIN enrollments e ON e.id=p.enrollment_id
    JOIN users u ON u.id=e.user_id JOIN batches b ON b.id=e.batch_id
    JOIN courses c ON c.id=b.course_id WHERE p.reference=?`, reference);
  if (!row) return null;
  const { batch_id, fee, student_name, batch_name, currency, paid_total, ...payment } = row;
  return { payment, batch_id, fee, student_name, batch_name, currency, paid_total: Number(paid_total) };
}

function existingPaymentResponse(record, enrollmentId, amount, paidAt) {
  const matches = record.payment.enrollment_id === enrollmentId &&
    Number(record.payment.amount) === amount &&
    String(record.payment.paid_at).slice(0, 10) === String(paidAt).slice(0, 10);
  if (matches) return json({ ...record, ok: true, already_recorded: true });
  return json({
    ...record,
    error: "This reference belongs to a payment already on file. Review the student, batch, amount, and date.",
  }, 409);
}

async function announceTest(db, env, test) {
  await emitCampusNotification(db, env, {
    audience: "student",
    batchId: test.batch_id,
    courseId: test.course_id,
    kind: "test_published",
    title: `New assessment published: ${test.title}`,
    body: `${test.duration} min · 100 pts · Available in Assessments.`,
    linkTab: "tests",
    entityId: test.id,
    pushTarget: test.batch_id
      ? { batchId: test.batch_id }
      : { courseId: test.course_id },
  });
}

async function adminApi(req, db, u, p, env) {
  if (p === "/api/admin/data" && req.method === "GET") {
    await purgeTestSandboxBatchIfRealBatchExists(db);
    await syncEnrollmentFeesToCourse(db);
    const names = [
      "users",
      "courses",
      "batches",
      "invitations",
      "enrollments",
      "content",
      "tests",
      "submissions",
      "tickets",
      "payments",
      "attempts",
      "completions",
      "automation_sources",
      "access_groups",
      "group_members",
    ];
    const data = {};
    for (const n of names) {
      if (n === "payments" && u.role !== "admin") {
        data[n] = [];
        continue;
      }
      if (n === "attempts") {
        const overview = await attemptOverview(db);
        data.attempts = overview.attempts;
        data.assessment_schema_ready = overview.ready;
      } else if (n === "tests") {
        data.tests = await rows(db, `SELECT tests.*, ${testPublication},
          (SELECT MAX(j.finished) FROM engine_jobs j WHERE j.entity_id=tests.id AND j.kind='generate_test' AND j.status='complete') AS generated_at,
          (SELECT MAX(a.created) FROM audit a WHERE a.entity=tests.id AND a.action='save:tests') AS saved_at
          FROM tests LIMIT 5000`);
      } else if (n === "content") {
        data.content = await rows(
          db,
          `SELECT c.*, i.class_date, ${releasedAt} AS published_at, f.name AS file_name, f.mime AS file_mime,
            ${importedResourceMime}
            FROM content c ${materialTimes} LEFT JOIN files f ON f.id = c.file_id ORDER BY c.created DESC LIMIT 5000`,
        );
      } else if (n === "submissions") {
        data.submissions = await rows(
          db,
          "SELECT s.*, f.name AS file_name, f.mime AS file_mime FROM submissions s LEFT JOIN files f ON f.id = s.file_id ORDER BY s.created DESC LIMIT 5000",
        );
      } else if (n === "payments") {
        data.payments = await rows(db, "SELECT * FROM payments ORDER BY paid_at DESC,id DESC LIMIT 5000");
        data.payment_totals = Object.fromEntries((await rows(db,
          "SELECT enrollment_id,SUM(amount) AS total FROM payments GROUP BY enrollment_id",
        )).map((row) => [row.enrollment_id, Number(row.total)]));
      } else data[n] = await rows(db, `SELECT * FROM ${n} LIMIT 5000`);
    }
    if (u.role === "trainer") {
      data.batches = data.batches.filter((b) => isBatchAssignedToTrainer(b, u));
      const allowedBatchIds = new Set(data.batches.map((b) => b.id));
      for (const table of [
        "invitations",
        "enrollments",
        "submissions",
        "tickets",
        "attempts",
        "completions",
        "automation_sources",
        "access_groups",
      ]) {
        data[table] = data[table].filter((r) =>
          allowedBatchIds.has(r.batch_id),
        );
      }
      const allowedCourseIds = new Set(data.batches.map((b) => b.course_id));
      for (const table of ["content", "tests"])
        data[table] = data[table].filter((r) => r.batch_id ? allowedBatchIds.has(r.batch_id) : allowedCourseIds.has(r.course_id));
      data.courses = data.courses.filter((c) => allowedCourseIds.has(c.id));
      const visibleUsers = new Set([u.id, ...data.enrollments.map((e) => e.user_id)]);
      data.users = data.users.filter((person) => visibleUsers.has(person.id));
      const allowedGroupIds = new Set(data.access_groups.map((g) => g.id));
      data.group_members = data.group_members.filter((m) =>
        allowedGroupIds.has(m.group_id),
      );
    }
    data.audit = u.role === "admin" ? await rows(
      db,
      "SELECT * FROM audit ORDER BY created DESC LIMIT 100",
    ) : [];
    data.notification_batch_ids = data.batches.filter((b) => isBatchAssignedToTrainer(b, u, false)).map((b) => b.id);
    data.notifications = await listUserNotifications(db, u, {
      batchIds: data.notification_batch_ids,
      courseIds: data.courses.map((c) => c.id),
      limit: 30,
    });
    return json(data);
  }
  if (req.method !== "POST") fail(405, "Method not allowed.");
  const d = await req.json();
  const action = p.split("/").pop();
  if (action === "send-alert") return sendStaffAlert(db, env, u, d);
  if (action === "create-project") {
    const batch = await member(db, u, required(d.batch_id, "Batch", 100));
    const title = required(d.title, "Project title", 160);
    let day = integer(d.topic_order, "class day", 1, 100);
    const projectId = required(d.request_id, "Project request ID", 36);
    if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(projectId))
      fail(400, "Invalid project request ID.");
    const files = [
      { fileId: d.source_file_id, type: "zip", label: "Source code ZIP" },
      { fileId: d.guide_file_id, type: "pdf", label: "Guide or challenge PDF" },
    ];
    const fileNames = [];
    for (const { fileId, type, label } of files) {
      const file = fileId && await one(db, "SELECT name,mime FROM files WHERE id=? AND owner_id=?", fileId, u.id);
      if (!file || projectAssetKind(file) !== type) fail(400, `Upload a valid ${label} for this project.`);
      fileNames.push(file.name);
    }
    const published = d.published === true ? 1 : 0;
    if (published) day = namedClassDay(title, ...fileNames) ?? day;
    const created = now();
    const results = await db.batch([
      ...files.map(({ fileId, type, label }) =>
        db.prepare(`INSERT INTO content (id,course_id,batch_id,kind,title,topic,topic_order,body,file_id,published,created)
          VALUES (?,?,?,'project',?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`)
          .bind(`${projectId}-${type}`, batch.course_id, batch.id, `${title} · ${label}`, title, day,
            String(d.body || "").slice(0, 30000), fileId, published, created),
      ),
      db.prepare("INSERT INTO audit (id,actor,action,entity,created) VALUES (?,?,?,?,?) ON CONFLICT(id) DO NOTHING")
        .bind(projectId, u.id, "save:project", projectId, created),
      ...(published ? publicationCoverage(db, batch.id, "project", day, `${projectId}-zip`) : []),
    ]);
    if (published && results[0]?.meta?.changes) await announcePublishedResources(db, env, {
      batchId: batch.id, courseId: batch.course_id, resources: [{ kind: "project", title }],
    });
    return json({ id: projectId, published });
  }
  if (action === "preview-saved-test")
    return json(await savedAssessment(db, u, d, false));
  if (action === "publish-saved-test") {
    const test = await savedAssessment(db, u, d, true);
    await announceTest(db, env, test);
    return json({ ok: true, id: test.id });
  }
  if (action === "publish-test") {
    const test = await one(
      db,
      "SELECT * FROM tests WHERE id=?",
      required(d.test_id, "Assessment ID"),
    );
    if (!test) fail(404, "Assessment not found.");
    await requireTeachingScope(db, u, test);
    const nextPublished =
      d.published === false || Number(d.published) === 0 ? 0 : 1;
    const changed = await run(
      db,
      "UPDATE tests SET published=? WHERE id=? AND published<>?",
      nextPublished,
      test.id,
      nextPublished,
    );
    if (!changed.meta?.changes) return json({ ok: true, id: test.id, published: nextPublished });
    await log(
      db,
      u,
      nextPublished ? "publish:tests" : "unpublish:tests",
      test.id,
    );
    if (nextPublished === 1) await announceTest(db, env, test);
    return json({ ok: true, id: test.id, published: nextPublished });
  }
  if (action === "unpublish-content") {
    const ids = Array.isArray(d.ids) ? [...new Set(d.ids)] : [];
    if (!ids.length || ids.length > 100) fail(400, "Select 1–100 resources to unpublish.");
    const list = [];
    for (const contentId of ids) {
      const content = await one(db, "SELECT * FROM content WHERE id=?", contentId);
      if (!content) fail(404, "Resource not found.");
      await requireTeachingScope(db, u, content);
      if (content.published) list.push(content.id);
    }
    if (list.length) await db.batch(list.flatMap((contentId) => [
      db.prepare("UPDATE content SET published=0 WHERE id=? AND published=1").bind(contentId),
      db.prepare("UPDATE import_items SET status='unpublished',review_note='Unpublished from the library.',reviewed_by=?,reviewed_at=? WHERE content_id=? AND status='published'").bind(u.id, now(), contentId),
      db.prepare("INSERT INTO audit (id,actor,action,entity,created) VALUES (?,?,?,?,?)").bind(id(), u.id, "unpublish:content", contentId, now()),
    ]));
    return json({ count: list.length });
  }
  if (action === "save") {
    const kind = d.entity,
      v = d.values || {},
      key = v.id || id();
    let fields;
    let wasTestPublished = false;
    let wasContentPublished = false;
    let coverageUpdates = [];
    if (kind === "courses") {
      admin(u);
      const old = await one(db, "SELECT * FROM courses WHERE id=?", key);
      let syllabus;
      try {
        syllabus = JSON.parse(v.syllabus);
        if (
          !Array.isArray(syllabus) ||
          !syllabus.length ||
          syllabus.length > 100 ||
          syllabus.some((s) => !s.title || !s.detail)
        )
          throw 0;
      } catch {
        fail(400, "Syllabus must be a JSON list of title and detail objects.");
      }
      if (old) {
        if (
          v.fee !== undefined &&
          integer(v.fee, "fee") !== Number(old.fee)
        ) {
          fail(
            400,
            "Course fee is immutable after creation. Clone the course to create a new fee structure.",
          );
        }
        if (
          v.currency &&
          String(v.currency).toUpperCase() !== String(old.currency).toUpperCase()
        ) {
          fail(400, "Course currency is immutable after creation.");
        }
      }
      const nextCurrency = old
        ? String(old.currency).toUpperCase()
        : (v.currency || "INR").toUpperCase();
      if (!/^[A-Z]{3}$/.test(nextCurrency))
        fail(400, "Use a valid three-letter currency.");
      try {
        new Intl.NumberFormat("en", {
          style: "currency",
          currency: nextCurrency,
        }).format(0);
      } catch {
        fail(400, "Invalid currency.");
      }
      fields = {
        title: required(v.title, "Title"),
        description: required(v.description, "Description", 5000),
        syllabus: JSON.stringify(syllabus),
        fee: old ? Number(old.fee) : integer(v.fee, "fee"),
        currency: old
          ? old.currency
          : required(v.currency || "INR", "Currency", 3).toUpperCase(),
      };
    } else if (kind === "batches") {
      const old = await one(db, "SELECT * FROM batches WHERE id=?", key);
      if (old) await member(db, u, key);
      let courseId = String(v.course_id || "").trim();
      if (!courseId || courseId === "unassigned") {
        await ensureUnassignedCourse(db);
        courseId = "unassigned";
      }
      const courseRow = await one(
        db,
        "SELECT * FROM courses WHERE id=?",
        courseId,
      );
      if (!courseRow) fail(400, "Choose a course.");
      if (
        old &&
        old.course_id &&
        old.course_id !== "unassigned" &&
        old.course_id !== courseId
      ) {
        const enrolledCount = await one(
          db,
          "SELECT COUNT(*) n FROM enrollments WHERE batch_id=?",
          key,
        );
        if (Number(enrolledCount?.n) > 0) {
          fail(
            400,
            "Course is locked because students are already enrolled in this batch.",
          );
        }
      }
      try {
        Intl.DateTimeFormat("en", { timeZone: v.timezone }).format();
      } catch {
        fail(400, "Use a valid timezone, such as Asia/Kolkata.");
      }
      const nextStartDate = String(v.start_date ?? old?.start_date ?? "").trim();
      const nextEndDate = String(v.end_date ?? old?.end_date ?? "").trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(nextStartDate))
        fail(400, "Choose valid batch dates.");
      if (
        nextEndDate &&
        (!/^\d{4}-\d{2}-\d{2}$/.test(nextEndDate) ||
          nextEndDate < nextStartDate)
      )
        fail(400, "Choose valid batch dates.");
      const oldCfg = JSON.parse(old?.config || "{}");
      const nextCfg = safeConfig({
        ...oldCfg,
        ...(v.config && typeof v.config === "object" ? v.config : {}),
        trainer_id:
          v.trainer_id !== undefined
            ? String(v.trainer_id || "").trim()
            : oldCfg.trainer_id || "",
        trainer_ids:
          v.trainer_ids !== undefined
            ? v.trainer_ids
            : v.trainer_id !== undefined
              ? v.trainer_id
                ? [String(v.trainer_id).trim()]
                : []
              : oldCfg.trainer_ids,
      });
      fields = {
        course_id: courseId,
        name: required(v.name, "Name"),
        start_date: nextStartDate,
        end_date: nextEndDate,
        timezone: v.timezone,
        covered: integer(v.covered ?? old?.covered ?? 0, "covered topics", 0, 100),
        status: ["active", "upcoming", "extended", "archived"].includes(v.status)
          ? v.status
          : "active",
        config: JSON.stringify(nextCfg),
      };
    } else if (kind === "invitations") {
      const email = required(v.email, "Email").toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
        fail(400, "Enter a valid email.");
      const bRow = await member(db, u, v.batch_id);
      const targetRole = ["admin", "trainer", "student"].includes(v.role)
        ? v.role
        : "student";
      if (targetRole !== "student") admin(u);
      const courseRow = await one(
        db,
        "SELECT fee FROM courses WHERE id=?",
        bRow.course_id,
      );
      const courseFee = Number(courseRow?.fee) || 0;
      const resolvedFee =
        courseFee > 0
          ? courseFee
          : v.fee !== undefined
            ? integer(v.fee, "fee")
            : 0;
      fields = {
        email,
        batch_id: v.batch_id,
        role: targetRole,
        fee: resolvedFee,
      };
      const exists = await one(
        db,
        "SELECT id FROM invitations WHERE email=? AND batch_id=?",
        email,
        v.batch_id,
      );
      if (exists && !v.id)
        fail(400, "This student is already invited to the batch.");
    } else if (kind === "content") {
      const kinds = [
        "live",
        "recording",
        "notes",
        "lab",
        "slides",
        "guide",
        "image",
        "project",
        "sop",
        "test_link",
      ];
      if (!kinds.includes(v.kind)) fail(400, "Invalid resource type.");
      if (!(await one(db, "SELECT id FROM courses WHERE id=?", v.course_id)))
        fail(400, "Choose a course.");
      if (v.batch_id) {
        const b = await member(db, u, v.batch_id);
        if (b.course_id !== v.course_id)
          fail(400, "Batch and course must match.");
      }
      const old = await one(db, "SELECT * FROM content WHERE id=?", key);
      wasContentPublished = Boolean(Number(old?.published));
      if (old) await requireTeachingScope(db, u, old);
      await requireTeachingScope(db, u, v);
      if (
        old &&
        (old.course_id !== v.course_id ||
          (old.batch_id || "") !== (v.batch_id || ""))
      )
        fail(400, "Create a new resource to change its course or batch.");
      if (v.file_id !== old?.file_id) await checkFile(db, u, v.file_id);
      if (v.kind === "project") {
        const file = v.file_id && await one(db, "SELECT name,mime FROM files WHERE id=?", v.file_id);
        const unchangedLink = !v.file_id && old?.kind === "project" && old.url && old.url === v.url;
        if (!unchangedLink && !projectAssetKind(file || { url: v.url }))
          fail(400, "Attach a project source code ZIP or a PDF guide or challenge.");
      }
      const preview = v.kind === "slides" ? (v.preview_file_id ?? old?.preview_file_id ?? null) || null : null;
      if (preview && preview !== old?.preview_file_id) {
        await checkFile(db, u, preview);
        const file = await one(db, "SELECT name FROM files WHERE id=?", preview);
        if (!/\.pdf$/i.test(file?.name || "")) fail(400, "The slide preview must be a PDF.");
      }
      if (v.starts_at && isNaN(Date.parse(v.starts_at)))
        fail(400, "Choose a valid session date.");
      let day = v.topic_order;
      if (Number(v.published) && v.batch_id && advancesCoverage(v.kind)) {
        const file = v.file_id && await one(db, "SELECT name FROM files WHERE id=?", v.file_id);
        day = namedClassDay(v.title, file?.name) ?? day;
      }
      fields = {
        course_id: v.course_id,
        batch_id: v.batch_id || null,
        kind: v.kind,
        title: required(v.title, "Title"),
        topic: required(v.topic, "Topic"),
        topic_order: integer(day, "topic number", 1, 100),
        body: String(v.body || "").slice(0, 30000),
        url: url(v.url),
        starts_at: v.starts_at ? new Date(v.starts_at).toISOString() : "",
        duration: integer(v.duration || 60, "duration", 1, 1440),
        file_id: v.file_id || null,
        preview_file_id: preview,
        published: Number(v.published) ? 1 : 0,
        created: old?.created || now(),
      };
      if (fields.published && (!wasContentPublished || old.topic_order !== fields.topic_order || old.kind !== fields.kind))
        coverageUpdates = publicationCoverage(db, fields.batch_id, fields.kind, fields.topic_order, key);
    } else if (kind === "tests") {
      let qs;
      try {
        qs = JSON.parse(v.questions);
        if (
          !Array.isArray(qs) ||
          !qs.length ||
          qs.length > 100 ||
          qs.some((q) => !validQuestion(q))
        )
          throw 0;
        qs = normalizeQuestions(qs);
      } catch {
        fail(
          400,
          "Each question needs a supported type, valid answer key and a grading rubric for written answers.",
        );
      }
      if (!["daily", "weekly", "monthly"].includes(v.kind))
        fail(400, "Choose a test type.");
      if (!(await one(db, "SELECT id FROM courses WHERE id=?", v.course_id)))
        fail(400, "Choose a course.");
      const old = await one(db, "SELECT * FROM tests WHERE id=?", key);
      if (old) await requireTeachingScope(db, u, old);
      wasTestPublished = Boolean(old && Number(old.published) === 1);
      await requireTeachingScope(db, u, { ...v, batch_id: v.batch_id === undefined ? old?.batch_id : v.batch_id });
      fields = {
        course_id: v.course_id,
        title: required(v.title, "Title"),
        kind: v.kind,
        topic_order: integer(v.topic_order, "topic", 1, 100),
        duration: integer(v.duration, "duration", 1, 180),
        batch_id:
          v.batch_id !== undefined
            ? v.batch_id || null
            : old?.batch_id || null,
        source_ids:
          v.source_ids !== undefined
            ? typeof v.source_ids === "string"
              ? v.source_ids
              : JSON.stringify(v.source_ids)
            : old?.source_ids || "[]",
        ai_generated:
          v.ai_generated !== undefined
            ? Number(v.ai_generated)
              ? 1
              : 0
            : old?.ai_generated || 0,
        questions: JSON.stringify(qs),
        published: Number(v.published) ? 1 : 0,
      };
    } else fail(400, "Unknown entity.");
    const keys = Object.keys(fields),
      vals = Object.values(fields);
    const statement = db.prepare(
      `INSERT INTO ${kind} (id,${keys.join(",")}) VALUES (?,${keys.map(() => "?").join(",")}) ON CONFLICT(id) DO UPDATE SET ${keys.map((k) => `${k}=excluded.${k}`).join(",")}`,
    ).bind(key, ...vals);
    if (kind === "content") await db.batch([statement,
      ...coverageUpdates,
      db.prepare("UPDATE import_items SET status=?,reviewed_by=?,reviewed_at=? WHERE content_id=? AND status=?")
        .bind(fields.published ? "published" : "unpublished", u.id, now(), key, fields.published ? "unpublished" : "published"),
    ]);
    else await statement.run();
    if (kind === "invitations") {
      const existingUser = await one(
        db,
        "SELECT id,role FROM users WHERE email=?",
        fields.email,
      );
      if (existingUser) {
        const existingEnrollment = await one(
          db,
          "SELECT id FROM enrollments WHERE user_id=? AND batch_id=?",
          existingUser.id,
          fields.batch_id,
        );
        if (existingEnrollment) {
          if (v.id) {
            await run(
              db,
              "UPDATE enrollments SET fee=? WHERE id=?",
              fields.fee,
              existingEnrollment.id,
            );
          }
        } else {
          await run(
            db,
            "INSERT OR IGNORE INTO enrollments (id,user_id,batch_id,fee,created) VALUES (?,?,?,?,?)",
            id(),
            existingUser.id,
            fields.batch_id,
            fields.fee,
            now(),
          );
        }
        if (fields.role === "student")
          await restoreDriveEnrollment(db, existingUser.id, fields.batch_id);
        if (fields.role === "admin")
          await run(
            db,
            "UPDATE users SET role='admin' WHERE id=?",
            existingUser.id,
          );
        else if (fields.role === "trainer" && existingUser.role !== "admin")
          await run(
            db,
            "UPDATE users SET role='trainer' WHERE id=?",
            existingUser.id,
          );
      }
    }
    if (kind === "batches") {
      await ensureDefaultBatchGroup(db, key, fields.name);
      const taggedCourse = await one(
        db,
        "SELECT fee FROM courses WHERE id=?",
        fields.course_id,
      );
      const taggedFee = Math.max(0, Number(taggedCourse?.fee) || 0);
      await run(
        db,
        "UPDATE enrollments SET fee=? WHERE batch_id=?",
        taggedFee,
        key,
      );
      await run(
        db,
        "UPDATE invitations SET fee=? WHERE batch_id=?",
        taggedFee,
        key,
      );
      if (typeof v.drive_folder === "string" && v.drive_folder.trim()) {
        await saveSource(
          db,
          key,
          v.drive_folder,
          true,
          v.drive_config !== undefined ? v.drive_config : null,
        );
      }
    }
    await log(db, u, `save:${kind}`, key);
    if (kind === "tests" && fields.published && !wasTestPublished) {
      await log(db, u, "publish:tests", key);
      await emitCampusNotification(db, env, {
        audience: "student",
        batchId: fields.batch_id,
        courseId: fields.course_id,
        kind: "test_published",
        title: `New assessment published: ${fields.title}`,
        body: `${fields.duration} min · 100 pts · Available in Assessments.`,
        linkTab: "tests",
        entityId: key,
        pushTarget: fields.batch_id
          ? { batchId: fields.batch_id }
          : { courseId: fields.course_id },
      });
    } else if (kind === "content" && fields.published && !wasContentPublished) {
      await log(db, u, "publish:content", key);
      await announcePublishedResources(db, env, {
        batchId: fields.batch_id, courseId: fields.course_id,
        resources: [{ id: key, kind: fields.kind, title: fields.title }],
      });
    } else if (kind === "tests" && fields.published) {
      await notifyCampus(
        env,
        fields.batch_id
          ? { batchId: fields.batch_id }
          : { courseId: fields.course_id },
      );
    }
    return json({ id: key });
  }
  if (action === "delete") {
    const kind = d.entity,
      targetId = required(d.id, "ID");
    if (kind === "users") {
      admin(u);
      const owner = await one(db, "SELECT value FROM settings WHERE key='owner'");
      if (targetId === u.id || targetId === owner?.value)
        fail(400, "You cannot delete yourself or the campus owner.");
      const target = await one(db, "SELECT * FROM users WHERE id=?", targetId);
      if (!target) fail(404, "User not found.");
      await run(db, "DELETE FROM auth_sessions WHERE user_id=?", target.id);
      await run(db, "DELETE FROM admin_credentials WHERE user_id=?", target.id);
      await run(
        db,
        "DELETE FROM group_members WHERE lower(email)=lower(?)",
        target.email,
      );
      await run(
        db,
        "DELETE FROM invitations WHERE lower(email)=lower(?)",
        target.email,
      );
      await run(db, "DELETE FROM completions WHERE user_id=?", target.id);
      await run(db, "DELETE FROM submissions WHERE user_id=?", target.id);
      await run(db, "DELETE FROM tickets WHERE user_id=?", target.id);
      await run(db, "DELETE FROM attempts WHERE user_id=?", target.id);
      await run(
        db,
        "DELETE FROM payments WHERE enrollment_id IN (SELECT id FROM enrollments WHERE user_id=?)",
        target.id,
      );
      await run(db, "DELETE FROM enrollments WHERE user_id=?", target.id);
      await run(db, "DELETE FROM users WHERE id=?", target.id);
    } else if (kind === "courses") {
      admin(u);
      if (
        await one(db, "SELECT id FROM batches WHERE course_id=?", targetId)
      )
        fail(400, "Delete or archive batches in this course before deleting it.");
      await run(db, "DELETE FROM content WHERE course_id=?", targetId);
      await run(db, "DELETE FROM tests WHERE course_id=?", targetId);
      await run(db, "DELETE FROM courses WHERE id=?", targetId);
    } else if (kind === "batches") {
      await member(db, u, targetId);
      const hasPayments = await one(
        db,
        "SELECT p.id FROM payments p JOIN enrollments e ON e.id=p.enrollment_id WHERE e.batch_id=? LIMIT 1",
        targetId,
      );
      if (hasPayments)
        fail(400, "Void recorded fee payments before deleting this batch.");
      await cascadeDeleteBatch(db, targetId);
    } else if (kind === "invitations") {
      await run(db, "DELETE FROM invitations WHERE id=?", targetId);
    } else if (kind === "enrollments") {
      if (
        await one(
          db,
          "SELECT id FROM payments WHERE enrollment_id=?",
          targetId,
        )
      )
        fail(400, "Void recorded fee payments before removing this enrollment.");
      await run(db, "DELETE FROM enrollments WHERE id=?", targetId);
    } else if (kind === "payments") {
      admin(u);
      await run(db, "DELETE FROM payments WHERE id=?", targetId);
    } else if (kind === "content") {
      const content = await one(db, "SELECT * FROM content WHERE id=?", targetId);
      if (!content) fail(404, "Resource not found.");
      await requireTeachingScope(db, u, content);
      await run(db, "DELETE FROM completions WHERE content_id=?", targetId);
      await run(db, "DELETE FROM submissions WHERE content_id=?", targetId);
      await run(
        db,
        "UPDATE import_items SET content_id=NULL WHERE content_id=?",
        targetId,
      );
      await run(db, "DELETE FROM content WHERE id=?", targetId);
    } else if (kind === "tests") {
      const test = await one(db, "SELECT * FROM tests WHERE id=?", targetId);
      if (!test) fail(404, "Assessment not found.");
      await requireTeachingScope(db, u, test);
      await run(db, "DELETE FROM attempts WHERE test_id=?", targetId);
      await run(db, "DELETE FROM tests WHERE id=?", targetId);
    } else {
      fail(400, "Unsupported delete entity.");
    }
    await log(db, u, `delete:${kind}`, targetId);
    return json({ ok: true });
  }
  if (action === "attempt-action") {
    const a = await one(
      db,
      "SELECT * FROM attempts WHERE id=?",
      required(d.attempt_id, "Attempt ID"),
    );
    if (!a) fail(404, "Attempt not found.");
    await member(db, u, a.batch_id);
    if (d.mode === "approve-retry") {
      if (!a.interruption || a.retry_status !== "pending" || a.submitted)
        fail(409, "This retry request was already reviewed.");
      const testRow = await one(
        db,
        "SELECT title, course_id FROM tests WHERE id=?",
        a.test_id,
      );
      const approved = await run(db, "UPDATE attempts SET retry_status='approved' WHERE id=? AND interruption IS NOT NULL AND retry_status='pending' AND submitted IS NULL", a.id);
      if (!approved.meta?.changes) fail(409, "This retry request is unavailable or has already been reviewed.");
      await log(db, u, "retry:approved", a.id);
      await emitCampusNotification(db, env, {
        audience: "user",
        userId: a.user_id,
        batchId: a.batch_id,
        courseId: testRow?.course_id || null,
        kind: "retry_approved",
        title: `Retry approved: ${testRow?.title || "Assessment"}`,
        body: "Your instructor approved your retry request. You may now start the assessment again.",
        linkTab: "tests",
        entityId: a.test_id,
        pushTarget: { userId: a.user_id },
      });
      return json({ ok: true, status: "approved" });
    }
    if (d.mode === "deny-retry") {
      if (!a.interruption || a.retry_status !== "pending" || a.submitted)
        fail(409, "This retry request was already reviewed.");
      const testRow = await one(
        db,
        "SELECT title, course_id FROM tests WHERE id=?",
        a.test_id,
      );
      let qs = [];
      try {
        qs = JSON.parse(a.snapshot || '{"questions":[]}').questions || [];
      } catch {}
      const zeroFeedback = qs.map((q) => ({
        marks: 0,
        max_marks: q.marks,
        feedback:
          "Attempt ended due to full-screen/focus disruption; retry request declined (0 points awarded).",
      }));
      const deniedSummary = {
        strengths: [],
        improvements: [
          "Keep the assessment in uninterrupted full-screen mode until submission.",
        ],
        recommendations: [],
      };
      const finalized = await run(
        db,
        "UPDATE attempts SET submitted=?, exam_session=NULL, answers='[]', score=0, total=100, feedback=?, summary=?, grading_status='complete', retry_status='denied' WHERE id=? AND interruption IS NOT NULL AND retry_status='pending' AND submitted IS NULL",
        now(),
        JSON.stringify(zeroFeedback),
        JSON.stringify(deniedSummary),
        a.id,
      );
      if (!finalized.meta?.changes)
        fail(409, "This retry request was already reviewed.");
      await log(db, u, "retry:denied", a.id);
      await emitCampusNotification(db, env, {
        audience: "user",
        userId: a.user_id,
        batchId: a.batch_id,
        courseId: testRow?.course_id || null,
        kind: "retry_denied",
        title: `Retry declined: ${testRow?.title || "Assessment"}`,
        body: "Your retry request was declined. This attempt has been finalized with 0 / 100 points.",
        linkTab: "tests",
        entityId: a.id,
        pushTarget: { userId: a.user_id },
      });
      return json({ ok: true, status: "denied", score: 0, total: 100 });
    }
    if (d.mode === "reset") {
      if (a.interruption)
        fail(409, "Use Retry Requests to review interrupted assessments.");
      await run(
        db,
        "DELETE FROM engine_jobs WHERE kind='evaluate_test' AND entity_id=?",
        a.id,
      );
      await run(db, "DELETE FROM attempts WHERE id=?", a.id);
      await log(db, u, "retake:attempt", a.id);
      return json({ ok: true });
    }
    if (d.mode === "grade") {
      if (!a.submitted) fail(409, "Only submitted attempts can be graded.");
      const newScore = Number(d.score);
      if (!Number.isFinite(newScore) || newScore < 0 || newScore > 100)
        fail(400, "Score must be between 0 and 100.");
      const updatedFeedback =
        d.feedback !== undefined
          ? typeof d.feedback === "string"
            ? d.feedback
            : JSON.stringify(d.feedback)
          : a.feedback || "[]";
      const updatedSummary =
        d.summary !== undefined
          ? typeof d.summary === "string"
            ? d.summary
            : JSON.stringify(d.summary)
          : a.summary || "{}";
      await run(
        db,
        "UPDATE attempts SET score=?,feedback=?,summary=?,grading_status='complete' WHERE id=?",
        Math.round(newScore * 100) / 100,
        updatedFeedback,
        updatedSummary,
        a.id,
      );
      await log(db, u, "grade:attempt", a.id);
      await notifyCampus(env, { userId: a.user_id });
      return json({ ok: true });
    }
    fail(400, "Choose reset or grade.");
  }
  if (action === "bulk-invite") {
    const batchId = required(d.batch_id, "Batch");
    const bRow = await member(db, u, batchId);
    const courseRow = await one(
      db,
      "SELECT fee FROM courses WHERE id=?",
      bRow.course_id,
    );
    const courseFee = Number(courseRow?.fee) || 0;
    const defaultFee =
      courseFee > 0 ? courseFee : integer(d.fee || 0, "fee");
    let entries = [];
    if (Array.isArray(d.entries)) {
      entries = d.entries;
    } else if (typeof d.csv === "string" && d.csv.trim()) {
      for (const rawLine of d.csv.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || /^email(\s*,|$)/i.test(line)) continue;
        const parts = line.split(",").map((s) => s.trim());
        entries.push({
          email: parts[0],
          name: parts[1] || "",
          fee: parts[2] !== undefined && parts[2] !== "" ? Number(parts[2]) : defaultFee,
        });
      }
    }
    if (!entries.length || entries.length > 500)
      fail(400, "Provide between 1 and 500 student entries.");
    let invited = 0,
      enrolled = 0;
    for (const entry of entries) {
      const email = String(entry.email || "")
        .trim()
        .toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
        fail(400, `Invalid email address: ${email || "empty"}`);
      const fee =
        courseFee > 0
          ? courseFee
          : Number.isSafeInteger(Number(entry.fee))
            ? Math.max(0, Number(entry.fee))
            : defaultFee;
      await run(
        db,
        "INSERT INTO invitations (id,email,batch_id,role,fee) VALUES (?,?,?,'student',?) ON CONFLICT(email,batch_id) DO UPDATE SET fee=excluded.fee",
        id(),
        email,
        batchId,
        fee,
      );
      invited++;
      const existingUser = await one(
        db,
        "SELECT id FROM users WHERE email=?",
        email,
      );
      if (existingUser) {
        const res = await run(
          db,
          "INSERT OR IGNORE INTO enrollments (id,user_id,batch_id,fee,created) VALUES (?,?,?,?,?)",
          id(),
          existingUser.id,
          batchId,
          fee,
          now(),
        );
        await restoreDriveEnrollment(db, existingUser.id, batchId);
        if (res.meta?.changes) enrolled++;
      }
    }
    await log(db, u, "bulk_invite:invitations", batchId);
    return json({ ok: true, invited, enrolled });
  }
  if (action === "complete-session") {
    const session = await one(
      db,
      "SELECT * FROM content WHERE id=? AND kind='live'",
      required(d.session_id, "Session ID"),
    );
    if (!session) fail(404, "Live session not found.");
    await requireTeachingScope(db, u, session);
    await run(
      db,
      "UPDATE content SET session_status='completed' WHERE id=?",
      session.id,
    );
    let recordingId = null;
    if (d.recording_url && String(d.recording_url).trim()) {
      const recUrl = url(d.recording_url);
      recordingId = id();
      await run(
        db,
        "INSERT INTO content (id,course_id,batch_id,kind,title,topic,topic_order,body,url,starts_at,duration,published,created) VALUES (?,?,?,'recording',?,?,?,?,?,?,?,1,?)",
        recordingId,
        session.course_id,
        session.batch_id,
        `${session.title} — Recording`,
        session.topic,
        session.topic_order,
        String(d.notes || session.body || "").slice(0, 10000),
        recUrl,
        session.starts_at || "",
        session.duration || 60,
        now(),
      );
    }
    if (d.advance_covered !== false && session.batch_id) {
      await run(
        db,
        "UPDATE batches SET covered=CASE WHEN covered<? THEN ? ELSE covered END WHERE id=?",
        session.topic_order,
        session.topic_order,
        session.batch_id,
      );
    }
    await log(db, u, "complete:session", session.id);
    if (recordingId) await log(db, u, "publish:content", recordingId);
    if (recordingId) await announcePublishedResources(db, env, {
      batchId: session.batch_id, courseId: session.course_id,
      resources: [{ id: recordingId, kind: "recording", title: `${session.title} — Recording` }],
    });
    return json({ ok: true, recording_id: recordingId });
  }
  if (action === "payment-lookup") {
    admin(u);
    const record = await recordedPayment(db, required(d.reference, "Payment reference"));
    if (!record) fail(404, "No recorded payment matches this reference.");
    return json(record);
  }
  if (action === "payment") {
    admin(u);
    const amount = integer(d.amount, "Payment amount", 1);
    const ref = required(d.reference, "Payment reference");
    if (!d.paid_at || isNaN(Date.parse(d.paid_at)))
      fail(400, "Choose a payment date.");
    const enrollmentId = required(d.enrollment_id, "Student enrollment");
    const existing = await recordedPayment(db, ref);
    if (existing) return existingPaymentResponse(existing, enrollmentId, amount, d.paid_at);
    await syncEnrollmentFeesToCourse(db);
    const enrollment = await one(
      db,
      "SELECT * FROM enrollments WHERE id=?",
      enrollmentId,
    );
    if (!enrollment) fail(400, "Choose an enrollment.");
    const payment = { id: id(), enrollment_id: enrollment.id, amount, reference: ref, paid_at: d.paid_at };
    const recordedAt = now();
    await db.batch([
      // Update and lock this enrollment before checking its outstanding balance.
      db.prepare("UPDATE enrollments SET fee=fee WHERE id=?").bind(enrollment.id),
      db.prepare(`INSERT INTO payments (id,enrollment_id,amount,reference,paid_at)
        SELECT ?,?,?,?,? FROM enrollments e WHERE e.id=?
        AND ? <= e.fee - COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.enrollment_id=e.id),0)
        ON CONFLICT(reference) DO NOTHING`).bind(
        payment.id, enrollment.id, amount, ref, d.paid_at, enrollment.id, amount,
      ),
      db.prepare(`INSERT INTO audit (id,actor,action,entity,created)
        SELECT ?,?,'record:payment',?,? FROM payments WHERE id=?`).bind(
        id(), u.id, enrollment.id, recordedAt, payment.id,
      ),
    ]);
    const record = await recordedPayment(db, ref);
    if (!record) fail(400, "Payment exceeds outstanding fees.");
    if (record.payment.id !== payment.id)
      return existingPaymentResponse(record, enrollmentId, amount, d.paid_at);
    await notifyCampus(env, { userId: enrollment.user_id });
    return json({ ...record, ok: true });
  }
  if (action === "review") {
    const s = await one(db, "SELECT * FROM submissions WHERE id=?", d.id);
    if (!s) fail(404, "Submission not found.");
    await member(db, u, s.batch_id);
    if (!["accepted", "revision_requested", "submitted"].includes(d.status))
      fail(400, "Invalid status.");
    await run(
      db,
      "UPDATE submissions SET status=?,feedback=? WHERE id=?",
      d.status,
      String(d.feedback || "").slice(0, 10000),
      d.id,
    );
    if (d.status === "accepted")
      await run(
        db,
        "INSERT OR IGNORE INTO completions (id,user_id,batch_id,content_id,created) VALUES (?,?,?,?,?)",
        id(),
        s.user_id,
        s.batch_id,
        s.content_id,
        now(),
      );
    else {
      const accepted = await one(
        db,
        "SELECT id FROM submissions WHERE user_id=? AND batch_id=? AND content_id=? AND status='accepted'",
        s.user_id,
        s.batch_id,
        s.content_id,
      );
      if (!accepted)
        await run(
          db,
          "DELETE FROM completions WHERE user_id=? AND batch_id=? AND content_id=?",
          s.user_id,
          s.batch_id,
          s.content_id,
        );
    }
    await log(db, u, "review:submission", d.id);
    await notifyCampus(env, { userId: s.user_id });
    return json({ ok: true });
  }
  if (action === "reply") {
    if (!["open", "resolved"].includes(d.status)) fail(400, "Invalid status.");
    const t = await one(db, "SELECT * FROM tickets WHERE id=?", d.id);
    if (!t) fail(404, "Query not found.");
    await member(db, u, t.batch_id);
    const replyText = required(d.reply, "Reply", 10000);
    let msgs = [];
    try {
      msgs = JSON.parse(t.messages || "[]");
    } catch {}
    if (!msgs.length && t.body) {
      msgs.push({
        id: id(),
        author_id: t.user_id,
        author_name: "Student",
        role: "student",
        body: t.body,
        created: t.created,
      });
    }
    msgs.push({
      id: id(),
      author_id: u.id,
      author_name: u.name,
      role: u.role,
      body: replyText,
      created: now(),
    });
    await run(
      db,
      "UPDATE tickets SET reply=?,messages=?,status=? WHERE id=?",
      replyText,
      JSON.stringify(msgs),
      d.status,
      d.id,
    );
    await log(db, u, "reply:ticket", d.id);
    await notifyCampus(env, { userId: t.user_id });
    return json({ ok: true });
  }
  if (action === "role") {
    admin(u);
    const owner = await one(db, "SELECT value FROM settings WHERE key='owner'");
    if (d.id === owner?.value) fail(400, "The owner role cannot be changed.");
    if (!["admin", "trainer", "student"].includes(d.role))
      fail(400, "Invalid role.");
    await run(db, "UPDATE users SET role=? WHERE id=?", d.role, d.id);
    await run(
      db,
      "UPDATE invitations SET role=? WHERE email=(SELECT email FROM users WHERE id=?)",
      d.role,
      d.id,
    );
    await log(db, u, "change:role", d.id);
    return json({ ok: true });
  }
  fail(404, "Admin operation not found.");
}
