import { emitCampusNotification } from "./notifications.js";
import { one, rows, run, member, now, fail, json } from "./common.js";

export const assessmentInterruptions = Object.freeze({
  hidden: "The assessment was hidden or the app was minimized.",
  blur: "Focus moved away from the assessment.",
  fullscreen: "Full-screen mode was exited.",
  closed: "The assessment page was closed or reloaded.",
  navigation: "The assessment was left using navigation.",
  connection:
    "The assessment session lost its connection or stopped reporting activity.",
});

export const sessionCutoff = () => new Date(Date.now() - 45_000).toISOString();

export function isMissingExamColumn(error) {
  return error?.code === "42703" && /\b(exam_session|exam_seen|interruption|retry_status|retry_explanation)\b/.test(error.message || "");
}

export async function attemptOverview(db, student) {
  const base = "id,test_id,started,submitted,score,total,grading_status,summary";
  const columns = student ? base : base + ",user_id,batch_id";
  const extra = student ? "interruption,retry_status" : "interruption,retry_status,retry_explanation,exam_seen";
  const scope = student ? "WHERE user_id=? AND batch_id=? ORDER BY started DESC" : "LIMIT 5000";
  const params = student ? [student.userId, student.batchId] : [];
  try {
    if (student) {
      await run(db, "UPDATE attempts SET interruption=? WHERE user_id=? AND batch_id=? AND submitted IS NULL AND interruption IS NULL AND exam_session IS NOT NULL AND exam_seen<?",
        assessmentInterruptions.connection, ...params, sessionCutoff());
    }
    return { ready: true, attempts: await rows(db, "SELECT " + columns + "," + extra + " FROM attempts " + scope, ...params) };
  } catch (error) {
    if (!isMissingExamColumn(error)) throw error;
    return { ready: false, attempts: await rows(db, "SELECT " + columns + " FROM attempts " + scope, ...params) };
  }
}

export async function markInterrupted(
  db,
  attemptId,
  reason,
  condition = "",
  ...args
) {
  return run(
    db,
    "UPDATE attempts SET interruption=?,retry_explanation=NULL,retry_status=NULL WHERE id=? AND submitted IS NULL AND interruption IS NULL AND exam_session IS NOT NULL" +
      condition,
    reason,
    attemptId,
    ...args,
  );
}

export function checkExamSession(attempt, token) {
  if (attempt.interruption)
    fail(409, "Attempt blocked. " + attempt.interruption);
  if (attempt.exam_session && attempt.exam_session !== token)
    fail(409, "This assessment is active in a different session.");
}

export async function checkExamLease(db, attempt, token) {
  checkExamSession(attempt, token);
  if (
    attempt.exam_session &&
    attempt.exam_seen < sessionCutoff() &&
    !attempt.submitted
  ) {
    await markInterrupted(
      db,
      attempt.id,
      assessmentInterruptions.connection,
      " AND exam_session=? AND exam_seen<?",
      token,
      sessionCutoff(),
    );
    const latest = await one(
      db,
      "SELECT * FROM attempts WHERE id=?",
      attempt.id,
    );
    if (!latest) fail(409, "This assessment session is unavailable.");
    checkExamSession(latest, token);
  }
}

export async function examRoutes(p, req, db, user, env) {
  if (
    ![
      "/api/tests/heartbeat",
      "/api/tests/interrupt",
      "/api/tests/retry",
    ].includes(p) ||
    req.method !== "POST"
  )
    return;
  const d = await req.json();
  const a = await one(
    db,
    "SELECT * FROM attempts WHERE id=? AND user_id=?",
    d.attempt_id,
    user.id,
  );
  if (!a) {
    if (
      (p.endsWith("/interrupt") || p.endsWith("/heartbeat")) &&
      d.attempt_id
    ) {
      const approved = await one(
        db,
        "SELECT id FROM audit WHERE action='retry:approved' AND entity=?",
        String(d.attempt_id),
      );
      if (approved) fail(409, "Assessment session unavailable.");
    }
    fail(404, "Attempt not found.");
  }
  await member(db, user, a.batch_id);
  if (p.endsWith("/retry")) {
    const explanation = String(d.explanation || "").trim();
    if (explanation.length < 30 || explanation.length > 3000)
      fail(400, "Describe what happened in 30 to 3,000 characters.");
    const result = await run(
      db,
      "UPDATE attempts SET retry_explanation=?,retry_status='pending' WHERE id=? AND interruption IS NOT NULL AND retry_status IS NULL AND submitted IS NULL",
      explanation,
      a.id,
    );
    if (!result.meta?.changes)
      fail(409, "This attempt already has a retry decision or is unavailable.");
    const testRow = await one(
      db,
      "SELECT title, course_id FROM tests WHERE id=?",
      a.test_id,
    );
    await emitCampusNotification(db, env, {
      audience: "staff",
      batchId: a.batch_id,
      courseId: testRow?.course_id || null,
      kind: "retry_requested",
      title: `Retry request from ${user.name}${testRow?.title ? ": " + testRow.title : ""}`,
      body: explanation.slice(0, 180),
      linkTab: "retries",
      entityId: a.id,
      pushTarget: { staffBatchId: a.batch_id },
    });
    return json({ ok: true });
  }
  if (!a.exam_session || a.exam_session !== d.session || a.submitted)
    fail(409, "Assessment session unavailable.");
  if (p.endsWith("/interrupt")) {
    const reason = Object.hasOwn(assessmentInterruptions, d.reason)
      ? assessmentInterruptions[d.reason]
      : assessmentInterruptions.closed;
    await markInterrupted(db, a.id, reason, " AND exam_session=?", d.session);
  } else {
    await checkExamLease(db, a, d.session);
    const result = await run(
      db,
      "UPDATE attempts SET exam_seen=? WHERE id=? AND exam_session=? AND interruption IS NULL AND submitted IS NULL",
      now(),
      a.id,
      d.session,
    );
    if (!result.meta?.changes) fail(409, "This assessment session ended.");
  }
  return json({ ok: true });
}
