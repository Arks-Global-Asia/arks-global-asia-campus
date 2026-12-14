import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { api, grade, publicQuestions } from "../server/api.js";
import { database, memoryBucket } from "../scripts/database.mjs";
const owner = { id: "owner", email: "owner@arks.test" },
  student = { id: "student", email: "student@arks.test" },
  outsider = { id: "outsider", email: "outsider@arks.test" };
async function campus() {
  const env = {
    DB: await database(),
    BUCKET: memoryBucket(),
    LOCAL_DEV_OWNER: "true",
  };
  async function call(user, path, body) {
    const headers = {};
    if (user) {
      headers["oai-authenticated-user-id"] = user.id;
      headers["oai-authenticated-user-email"] = user.email;
    }
    if (body) headers["Content-Type"] = "application/json";
    const response = await api(
      new Request("https://campus.test/api/" + path, {
        headers,
        method: body ? "POST" : "GET",
        body: body ? JSON.stringify(body) : undefined,
      }),
      env,
    );
    return { status: response.status, data: await response.json() };
  }
  await call(owner, "bootstrap");
  return { env, call };
}
test("authentication and role checks protect student and admin records", async () => {
  const { call } = await campus();
  assert.equal((await call(null, "bootstrap")).status, 401);
  assert.equal((await call(student, "admin/data")).status, 403);
  assert.equal((await call(student, "campus?batch=sandbox")).status, 403);
  assert.equal((await call(student, "bootstrap")).data.user.role, "student");
});
test("enrollment, profile, resource progress and durable batch isolation", async () => {
  const { call } = await campus();
  await call(owner, "admin/save", {
    entity: "invitations",
    values: {
      email: student.email,
      batch_id: "sandbox",
      role: "student",
      fee: 100000,
    },
  });
  const b = await call(student, "bootstrap");
  assert.equal(b.data.batches.length, 1);
  assert.equal(
    (
      await call(student, "profile", {
        name: "Maya Shah",
        phone: "12345",
        goal: "DevOps engineer",
      })
    ).status,
    200,
  );
  await call(student, "complete", {
    batch_id: "sandbox",
    content_id: "notes-git",
    complete: true,
  });
  let data = (await call(student, "campus?batch=sandbox")).data;
  assert.equal(data.completions.length, 1);
  assert.equal(data.enrollment.fee, 100000);
  assert.equal(
    (
      await call(outsider, "complete", {
        batch_id: "sandbox",
        content_id: "notes-git",
        complete: true,
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await call(student, "complete", {
        batch_id: "sandbox",
        content_id: "lab-git",
        complete: true,
      })
    ).status,
    400,
  );
});
test("lab feedback and support queries persist and remain scoped", async () => {
  const { call } = await campus();
  await call(owner, "admin/save", {
    entity: "invitations",
    values: { email: student.email, batch_id: "sandbox", fee: 0 },
  });
  await call(student, "bootstrap");
  await call(student, "submissions", {
    batch_id: "sandbox",
    content_id: "lab-git",
    body: "git switch -c feature; resolved conflict and merged",
  });
  const a = (await call(owner, "admin/data")).data;
  await call(owner, "admin/review", {
    id: a.submissions[0].id,
    status: "accepted",
    feedback: "Good explanation.",
  });
  await call(student, "tickets", {
    batch_id: "sandbox",
    subject: "Need help",
    body: "How do I squash commits?",
  });
  const q = (await call(owner, "admin/data")).data.tickets[0];
  await call(owner, "admin/reply", {
    id: q.id,
    reply: "Use git rebase -i for your local commits.",
    status: "resolved",
  });
  const d = (await call(student, "campus?batch=sandbox")).data;
  assert.equal(d.submissions[0].feedback, "Good explanation.");
  assert.equal(d.completions[0].content_id, "lab-git");
  assert.equal(d.tickets[0].status, "resolved");
});
test("assessment answers stay server-side, results are graded and submissions idempotent", async () => {
  const { call } = await campus();
  const started = await call(owner, "tests/start", {
    test_id: "daily-git",
    batch_id: "sandbox",
  });
  assert.equal(started.status, 200);
  assert.equal(started.data.questions[0].answer, undefined);
  assert.equal(started.data.questions[0].explanation, undefined);
  const result = await call(owner, "tests/submit", {
    attempt_id: started.data.id,
    answers: [0, 1, 2],
  });
  assert.equal(result.data.score, 100);
  const duplicate = await call(owner, "tests/submit", {
    attempt_id: started.data.id,
    answers: [1, 1, 1],
  });
  assert.equal(duplicate.data.score, 100);
  assert.equal((await call(student, "results/" + started.data.id)).status, 404);
  assert.equal(
    (
      await call(owner, "tests/start", {
        test_id: "daily-git",
        batch_id: "sandbox",
      })
    ).status,
    400,
  );
});
test("future tests stay locked; active attempts resume; snapshots survive test edits", async () => {
  const { call } = await campus();
  const a = await call(owner, "tests/start", {
      test_id: "daily-git",
      batch_id: "sandbox",
    }),
    b = await call(owner, "tests/start", {
      test_id: "daily-git",
      batch_id: "sandbox",
    });
  assert.equal(a.data.id, b.data.id);
  await call(owner, "admin/save", {
    entity: "tests",
    values: {
      id: "future",
      course_id: "devops",
      title: "Later",
      kind: "monthly",
      topic_order: 8,
      duration: 5,
      published: 1,
      questions: JSON.stringify([
        { prompt: "Test?", options: ["A", "B"], answer: 1 },
      ]),
    },
  });
  assert.equal(
    (
      await call(owner, "tests/start", {
        test_id: "future",
        batch_id: "sandbox",
      })
    ).status,
    403,
  );
  await call(owner, "admin/save", {
    entity: "tests",
    values: {
      id: "daily-git",
      course_id: "devops",
      title: "Edited",
      kind: "daily",
      topic_order: 2,
      duration: 5,
      published: 1,
      questions: JSON.stringify([
        { prompt: "Changed?", options: ["A", "B"], answer: 1 },
      ]),
    },
  });
  assert.equal(
    (
      await call(owner, "tests/submit", {
        attempt_id: a.data.id,
        answers: [0, 1, 2],
      })
    ).data.total,
    100,
  );
});
test("payment references replay safely, locate conflicts across enrollments, and reject overpayment", async () => {
  const { call, env } = await campus();
  await call(owner, "admin/save", {
    entity: "invitations",
    values: { email: student.email, batch_id: "sandbox", fee: 10000 },
  });
  await call(student, "bootstrap");
  const e = (await call(student, "campus?batch=sandbox")).data.enrollment;
  const p = {
    enrollment_id: e.id,
    amount: 6000,
    reference: "BANK-001",
    paid_at: "2026-11-15",
  };
  assert.equal((await call(student, "admin/payment", p)).status, 403);
  const recorded = await call(owner, "admin/payment", p);
  assert.equal(recorded.status, 200);
  assert.ok(recorded.data.payment.id);
  assert.deepEqual(recorded.data.payment, { id: recorded.data.payment.id, ...p });
  const duplicate = await call(owner, "admin/payment", p);
  assert.equal(duplicate.status, 200);
  assert.equal(duplicate.data.already_recorded, true);
  assert.deepEqual(duplicate.data.payment, recorded.data.payment);

  await call(outsider, "bootstrap");
  const night = await call(owner, "admin/save", { entity: "batches", values: {
    course_id: "devops", name: "Night session", start_date: "2026-12-01", end_date: "2026-12-31",
    timezone: "Asia/Kolkata", covered: 1, status: "active",
  } });
  assert.equal(night.status, 200);
  await env.DB.prepare("INSERT INTO enrollments(id,user_id,batch_id,fee,created) VALUES ('night-enrollment','outsider',?,10000,'2026-11-30')").bind(night.data.id).run();
  const conflict = await call(owner, "admin/payment", { ...p, enrollment_id: "night-enrollment" });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.data.batch_id, "sandbox");
  assert.equal(conflict.data.payment.id, recorded.data.payment.id);
  assert.equal(conflict.data.paid_total, 6000);
  assert.equal((await call(student, "admin/payment-lookup", { reference: p.reference })).status, 403);
  const located = await call(owner, "admin/payment-lookup", { reference: p.reference });
  assert.equal(located.status, 200);
  assert.equal(located.data.payment.id, recorded.data.payment.id);
  assert.equal((await call(owner, "admin/payment-lookup", { reference: "not-recorded" })).status, 404);
  assert.equal((await call(owner, "admin/data")).data.payment_totals[e.id], 6000);
  assert.equal(
    (await call(owner, "admin/payment", { ...p, reference: "BANK-002" }))
      .status,
    400,
  );
  assert.equal(
    (await call(student, "campus?batch=sandbox")).data.payments.length,
    1,
  );
  assert.equal((await call(outsider, "campus?batch=" + night.data.id)).data.payments.length, 0);
  assert.equal((await env.DB.prepare("SELECT COUNT(*) AS total FROM audit WHERE action='record:payment'").first()).total, 1);
});
test("concurrent payments cannot exceed the balance and create one audit record", async () => {
  const { call, env } = await campus();
  await call(owner, "admin/save", {
    entity: "invitations",
    values: { email: student.email, batch_id: "sandbox", fee: 10000 },
  });
  await call(student, "bootstrap");
  const e = (await call(student, "campus?batch=sandbox")).data.enrollment;
  const payment = { enrollment_id: e.id, amount: 6000, paid_at: "2026-11-30" };
  const results = await Promise.all(["CONCURRENT-A", "CONCURRENT-B"].map((reference) =>
    call(owner, "admin/payment", { ...payment, reference }),
  ));
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 400]);
  assert.match(results.find((r) => r.status === 400).data.error, /outstanding fees/);
  const ledger = (await call(student, "campus?batch=sandbox")).data.payments;
  assert.equal(ledger.length, 1);
  assert.equal(ledger[0].amount, 6000);
  const audit = await env.DB.prepare("SELECT COUNT(*) AS total FROM audit WHERE action='record:payment' AND entity=?").bind(e.id).first();
  assert.equal(audit.total, 1);
});
test("unsafe URLs, mismatched course scopes and foreign files are rejected", async () => {
  const { call } = await campus();
  const c = {
    course_id: "devops",
    title: "Bad resource",
    kind: "notes",
    topic: "Git",
    topic_order: 1,
    url: "javascript:alert(1)",
    published: 1,
  };
  assert.equal(
    (await call(owner, "admin/save", { entity: "content", values: c })).status,
    400,
  );
  assert.equal(
    (
      await call(owner, "admin/save", {
        entity: "content",
        values: { ...c, url: "https://example.com", file_id: "foreign" },
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await call(owner, "admin/save", {
        entity: "invitations",
        values: { email: "bad", batch_id: "sandbox", fee: 0 },
      })
    ).status,
    400,
  );
});
test("uploads are durable and private, with size/type validation", async () => {
  const { env, call } = await campus();
  const form = new FormData();
  form.set(
    "file",
    new File(["my solution"], "solution.txt", { type: "text/plain" }),
  );
  const r = await api(
    new Request("https://campus.test/api/upload", {
      method: "POST",
      headers: {
        "oai-authenticated-user-id": owner.id,
        "oai-authenticated-user-email": owner.email,
      },
      body: form,
    }),
    env,
  );
  assert.equal(r.status, 200);
  const f = await r.json();
  const request = (user) =>
    new Request("https://campus.test/api/files/" + f.id, {
      headers: {
        "oai-authenticated-user-id": user.id,
        "oai-authenticated-user-email": user.email,
      },
    });
  const ownerFileRes = await api(request(owner), env);
  assert.equal(await ownerFileRes.text(), "my solution");
  assert.match(
    ownerFileRes.headers.get("Content-Security-Policy") || "",
    /sandbox/,
  );
  assert.equal((await api(request(student), env)).status, 403);
});
test("cross-origin mutation is rejected", async () => {
  const { env } = await campus();
  const r = await api(
    new Request("https://campus.test/api/profile", {
      method: "POST",
      headers: {
        Origin: "https://attacker.test",
        "Content-Type": "application/json",
        "oai-authenticated-user-id": owner.id,
        "oai-authenticated-user-email": owner.email,
      },
      body: JSON.stringify({ name: "Changed" }),
    }),
    env,
  );
  assert.equal(r.status, 403);
});

test("custom domain and Azure SWA origins pass verifyOrigin and resolvePublicOrigin for OAuth, while evil origins and production header spoofing are rejected", async () => {
  const { env, call } = await campus();

  // Configure staff password so POST /api/auth/admin can be tested across origins
  await call(owner, "admin/password", {
    email: "head@arks.test",
    password: "head-admin-secure-password-123",
    name: "Head Admin",
    role: "admin",
  });

  for (const allowedOrigin of [
    "https://student-portal.arksglobalasia.cloud",
    "https://yellow-tree-0ceb4a400.3.azurestaticapps.net",
  ]) {
    const authRes = await api(
      new Request("https://internal-worker.test/api/auth/admin", {
        method: "POST",
        headers: {
          Origin: allowedOrigin,
          "X-Forwarded-Host": "student-portal.arksglobalasia.cloud",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          email: "head@arks.test",
          password: "head-admin-secure-password-123",
        }),
      }),
      env,
    );
    assert.equal(authRes.status, 200);
    const authBody = await authRes.json();
    assert.equal(authBody.ok, true);
    assert.equal(authBody.role, "admin");
  }

  // Evil origin rejected with 403 Invalid request origin.
  const evilRes = await api(
    new Request("https://student-portal.arksglobalasia.cloud/api/auth/admin", {
      method: "POST",
      headers: {
        Origin: "https://evil.example.com",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        email: "head@arks.test",
        password: "head-admin-secure-password-123",
      }),
    }),
    env,
  );
  assert.equal(evilRes.status, 403);
  assert.equal((await evilRes.json()).error, "Invalid request origin.");

  // Google OAuth start succeeds with both origins and X-Forwarded-Host
  env.GOOGLE_CLIENT_ID = "google-client-id";
  env.GOOGLE_CLIENT_SECRET = "google-client-secret";
  for (const allowedOrigin of [
    "https://student-portal.arksglobalasia.cloud",
    "https://yellow-tree-0ceb4a400.3.azurestaticapps.net",
  ]) {
    const oauthStart = await api(
      new Request(allowedOrigin + "/api/auth/google/start", {
        headers: {
          Origin: allowedOrigin,
          "X-Forwarded-Host": new URL(allowedOrigin).host,
          "X-Forwarded-Proto": "https",
        },
      }),
      env,
    );
    assert.equal(oauthStart.status, 302);
    assert.ok(
      oauthStart.headers
        .get("Location")
        .includes(
          encodeURIComponent(allowedOrigin + "/api/auth/google/callback"),
        ),
    );
  }

  // Production environment without LOCAL_DEV_OWNER rejects oai-authenticated-user-* headers
  const prodEnv = { ...env, LOCAL_DEV_OWNER: undefined };
  const spoofed = await api(
    new Request("https://student-portal.arksglobalasia.cloud/api/bootstrap", {
      headers: {
        "oai-authenticated-user-id": owner.id,
        "oai-authenticated-user-email": owner.email,
      },
    }),
    prodEnv,
  );
  assert.equal(spoofed.status, 401);
});

test("3-role RBAC allows trainer password sign-in and academic actions, and blocks trainer from payments, courses, passwords, and role changes", async () => {
  const { env, call } = await campus();
  const trainerUser = { id: "trainer1", email: "trainer@arks.test" };

  // Head/Admin sets password for trainer account
  const setPw = await call(owner, "admin/password", {
    email: trainerUser.email,
    password: "trainer-secure-password-2026",
    name: "Lead Trainer",
    role: "trainer",
  });
  assert.equal(setPw.status, 200);
  assert.equal(setPw.data.role, "trainer");

  // Trainer signs in via POST /api/auth/admin in production mode (no LOCAL_DEV_OWNER)
  const prodEnv = { ...env, LOCAL_DEV_OWNER: undefined };
  const loginRes = await api(
    new Request("https://student-portal.arksglobalasia.cloud/api/auth/admin", {
      method: "POST",
      headers: {
        Origin: "https://student-portal.arksglobalasia.cloud",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        email: trainerUser.email,
        password: "trainer-secure-password-2026",
      }),
    }),
    prodEnv,
  );
  assert.equal(loginRes.status, 200);
  const loginJson = await loginRes.json();
  assert.equal(loginJson.role, "trainer");
  const trainerCookie = loginRes.headers.get("set-cookie").split(";")[0];

  // Trainer session cookie works for /api/bootstrap and /api/admin/data in production mode
  const bootCookieRes = await api(
    new Request("https://student-portal.arksglobalasia.cloud/api/bootstrap", {
      headers: { cookie: trainerCookie },
    }),
    prodEnv,
  );
  assert.equal(bootCookieRes.status, 200);
  assert.equal((await bootCookieRes.json()).user.role, "trainer");

  assert.equal((await call(trainerUser, "admin/data")).status, 200);
  assert.equal((await call(trainerUser, "admin/data")).data.payments.length, 0);

  // Trainer can schedule session series, create/edit content, complete live sessions, review labs, reply to tickets, and bulk invite students
  const seriesRes = await call(trainerUser, "admin/sessions", {
    batch_id: "sandbox",
    title: "Evening Class {n}",
    dates: ["2026-11-25T16:00:00Z"],
    url: "https://meet.google.com/evening-class",
  });
  assert.equal(seriesRes.status, 200);

  const createdLive = await call(trainerUser, "admin/save", {
    entity: "content",
    values: {
      course_id: "devops",
      batch_id: "sandbox",
      kind: "live",
      title: "Kubernetes Deep Dive",
      topic: "Kubernetes",
      topic_order: 4,
      url: "https://meet.google.com/k8s-live",
      published: 1,
    },
  });
  assert.equal(createdLive.status, 200);

  const completed = await call(trainerUser, "admin/complete-session", {
    session_id: createdLive.data.id,
    recording_url: "https://drive.google.com/file/d/rec123456789/view",
    advance_covered: true,
  });
  assert.equal(completed.status, 200);
  assert.ok(completed.data.recording_id);
  const updatedBatch = await env.DB.prepare(
    "SELECT covered FROM batches WHERE id='sandbox'",
  ).first();
  assert.equal(updatedBatch.covered, 4);

  const bulk = await call(trainerUser, "admin/bulk-invite", {
    batch_id: "sandbox",
    fee: 50000,
    csv: "learner1@arks.test,Learner One\nlearner2@arks.test,Learner Two,60000",
  });
  assert.equal(bulk.status, 200);
  assert.equal(bulk.data.invited, 2);

  // Student submits lab and ticket; Trainer reviews lab and replies to ticket
  await call(student, "bootstrap");
  await call(owner, "admin/save", {
    entity: "invitations",
    values: { email: student.email, batch_id: "sandbox", fee: 50000 },
  });
  await call(student, "bootstrap");
  await call(student, "submissions", {
    batch_id: "sandbox",
    content_id: "lab-git",
    body: "kubectl apply -f deployment.yaml",
  });
  const subId = (await call(trainerUser, "admin/data")).data.submissions[0].id;
  assert.equal(
    (
      await call(trainerUser, "admin/review", {
        id: subId,
        status: "accepted",
        feedback: "Verified by Trainer.",
      })
    ).status,
    200,
  );
  const tkt = await call(student, "tickets", {
    batch_id: "sandbox",
    category: "academic",
    subject: "Pod crashloop",
    body: "Why is my pod restarting?",
  });
  assert.equal(
    (
      await call(trainerUser, "admin/reply", {
        id: tkt.data.id,
        reply: "Check container logs with kubectl logs --previous.",
        status: "resolved",
      })
    ).status,
    200,
  );

  // Record a payment as Head/Admin so we can verify trainer cannot record or delete payments
  const enrollment = (await call(student, "campus?batch=sandbox")).data
    .enrollment;
  assert.equal(
    (
      await call(owner, "admin/payment", {
        enrollment_id: enrollment.id,
        amount: 10000,
        reference: "HEAD-PAY-1",
        paid_at: "2026-11-20",
      })
    ).status,
    200,
  );
  const paymentRow = await env.DB.prepare("SELECT id FROM payments LIMIT 1").first();

  // Trainer is strictly blocked (403) from Head/Admin operations:
  // 1) /api/admin/payment
  assert.equal(
    (
      await call(trainerUser, "admin/payment", {
        enrollment_id: enrollment.id,
        amount: 5000,
        reference: "TRAINER-PAY-1",
        paid_at: "2026-11-21",
      })
    ).status,
    403,
  );
  // 2) /api/admin/role
  assert.equal(
    (
      await call(trainerUser, "admin/role", {
        id: student.id,
        role: "admin",
      })
    ).status,
    403,
  );
  // 3) /api/admin/password
  assert.equal(
    (
      await call(trainerUser, "admin/password", {
        email: "newstaff@arks.test",
        password: "very-long-secure-password-123",
        role: "trainer",
      })
    ).status,
    403,
  );
  // 4) /api/admin/access
  assert.equal(
    (
      await call(trainerUser, "admin/access", {
        user_id: student.id,
        active: false,
      })
    ).status,
    403,
  );
  // 5) Creating/modifying courses
  assert.equal(
    (
      await call(trainerUser, "admin/save", {
        entity: "courses",
        values: {
          title: "Unauthorized Course",
          description: "Desc",
          fee: 100,
          currency: "INR",
          syllabus: JSON.stringify([{ title: "T1", detail: "D1" }]),
        },
      })
    ).status,
    403,
  );
  // 6) Inviting admin/trainer roles
  assert.equal(
    (
      await call(trainerUser, "admin/save", {
        entity: "invitations",
        values: {
          email: "escalate@arks.test",
          batch_id: "sandbox",
          role: "admin",
          fee: 0,
        },
      })
    ).status,
    403,
  );
  // 7) Deleting courses or payments
  assert.equal(
    (
      await call(trainerUser, "admin/delete", {
        entity: "courses",
        id: "devops",
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await call(trainerUser, "admin/delete", {
        entity: "payments",
        id: paymentRow.id,
      })
    ).status,
    403,
  );
});

test("test save preserves batch_id/source_ids/ai_generated, supports image resources, threaded tickets, grade override, retake and delete", async () => {
  const { env, call } = await campus();
  await env.DB.prepare(
    "INSERT INTO tests (id,course_id,title,kind,topic_order,duration,batch_id,source_ids,ai_generated,questions,published) VALUES ('ai-quiz','devops','AI Daily','daily',1,30,'sandbox','[\"notes-git\"]',1,?,0)",
  )
    .bind(
      JSON.stringify([
        {
          prompt: "What does git status show?",
          options: ["Working tree status", "Remote branches"],
          answer: 0,
          explanation: "Shows working tree status.",
        },
      ]),
    )
    .run();

  const savedTest = await call(owner, "admin/save", {
    entity: "tests",
    values: {
      id: "ai-quiz",
      course_id: "devops",
      title: "AI Daily (Published)",
      kind: "daily",
      topic_order: 1,
      duration: 30,
      published: 1,
      questions: JSON.stringify([
        {
          prompt: "What does git status show?",
          options: ["Working tree status", "Remote branches"],
          answer: 0,
          explanation: "Shows working tree status.",
        },
      ]),
    },
  });
  assert.equal(savedTest.status, 200);
  const row = await env.DB.prepare("SELECT * FROM tests WHERE id='ai-quiz'").first();
  assert.equal(row.batch_id, "sandbox");
  assert.equal(row.ai_generated, 1);
  assert.equal(row.source_ids, '["notes-git"]');

  // Image content creation & self-completion
  const imgContent = await call(owner, "admin/save", {
    entity: "content",
    values: {
      course_id: "devops",
      batch_id: "sandbox",
      kind: "image",
      title: "VPC Architecture Diagram",
      topic: "Networking",
      topic_order: 1,
      published: 1,
    },
  });
  assert.equal(imgContent.status, 200);
  assert.equal(
    (
      await call(owner, "complete", {
        batch_id: "sandbox",
        content_id: imgContent.data.id,
        complete: true,
      })
    ).status,
    200,
  );

  // Start, submit, manual grade override, and grant retake
  const started = await call(owner, "tests/start", {
    batch_id: "sandbox",
    test_id: "ai-quiz",
  });
  await call(owner, "tests/submit", {
    attempt_id: started.data.id,
    answers: [1],
  });
  assert.equal(
    (
      await call(owner, "admin/attempt-action", {
        attempt_id: started.data.id,
        mode: "grade",
        score: 88,
      })
    ).status,
    200,
  );
  assert.equal((await call(owner, "results/" + started.data.id)).data.score, 88);

  assert.equal(
    (
      await call(owner, "admin/attempt-action", {
        attempt_id: started.data.id,
        mode: "reset",
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await call(owner, "tests/start", {
        batch_id: "sandbox",
        test_id: "ai-quiz",
      })
    ).status,
    200,
  );

  // Threaded tickets with category
  const createdTicket = await call(owner, "tickets", {
    batch_id: "sandbox",
    category: "lab",
    subject: "Docker volume permission",
    body: "Container cannot write to bind mount.",
  });
  assert.equal(createdTicket.status, 200);
  await call(owner, "admin/reply", {
    id: createdTicket.data.id,
    reply: "Check UID/GID mapping or :Z flag.",
    status: "open",
  });
  await call(owner, "tickets", {
    ticket_id: createdTicket.data.id,
    body: "That fixed it, thank you!",
  });
  const ticketRow = await env.DB.prepare("SELECT * FROM tickets WHERE id=?")
    .bind(createdTicket.data.id)
    .first();
  assert.equal(ticketRow.category, "lab");
  assert.equal(JSON.parse(ticketRow.messages).length, 3);

  // Safe entity deletion
  assert.equal(
    (
      await call(owner, "admin/delete", {
        entity: "content",
        id: imgContent.data.id,
      })
    ).status,
    200,
  );
});

test("Azure SWA Managed Function gateway translates SQLite to PostgreSQL, handles x-ms-original-url and APP_ORIGIN, and maps responses", async () => {
  const {
    default: gateway,
    translateSqliteToPg,
    buildFetchRequest,
    PG_SCHEMA_MIGRATIONS,
  } = await import("../server/swa-gateway.js");

  const require = createRequire(import.meta.url);
  const cjsGateway = require("../api/gateway/index.js");
  assert.equal(typeof cjsGateway, "function");

  // 1. Verify SQL translator handles INSERT OR IGNORE and ? placeholders outside single quotes
  assert.equal(
    translateSqliteToPg(
      "INSERT OR IGNORE INTO settings (key,value) VALUES ('owner',?)",
    ),
    "INSERT INTO settings (key,value) VALUES ('owner',$1) ON CONFLICT DO NOTHING",
  );
  assert.equal(
    translateSqliteToPg(
      "SELECT * FROM content WHERE title='What is Git?' AND course_id=? AND (batch_id IS NULL OR batch_id=?)",
    ),
    "SELECT * FROM content WHERE title='What is Git?' AND course_id=$1 AND (batch_id IS NULL OR batch_id=$2)",
  );
  assert.equal(
    translateSqliteToPg(
      "INSERT INTO admin_credentials VALUES (?,?,?) ON CONFLICT(user_id) DO UPDATE SET salt=excluded.salt,password_hash=excluded.password_hash",
    ),
    "INSERT INTO admin_credentials VALUES ($1,$2,$3) ON CONFLICT(user_id) DO UPDATE SET salt=excluded.salt,password_hash=excluded.password_hash",
  );
  assert.ok(PG_SCHEMA_MIGRATIONS.length >= 21);

  // 2. Verify buildFetchRequest preserves x-ms-original-url origin, segments, and query string
  const fetchReq = buildFetchRequest(
    {
      method: "GET",
      headers: {
        "x-ms-original-url":
          "https://student-portal.arksglobalasia.cloud/api/campus?batch=sandbox",
        host: "internal-functions-host.azurewebsites.net",
      },
      query: { batch: "sandbox" },
    },
    { bindingData: { segments: "campus" } },
  );
  assert.equal(
    fetchReq.url,
    "https://student-portal.arksglobalasia.cloud/api/campus?batch=sandbox",
  );

  // 3. Verify full gateway invocation for /api/auth/config and /api/auth/admin with APP_ORIGIN and x-ms-original-url (including CommonJS require("../api/gateway/index.js"))
  const { env, call } = await campus();
  await call(owner, "admin/password", {
    email: "swa-head@arks.test",
    password: "swa-head-secure-password-2026",
    name: "SWA Head Admin",
    role: "admin",
  });

  const configCtx = {
    bindingData: { segments: "auth/config" },
    log: { error: () => {} },
  };
  await cjsGateway(
    configCtx,
    {
      method: "GET",
      headers: {
        "x-ms-original-url":
          "https://student-portal.arksglobalasia.cloud/api/auth/config",
        host: "internal-swa.azurewebsites.net",
      },
    },
    {
      ...env,
      GOOGLE_CLIENT_ID: "gid",
      GOOGLE_CLIENT_SECRET: "gsecret",
      APP_ORIGIN: "https://student-portal.arksglobalasia.cloud",
    },
  );
  assert.equal(configCtx.res.status, 200);
  const cfgJson = JSON.parse(String(configCtx.res.body));
  assert.equal(cfgJson.google_ready, true);
  assert.equal(
    cfgJson.public_origin,
    "https://student-portal.arksglobalasia.cloud",
  );

  const loginCtx = {
    bindingData: { segments: "auth/admin" },
    log: { error: () => {} },
  };
  await gateway(
    loginCtx,
    {
      method: "POST",
      headers: {
        "x-ms-original-url":
          "https://student-portal.arksglobalasia.cloud/api/auth/admin",
        Origin: "https://student-portal.arksglobalasia.cloud",
        "Content-Type": "application/json",
      },
      rawBody: JSON.stringify({
        email: "swa-head@arks.test",
        password: "swa-head-secure-password-2026",
      }),
    },
    {
      ...env,
      LOCAL_DEV_OWNER: undefined,
      APP_ORIGIN: "https://student-portal.arksglobalasia.cloud",
    },
  );
  assert.equal(loginCtx.res.status, 200);
  const loginBody = JSON.parse(String(loginCtx.res.body));
  assert.equal(loginBody.ok, true);
  assert.equal(loginBody.role, "admin");
  assert.match(String(loginCtx.res.headers["Set-Cookie"] || ""), /arks_session=/);
});

test("campus content includes file_name and file_mime, and /api/files serves PDF/image/SVG/PPTX with proper inline/attachment headers", async () => {
  const { env, call } = await campus();
  async function upload(name, body, type) {
    const form = new FormData();
    form.set("file", new File([body], name, { type }));
    const res = await api(
      new Request("https://campus.test/api/upload", {
        method: "POST",
        headers: {
          "oai-authenticated-user-id": owner.id,
          "oai-authenticated-user-email": owner.email,
        },
        body: form,
      }),
      env,
    );
    assert.equal(res.status, 200);
    return await res.json();
  }

  const pdfFile = await upload("k8s-slides.pdf", "%PDF-1.4", "application/pdf");
  const pngFile = await upload("arch-diagram.png", "pngbytes", "image/png");
  const svgFile = await upload(
    "flow.svg",
    "<svg xmlns='http://www.w3.org/2000/svg'></svg>",
    "image/svg+xml",
  );
  const pptxFile = await upload(
    "deck.pptx",
    "pptxbytes",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  );

  await call(owner, "admin/save", {
    entity: "content",
    values: {
      course_id: "devops",
      batch_id: "sandbox",
      kind: "slides",
      title: "Kubernetes Slides",
      topic: "Kubernetes",
      topic_order: 2,
      file_id: pdfFile.id,
      published: 1,
    },
  });

  const campusRes = await call(owner, "campus?batch=sandbox");
  const slideRow = campusRes.data.content.find(
    (c) => c.title === "Kubernetes Slides",
  );
  assert.ok(slideRow);
  assert.equal(slideRow.file_name, "k8s-slides.pdf");
  assert.equal(slideRow.file_mime, "application/pdf");

  const fetchFile = (fid, query = "") =>
    api(
      new Request(`https://campus.test/api/files/${fid}${query}`, {
        headers: {
          "oai-authenticated-user-id": owner.id,
          "oai-authenticated-user-email": owner.email,
        },
      }),
      env,
    );

  // Inline PDF: application/pdf, inline, NO sandbox in CSP, has frame-ancestors 'self'
  const pdfInline = await fetchFile(pdfFile.id, "?inline=1");
  assert.equal(pdfInline.status, 200);
  assert.equal(pdfInline.headers.get("Content-Type"), "application/pdf");
  assert.match(pdfInline.headers.get("Content-Disposition") || "", /^inline;/);
  const pdfCsp = pdfInline.headers.get("Content-Security-Policy") || "";
  assert.doesNotMatch(pdfCsp, /sandbox/);
  assert.match(pdfCsp, /frame-ancestors 'self'/);

  // Download PDF (no inline): attachment
  const pdfDownload = await fetchFile(pdfFile.id);
  assert.match(
    pdfDownload.headers.get("Content-Disposition") || "",
    /^attachment;/,
  );

  // Inline PNG: image/png, inline
  const pngInline = await fetchFile(pngFile.id, "?inline=1");
  assert.equal(pngInline.headers.get("Content-Type"), "image/png");
  assert.match(pngInline.headers.get("Content-Disposition") || "", /^inline;/);

  // Inline SVG: image/svg+xml, inline, MUST keep sandbox CSP
  const svgInline = await fetchFile(svgFile.id, "?inline=1");
  assert.equal(svgInline.headers.get("Content-Type"), "image/svg+xml");
  assert.match(svgInline.headers.get("Content-Disposition") || "", /^inline;/);
  assert.match(
    svgInline.headers.get("Content-Security-Policy") || "",
    /sandbox/,
  );

  // PPTX: proper presentation MIME and attachment disposition
  const pptxRes = await fetchFile(pptxFile.id);
  assert.equal(
    pptxRes.headers.get("Content-Type"),
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  );
  assert.match(pptxRes.headers.get("Content-Disposition") || "", /^attachment;/);
});

test("POST /api/admin/users enforces RBAC, creates student/trainer/admin with optional staff password, and rejects duplicate emails", async () => {
  const { env, call } = await campus();

  // Head/Admin creates a student (no batch required)
  const stuRes = await call(owner, "admin/users", {
    name: "Aarav Verma",
    email: "Aarav.Verma@arks.test",
    phone: "+91-9876543210",
    role: "student",
  });
  assert.equal(stuRes.status, 200);
  assert.equal(stuRes.data.ok, true);
  assert.equal(stuRes.data.role, "student");
  const stuRow = await env.DB.prepare("SELECT * FROM users WHERE id=?")
    .bind(stuRes.data.id)
    .first();
  assert.equal(stuRow.email, "aarav.verma@arks.test");
  assert.equal(stuRow.role, "student");
  assert.equal(stuRow.active, 1);
  assert.equal(stuRow.onboarded, 0);

  // Duplicate email returns 409
  const dupRes = await call(owner, "admin/users", {
    name: "Aarav Duplicate",
    email: "aarav.verma@arks.test",
    role: "student",
  });
  assert.equal(dupRes.status, 409);

  // Head/Admin creates a trainer with password for immediate sign-in
  const trRes = await call(owner, "admin/users", {
    name: "Priya Nair",
    email: "priya.trainer@arks.test",
    phone: "9988776655",
    role: "trainer",
    password: "priya-trainer-secure-pass-2026",
  });
  assert.equal(trRes.status, 200);
  assert.equal(trRes.data.role, "trainer");

  // Trainer can sign in immediately via /api/auth/admin
  const prodEnv = { ...env, LOCAL_DEV_OWNER: undefined };
  const loginRes = await api(
    new Request("https://student-portal.arksglobalasia.cloud/api/auth/admin", {
      method: "POST",
      headers: {
        Origin: "https://student-portal.arksglobalasia.cloud",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        email: "priya.trainer@arks.test",
        password: "priya-trainer-secure-pass-2026",
      }),
    }),
    prodEnv,
  );
  assert.equal(loginRes.status, 200);
  assert.equal((await loginRes.json()).role, "trainer");

  // Head/Admin creates another admin
  const admRes = await call(owner, "admin/users", {
    name: "Vikram Head",
    email: "vikram.admin@arks.test",
    role: "admin",
  });
  assert.equal(admRes.status, 200);
  assert.equal(admRes.data.role, "admin");

  // Trainer can create a student (200), but is blocked (403) from creating trainer or admin
  const trainerActor = { id: trRes.data.id, email: "priya.trainer@arks.test" };
  const trCreateStu = await call(trainerActor, "admin/users", {
    name: "Diya Patel",
    email: "diya.patel@arks.test",
    role: "student",
  });
  assert.equal(trCreateStu.status, 200);

  assert.equal(
    (
      await call(trainerActor, "admin/users", {
        name: "Unauthorized Trainer",
        email: "unauth.tr@arks.test",
        role: "trainer",
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await call(trainerActor, "admin/users", {
        name: "Unauthorized Admin",
        email: "unauth.adm@arks.test",
        role: "admin",
      })
    ).status,
    403,
  );

  // Student is blocked (403) from creating users
  assert.equal(
    (
      await call(student, "admin/users", {
        name: "Blocked User",
        email: "blocked@arks.test",
        role: "student",
      })
    ).status,
    403,
  );
});

test("POST /api/admin/group-members adds already-created users to a Batch Group, auto-enrolls them with the tagged course's immutable fee, removes members, and blocks students", async () => {
  const { env, call } = await campus();

  // Create a course with an immutable fee of 250000 and tag it to a new batch
  const paidCourse = await call(owner, "admin/save", {
    entity: "courses",
    values: {
      title: "Production DevOps & Kubernetes",
      description: "Full DevOps curriculum",
      fee: 250000,
      currency: "INR",
      syllabus: JSON.stringify([{ title: "K8s", detail: "Pods & Services" }]),
    },
  });
  assert.equal(paidCourse.status, 200);
  await env.DB.prepare("DELETE FROM enrollments WHERE batch_id='sandbox'").run();
  await call(owner, "admin/batch-course", {
    batch_id: "sandbox",
    course_id: paidCourse.data.id,
  });

  // Create two students first
  const s1 = await call(owner, "admin/users", {
    name: "Student One",
    email: "s1@arks.test",
    role: "student",
  });
  const s2 = await call(owner, "admin/users", {
    name: "Student Two",
    email: "s2@arks.test",
    role: "student",
  });
  assert.equal(s1.status, 200);
  assert.equal(s2.status, 200);

  // Create an empty Batch Group for sandbox
  const grp = await call(owner, "admin/group", {
    batch_id: "sandbox",
    name: "Sandbox Cohort A",
    members: "",
  });
  assert.equal(grp.status, 200);
  const groupId = grp.data.id;

  // Add both already-created students by user_ids (fee is strictly derived from tagged course)
  const addRes = await call(owner, "admin/group-members", {
    group_id: groupId,
    action: "add",
    user_ids: [s1.data.id, s2.data.id],
  });
  assert.equal(addRes.status, 200);
  assert.equal(addRes.data.ok, true);
  assert.equal(addRes.data.count, 2);

  // Verify group_members, enrollments, and invitations
  const gmRows = (
    await env.DB.prepare(
      "SELECT email FROM group_members WHERE group_id=? ORDER BY email",
    )
      .bind(groupId)
      .all()
  ).results;
  assert.deepEqual(
    gmRows.map((r) => r.email),
    ["s1@arks.test", "s2@arks.test"],
  );

  const enr1 = await env.DB.prepare(
    "SELECT * FROM enrollments WHERE user_id=? AND batch_id='sandbox'",
  )
    .bind(s1.data.id)
    .first();
  assert.ok(enr1, "Expected Student One to be auto-enrolled in sandbox");
  assert.equal(enr1.fee, 250000);

  const inv1 = await env.DB.prepare(
    "SELECT * FROM invitations WHERE email='s1@arks.test' AND batch_id='sandbox'",
  ).first();
  assert.ok(inv1, "Expected invitation row for Google OAuth recognition");

  // Remove Student Two from the Batch Group
  const remRes = await call(owner, "admin/group-members", {
    group_id: groupId,
    action: "remove",
    emails: ["s2@arks.test"],
  });
  assert.equal(remRes.status, 200);
  assert.equal(remRes.data.count, 1);

  const gmAfter = (
    await env.DB.prepare("SELECT email FROM group_members WHERE group_id=?")
      .bind(groupId)
      .all()
  ).results;
  assert.deepEqual(
    gmAfter.map((r) => r.email),
    ["s1@arks.test"],
  );

  // Student is blocked (403)
  assert.equal(
    (
      await call(student, "admin/group-members", {
        group_id: groupId,
        action: "add",
        user_ids: [s2.data.id],
      })
    ).status,
    403,
  );

  // Unknown group returns 404
  assert.equal(
    (
      await call(owner, "admin/group-members", {
        group_id: "non-existent-group",
        action: "add",
        user_ids: [s1.data.id],
      })
    ).status,
    404,
  );
});

test("POST /api/admin/group-members creates new_students as student role and enrolls them atomically with the batch course's immutable fee", async () => {
  const { env, call } = await campus();

  const paidCourse = await call(owner, "admin/save", {
    entity: "courses",
    values: {
      title: "Cloud Native Bootcamp",
      description: "Cloud Native",
      fee: 300000,
      currency: "INR",
      syllabus: JSON.stringify([{ title: "Cloud", detail: "VPC & IAM" }]),
    },
  });
  await env.DB.prepare("DELETE FROM enrollments WHERE batch_id='sandbox'").run();
  await call(owner, "admin/batch-course", {
    batch_id: "sandbox",
    course_id: paidCourse.data.id,
  });

  const grp = await call(owner, "admin/group", {
    batch_id: "sandbox",
    name: "New Student Intake Group",
    members: "",
  });
  assert.equal(grp.status, 200);
  assert.equal(grp.data.ok, true);
  const groupId = grp.data.id;

  const res = await call(owner, "admin/group-members", {
    group_id: groupId,
    action: "add",
    new_students: [
      {
        name: "Priya Nair",
        email: "PRIYA.NAIR@arks.test",
        phone: "+91 90000 11111",
        role: "admin", // Must be ignored — always created as student
      },
      {
        email: "dev.learner@arks.test",
      },
    ],
  });
  assert.equal(res.status, 200);
  assert.equal(res.data.ok, true);
  assert.equal(res.data.count, 2);

  const priya = await env.DB.prepare(
    "SELECT * FROM users WHERE lower(email)='priya.nair@arks.test'",
  ).first();
  assert.ok(priya, "Expected Priya user to be auto-created");
  assert.equal(priya.role, "student");
  assert.equal(priya.name, "Priya Nair");
  assert.equal(priya.phone, "+91 90000 11111");
  assert.equal(priya.active, 1);
  assert.equal(priya.onboarded, 0);

  const devUser = await env.DB.prepare(
    "SELECT * FROM users WHERE lower(email)='dev.learner@arks.test'",
  ).first();
  assert.ok(devUser, "Expected dev.learner user to be auto-created");
  assert.equal(devUser.role, "student");
  assert.equal(devUser.name, "dev.learner");

  const gmRows = (
    await env.DB.prepare(
      "SELECT email FROM group_members WHERE group_id=? ORDER BY email",
    )
      .bind(groupId)
      .all()
  ).results;
  assert.deepEqual(
    gmRows.map((r) => r.email),
    ["dev.learner@arks.test", "priya.nair@arks.test"],
  );

  const enr = await env.DB.prepare(
    "SELECT * FROM enrollments WHERE user_id=? AND batch_id='sandbox'",
  )
    .bind(priya.id)
    .first();
  assert.ok(enr, "Expected Priya to be auto-enrolled");
  assert.equal(enr.fee, 300000);

  const inv = await env.DB.prepare(
    "SELECT * FROM invitations WHERE email='priya.nair@arks.test' AND batch_id='sandbox'",
  ).first();
  assert.ok(inv, "Expected invitation row for Priya");
});

test("POST /api/admin/group creates a new group with existing user_ids, new_students, and members in one atomic call using the batch course's immutable fee", async () => {
  const { env, call } = await campus();

  const paidCourse = await call(owner, "admin/save", {
    entity: "courses",
    values: {
      title: "Platform Engineering Bootcamp",
      description: "Platform Engineering",
      fee: 450000,
      currency: "INR",
      syllabus: JSON.stringify([{ title: "Platform", detail: "IDP & GitOps" }]),
    },
  });
  await env.DB.prepare("DELETE FROM enrollments WHERE batch_id='sandbox'").run();
  await call(owner, "admin/batch-course", {
    batch_id: "sandbox",
    course_id: paidCourse.data.id,
  });

  const existing = await call(owner, "admin/users", {
    name: "Existing Student",
    email: "existing.stu@arks.test",
    role: "student",
  });
  assert.equal(existing.status, 200);

  const grp = await call(owner, "admin/group", {
    batch_id: "sandbox",
    name: "All-in-One Cohort",
    user_ids: [existing.data.id],
    new_students: [
      {
        name: "Kabir Verma",
        email: "kabir.verma@arks.test",
        phone: "+91 98888 77777",
        role: "trainer", // Must be ignored
      },
    ],
    members: "invited.only@arks.test",
  });
  assert.equal(grp.status, 200);
  assert.equal(grp.data.ok, true);
  assert.equal(grp.data.count, 3);
  assert.ok(grp.data.id);

  const gmRows = (
    await env.DB.prepare(
      "SELECT email FROM group_members WHERE group_id=? ORDER BY email",
    )
      .bind(grp.data.id)
      .all()
  ).results;
  assert.deepEqual(
    gmRows.map((r) => r.email),
    [
      "existing.stu@arks.test",
      "invited.only@arks.test",
      "kabir.verma@arks.test",
    ],
  );

  const kabir = await env.DB.prepare(
    "SELECT * FROM users WHERE lower(email)='kabir.verma@arks.test'",
  ).first();
  assert.ok(kabir, "Expected Kabir to be auto-created");
  assert.equal(kabir.role, "student");
  assert.equal(kabir.name, "Kabir Verma");

  const enrExisting = await env.DB.prepare(
    "SELECT * FROM enrollments WHERE user_id=? AND batch_id='sandbox'",
  )
    .bind(existing.data.id)
    .first();
  assert.ok(enrExisting, "Expected existing student to be enrolled");
  assert.equal(enrExisting.fee, 450000);

  const enrKabir = await env.DB.prepare(
    "SELECT * FROM enrollments WHERE user_id=? AND batch_id='sandbox'",
  )
    .bind(kabir.id)
    .first();
  assert.ok(enrKabir, "Expected Kabir to be enrolled");
  assert.equal(enrKabir.fee, 450000);

  const invInvited = await env.DB.prepare(
    "SELECT * FROM invitations WHERE email='invited.only@arks.test' AND batch_id='sandbox'",
  ).first();
  assert.ok(invInvited, "Expected invitation row for invited.only@arks.test");
});

test("5-Tab Central Management rules: Course fee immutability, permanent user deletion, optional course at batch creation, course lock after enrollment, trainer assignment & isolation", async () => {
  const { env, call } = await campus();

  // 1. Course creation & strict fee/currency immutability on update
  const c2 = await call(owner, "admin/save", {
    entity: "courses",
    values: {
      title: "Azure Cloud Engineering & Kubernetes",
      description: "Production AKS and Azure DevOps.",
      fee: 450000,
      currency: "INR",
      syllabus: JSON.stringify([
        { title: "Azure Foundations", detail: "VNets, IAM, and ARM/Bicep" },
      ]),
    },
  });
  assert.equal(c2.status, 200);
  const newCourseId = c2.data.id;

  // Updating title/syllabus with the SAME fee succeeds
  const sameFeeUpdate = await call(owner, "admin/save", {
    entity: "courses",
    values: {
      id: newCourseId,
      title: "Azure Cloud Engineering & Kubernetes (Updated Syllabus)",
      description: "Updated description.",
      fee: 450000,
      currency: "INR",
      syllabus: JSON.stringify([
        { title: "Azure Foundations", detail: "VNets, IAM, and ARM/Bicep" },
        { title: "AKS Production", detail: "Ingress, Helm, and GitOps" },
      ]),
    },
  });
  assert.equal(sameFeeUpdate.status, 200);

  // Attempting to modify course fee fails with 400
  const feeChangeAttempt = await call(owner, "admin/save", {
    entity: "courses",
    values: {
      id: newCourseId,
      title: "Azure Cloud Engineering & Kubernetes",
      description: "Try changing fee",
      fee: 500000,
      currency: "INR",
      syllabus: JSON.stringify([
        { title: "Azure Foundations", detail: "VNets, IAM, and ARM/Bicep" },
      ]),
    },
  });
  assert.equal(feeChangeAttempt.status, 400);
  assert.match(feeChangeAttempt.data.error, /Course fee is immutable after creation/);

  // Attempting to modify currency fails with 400
  const curChangeAttempt = await call(owner, "admin/save", {
    entity: "courses",
    values: {
      id: newCourseId,
      title: "Azure Cloud Engineering & Kubernetes",
      description: "Try changing currency",
      fee: 450000,
      currency: "USD",
      syllabus: JSON.stringify([
        { title: "Azure Foundations", detail: "VNets, IAM, and ARM/Bicep" },
      ]),
    },
  });
  assert.equal(curChangeAttempt.status, 400);
  assert.match(curChangeAttempt.data.error, /Course currency is immutable after creation/);

  // 2. Create Batch / Group without a course (defaults to 'unassigned'), then tag course, then enroll student -> locks course
  const unassignedBatch = await call(owner, "admin/save", {
    entity: "batches",
    values: {
      name: "Morning Cohort — Pending Course",
      start_date: "2026-12-01",
      end_date: "2027-03-01",
      timezone: "Asia/Kolkata",
      course_id: "",
      covered: 1,
      status: "active",
    },
  });
  assert.equal(unassignedBatch.status, 200);
  const bId = unassignedBatch.data.id;
  const bRow0 = await env.DB.prepare("SELECT course_id FROM batches WHERE id=?").bind(bId).first();
  assert.equal(bRow0.course_id, "unassigned");

  // Tag course to unassigned batch via POST /api/admin/batch-course
  const tagRes = await call(owner, "admin/batch-course", {
    batch_id: bId,
    course_id: newCourseId,
  });
  assert.equal(tagRes.status, 200);
  assert.equal(tagRes.data.course_id, newCourseId);
  assert.equal(tagRes.data.fee, 450000);

  // Enroll a student via POST /api/admin/group-members passing batch_id directly (Unified Batch / Group)
  const stu = await call(owner, "admin/users", {
    name: "Ananya Rao",
    email: "ananya.rao@arks.test",
    role: "student",
  });
  assert.equal(stu.status, 200);

  const addStuRes = await call(owner, "admin/group-members", {
    batch_id: bId,
    action: "add",
    user_ids: [stu.data.id],
  });
  assert.equal(addStuRes.status, 200);

  // Verify student automatically inherited the tagged course's immutable fee (450000)
  const stuEnr = await env.DB.prepare(
    "SELECT * FROM enrollments WHERE user_id=? AND batch_id=?",
  )
    .bind(stu.data.id, bId)
    .first();
  assert.ok(stuEnr);
  assert.equal(stuEnr.fee, 450000);

  // Attempting to change the batch's course to 'devops' while a student is enrolled fails with 400
  const lockedCourseRes = await call(owner, "admin/batch-course", {
    batch_id: bId,
    course_id: "devops",
  });
  assert.equal(lockedCourseRes.status, 400);
  assert.match(lockedCourseRes.data.error, /Course is locked because students are already enrolled/);

  // 3. Assign Trainer to batch & verify Trainer Isolation
  const trA = await call(owner, "admin/users", {
    name: "Trainer Alpha",
    email: "trainer.alpha@arks.test",
    role: "trainer",
  });
  const trB = await call(owner, "admin/users", {
    name: "Trainer Beta",
    email: "trainer.beta@arks.test",
    role: "trainer",
  });
  assert.equal(trA.status, 200);
  assert.equal(trB.status, 200);

  // Assign Trainer Alpha to bId and Trainer Beta to sandbox
  const assignTrA = await call(owner, "admin/batch-trainer", {
    batch_id: bId,
    trainer_id: trA.data.id,
    drive_folder: "Alpha Cohort Drive Folder",
  });
  assert.equal(assignTrA.status, 200);

  const assignTrB = await call(owner, "admin/batch-trainer", {
    batch_id: "sandbox",
    trainer_id: trB.data.id,
  });
  assert.equal(assignTrB.status, 200);

  const actorA = { id: trA.data.id, email: "trainer.alpha@arks.test" };
  const actorB = { id: trB.data.id, email: "trainer.beta@arks.test" };

  // Trainer Alpha only sees bId in /api/bootstrap and /api/admin/data
  const bootA = await call(actorA, "bootstrap");
  assert.equal(bootA.status, 200);
  assert.deepEqual(
    bootA.data.batches.map((b) => b.id),
    [bId],
  );
  const adminDataA = await call(actorA, "admin/data");
  assert.equal(adminDataA.status, 200);
  assert.deepEqual(
    adminDataA.data.batches.map((b) => b.id),
    [bId],
  );

  // Trainer Alpha gets 403 when trying to manage Trainer Beta's batch ('sandbox')
  const crossBatchAttempt = await call(actorA, "admin/group-members", {
    batch_id: "sandbox",
    action: "add",
    user_ids: [stu.data.id],
  });
  assert.equal(crossBatchAttempt.status, 403);
  assert.match(crossBatchAttempt.data.error, /not assigned as trainer/);

  // Trainer Beta only sees 'sandbox'
  const bootB = await call(actorB, "bootstrap");
  assert.deepEqual(
    bootB.data.batches.map((b) => b.id),
    ["sandbox"],
  );

  // 4. Permanent user deletion (POST /api/admin/delete with entity: "users")
  // Self/owner deletion blocked
  assert.equal(
    (await call(owner, "admin/delete", { entity: "users", id: owner.id })).status,
    400,
  );
  // Trainer blocked from deleting users
  assert.equal(
    (await call(actorA, "admin/delete", { entity: "users", id: stu.data.id })).status,
    403,
  );
  // Head/Admin permanently deletes student and all dependent records
  const delStuRes = await call(owner, "admin/delete", {
    entity: "users",
    id: stu.data.id,
  });
  assert.equal(delStuRes.status, 200);
  assert.equal(
    await env.DB.prepare("SELECT id FROM users WHERE id=?").bind(stu.data.id).first(),
    null,
  );
  assert.equal(
    await env.DB.prepare("SELECT id FROM enrollments WHERE user_id=?").bind(stu.data.id).first(),
    null,
  );
});

test("syncEnrollmentFeesToCourse syncs 0-fee student enrollments to the tagged Course immutable fee (₹15,000), purgeTestSandboxBatchIfRealBatchExists removes sandbox, and parse-course-sop extracts Weekly & Daily Goals with flexible batch dates", async () => {
  const { env, call } = await campus();

  // 1. Create DevOps course with ₹15,000 fee (1500000 paise) and real batch "DevOps (Azure) - 01-11/26" with flexible empty end_date
  const devopsCourse = await call(owner, "admin/save", {
    entity: "courses",
    values: {
      title: "DevOps",
      description: "Production Azure DevOps & Kubernetes Bootcamp",
      fee: 1500000,
      currency: "INR",
      syllabus: JSON.stringify([
        { title: "Day 1 — DevOps & Git", detail: "Weekly Goal: Foundations | Daily Goal: Git branching" },
      ]),
    },
  });
  assert.equal(devopsCourse.status, 200);
  const courseId = devopsCourse.data.id;

  const realBatch = await call(owner, "admin/save", {
    entity: "batches",
    values: {
      name: "DevOps (Azure) - 01-11/26",
      course_id: courseId,
      start_date: "2026-11-01",
      end_date: "", // Flexible open end date allowed!
      timezone: "Asia/Kolkata",
      covered: 1,
      status: "active",
    },
  });
  assert.equal(realBatch.status, 200);
  const realBatchId = realBatch.data.id;

  // Verify Starter batch · self-paced (sandbox) is automatically purged on next admin/data or bootstrap call
  const adminDataAfterRealBatch = await call(owner, "admin/data");
  assert.equal(adminDataAfterRealBatch.status, 200);
  assert.equal(
    adminDataAfterRealBatch.data.batches.some((b) => b.id === "sandbox"),
    false,
    "Expected Starter batch · self-paced (sandbox) to be purged once a real batch exists",
  );

  // 2. Simulate legacy enrollments with fee=0 for Sandhya Gogula & Manohar Pillimitla in DevOps (Azure) - 01-11/26
  const sandhya = await call(owner, "admin/users", {
    name: "Sandhya Gogula",
    email: "sandhyagogula703@gmail.com",
    role: "student",
  });
  const manohar = await call(owner, "admin/users", {
    name: "Manohar Pillimitla",
    email: "manoharpillimitla@gmail.com",
    role: "student",
  });
  assert.equal(sandhya.status, 200);
  assert.equal(manohar.status, 200);

  await env.DB.prepare(
    "INSERT INTO enrollments (id,user_id,batch_id,fee,created) VALUES ('enr-sandhya',?,?,0,'2026-11-01T00:00:00Z')",
  )
    .bind(sandhya.data.id, realBatchId)
    .run();
  await env.DB.prepare(
    "INSERT INTO enrollments (id,user_id,batch_id,fee,created) VALUES ('enr-manohar',?,?,0,'2026-11-01T00:00:00Z')",
  )
    .bind(manohar.data.id, realBatchId)
    .run();

  // Calling POST /api/admin/payment or GET /api/admin/data automatically syncs fee from 0 -> 1500000 (₹15,000)
  const paySandhya = await call(owner, "admin/payment", {
    enrollment_id: "enr-sandhya",
    amount: 500000,
    reference: "UPI-SANDHYA-001",
    paid_at: "2026-11-29",
  });
  assert.equal(paySandhya.status, 200);

  const syncedRows = (
    await env.DB.prepare(
      "SELECT id,fee FROM enrollments WHERE id IN ('enr-sandhya','enr-manohar') ORDER BY id",
    ).all()
  ).results;
  assert.deepEqual(syncedRows, [
    { id: "enr-manohar", fee: 1500000 },
    { id: "enr-sandhya", fee: 1500000 },
  ]);

  // 3. Batch schedule deviation: updating start_date, end_date, and status='extended' while students are enrolled succeeds
  const extendedRes = await call(owner, "admin/save", {
    entity: "batches",
    values: {
      id: realBatchId,
      name: "DevOps (Azure) - 01-11/26",
      course_id: courseId,
      start_date: "2026-11-05",
      end_date: "2027-02-28",
      timezone: "Asia/Kolkata",
      covered: 2,
      status: "extended",
    },
  });
  assert.equal(extendedRes.status, 200);
  const updatedBatchRow = await env.DB.prepare(
    "SELECT start_date,end_date,status FROM batches WHERE id=?",
  )
    .bind(realBatchId)
    .first();
  assert.equal(updatedBatchRow.start_date, "2026-11-05");
  assert.equal(updatedBatchRow.end_date, "2027-02-28");
  assert.equal(updatedBatchRow.status, "extended");

  // 4. POST /api/admin/parse-course-sop extracts Weekly Goals and Daily Goals from SOP text and multipart file upload
  const sopRes = await call(owner, "admin/parse-course-sop", {
    course_id: courseId,
    text: [
      "Week 1: Linux, Git & DevOps Culture",
      "Weekly Goal: Build confidence with Linux CLI and Git branching workflows",
      "Day 1: SDLC & Agile Foundations — Understand CI/CD pipelines and delivery lifecycle",
      "Day 2: Git Branching & Merge Conflicts — Create feature branches, open PRs, and resolve conflicts",
      "Week 2: Docker & Kubernetes Orchestration",
      "Day 3: Dockerfile & Multi-Stage Builds — Containerize a Node.js & Python microservice",
    ].join("\n"),
  });
  assert.equal(sopRes.status, 200);
  assert.equal(sopRes.data.ok, true);
  assert.equal(sopRes.data.syllabus.length, 3);
  assert.match(sopRes.data.syllabus[0].week, /Week 1/i);
  assert.match(sopRes.data.syllabus[0].title, /Day 1/i);
  assert.match(sopRes.data.syllabus[0].detail, /Weekly Goal:/i);
  assert.match(sopRes.data.syllabus[0].detail, /Daily Goal:/i);
  assert.match(sopRes.data.syllabus[2].week, /Week 2/i);

  // Multipart SOP upload test
  const sopForm = new FormData();
  sopForm.set(
    "file",
    new File(
      [
        "Week 1: Azure Cloud Infrastructure\nDay 1: Azure VNet & Subnets | Configure public/private subnets and NSGs\nDay 2: Terraform IaC | Provision Azure resources with Terraform state",
      ],
      "azure-sop.md",
      { type: "text/markdown" },
    ),
  );
  const mpRes = await api(
    new Request("https://campus.test/api/admin/parse-course-sop", {
      method: "POST",
      headers: {
        "oai-authenticated-user-id": owner.id,
        "oai-authenticated-user-email": owner.email,
      },
      body: sopForm,
    }),
    env,
  );
  assert.equal(mpRes.status, 200);
  const mpJson = await mpRes.json();
  assert.equal(mpJson.ok, true);
  assert.equal(mpJson.syllabus.length, 2);
  assert.match(mpJson.syllabus[0].title, /Day 1/i);
  assert.match(mpJson.syllabus[1].title, /Day 2/i);
});

test("installed sessions renew independently of eight-hour browser sessions", async () => {
  const { env, call } = await campus();
  const credentials = { email: "head@arks.test", password: "head-admin-secure-password-123" };
  await call(owner, "admin/password", { ...credentials, name: "Head Admin", role: "admin" });
  env.AUTH_MODE = "google";
  const request = (path, cookie = "", body) => api(new Request("https://campus.test/api/" + path, {
    headers: { cookie, "Content-Type": "application/json" },
    method: body ? "POST" : "GET",
    body: JSON.stringify(body),
  }), env);
  const app = "?campus_app=1";
  const browserCookie = (await request("auth/admin", "", credentials)).headers.get("set-cookie");
  const appCookie = (await request("auth/admin" + app, "", credentials)).headers.get("set-cookie");
  assert.match(browserCookie, /^arks_session=.*Max-Age=28800$/);
  assert.match(appCookie, /^arks_app_session=.*HttpOnly; Secure; SameSite=Lax; Max-Age=31536000$/);
  const both = [browserCookie, appCookie].map(c => c.split(";")[0]).join("; ");
  const browser = await request("bootstrap", both);
  assert.equal(browser.status, 200);
  assert.equal(browser.headers.get("set-cookie"), null);
  await env.DB.prepare("UPDATE auth_sessions SET expires=? WHERE expires<?")
    .bind("2000-01-01", new Date(Date.now() + 86400000).toISOString()).run();
  assert.equal((await request("bootstrap", both)).status, 401);
  const installed = await request("bootstrap" + app, both);
  assert.equal(installed.status, 200);
  assert.equal(installed.headers.get("set-cookie"), appCookie);
  const logout = await request("auth/logout" + app, both, {});
  assert.match(logout.headers.get("set-cookie"), /^arks_app_session=;.*Max-Age=0$/);
  assert.equal((await request("bootstrap" + app, both)).status, 401);
});
