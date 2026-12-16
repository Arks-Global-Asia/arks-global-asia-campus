import assert from "node:assert/strict";
import { createDecipheriv, hkdfSync } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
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

test("staff alerts respect assignment, target students once, and preserve priority", async () => {
  const { call, DB } = await fixture();
  const moment = new Date().toISOString();
  await DB.prepare("INSERT INTO batches (id,course_id,name,start_date,end_date,config) SELECT 'second',course_id,'Second Batch',start_date,end_date,? FROM batches WHERE id='sandbox'")
    .bind(JSON.stringify({ trainer_id: "other" })).run();
  await DB.prepare("INSERT INTO users (id,email,name,role,created,onboarded) VALUES ('second-learner','second-learner@arks.test','Second Learner','student',?,1)")
    .bind(moment).run();
  await DB.prepare("INSERT INTO enrollments (id,user_id,batch_id,fee,created) VALUES ('other-student','second-learner','second',0,?),('dual-enrollment','learner','second',0,?)")
    .bind(moment, moment).run();
  const form = { request_id: crypto.randomUUID(), scope: "all", priority: "urgent", title: "Tomorrow’s class", message: "Please check the new class time." };
  const send = (role, fields = {}) => call(role, "admin/send-alert", { ...form, ...fields });
  const inbox = async (role) => (await (await call(role, "notifications")).json()).notifications;

  assert.equal((await send("learner")).status, 403);
  assert.equal((await send("trainer", { scope: "batch", batch_id: "second" })).status, 403);
  assert.equal((await send("trainer", { scope: "students", student_ids: ["learner", "second-learner"] })).status, 403);
  assert.equal((await send("trainer", { priority: "critical" })).status, 400);
  assert.deepEqual(await inbox("learner"), []);

  assert.equal((await (await send("trainer")).json()).count, 1);
  assert.equal((await (await send("trainer")).json()).count, 1);
  assert.equal((await inbox("learner")).filter((notice) => notice.kind === "staff_alert_urgent").length, 1);
  assert.equal((await inbox("learner"))[0].body, form.message);
  assert.deepEqual(await inbox("second-learner"), []);

  assert.equal((await (await send("owner", { request_id: crypto.randomUUID(), priority: "normal" })).json()).count, 2);
  assert.equal((await (await send("other", { request_id: crypto.randomUUID(), scope: "batch", batch_id: "second", priority: "important" })).json()).count, 2);
  assert.equal((await (await send("other", { request_id: crypto.randomUUID(), scope: "students", student_ids: ["second-learner"], title: "Individual alert" })).json()).count, 1);
  assert.deepEqual((await inbox("learner")).map((notice) => notice.kind).sort(), ["staff_alert_important", "staff_alert_normal", "staff_alert_urgent"]);
  assert.equal((await inbox("second-learner")).find((notice) => notice.title === "Individual alert")?.kind, "staff_alert_urgent");
  assert.deepEqual(await inbox("trainer"), []);
});

test("a newly published resource appears in the learner inbox and editing it does not publish another notice", async () => {
  const { call } = await fixture();
  const values = {
    batch_id: "sandbox", course_id: "devops", kind: "notes", title: "Extra Git notes", topic: "Git",
    topic_order: 1, body: "Class material.", published: 0,
  };
  const save = (fields) => call("trainer", "admin/save", { entity: "content", values: { ...values, ...fields } });
  const notes = async () => (await (await call("learner", "notifications")).json()).notifications;
  const draft = await (await save({})).json();
  assert.ok(draft.id);
  assert.deepEqual(await notes(), []);
  assert.equal((await save({ id: draft.id, published: 1 })).status, 200);
  assert.equal((await save({ id: draft.id, published: 1, body: "Corrected class material." })).status, 200);
  const [notice] = await notes();
  assert.equal((await notes()).length, 1);
  assert.equal(notice.kind, "material_published");
  assert.equal(notice.entity_id, draft.id);
  assert.equal(notice.link_tab, "resources");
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
  await DB.prepare("UPDATE batches SET covered=15 WHERE id='sandbox'").run();
  await DB.prepare("UPDATE content SET topic_order=16,created='2026-12-06T02:00:00.000Z' WHERE id=?").bind(note.id).run();
  const request = {
    batch_id: "sandbox",
    title: "Git assessment draft",
    kind: "daily",
    count: 2,
    source_ids: [note.id],
    question_types: ["mcq", "ordering"],
  };
  for (const [id, kind, order] of [["lab-only-source", "lab", 1], ["image-only", "image", 16]]) {
    await DB.prepare(`INSERT INTO content (id,course_id,batch_id,kind,title,topic,topic_order,body,published,created)
      VALUES (?,'devops','sandbox',?,'Test material','Git',?,'A lesson about Git concepts and operations.',1,'2026-12-06T02:00:00.000Z')`)
      .bind(id, kind, order).run();
    assert.equal((await call("trainer", "admin/generate-test", { ...request, source_ids: [id] })).status, 400);
  }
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
    assert.equal(claim.payload.concept_interview, true);
    assert.match(claim.payload.interview_instructions, /practice quiz.*interviews/i);
    const daily = await call("trainer", "admin/trigger-scheduled-tests", {
      mode: "daily", batch_id: "sandbox", class_date: "2026-12-06",
      force_daily_on_sunday: true,
    });
    const [scheduled] = (await daily.json()).results;
    assert.equal(scheduled.status, "queued");
    const job = await DB.prepare("SELECT payload FROM engine_jobs WHERE id=?").bind(scheduled.job_id).first();
    assert.equal(JSON.parse(job.payload).topic_order, 16);
    assert.equal(claim.payload.topic_order, 16);
    const candidate = {
      type: "mcq",
      prompt: "A teammate wants to inspect which files changed before committing. Which command should they run?",
      options: ["git status", "git push", "git remote", "git tag"],
      answer: 0,
      explanation: "Git status shows modified, staged, and untracked files.",
      source_quote: "Git status reports changes in the working tree.",
    };
    const ordering = {
      type: "ordering",
      prompt: "Put the steps for preparing and publishing a Git change in order.",
      options: ["Commit", "Push", "Stage"],
      answer: [2, 0, 1],
      explanation: "Stage changes, commit them locally, then push the commit.",
      source_quote: "Stage changes, commit them locally, then push the commit.",
    };
    assert.equal((await call("service", "automation/jobs/generation-progress", {
      id: queued.id, lease: claim.lease, stage: "batch_checked", candidates: [candidate, ordering],
    })).status, 200);
    const checkpoint = (stage, fields) => call("service", "automation/jobs/generation-progress", {
      id: queued.id, lease: claim.lease, stage, ...fields,
    });
    assert.equal((await checkpoint("reviewing_uniqueness")).status, 200);
    const rejected = await checkpoint("uniqueness_checked", {
      review_result: { decisions: [
        { index: 0, duplicate_of: null, supported: false },
        { index: 1, duplicate_of: null, supported: true },
      ] },
    });
    assert.deepEqual((await rejected.json()).questions.map((q) => q.type), ["ordering"]);
    await checkpoint("batch_checked", {
      candidates: [{ ...candidate, prompt: "Which command reports the working tree state before staging files?" }],
    });
    assert.equal((await checkpoint("reviewing_uniqueness")).status, 200);
    assert.equal((await checkpoint("uniqueness_checked", {
      review_result: { decisions: [
        { index: 0, duplicate_of: null, supported: true },
        { index: 1, duplicate_of: null, supported: true },
      ] },
    })).status, 200);
    const completed = await call("service", "automation/jobs/finish", {
      id: queued.id,
      lease: claim.lease,
      result: { questions: [] },
    });
    assert.equal(completed.status, 200);
    const [draft] = (
      await (await call("trainer", "admin/data")).json()
    ).tests.filter((item) => item.id === claim.entity_id);
    assert.equal(draft.published, 0);
    assert.equal(draft.batch_id, "sandbox");
    assert.deepEqual(JSON.parse(draft.questions).map((question) => question.type), ["ordering", "mcq"]);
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
    assert.equal(campus.tests.find(item => item.id === draft.id).locked, true);
    const start = () => call("learner", "tests/start", { batch_id: "sandbox", test_id: draft.id, session: "learner-session" });
    assert.equal((await start()).status, 403);
    const confirm = (who, day) => call(who, "admin/confirm-coverage", { batch_id: "sandbox", day });
    assert.equal((await confirm("other", 17)).status, 403);
    assert.equal((await confirm("learner", 17)).status, 403);
    assert.equal((await confirm("trainer", 17)).status, 200);
    assert.equal((await confirm("trainer", 16)).status, 200);
    assert.equal((await DB.prepare("SELECT covered FROM batches WHERE id='sandbox'").first()).covered, 17);
    assert.equal((await start()).status, 200);
    assert.ok(campus.notifications.some((notice) => notice.kind === "test_published" && notice.entity_id === draft.id));
  } finally {
    globalThis.fetch = beforeFetch;
  }
});

test("managed Azure weekly drafts resume after a failed step and regenerate after deletion", async () => {
  const { call, DB } = await fixture({
    PORTAL_MANAGED_HTTP: true,
    DEEPSEEK_API_KEY: "fixture-key",
    DEEPSEEK_MODEL: "deepseek-chat",
  });
  await DB.prepare("UPDATE batches SET covered=15 WHERE id='sandbox'").run();
  await DB.prepare("UPDATE content SET topic_order=17,created='2026-11-20T10:00:00.000Z' WHERE kind='notes' AND course_id='devops'").run();
  const evidence = "Git status shows staged, modified, and untracked files in the working tree.";
  await DB.prepare("UPDATE content SET body=? WHERE kind='notes' AND course_id='devops'").bind(evidence).run();
  const beforeFetch = globalThis.fetch;
  let providerCalls = 0;
  let draftNumber = 1;
  globalThis.fetch = async (url, options) => {
    assert.equal(String(url), "https://api.deepseek.com/chat/completions");
    const request = JSON.parse(options.body);
    assert.equal(request.model, "deepseek-flash");
    assert.deepEqual(request.thinking, { type: "disabled" });
    const input = JSON.parse(request.messages[1].content);
    providerCalls++;
    if (providerCalls === 2) return new Response(null, { status: 429 });
    if (input.draft) return Response.json({ choices: [{ message: { content: JSON.stringify({
      decisions: input.draft.map((_, index) => ({ index, duplicate_of: null, supported: true })),
    }) } }] });
    assert.match(request.messages[0].content, /written|writing/i);
    assert.ok(input.requested_types.length > 0);
    return Response.json({ choices: [{ message: { content: JSON.stringify({
      questions: [{
        type: input.requested_types[0], prompt: "What is specific to the untaught product?",
        answer: "Recall an unsupported fact.", rubric: "Recall the feature.",
        source_quote: "A fabricated excerpt about an untaught product.",
      }, ...input.requested_types.map((type, index) => ({
        type,
        prompt: `Explain Git topic ${draftNumber}.${input.earlier_questions.length + index + 1}.`,
        options: ["Git status", "Git log", "Git diff"],
        matches: ["Working tree", "History", "Changes"],
        answer: ["short_answer", "essay", "scenario", "code"].includes(type)
          ? "Inspect the working tree with git status."
          : ["matching", "ordering"].includes(type) ? [0, 1, 2]
            : type === "multi_select" ? [0, 2] : 0,
        accepted_answers: ["git status"],
        explanation: "Git status shows the state of the working tree.",
        rubric: "Technical accuracy and coverage of the key idea.",
        source_quote: evidence,
      }))],
    }) } }] });
  };
  try {
    const schedule = () => call("trainer", "admin/trigger-scheduled-tests", {
      batch_id: "sandbox",
      mode: "weekly",
      week_start: "2026-11-16",
      week_end: "2026-11-21",
    });
    const queue = await schedule();
    assert.equal(queue.status, 200);
    const [outcome] = (await queue.json()).results;
    assert.equal(outcome.status, "queued");
    assert.equal(providerCalls, 0);
    const route = "admin/assessment-generation";
    const advance = () => call("trainer", route, { id: outcome.job_id });
    const status = async () => (await (await call("trainer", route + "?batch=sandbox")).json()).jobs[0];
    assert.equal((await status()).can_advance, true);
    assert.equal((await call("other", route, { id: outcome.job_id })).status, 403);
    await advance();
    assert.equal((await status()).generated_count, 7);
    assert.equal((await status()).events.at(-1).invalid, 1);
    await advance();
    const failed = await status();
    assert.equal(failed.can_retry, true);
    assert.match(failed.error, /DeepSeek API returned HTTP 429/);
    assert.equal(failed.generated_count, 7);
    assert.equal((await call("trainer", "admin/retry-job", { id: outcome.job_id })).status, 200);

    const batches = Math.ceil(outcome.count / 7);
    for (let step = 0; step < 2 * batches - 1; step++) {
      assert.equal((await status()).can_advance, true);
      assert.equal((await advance()).status, 200);
    }
    const completed = await status();
    assert.equal(completed.status, "complete");
    assert.equal(completed.generated_count, outcome.count);
    assert.equal(providerCalls, 2 * batches + 1);
    const admin = await (await call("trainer", "admin/data")).json();
    const draft = admin.tests.find((item) => item.id === outcome.test_id);
    assert.equal(draft.published, 0);
    assert.equal(draft.topic_order, 17);
    assert.equal(JSON.parse(draft.questions).length, outcome.count);
    assert.deepEqual(new Set(JSON.parse(draft.questions).map(q => q.type)),
      new Set(["mcq", "multi_select", "true_false", "fill_blank", "matching", "ordering", "scenario", "short_answer"]));
    assert.ok(admin.notifications.some((notice) => notice.kind === "draft_test_ready" && notice.entity_id === draft.id));

    assert.equal((await call("trainer", "admin/delete", { entity: "tests", id: draft.id })).status, 200);
    assert.equal(await status(), undefined);
    draftNumber = 2;
    const [replacement] = (await (await schedule()).json()).results;
    assert.equal(replacement.status, "queued");
    assert.equal(replacement.test_id, outcome.test_id);
    assert.notEqual(replacement.job_id, outcome.job_id);
    assert.equal((await status()).id, replacement.job_id);
    assert.equal((await status()).generated_count, 0);
    assert.equal((await status()).can_advance, true);
    const [duplicateClick] = (await (await schedule()).json()).results;
    assert.equal(duplicateClick.job_id, replacement.job_id);
    for (let step = 0; step < 2 * Math.ceil(replacement.count / 7); step++) {
      assert.equal((await call("trainer", route, { id: replacement.job_id })).status, 200);
    }
    assert.equal((await status()).status, "complete");
    assert.equal((await status()).id, replacement.job_id);
    const replacementDraft = await DB.prepare("SELECT questions,published FROM tests WHERE id=?").bind(draft.id).first();
    assert.equal(replacementDraft.published, 0);
    assert.notEqual(replacementDraft.questions, draft.questions);

    assert.equal((await call("trainer", "admin/publish-test", { test_id: draft.id, published: true })).status, 200);
    const published = await (await schedule()).json();
    assert.equal(published.results[0].reason, "already_published");
    assert.match(published.message, /already been published/);
    assert.equal((await call("trainer", "admin/publish-test", { test_id: draft.id, published: false })).status, 200);
    assert.equal((await (await schedule()).json()).results[0].reason, "already_published");
    assert.equal((await DB.prepare("SELECT COUNT(*) AS count FROM engine_jobs WHERE entity_id=?").bind(draft.id).first()).count, 2);
  } finally {
    globalThis.fetch = beforeFetch;
  }
});

test("weekly worker replaces duplicates within the draft and from prior weekly assessments", async () => {
  const { call, DB } = await fixture({ IMPORTER_TOKEN_SHA256: await hash("test-importer") });
  await DB.prepare("UPDATE content SET created='2026-11-24T10:00:00.000Z' WHERE kind='notes' AND course_id='devops'").run();
  const response = await call("trainer", "admin/trigger-scheduled-tests", {
    batch_id: "sandbox", mode: "weekly", week_start: "2026-11-23", week_end: "2026-11-27", count: 50,
  });
  assert.equal(response.status, 200);
  const [weekly] = (await response.json()).results;
  const id = weekly.job_id;
  // Reproduce a previous failed attempt for the same weekly range.
  await DB.prepare("INSERT INTO engine_jobs(id,kind,batch_id,entity_id,payload,created,status,error) SELECT 'earlier-week','generate_test',batch_id,entity_id,payload,'2026-11-28T12:00:00.000Z','failed','Duplicate questions' FROM engine_jobs WHERE id=?").bind(id).run();
  const lease = (await (await call("service", "automation/jobs/claim", { id })).json()).lease;
  assert.ok(lease);
  const checkpoint = (stage, fields) => call("service", "automation/jobs/generation-progress", { id, lease, stage, ...fields });
  assert.equal((await checkpoint("requesting_questions", { lease: "invalid" })).status, 409);
  assert.equal((await call("trainer", "automation/jobs/generation-progress", { id, lease, stage: "requesting_questions" })).status, 401);
  await checkpoint("reading_sources");
  await checkpoint("requesting_questions");
  const raw = (type, i) => ({
    type, prompt: `Test class concept ${i}?`, options: ["One", "Two", "Three"],
    matches: ["First", "Second", "Third"],
    answer: ["short_answer", "essay", "scenario", "code"].includes(type) ? "Use the documented approach."
      : ["matching", "ordering"].includes(type) ? [0, 1, 2] : type === "multi_select" ? [0, 2] : 0,
    accepted_answers: ["one"],
    rubric: "Credit the reasoning behind the approach.",
    source_quote: "Git status shows the state of the working tree.",
  });
  const job = await DB.prepare("SELECT payload FROM engine_jobs WHERE id=?").bind(id).first();
  const types = JSON.parse(job.payload).question_types;
  const previousPrompt = "Which Git command shows modified files in the working tree?";
  await DB.prepare("INSERT INTO tests(id,course_id,title,kind,topic_order,duration,questions,published,batch_id) VALUES ('earlier-weekly-test','devops','Prior week','weekly',1,30,?,1,'sandbox')")
    .bind(JSON.stringify([{ ...raw(types[0], 90), prompt: previousPrompt }])).run();
  const first = raw(types[0], 0);
  const duplicate = { ...first, prompt: "  TEST  class concept 0." };
  const checked = await checkpoint("batch_checked", { candidates: [first, duplicate, { type: types[1] }] });
  assert.equal(checked.status, 200);
  assert.equal((await checked.json()).questions.length, 1);
  const status = async () => (await (await call("trainer", "admin/assessment-generation?batch=sandbox")).json()).jobs;
  const [progress] = await status();
  assert.equal((await status()).length, 1);
  assert.equal(progress.generated_count, 1);
  assert.equal(progress.question_count, 50);
  assert.equal(progress.status, "running");
  assert.equal(progress.events.at(-1).duplicates, 1);
  assert.equal(progress.events.at(-1).invalid, 1);
  assert.equal(progress.questions, undefined);
  let saved = [first];
  while (saved.length < 50) {
    const candidates = Array.from({ length: Math.min(10, 50 - saved.length) }, (_, index) => raw(types[(saved.length + index) % types.length], saved.length + index));
    const result = await checkpoint("batch_checked", { candidates });
    assert.equal(result.status, 200);
    saved = (await result.json()).questions;
  }
  const finish = () => call("service", "automation/jobs/finish", { id, lease, result: { questions: saved } });
  assert.equal((await finish()).status, 400);
  const { review } = await (await checkpoint("reviewing_uniqueness")).json();
  assert.equal(review.input.history[0].prompt, previousPrompt);
  assert.equal((await checkpoint("uniqueness_checked", { review_result: { decisions: [] } })).status, 400);
  const decide = (questions, duplicates = {}) => questions.map((_, index) => ({
    index, duplicate_of: duplicates[index] || null, supported: true,
  }));
  const afterReview = await (await checkpoint("uniqueness_checked", {
    review_result: { decisions: decide(saved, { 47: "draft:0", 48: "draft:1", 49: "history:0" }) },
  })).json();
  assert.equal(afterReview.questions.length, 47);
  assert.equal(afterReview.reviewed_count, 47);
  assert.equal(afterReview.final_weekly_questions, true);
  const removed = saved.slice(47).map((question) => question.prompt);
  const approved = afterReview.questions;
  for (let index = 0; index < 3; index++) {
    const before = (await (await checkpoint("requesting_questions")).json()).questions.length;
    saved = (await (await checkpoint("batch_checked", {
      candidates: [raw(types[index % types.length], 51 + index), raw(types[0], 61 + index)],
    })).json()).questions;
    assert.equal(saved.length, before + 1);
    const { review: replacementReview } = await (await checkpoint("reviewing_uniqueness")).json();
    assert.equal(replacementReview.input.draft.length, 1);
    assert.equal(replacementReview.input.history[0].prompt, first.prompt);
    assert.ok(replacementReview.input.history.some(({ prompt }) => prompt === previousPrompt));
    assert.equal((await checkpoint("uniqueness_checked", {
      review_result: { decisions: decide(replacementReview.input.draft) },
    })).status, 200);
    assert.deepEqual(saved.slice(0, 47), approved);
  }
  assert.equal(saved.length, 50);
  assert.ok(saved.every((question) => !removed.includes(question.prompt)));
  assert.equal((await checkpoint("finishing_draft")).status, 200);
  assert.equal((await finish()).status, 200);
  const [completed] = await status();
  assert.equal(completed.generated_count, 50);
  assert.equal(completed.events.at(-1).stage, "finishing_draft");
  assert.equal(completed.status, "complete");
  const draft = await DB.prepare("SELECT published FROM tests WHERE id=?").bind(weekly.test_id).first();
  assert.equal(draft.published, 0);
});

test("stalled generation fills the exact target or reviews a shorter draft only when requested", async () => {
  const { call, DB } = await fixture({ IMPORTER_TOKEN_SHA256: await hash("test-importer") });
  const types = ["mcq", "true_false"];
  const candidate = (index, type) => ({
    type,
    prompt: `Grounded learning question ${index}?`,
    options: type === "true_false" ? ["True", "False"] : ["Git status", "Git push"],
    answer: 0,
    source_quote: "Git status reports changes in the working tree.",
  });
  for (const [target, count] of [[35, 34], [40, 38]]) {
    const id = `stalled-${target}`;
    const payload = {
      kind: "daily", title: "Git practice", count: target, duration: 30, course_id: "devops",
      topic_order: 2, source_ids: ["notes-git"], question_types: types, concept_interview: true,
    };
    const questions = Array.from({ length: count }, (_, index) => candidate(index, types[index % types.length]));
    await DB.prepare(`INSERT INTO engine_jobs (id, kind, batch_id, entity_id, payload, created, status, result)
      VALUES (?, 'generate_test', 'sandbox', ?, ?, ?, 'failed', ?)`)
      .bind(id, id, JSON.stringify(payload), new Date().toISOString(), JSON.stringify({ questions, attempts: 12, emptyAttempts: 3 })).run();

    const status = async () => (await (await call("trainer", "admin/assessment-generation?batch=sandbox")).json()).jobs.find((job) => job.id === id);
    assert.equal((await status()).can_review_saved, true);
    assert.equal((await call("trainer", "admin/retry-job", { id, use_saved_questions: target === 40 })).status, 200);
    const claim = await (await call("service", "automation/jobs/claim", { id })).json();
    const lease = claim.lease;
    const checkpoint = async (stage, fields = {}) => {
      const result = await call("service", "automation/jobs/generation-progress", { id, lease, stage, ...fields });
      assert.equal(result.status, 200);
      return result.json();
    };
    if (target === 35) {
      assert.equal(claim.payload.count, 35);
      assert.equal((await checkpoint("requesting_questions")).sequence, 12);
      const stalled = await checkpoint("batch_checked", { candidates: [questions[0]] });
      assert.equal(stalled.questions.length, 34);
      const { plan } = await checkpoint("requesting_questions");
      assert.equal(plan.slots, 1);
      assert.equal(plan.types.length, 6);
      assert.ok(plan.types.includes("true_false"));
      const filled = await checkpoint("batch_checked", {
        candidates: [questions[0], candidate(99, "true_false"), candidate(100, "mcq")],
      });
      assert.equal(filled.questions.length, 35);
      assert.equal(filled.questions.at(-1).type, "true_false");
    } else {
      assert.equal(claim.payload.count, 38);
      assert.equal((await status()).original_question_count, 40);
    }
    assert.equal((await call("service", "automation/jobs/finish", { id, lease, result: {} })).status, 400);
    const { review } = await checkpoint("reviewing_uniqueness");
    await checkpoint("uniqueness_checked", {
      review_result: { decisions: review.input.draft.map((_, index) => ({ index, duplicate_of: null, supported: true })) },
    });
    assert.equal((await call("service", "automation/jobs/finish", { id, lease, result: {} })).status, 200);
    const draft = await DB.prepare("SELECT questions,published FROM tests WHERE id=?").bind(id).first();
    assert.equal(JSON.parse(draft.questions).length, target === 35 ? 35 : 38);
    assert.equal(draft.published, 0);
  }
});

test("written grading gives full credit for a concise correct answer and zero for blank", async () => {
  const { call, DB } = await fixture({ DEEPSEEK_API_KEY: "fixture-key" });
  const question = {
    type: "scenario", prompt: "How can you undo a shared Git commit and preserve its history?",
    answer: "Run git revert against the commit. It creates a new commit that reverses the original changes without rewriting shared history.",
    rubric: "Explain that reverting records the inverse change without rewriting history.",
    marks: 50,
  };
  await DB.prepare(`INSERT INTO tests(id,course_id,title,kind,topic_order,duration,questions,published,batch_id)
    VALUES ('written-git','devops','Written interview','daily',1,30,?,1,'sandbox')`)
    .bind(JSON.stringify([question, { ...question, prompt: "Explain an alternate case." }])).run();
  const reply = "Revert it with an inverse commit.";
  const beforeFetch = globalThis.fetch;
  globalThis.fetch = async (_url, request) => {
    const [instructions, input] = JSON.parse(request.body).messages;
    if (Array.isArray(JSON.parse(input.content))) {
      assert.match(instructions.content, /full marks to a short, accurate response/);
      assert.match(instructions.content, /sound alternative approaches/);
      assert.equal(JSON.parse(input.content)[0].student_answer, reply);
      return Response.json({ choices: [{ message: { content: JSON.stringify({
        feedback: [{ marks: 50, feedback: "Correct. An inverse commit preserves history." }, { marks: 50, feedback: "Blank." }],
      }) } }] });
    }
    return Response.json({ choices: [{ message: { content: "{}" } }] });
  };
  try {
    const start = await call("learner", "tests/start", { batch_id: "sandbox", test_id: "written-git", session: "written-session" });
    assert.equal(start.status, 200);
    const attempt = await start.json();
    const submit = await call("learner", "tests/submit", { attempt_id: attempt.id, session: attempt.session, answers: [reply, ""] });
    assert.equal(submit.status, 200);
    const result = await submit.json();
    assert.equal(result.grading_status, "complete");
    assert.equal(result.score, 50);
    assert.deepEqual(result.feedback.map((item) => item.marks), [50, 0]);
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

test("campus alerts reach the device notification tray and expired subscriptions are removed", async () => {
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
  const env = await fixture({
    PUSH_PUBLIC_KEY: base64(await crypto.subtle.exportKey("raw", signing.publicKey)),
    PUSH_PRIVATE_KEY: (await crypto.subtle.exportKey("jwk", signing.privateKey)).d,
    PUSH_SUBJECT: "https://campus.example/",
  });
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
  const check = (id) => pushRoutes("/api/push/subscription", new Request("https://campus.test/api/push/subscription", {
    method: "POST", body: JSON.stringify({ endpoint, check: true }),
  }), env, { id });
  assert.deepEqual(await (await check("learner")).json(), { enabled: true });
  assert.deepEqual(await (await check("other")).json(), { enabled: false });
  const sent = [];
  const beforeFetch = globalThis.fetch;
  globalThis.fetch = async (url, payload) => {
    sent.push({ url, payload });
    return new Response(null, { status: sent.length === 3 ? 410 : 201 });
  };
  const requestId = crypto.randomUUID();
  try {
    assert.equal((await env.call("trainer", "admin/send-alert", {
      request_id: requestId, scope: "all", priority: "urgent", title: "Class moved",
      message: "Today’s class starts at 9:30 PM.",
    })).status, 200);
    assert.equal((await env.call("trainer", "admin/save", { entity: "content", values: {
      batch_id: "sandbox", course_id: "devops", kind: "notes", title: "New Git notes",
      topic: "Git", topic_order: 1, body: "Class material.", published: 1,
    } })).status, 200);
    await notifyCampus(env, { batchId: "sandbox" });
  } finally {
    globalThis.fetch = beforeFetch;
  }
  assert.equal(sent.length, 3);
  assert.equal(sent[0].url, endpoint);
  assert.equal(sent[0].payload.headers["content-encoding"], "aes128gcm");
  assert.match(sent[0].payload.headers.authorization, /^vapid /);
  assert.ok(sent[0].payload.body.byteLength > 0);
  assert.equal(sent[0].payload.headers.urgency, "high");
  assert.equal(sent[0].payload.headers.topic, undefined);
  assert.equal(sent[1].payload.headers.topic, undefined);

  async function decryptPush({ body }) {
    const salt = body.slice(0, 16);
    const keyEnd = 21 + body[20];
    const senderBytes = body.slice(21, keyEnd);
    const sender = await crypto.subtle.importKey("raw", senderBytes, { name: "ECDH", namedCurve: "P-256" }, false, []);
    const secret = await crypto.subtle.deriveBits({ name: "ECDH", public: sender }, device.privateKey, 256);
    const info = Buffer.concat([Buffer.from("WebPush: info\0"), Buffer.from(keys.p256dh, "base64url"), senderBytes]);
    const ikm = hkdfSync("sha256", secret, Buffer.from(keys.auth, "base64url"), info, 32);
    const key = Buffer.from(hkdfSync("sha256", ikm, salt, "Content-Encoding: aes128gcm\0", 16));
    const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, "Content-Encoding: nonce\0", 12));
    const decipher = createDecipheriv("aes-128-gcm", key, nonce);
    decipher.setAuthTag(body.slice(-16));
    const plaintext = Buffer.concat([decipher.update(body.slice(keyEnd, -16)), decipher.final()]);
    return JSON.parse(plaintext.subarray(0, plaintext.lastIndexOf(2)).toString("utf8"));
  }
  const alert = await decryptPush(sent[0].payload);
  const resource = await decryptPush(sent[1].payload);
  assert.deepEqual(alert, {
    id: requestId, type: "campus-update", title: "Class moved",
    body: "Today’s class starts at 9:30 PM.", priority: "urgent",
  });
  assert.equal(resource.title, "New resource: New Git notes");

  const handlers = new Map();
  const shown = [];
  const messages = [];
  let opened;
  const client = { url: "https://campus.test/", focus: async () => {}, postMessage: (message) => messages.push(message.type) };
  let openClients = [client];
  runInNewContext(await readFile(new URL("../public/sw.js", import.meta.url), "utf8"), {
    URL,
    self: {
      addEventListener: (event, handler) => handlers.set(event, handler),
      registration: { showNotification: async (title, options) => shown.push({ title, options }) },
      location: { origin: "https://campus.test" },
      clients: { matchAll: async () => openClients, openWindow: async (href) => { opened = href; } },
    },
  });
  async function fire(event, fields) {
    let completed;
    handlers.get(event)({ ...fields, waitUntil: (operation) => { completed = operation; } });
    await completed;
  }
  await fire("push", { data: { json: () => alert } });
  await fire("push", { data: { json: () => resource } });
  assert.equal(shown[0].title, "Urgent · Class moved");
  assert.equal(shown[0].options.body, alert.body);
  assert.notEqual(shown[0].options.tag, shown[1].options.tag);
  assert.deepEqual(messages, ["campus-notification-received", "campus-notification-received"]);
  await fire("notificationclick", { notification: { close() {} } });
  assert.equal(messages.at(-1), "open-campus-updates");
  openClients = [];
  await fire("notificationclick", { notification: { close() {} } });
  assert.equal(opened, "/?updates=1");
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

test("publishing a lesson advances only that batch and never rolls coverage backwards", async () => {
  const { call, DB } = await fixture({ IMPORTER_TOKEN_SHA256: await hash("test-importer") });
  await DB.prepare("UPDATE batches SET covered=15 WHERE id='sandbox'").run();
  await DB.prepare("INSERT INTO batches (id,course_id,name,start_date,end_date,covered) SELECT 'second',course_id,'Second',start_date,end_date,10 FROM batches WHERE id='sandbox'").run();
  const coverage = async () => (await DB.prepare("SELECT covered FROM batches WHERE id='sandbox'").first()).covered;
  const save = async (values, actor = "trainer") => {
    const response = await call(actor, "admin/save", { entity: "content", values: {
      course_id: "devops", batch_id: "sandbox", kind: "notes", topic: "Docker", title: "Class notes",
      topic_order: 18, body: "Docker class notes", published: 1, ...values,
    }});
    assert.equal(response.status, 200);
    return response.json();
  };
  const { id } = await save({ published: 0 });
  await save({ batch_id: "", topic_order: 25 }, "owner");
  await save({ kind: "live", topic_order: 24, starts_at: "2027-01-01T12:00:00Z" });
  assert.equal(await coverage(), 15);
  await save({ id });
  assert.equal(await coverage(), 18);
  const published = await DB.prepare("SELECT created FROM audit WHERE entity=? AND action='publish:content'").bind(id).first();
  const tomorrow = new Date(Date.parse(published.created) + 86400000).toISOString();
  const schedule = await (await call("service", "automation/schedule-assessments", {
    reference_date: tomorrow, mode: "daily", force_daily_on_sunday: true,
  })).json();
  const job = await DB.prepare("SELECT payload FROM engine_jobs WHERE id=?").bind(schedule.results[0].job_id).first();
  assert.ok(JSON.parse(job.payload).source_ids.includes(id));
  assert.equal(JSON.parse(job.payload).topic_order, 18);
  await save({ topic_order: 16 });
  await save({ id, published: 0 });
  assert.equal(await coverage(), 18);
  await save({ kind: "image", topic_order: 19 });
  assert.equal(await coverage(), 19);
  assert.equal((await DB.prepare("SELECT covered FROM batches WHERE id='second'").first()).covered, 10);
});

test("existing Day16 and Day17 publications catch up coverage once without republishing", async () => {
  const { call, DB } = await fixture();
  // Simulate a database populated before this release.
  await DB.prepare("DELETE FROM settings WHERE key='coverage-from-published-names-v1'").run();
  await DB.prepare("UPDATE batches SET covered=15 WHERE id='sandbox'").run();
  await DB.prepare("INSERT INTO files(id,owner_id,name,mime,size,created) VALUES ('lesson','owner','ARKS_Global_Asia_Day17_Docker.pdf','application/pdf',100,?)").bind(new Date().toISOString()).run();
  for (const [title, kind, published, file, batch] of [
    ["ARKS_Global_Asia_Day16_Dockerfile_Optimization_Student_Notes", "notes", 1, null, "sandbox"],
    ["Docker slides", "slides", 1, "lesson", "sandbox"],
    ["Day 21 notes", "notes", 0, null, "sandbox"],
    ["Day-22 meeting", "live", 1, null, "sandbox"],
    ["Day23", "notes", 1, null, null],
    ["Holiday99", "image", 1, null, "sandbox"],
  ]) {
    await DB.prepare(`INSERT INTO content(id,course_id,batch_id,title,kind,published,file_id,topic,topic_order,created)
      VALUES (?,'devops',?,?,?,?,?,'Docker',1,?)`).bind(title, batch, title, kind, published, file, new Date().toISOString()).run();
  }
  const coverage = async () => (await (await call("owner", "bootstrap")).json()).batches.find(b => b.id === "sandbox").covered;
  assert.equal(await coverage(), 17);
  await DB.prepare("UPDATE batches SET covered=16 WHERE id='sandbox'").run();
  assert.equal(await coverage(), 16);
  const published = await call("owner", "admin/save", { entity: "content", values: {
    title: "ARKS_day_018_Storage", course_id: "devops", batch_id: "sandbox",
    kind: "notes", topic: "Storage", topic_order: 1, published: 1, file_id: "lesson",
  } });
  assert.equal(published.status, 200);
  assert.equal(await coverage(), 18);
  const { id } = await published.json();
  assert.equal((await DB.prepare("SELECT topic_order FROM content WHERE id=?").bind(id).first()).topic_order, 18);
});

test("staff can preview and publish 18 of 20 saved questions for 100 marks without another AI call", async () => {
  const { call, DB } = await fixture();
  const id = "partial-daily";
  const questions = Array.from({ length: 18 }, (_, i) => ({
    type: "mcq", prompt: `Which Git command applies in example ${i}?`,
    options: ["git status", "git log"], answer: 0, marks: 1,
    source_quote: "Git status reports changes in the working tree.",
  }));
  const payload = {
    kind: "daily", course_id: "devops", title: "Daily Git", duration: 30, count: 20,
    topic_order: 2, source_ids: ["notes-git"], question_types: ["mcq", "ordering"], concept_interview: true,
  };
  await DB.prepare(`INSERT INTO engine_jobs(id,kind,batch_id,entity_id,payload,created,status,result)
    VALUES (?,'generate_test','sandbox',?,?,?,'failed',?)`)
    .bind(id, id, JSON.stringify(payload), new Date().toISOString(), JSON.stringify({ questions })).run();
  const preview = role => call(role, "admin/preview-saved-test", { id });
  const publish = (role, fingerprint) => call(role, "admin/publish-saved-test", { id, fingerprint });
  const status = async () => (await (await call("trainer", "admin/assessment-generation?batch=sandbox")).json()).jobs.find(j => j.id === id);
  assert.equal((await status()).can_publish_saved, true);
  assert.equal((await preview("learner")).status, 403);
  assert.equal((await preview("other")).status, 403);
  const review = await (await preview("trainer")).json();
  assert.equal(review.questions?.length, 18, review.error);
  assert.equal(review.questions.reduce((sum, q) => sum + Math.round(q.marks * 100), 0), 10000);
  assert.equal((await publish("other", review.fingerprint)).status, 403);
  assert.equal((await publish("trainer", "stale")).status, 409);
  await DB.prepare("UPDATE content SET published=0 WHERE id='notes-git'").run();
  assert.equal((await publish("trainer", review.fingerprint)).status, 409);
  await DB.prepare("UPDATE content SET published=1 WHERE id='notes-git'").run();
  assert.equal((await publish("trainer", review.fingerprint)).status, 200);
  assert.equal((await publish("trainer", review.fingerprint)).status, 409);
  const done = await status();
  assert.equal(done.status, "complete");
  assert.equal(done.original_question_count, 20);
  assert.equal(done.question_count, 18);
  assert.equal(done.can_publish_saved, false);
  const student = await (await call("learner", "tests/start", { test_id: id, batch_id: "sandbox", session: "partial-exam" })).json();
  assert.deepEqual(student.questions.map(q => q.marks), review.questions.map(q => q.marks));
  assert.ok(student.questions.every(q => !("answer" in q)));
  const result = await (await call("learner", "tests/submit", {
    attempt_id: student.id, session: "partial-exam", answers: questions.map(q => q.answer),
  })).json();
  assert.equal(result.score, 100);
});
