import { notifyCampus } from "./push.js";
import { one, run, member, now, fail, json } from "./common.js";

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
  if (!a) fail(404, "Attempt not found.");
  await member(db, user, a.batch_id);
  if (p.endsWith("/retry")) {
    const explanation = String(d.explanation || "").trim();
    if (explanation.length < 30 || explanation.length > 3000)
      fail(400, "Describe what happened in 30 to 3,000 characters.");
    const result = await run(
      db,
      "UPDATE attempts SET retry_explanation=?,retry_status='pending' WHERE id=? AND interruption IS NOT NULL AND (retry_status IS NULL OR retry_status='denied') AND submitted IS NULL",
      explanation,
      a.id,
    );
    if (!result.meta?.changes)
      fail(409, "This attempt already has a retry decision or is unavailable.");
    await notifyCampus(env, { staffBatchId: a.batch_id });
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
