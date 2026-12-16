import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { api } from "../server/api.js";
import { database, memoryBucket } from "../scripts/database.mjs";
import { classifyMaterial, folderInput } from "../server/automation.js";
import { detectResourceFormat } from "../shared/formats.js";
const token = "test-only-worker-token",
  root = "folder_123456789",
  owner = { id: "owner", email: "owner@arks.test" };
async function setup() {
  const env = {
    DB: await database(),
    BUCKET: memoryBucket(),
    LOCAL_DEV_OWNER: "true",
    IMPORTER_TOKEN_SHA256: createHash("sha256").update(token).digest("hex"),
  };
  async function call(path, body, who = "service") {
    const headers = { "Content-Type": "application/json" };
    if (who === "service") headers["X-Arks-Importer-Token"] = token;
    else if (who) {
      headers["oai-authenticated-user-id"] = who.id;
      headers["oai-authenticated-user-email"] = who.email;
    }
    const res = await api(
      new Request("https://campus.test/api/" + path, {
        method: body ? "POST" : "GET",
        body: body ? JSON.stringify(body) : undefined,
        headers,
      }),
      env,
    );
    return { status: res.status, data: await res.json() };
  }
  await call("bootstrap", null, owner);
  const config = await call(
    "admin/automation/source",
    {
      batch_id: "sandbox",
      folder_input: "https://drive.google.com/drive/folders/" + root,
    },
    owner,
  );
  return { env, call, source: config.data.id };
}
const item = (patch = {}) => ({
  drive_file_id: "file_123456789",
  revision: "2026-11-16T00:00:00Z",
  name: "Day08_Docker_notes.pdf",
  source_path: "notes/pdf",
  mime: "application/pdf",
  size: 100,
  url: "https://drive.google.com/file/d/file_123456789/view",
  ancestor_ids: [root],
  ...patch,
});
test("automation service rejects unauthenticated and student requests, never inherits visitor role", async () => {
  const { call } = await setup();
  assert.equal((await call("automation/sources", null, null)).status, 401);
  assert.equal((await call("automation/sources", null, owner)).status, 401);
  assert.equal(
    (
      await call("admin/automation/state", null, {
        id: "s",
        email: "s@test.com",
      })
    ).status,
    403,
  );
});
test("the Drive Viewer roster exposes only active student enrollments from the configured batch", async () => {
  const { call, env } = await setup();
  env.DRIVE_VIEWER_ROOT = root;
  const now = new Date().toISOString();
  for (const [id, role, active] of [["viewer", "student", 1], ["disabled", "student", 0], ["trainer", "trainer", 1]]) {
    await env.DB.prepare("INSERT INTO users(id,email,name,role,active,created) VALUES (?,?,?,?,?,?)")
      .bind(id, id + "@example.test", id, role, active, now).run();
    await env.DB.prepare("INSERT INTO enrollments(id,user_id,batch_id,fee,created) VALUES (?,?,'sandbox',0,?)")
      .bind(id, id, now).run();
  }
  assert.equal((await call("automation/drive-viewers", null, owner)).status, 401);
  assert.deepEqual((await call("automation/drive-viewers")).data, {
    configured: true, root_id: root, emails: ["viewer@example.test"],
  });
  await env.DB.prepare("INSERT INTO payments(id,enrollment_id,amount,reference,paid_at) VALUES ('viewer-payment','viewer',100,'TEST-DRIVE-VIEWER',?)")
    .bind(now).run();
  const changeMembership = (action) => call("admin/group-members", {
    action, batch_id: "sandbox", user_ids: ["viewer"],
  }, owner);
  assert.equal((await changeMembership("remove")).status, 200);
  assert.ok(await env.DB.prepare("SELECT id FROM enrollments WHERE id='viewer'").first());
  assert.deepEqual((await call("automation/drive-viewers")).data.emails, []);
  assert.equal((await changeMembership("add")).status, 200);
  assert.deepEqual((await call("automation/drive-viewers")).data.emails, ["viewer@example.test"]);
  await env.DB.prepare("DELETE FROM payments WHERE id='viewer-payment'").run();
  await env.DB.prepare("DELETE FROM enrollments WHERE user_id='viewer'").run();
  assert.deepEqual((await call("automation/drive-viewers")).data.emails, []);
});
test("folder names and links resolve conservatively; duplicate scans cannot run together", async () => {
  assert.equal(folderInput("Batch 02").id, null);
  assert.throws(() => folderInput("https://evil.test/drive/folders/" + root));
  const { call, source } = await setup();
  const r = await call("automation/claim", { source_id: source });
  assert.equal(r.status, 200);
  assert.equal(
    (await call("automation/claim", { source_id: source })).status,
    409,
  );
  assert.equal(
    (
      await call("automation/resolve", {
        run_id: r.data.run_id,
        folder_id: "other_folder_123",
        folder_name: "Wrong",
      })
    ).status,
    400,
  );
});
test("imports deduplicate and stay hidden until explicit admin approval", async () => {
  const { env, call, source } = await setup();
  const r = (await call("automation/claim", { source_id: source })).data;
  const ing = await call("automation/ingest", {
    run_id: r.run_id,
    items: [item()],
  });
  assert.equal(ing.status, 200);
  const id = ing.data.items[0].id;
  const repeated = await call("automation/ingest", {
    run_id: r.run_id,
    items: [item()],
  });
  assert.equal(repeated.data.items[0].id, id);
  assert.equal(repeated.data.items[0].duplicate, true);
  assert.equal((await env.DB.prepare("SELECT COUNT(*) n FROM campus_notifications").first()).n, 0);
  assert.ok(
    !(await call("campus?batch=sandbox", null, owner)).data.content.some((c) =>
      c.title.includes("Day08"),
    ),
  );
  assert.equal(
    (await call("admin/automation/review", { id, action: "approve" }, owner))
      .status,
    400,
  );
  assert.equal(
    (
      await call(
        "admin/automation/review",
        { id, action: "approve", confirmed_student_safe: true },
        owner,
      )
    ).status,
    200,
  );
  assert.ok(
    (await call("campus?batch=sandbox", null, owner)).data.content.some((c) =>
      c.title.includes("Day08"),
    ),
  );
  const release = await env.DB.prepare("SELECT kind,batch_id,title FROM campus_notifications").first();
  assert.equal(release.kind, "material_published");
  assert.equal(release.batch_id, "sandbox");
  assert.match(release.title, /Day08/);
  assert.equal(
    (await call("automation/review", { id, action: "approve" })).status,
    404,
  );
});
test("Drive paths preserve original filenames and an unchanged re-scan fills legacy metadata", async () => {
  const { env, call, source } = await setup();
  const { run_id } = (await call("automation/claim", { source_id: source })).data;
  await call("automation/resolve", { run_id, folder_id: root, folder_name: "DevOps batch" });
  const media = [
    item({ name: "Day 15 Docker.m4a", mime: "audio/mp4", source_path: "batch/Recordings/Audio" }),
    item({ drive_file_id: "file_video_12345", name: "Day 15 Docker.mp4", mime: "video/mp4",
      url: "https://drive.google.com/file/d/file_video_12345/view", source_path: "batch/Recordings/Video" }),
  ];
  const ingest = () => call("automation/ingest", { run_id, items: media });
  const first = await ingest();
  assert.equal(first.status, 200);
  const audioId = first.data.items[0].id;
  await env.DB.prepare("UPDATE import_items SET title='Reviewed title',source_path='batch/Recordings/Audio' WHERE id=?").bind(audioId).run();
  assert.equal((await ingest()).data.items[0].id, audioId);
  const { data } = await call("admin/automation/state", null, owner);
  const audio = data.items.find((row) => row.id === audioId);
  const video = data.items.find((row) => row.id === first.data.items[1].id);
  assert.equal(audio.title, "Reviewed title");
  assert.equal(audio.source_path, "/DevOps batch/Recordings/Audio/Day 15 Docker.m4a");
  assert.equal(video.source_path, "/DevOps batch/Recordings/Video/Day 15 Docker.mp4");
  assert.equal(audio.source_folder_id, root);
  assert.equal(detectResourceFormat(audio).label, "Audio · M4A");
  assert.equal(detectResourceFormat(video).label, "Video · MP4");
  assert.equal(detectResourceFormat({ kind: "recording" }).label, "Recording · Format unknown");
  assert.equal(detectResourceFormat({ kind: "recording", mime: "audio/webm", name: "sample.webm" }).id, "audio");
  assert.equal(classifyMaterial("voice.wav", "batch/materials", "application/octet-stream"), "recording");
  assert.equal((await call("admin/automation/review", { id: audioId, action: "approve", confirmed_student_safe: true }, owner)).status, 200);
  const campus = await call("campus?batch=sandbox", null, owner);
  assert.equal((await env.DB.prepare("SELECT covered FROM batches WHERE id='sandbox'").first()).covered, 15);
  const published = campus.data.content.find((row) => row.title === "Reviewed title");
  assert.equal(detectResourceFormat(published).label, "Audio · M4A");
  assert.equal(published.source_path, undefined);
});

test("day folders keep project ZIP and PDF drafts together without publishing instructor files", async () => {
  const { env, call, source } = await setup();
  const { run_id } = (await call("automation/claim", { source_id: source })).data;
  const folder = "batch/Day 16 - Docker and assessment/Real-world Projects/Container build";
  const material = (key, name, source_path, mime) => item({
    drive_file_id: key, name, source_path, mime,
    url: `https://drive.google.com/file/d/${key}/view`,
  });
  const zip = material("project_source_123", "starter.zip", "batch/Day 07/Notes", "application/octet-stream");
  const first = (await call("automation/ingest", { run_id, items: [zip] })).data.items[0];
  const result = await call("automation/ingest", {
    run_id, items: [
      { ...zip, source_path: folder },
      material("project_guide_123", "assessment-challenge.pdf", folder, "application/pdf"),
      material("project_key_1234", "Solutions.pdf", folder, "application/pdf"),
      material("day_notes_123456", "Overview.pdf", "batch/Day 16 - Docker and assessment/Notes", "application/pdf"),
    ],
  });
  assert.equal(result.status, 200);
  assert.equal(result.data.items[0].id, first.id);
  assert.equal(result.data.items[0].kind, "project");
  const { data: state } = await call("admin/automation/state", null, owner);
  const drafts = result.data.items.map(({ id }) => state.items.find((row) => row.id === id));
  assert.deepEqual(drafts.map(({ kind, topic_order }) => [kind, topic_order]),
    [["project", 16], ["project", 16], ["private", 16], ["notes", 16]]);
  const campus = async () => (await call("campus?batch=sandbox", null, owner)).data.content;
  assert.equal((await campus()).filter((row) => row.kind === "project").length, 0);
  const approval = await call("admin/automation/approve-batch", {
    item_ids: drafts.map(({ id }) => id), confirmed_student_safe: true,
  }, owner);
  assert.equal(approval.data.approved_count, 3);
  assert.equal((await env.DB.prepare("SELECT covered FROM batches WHERE id='sandbox'").first()).covered, 16);
  const notices = (await env.DB.prepare("SELECT title FROM campus_notifications").all()).results;
  assert.deepEqual(notices.map((notice) => notice.title), ["3 new resources published"]);
  const published = (await campus()).filter((row) => row.kind === "project");
  assert.deepEqual(published.map(detectResourceFormat).map(({ id }) => id).sort(), ["pdf", "zip"]);
  assert.ok(published.every((row) => row.topic_order === 16 && row.source_path === undefined));
});

test("numbered RealWorld and RealTime prefixes override ordinary lab and guide folders", async () => {
  assert.equal(classifyMaterial("RealWorld_Project1_starter.zip", "batch/resource_creation_guide", "application/zip"), "project");
  assert.equal(classifyMaterial("RealTime_Project03_CloudPulse.pdf", "batch/labs/lab_questions", "application/pdf"), "project");
  assert.equal(classifyMaterial("RealTime_Project03_CloudPulse.pdf", "batch/labs/lab_answers", "application/pdf"), "private");
  assert.equal(classifyMaterial("Day16_Starter.zip", "batch/resource_creation_guide", "application/zip"), "guide");
  const { call, source } = await setup();
  const { run_id } = (await call("automation/claim", { source_id: source })).data;
  const first = await call("automation/ingest", { run_id, items: [item({
    name: "RealTime_Project03_Day16_CloudPulse.pdf", source_path: "batch/labs/lab_questions",
  })] });
  const { data } = await call("admin/automation/state", null, owner);
  const draft = data.items.find((row) => row.id === first.data.items[0].id);
  assert.equal(draft.kind, "project");
  assert.equal(draft.topic, "Project 3");
  assert.equal(draft.topic_order, 16);
});

test("staff can publish a project ZIP and PDF together for one batch and day", async () => {
  const { env, call } = await setup();
  for (const [file, name, mime] of [
    ["zip-project-123", "starter.zip", "application/zip"],
    ["pdf-project-123", "guide.pdf", "application/pdf"],
  ]) {
    await env.DB.prepare("INSERT INTO files (id,owner_id,name,mime,size,created) VALUES (?,?,?,?,?,?)")
      .bind(file, owner.id, name, mime, 1, new Date().toISOString()).run();
  }
  const project = {
    batch_id: "sandbox", title: "Docker project", topic_order: 16, published: true,
    source_file_id: "zip-project-123", guide_file_id: "pdf-project-123",
    request_id: crypto.randomUUID(),
  };
  assert.equal((await call("admin/create-project", { ...project, guide_file_id: project.source_file_id }, owner)).status, 400);
  assert.equal((await call("admin/create-project", project, { id: "student", email: "student@example.test" })).status, 403);
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.equal((await call("admin/create-project", project, owner)).status, 200);
  }
  const { data } = await call("campus?batch=sandbox", null, owner);
  assert.equal((await call("admin/create-project", { ...project, topic_order: 30 }, owner)).status, 200);
  assert.equal((await env.DB.prepare("SELECT covered FROM batches WHERE id='sandbox'").first()).covered, 16);
  const assets = data.content.filter((row) => row.kind === "project");
  assert.deepEqual(assets.map(({ file_id }) => file_id).sort(), [project.guide_file_id, project.source_file_id]);
  assert.ok(assets.every((row) => row.topic_order === 16 && row.batch_id === "sandbox"));
});

test("answer keys, results and out-of-folder files cannot leak through approval", async () => {
  assert.equal(
    classifyMaterial(
      "Day8_Answers.docx",
      "labs/lab_answers",
      "application/msword",
    ),
    "private",
  );
  assert.equal(
    classifyMaterial(
      "Results.xlsx",
      "knowledge_tests/results",
      "application/octet-stream",
    ),
    "private",
  );
  const { call, source } = await setup();
  const r = (await call("automation/claim", { source_id: source })).data;
  const blocked = await call("automation/ingest", {
    run_id: r.run_id,
    items: [item({ source_path: "labs/lab_answers" })],
  });
  assert.equal(blocked.data.items[0].status, "restricted");
  assert.equal(
    (
      await call(
        "admin/automation/review",
        {
          id: blocked.data.items[0].id,
          action: "approve",
          confirmed_student_safe: true,
        },
        owner,
      )
    ).status,
    409,
  );
  assert.equal(
    (
      await call("automation/ingest", {
        run_id: r.run_id,
        items: [item({ ancestor_ids: ["wrong"] })],
      })
    ).status,
    400,
  );
});
test("changed source invalidates old scan and approval; approved items remain in original batch", async () => {
  const { call, source } = await setup();
  const r = (await call("automation/claim", { source_id: source })).data;
  const ing = (
    await call("automation/ingest", { run_id: r.run_id, items: [item()] })
  ).data;
  await call(
    "admin/automation/source",
    { batch_id: "sandbox", folder_input: "New batch folder" },
    owner,
  );
  assert.equal(
    (await call("automation/ingest", { run_id: r.run_id, items: [item()] }))
      .status,
    409,
  );
  assert.equal(
    (
      await call(
        "admin/automation/review",
        {
          id: ing.items[0].id,
          action: "approve",
          confirmed_student_safe: true,
        },
        owner,
      )
    ).status,
    409,
  );
});
test("new revisions require another approval and retain the earlier published copy", async () => {
  const { call, source } = await setup();
  const r = (await call("automation/claim", { source_id: source })).data;
  const first = (
    await call("automation/ingest", { run_id: r.run_id, items: [item()] })
  ).data.items[0];
  const published = await call(
    "admin/automation/review",
    { id: first.id, action: "approve", confirmed_student_safe: true },
    owner,
  );
  const second = (
    await call("automation/ingest", {
      run_id: r.run_id,
      items: [item({ revision: "v2", name: "Day08_Docker_revised.pdf" })],
    })
  ).data.items[0];
  let content = (
    await call("campus?batch=sandbox", null, owner)
  ).data.content.find((c) => c.id === published.data.content_id);
  assert.match(content.title, /notes/);
  await call(
    "admin/automation/review",
    { id: second.id, action: "approve", confirmed_student_safe: true },
    owner,
  );
  content = (await call("campus?batch=sandbox", null, owner)).data.content.find(
    (c) => c.id === published.data.content_id,
  );
  assert.match(content.title, /revised/);
});
test("external test release requires a student form URL, not an editor or answer key", async () => {
  const { call, source } = await setup();
  const r = (await call("automation/claim", { source_id: source })).data;
  const i = (
    await call("automation/ingest", {
      run_id: r.run_id,
      items: [
        item({
          source_path: "knowledge_tests",
          mime: "application/vnd.google-apps.form",
        }),
      ],
    })
  ).data.items[0];
  assert.equal(
    (
      await call(
        "admin/automation/review",
        {
          id: i.id,
          action: "approve",
          confirmed_student_safe: true,
          student_url: "https://docs.google.com/forms/d/abcdef/edit",
        },
        owner,
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await call(
        "admin/automation/review",
        {
          id: i.id,
          action: "approve",
          confirmed_student_safe: true,
          student_url: "https://docs.google.com/forms/d/e/abcdef/viewform",
        },
        owner,
      )
    ).status,
    200,
  );
  const c = (await call("campus?batch=sandbox", null, owner)).data.content.find(
    (c) => c.kind === "test_link",
  );
  assert.equal(c.url, "");
});

test("external test release accepts official forms.gle short responder links while rejecting edit links", async () => {
  const { call, source } = await setup();
  const r = (await call("automation/claim", { source_id: source })).data;
  const i = (
    await call("automation/ingest", {
      run_id: r.run_id,
      items: [
        item({
          drive_file_id: "file_form_short_123",
          url: "https://drive.google.com/file/d/file_form_short_123/view",
          name: "Day11_Quiz_Form",
          source_path: "knowledge_tests",
          mime: "application/vnd.google-apps.form",
        }),
      ],
    })
  ).data.items[0];
  const editRes = await call(
    "admin/automation/review",
    {
      id: i.id,
      action: "approve",
      confirmed_student_safe: true,
      student_url: "https://docs.google.com/forms/d/1FAIpQLScExample/edit",
    },
    owner,
  );
  assert.equal(editRes.status, 400);
  const shortRes = await call(
    "admin/automation/review",
    {
      id: i.id,
      action: "approve",
      confirmed_student_safe: true,
      student_url: "https://forms.gle/DZ5gPr3xJgSZyRM68",
    },
    owner,
  );
  assert.equal(shortRes.status, 200);
});

test("images, resource_creation guides, yaml/sh scripts, exclusion filters, category override and 1-click bunch approval work end-to-end", async () => {
  assert.equal(
    classifyMaterial("k8s-architecture.png", "batch/images", "image/png"),
    "image",
  );
  assert.equal(
    classifyMaterial("vpc-topology.jpg", "batch/diagrams", "image/jpeg"),
    "image",
  );
  assert.equal(
    classifyMaterial("aks-cluster-setup.pdf", "batch/resource_creation", "application/pdf"),
    "guide",
  );
  assert.equal(
    classifyMaterial("deployment.yaml", "batch/manifests", "text/yaml"),
    "notes",
  );
  assert.equal(
    classifyMaterial("bootstrap.sh", "batch/scripts", "text/x-shellscript"),
    "notes",
  );
  assert.equal(
    classifyMaterial(
      "secret-notes.pdf",
      "batch/custom_hidden_dir",
      "application/pdf",
      { excluded_folders: ["custom_hidden_dir"] },
    ),
    "private",
  );
  assert.equal(
    classifyMaterial(
      "backup-notes.bak",
      "batch/notes",
      "application/octet-stream",
      { excluded_extensions: ["bak", ".tmp"] },
    ),
    "private",
  );

  const { call, source } = await setup();
  const r = (await call("automation/claim", { source_id: source })).data;
  const ing = await call("automation/ingest", {
    run_id: r.run_id,
    items: [
      item({
        drive_file_id: "file_img_12345",
        url: "https://drive.google.com/file/d/file_img_12345/view",
        name: "Day09_K8s_Diagram.png",
        source_path: "batch/images",
        mime: "image/png",
        modified_time: "2026-11-20T16:15:00Z",
      }),
      item({
        drive_file_id: "file_guide_12345",
        url: "https://drive.google.com/file/d/file_guide_12345/view",
        name: "Day09_Resource_Creation_Guide.pdf",
        source_path: "batch/resource_creation",
        mime: "application/pdf",
        modified_time: "2026-11-20T16:20:00Z",
      }),
      item({
        drive_file_id: "file_restricted_12345",
        url: "https://drive.google.com/file/d/file_restricted_12345/view",
        name: "Day09_Working_Draft.md",
        source_path: "batch/draft",
        mime: "text/markdown",
        modified_time: "2026-11-20T16:25:00Z",
      }),
    ],
  });
  assert.equal(ing.status, 200);
  assert.equal(ing.data.items[0].status, "pending");
  assert.equal(ing.data.items[1].status, "pending");
  assert.equal(ing.data.items[2].status, "restricted");

  // 1-click Bunch Approval approves both pending student-safe items for class_date 2026-11-20 and publishes them to content
  const bunch = await call(
    "admin/automation/approve-batch",
    {
      batch_id: "sandbox",
      class_date: "2026-11-20",
      confirmed_student_safe: true,
    },
    owner,
  );
  assert.equal(bunch.status, 200);
  assert.equal(bunch.data.approved_count, 2);

  const campusBeforeOverride = (await call("campus?batch=sandbox", null, owner)).data.content;
  assert.ok(campusBeforeOverride.some((c) => c.kind === "image" && c.title.includes("Day09")));
  assert.ok(campusBeforeOverride.some((c) => c.kind === "guide" && c.title.includes("Day09")));

  // Trainer/Admin can override category on restricted item when explicitly choosing a student-facing kind
  const overridden = await call(
    "admin/automation/review",
    {
      id: ing.data.items[2].id,
      action: "approve",
      kind: "notes",
      confirmed_student_safe: true,
    },
    owner,
  );
  assert.equal(overridden.status, 200);
});

test("bulk reject endpoint enforces staff auth, validates input, rejects pending/restricted items and records audit", async () => {
  const { env, call, source } = await setup();
  const r = (await call("automation/claim", { source_id: source })).data;
  const ing = await call("automation/ingest", {
    run_id: r.run_id,
    items: [
      item({
        drive_file_id: "file_rej_12345",
        url: "https://drive.google.com/file/d/file_rej_12345/view",
        name: "Day10_Old_Slide.pptx",
        source_path: "batch/slides",
        mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      }),
      item({
        drive_file_id: "file_rej_67890",
        url: "https://drive.google.com/file/d/file_rej_67890/view",
        name: "Day10_Answers.pdf",
        source_path: "batch/lab_answers",
        mime: "application/pdf",
      }),
    ],
  });
  assert.equal(ing.status, 200);
  const ids = ing.data.items.map((x) => x.id);

  // Student cannot call reject-batch
  const studentRes = await call(
    "admin/automation/reject-batch",
    { item_ids: ids },
    { id: "stu1", email: "stu1@arks.test" },
  );
  assert.equal(studentRes.status, 403);

  // Empty item_ids rejected with 400
  const emptyRes = await call(
    "admin/automation/reject-batch",
    { item_ids: [] },
    owner,
  );
  assert.equal(emptyRes.status, 400);

  // Staff bulk rejects both pending and restricted items
  const res = await call(
    "admin/automation/reject-batch",
    { item_ids: ids, note: "Outdated deck and answer key" },
    owner,
  );
  assert.equal(res.status, 200);
  assert.equal(res.data.ok, true);
  assert.equal(res.data.rejected_count, 2);

  const state = (await call("admin/automation/state", null, owner)).data;
  for (const id of ids) {
    const found = state.items.find((x) => x.id === id);
    assert.equal(found.status, "rejected");
    assert.equal(found.review_note, "Outdated deck and answer key");
    assert.equal(found.reviewed_by, owner.id);
  }

  const auditRow = await env.DB.prepare(
    "SELECT * FROM audit WHERE action='reject_batch:import' ORDER BY created DESC LIMIT 1",
  ).first();
  assert.ok(auditRow);
  assert.equal(auditRow.actor, owner.id);
});
