import assert from "node:assert/strict";
import test from "node:test";
import { zipSync, strToU8 } from "fflate";
import { api } from "../server/api.js";
import { hash } from "../server/common.js";
import { checklistRoadmap, wordBodyText } from "../server/sop.js";
import { notifyCampus, pushRoutes } from "../server/push.js";
import { database, memoryBucket } from "../scripts/database.mjs";

test("Word checklist keeps split runs, week goals, daily wording and final-week notes", () => {
  const paragraph = (...runs) =>
    "<w:p>" +
    runs.map((run) => "<w:r><w:t>" + run + "</w:t></w:r>").join("") +
    "</w:p>";
  const xml =
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
    paragraph("Course cover") +
    "<w:tbl><w:tr><w:tc>" +
    paragraph("WEEK 1 | Git &amp; Linux") +
    paragraph("WEEKLY GOAL ", "Use Git.") +
    "</w:tc></w:tr></w:tbl>" +
    paragraph("DAY 01 | Work", "flow") +
    paragraph("☐  Use push &amp; pull.") +
    paragraph("Practice / output: Review a commit.") +
    paragraph("FINAL-WEEK ARRANGEMENT") +
    paragraph("☐  Submit independently.") +
    "</w:body></w:document>";
  const file = zipSync({ "word/document.xml": strToU8(xml) });
  const [day] = checklistRoadmap(wordBodyText(file));
  assert.equal(day.title, "DAY 01 | Workflow");
  assert.equal(day.week, "WEEK 1 | Git & Linux");
  assert.equal(day.weekly_goal, "Use Git.");
  assert.deepEqual(day.checklist, ["☐  Use push & pull."]);
  assert.equal(day.daily_goal, "Review a commit.");
  assert.deepEqual(day.week_notes, [
    "FINAL-WEEK ARRANGEMENT",
    "☐  Submit independently.",
  ]);
});

async function fixture(settings = {}) {
  const env = {
    DB: await database(),
    BUCKET: memoryBucket(),
    LOCAL_DEV_OWNER: "true",
    ...settings,
  };
  const { DB } = env;
  const call = (role, path, body) =>
    api(
      new Request("https://campus.test/api/" + path, {
        method: body ? "POST" : "GET",
        headers: {
          "Content-Type": "application/json",
          "oai-authenticated-user-id": role,
          "oai-authenticated-user-email": role + "@arks.test",
          ...(role === "service"
            ? { "X-Arks-Importer-Token": "test-importer" }
            : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      }),
      env,
    );
  assert.equal((await call("owner", "bootstrap")).status, 200);
  for (const [id, role] of [
    ["learner", "student"],
    ["trainer", "trainer"],
    ["other", "trainer"],
  ])
    await DB.prepare(
      "INSERT INTO users(id,email,name,role,created,onboarded) VALUES (?,?,?,?,?,1)",
    )
      .bind(id, id + "@arks.test", id, role, new Date().toISOString())
      .run();
  await DB.prepare(
    "INSERT INTO enrollments(id,user_id,batch_id,fee,created) VALUES ('test','learner','sandbox',0,?)",
  )
    .bind(new Date().toISOString())
    .run();
  await DB.prepare("UPDATE batches SET config=? WHERE id='sandbox'")
    .bind(JSON.stringify({ trainer_id: "trainer" }))
    .run();
  return { call, ...env };
}

test("both workspaces remain available when PostgreSQL lacks the new assessment columns", async () => {
  const { call, DB } = await fixture();
  const prepare = DB.prepare.bind(DB);
  DB.prepare = (sql) => {
    if (/\battempts\b/.test(sql) && /\binterruption\b/.test(sql)) {
      throw Object.assign(new Error('column "interruption" does not exist'), { code: "42703" });
    }
    return prepare(sql);
  };
  for (const [role, route] of [["learner", "campus?batch=sandbox"], ["owner", "admin/data"]]) {
    const response = await call(role, route);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).assessment_schema_ready, false);
  }
  const start = await call("learner", "tests/start", { batch_id: "sandbox", test_id: "daily-git", session: "one" });
  assert.equal(start.status, 503);
  assert.match((await start.json()).error, /database is being updated/);
  assert.equal((await prepare("SELECT COUNT(*) n FROM attempts").first()).n, 0);
});

test("trainer Studio queues a generation request and the worker publishes a reviewable draft", async () => {
  const endpoint = "https://test-engine.azurewebsites.net/api/run";
  const { call, DB } = await fixture({
    AZURE_ENGINE_URL: endpoint,
    AZURE_ENGINE_KEY: "fixture-key",
    IMPORTER_TOKEN_SHA256: await hash("test-importer"),
  });
  const note = await DB.prepare(
    "SELECT id FROM content WHERE kind='notes' AND course_id='devops' LIMIT 1",
  ).first();
  const request = {
    batch_id: "sandbox",
    title: "Git assessment draft",
    kind: "daily",
    count: 1,
    source_ids: [note.id],
    question_types: ["mcq"],
  };
  const beforeFetch = globalThis.fetch;
  let woke = false;
  globalThis.fetch = async (url) => {
    woke = String(url) === endpoint;
    return new Response(null, { status: 202 });
  };
  try {
    assert.equal(
      (await call("other", "admin/generate-test", request)).status,
      403,
    );
    const queued = await (
      await call("trainer", "admin/generate-test", request)
    ).json();
    assert.equal(queued.dispatched, true);
    assert.equal(woke, true);
    const claim = await (
      await call("service", "automation/jobs/claim", { id: queued.id })
    ).json();
    assert.equal(claim.kind, "generate_test");
    const completed = await call("service", "automation/jobs/finish", {
      id: queued.id,
      lease: claim.lease,
      result: {
        questions: [
          {
            type: "mcq",
            prompt: "Which Git command shows the working tree status?",
            options: ["git status", "git log"],
            answer: 0,
            explanation: "It reports changes and untracked files.",
          },
        ],
      },
    });
    assert.equal(completed.status, 200);
    const [draft] = (
      await (await call("trainer", "admin/data")).json()
    ).tests.filter((item) => item.id === claim.entity_id);
    assert.equal(draft.published, 0);
    assert.equal(draft.batch_id, "sandbox");
    const trainer = await (await call("trainer", "admin/data")).json();
    assert.ok(trainer.notifications.some((notice) => notice.kind === "draft_test_ready" && notice.entity_id === draft.id));
    const unrelated = await (await call("other", "admin/data")).json();
    assert.ok(!unrelated.notifications.some((notice) => notice.entity_id === draft.id));
    assert.equal(
      (
        await call("trainer", "admin/save", {
          entity: "tests",
          values: { ...draft, published: 1 },
        })
      ).status,
      200,
    );
    const campus = await (await call("learner", "campus?batch=sandbox")).json();
    assert.ok(campus.tests.some((item) => item.id === draft.id));
    assert.ok(campus.notifications.some((notice) => notice.kind === "test_published" && notice.entity_id === draft.id));
  } finally {
    globalThis.fetch = beforeFetch;
  }
});

test("Google Forms stay in the staff library and are absent from student campus data", async () => {
  const { call } = await fixture();
  const created = await call("owner", "admin/save", {
    entity: "content",
    values: { id: "legacy-form", course_id: "devops", batch_id: "sandbox", kind: "notes", title: "Old form", topic: "Git", topic_order: 1, published: 1, url: "https://forms.gle/example123" },
  });
  assert.equal(created.status, 200);
  const staff = await (await call("trainer", "admin/data")).json();
  assert.ok(staff.content.some((resource) => resource.id === "legacy-form"));
  const student = await (await call("learner", "campus?batch=sandbox")).json();
  assert.ok(!student.content.some((resource) => resource.id === "legacy-form"));
});

test("student exam locks on interruption, routes review to scoped staff, and reports the approved retry", async () => {
  const { call, DB } = await fixture();
  const launch = {
    batch_id: "sandbox",
    test_id: "daily-git",
    session: "browser-one",
  };
  const initial = await call("learner", "tests/start", launch);
  assert.equal(initial.status, 200);
  const first = await initial.json();
  assert.equal(first.questions[0].answer, undefined);
  assert.equal(
    (
      await call("learner", "tests/start", {
        ...launch,
        session: "browser-two",
      })
    ).status,
    409,
  );
  assert.equal(
    (
      await call("learner", "tests/heartbeat", {
        attempt_id: first.id,
        session: launch.session,
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await call("learner", "tests/interrupt", {
        attempt_id: first.id,
        session: launch.session,
        reason: "hidden",
      })
    ).status,
    200,
  );
  const blocked = await call("learner", "tests/start", launch);
  assert.equal(blocked.status, 409);
  assert.match((await blocked.json()).error, /hidden or the app was minimized/);
  assert.equal(
    (
      await call("learner", "tests/submit", {
        attempt_id: first.id,
        session: launch.session,
        answers: [0, 1, 2],
      })
    ).status,
    409,
  );
  assert.equal(
    (
      await call("learner", "tests/retry", {
        attempt_id: first.id,
        explanation: "Short",
      })
    ).status,
    400,
  );
  const explanation =
    "The assessment went into the background when the device showed a system dialog.";
  for (const mode of ["approve-retry", "deny-retry"]) {
    assert.equal((await call("trainer", "admin/attempt-action", { attempt_id: first.id, mode })).status, 409);
  }
  assert.equal(
    (
      await call("learner", "tests/retry", {
        attempt_id: first.id,
        explanation,
      })
    ).status,
    200,
  );
  const decision = { attempt_id: first.id, mode: "approve-retry" };
  const outsider = await (await call("other", "admin/data")).json();
  assert.ok(!outsider.attempts.some((attempt) => attempt.id === first.id));
  const operator = await (await call("trainer", "admin/data")).json();
  assert.equal(
    operator.attempts.find((attempt) => attempt.id === first.id)
      .retry_explanation,
    explanation,
  );
  assert.equal(
    (await call("other", "admin/attempt-action", decision)).status,
    403,
  );
  assert.equal(
    (await call("trainer", "admin/attempt-action", decision)).status,
    200,
  );
  const retry = await (
    await call("learner", "tests/start", { ...launch, session: "browser-two" })
  ).json();
  assert.deepEqual(retry.answers, []);
  assert.equal(
    (
      await call("learner", "tests/interrupt", {
        attempt_id: first.id,
        session: launch.session,
        reason: "closed",
      })
    ).status,
    409,
  );
  const submitted = await call("learner", "tests/submit", {
    attempt_id: retry.id,
    session: retry.session,
    answers: [0, 1, 2],
  });
  assert.equal(submitted.status, 200);
  assert.equal((await submitted.json()).score, 100);
  const beforeFetch = globalThis.fetch;
  globalThis.fetch = async (url) =>
    new Response("reference", {
      status: String(url).includes("git-scm.com") ? 200 : 404,
      headers: { "Content-Type": "text/html" },
    });
  try {
    const result = await (
      await call("learner", "performance/" + retry.id)
    ).json();
    assert.equal(result.metrics[0].value, 100);
    assert.deepEqual(
      result.external.map((r) => r.url),
      ["https://git-scm.com/doc"],
    );
    assert.equal((await call("other", "performance/" + retry.id)).status, 403);
  } finally {
    globalThis.fetch = beforeFetch;
  }
  assert.equal(
    (
      await DB.prepare(
        "SELECT count(*) n FROM attempts WHERE user_id='learner'",
      ).first()
    ).n,
    1,
  );
});

test("unpublishing revokes both announcement and attachment access for a batch slide resource", async () => {
  const { call, DB, BUCKET } = await fixture();
  for (const [id, name] of [
    ["ppt-id", "Slide.pptx"],
    ["preview-id", "Slides.pdf"],
  ]) {
    await DB.prepare(
      "INSERT INTO files(id,owner_id,name,mime,size,created) VALUES (?,'owner',?,'application/octet-stream',1,?)",
    )
      .bind(id, name, new Date().toISOString())
      .run();
    await BUCKET.put(id, new Uint8Array([1]));
  }
  const created = await call("owner", "admin/save", {
    entity: "content",
    values: {
      id: "deck",
      kind: "slides",
      course_id: "devops",
      batch_id: "sandbox",
      title: "Slides",
      topic: "Git",
      topic_order: 1,
      file_id: "ppt-id",
      preview_file_id: "preview-id",
      published: 1,
    },
  });
  assert.equal(created.status, 200);
  assert.equal(
    (await call("learner", "files/preview-id?inline=1")).status,
    200,
  );
  assert.equal(
    (await call("other", "admin/unpublish-content", { ids: ["deck"] })).status,
    403,
  );
  assert.equal(
    (await call("trainer", "admin/unpublish-content", { ids: ["deck"] }))
      .status,
    200,
  );
  const campus = await (await call("learner", "campus?batch=sandbox")).json();
  assert.equal(
    campus.content.some((r) => r.id === "deck"),
    false,
  );
  for (const id of ["ppt-id", "preview-id"])
    assert.equal((await call("learner", "files/" + id)).status, 403);
  assert.equal(
    (await DB.prepare("SELECT published FROM content WHERE id='deck'").first())
      .published,
    0,
  );
});

test("enrolled devices receive encrypted updates and expired subscriptions are removed", async () => {
  const env = await fixture();
  const base64 = (value) => Buffer.from(value).toString("base64url");
  const signing = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  );
  const device = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"],
  );
  env.PUSH_PUBLIC_KEY = base64(
    await crypto.subtle.exportKey("raw", signing.publicKey),
  );
  env.PUSH_PRIVATE_KEY = (
    await crypto.subtle.exportKey("jwk", signing.privateKey)
  ).d;
  env.PUSH_SUBJECT = "mailto:campus@example.test";
  const endpoint = "https://fcm.googleapis.com/fcm/send/campus-test";
  const keys = {
    auth: base64(crypto.getRandomValues(new Uint8Array(16))),
    p256dh: base64(await crypto.subtle.exportKey("raw", device.publicKey)),
  };
  const request = new Request("https://campus.test/api/push/subscription", {
    method: "POST",
    body: JSON.stringify({ subscription: { endpoint, keys } }),
  });
  assert.equal(
    (
      await pushRoutes("/api/push/subscription", request, env, {
        id: "learner",
      })
    ).status,
    200,
  );
  const sent = [];
  const beforeFetch = globalThis.fetch;
  globalThis.fetch = async (url, payload) => {
    sent.push({ url, payload });
    return new Response(null, { status: 410 });
  };
  try {
    await notifyCampus(env, { batchId: "sandbox" });
  } finally {
    globalThis.fetch = beforeFetch;
  }
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, endpoint);
  assert.equal(sent[0].payload.headers["content-encoding"], "aes128gcm");
  assert.match(sent[0].payload.headers.authorization, /^vapid /);
  assert.ok(sent[0].payload.body.byteLength > 0);
  assert.equal(
    await env.DB.prepare("SELECT endpoint FROM push_subscriptions").first(),
    null,
  );
});

test("Wave 3 & 4: deny-retry finalizes 0/100 pts, lab naming standardizes & queues Drive path, and multi-test student performance aggregates points", async () => {
  const { call, DB, BUCKET } = await fixture({
    IMPORTER_TOKEN_SHA256: await hash("test-importer"),
  });
  await DB.prepare("UPDATE users SET name='Anil Kumar' WHERE id='learner'").run();
  await DB.prepare("UPDATE batches SET config=? WHERE id='sandbox'")
    .bind(JSON.stringify({ trainer_id: "trainer", submission_folder: "drive_root_12345" }))
    .run();

  // 1. Start test -> interrupt -> request retry -> trainer denies -> finalized at 0 / 100 pts
  const startRes = await (
    await call("learner", "tests/start", {
      batch_id: "sandbox",
      test_id: "daily-git",
      session: "sess-deny",
    })
  ).json();
  assert.equal(
    (
      await call("learner", "tests/interrupt", {
        attempt_id: startRes.id,
        session: "sess-deny",
        reason: "fullscreen",
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await call("learner", "tests/retry", {
        attempt_id: startRes.id,
        explanation:
          "Accidentally pressed Escape while typing my answer in full-screen mode.",
      })
    ).status,
    200,
  );
  const denyRes = await call("trainer", "admin/attempt-action", {
    attempt_id: startRes.id,
    mode: "deny-retry",
  });
  assert.equal(denyRes.status, 200);
  const deniedBody = await denyRes.json();
  assert.equal(deniedBody.score, 0);
  assert.equal(deniedBody.total, 100);
  const storedAttempt = await DB.prepare(
    "SELECT score,total,submitted,retry_status,grading_status FROM attempts WHERE id=?",
  )
    .bind(startRes.id)
    .first();
  assert.ok(storedAttempt.submitted);
  assert.equal(storedAttempt.score, 0);
  assert.equal(storedAttempt.total, 100);
  assert.equal(storedAttempt.retry_status, "denied");
  assert.equal(storedAttempt.grading_status, "complete");

  // 2. Lab submission enforces <Full_student_name>_Arks_Global_Asia_Day<XX>_<Topic>.pdf or auto_rename
  await BUCKET.put("bad-lab-file", new TextEncoder().encode("%PDF-1.4 lab"));
  await DB.prepare(
    "INSERT INTO files(id,owner_id,name,mime,size,created) VALUES ('bad-lab-file','learner','random.pdf','application/pdf',12,?)",
  )
    .bind(new Date().toISOString())
    .run();
  const rejectedSub = await call("learner", "submissions", {
    batch_id: "sandbox",
    content_id: "lab-git",
    file_id: "bad-lab-file",
    body: "My Git lab",
  });
  assert.equal(rejectedSub.status, 400);
  assert.match((await rejectedSub.json()).error, /Arks_Global_Asia_Day/);

  const acceptedSub = await call("learner", "submissions", {
    batch_id: "sandbox",
    content_id: "lab-git",
    file_id: "bad-lab-file",
    body: "My Git lab",
    auto_rename: true,
  });
  assert.equal(acceptedSub.status, 200);
  const subJson = await acceptedSub.json();
  assert.match(
    subJson.file_name,
    /^Anil_Kumar_Arks_Global_Asia_Day\d{2}_.*\.pdf$/,
  );

  const jobRow = await DB.prepare(
    "SELECT id FROM engine_jobs WHERE kind='drive_submission' AND entity_id=?",
  )
    .bind(subJson.id)
    .first();
  assert.ok(jobRow);
  const claimedDrive = await (
    await call("service", "automation/jobs/claim", { id: jobRow.id })
  ).json();
  assert.equal(claimedDrive.payload.folder_id, "drive_root_12345");
  assert.equal(claimedDrive.payload.student_folder, "Anil Kumar");
  assert.equal(claimedDrive.payload.standardized_name, subJson.file_name);

  // 3. Multi-test GET /api/student/performance returns points-only summary & internal materials
  const perfRes = await call("learner", "student/performance?batch=sandbox");
  assert.equal(perfRes.status, 200);
  const perf = await perfRes.json();
  assert.equal(perf.tests_taken, 1);
  assert.equal(perf.total_points_earned, 0);
  assert.equal(perf.total_points_possible, 100);
  assert.equal(perf.average_points, 0);
  assert.ok(Array.isArray(perf.internal) && perf.internal.length > 0);
  assert.equal((await call("other", "student/performance?batch=sandbox&user_id=learner")).status, 403);
  assert.equal((await call("trainer", "student/performance?batch=sandbox&user_id=learner")).status, 200);
});
