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
    assert.equal(
      (
        await call("trainer", "admin/save", {
          entity: "tests",
          values: { ...draft, published: 1 },
        })
      ).status,
      200,
    );
    assert.ok(
      (await (await call("learner", "campus?batch=sandbox")).json()).tests.some(
        (item) => item.id === draft.id,
      ),
    );
  } finally {
    globalThis.fetch = beforeFetch;
  }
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
