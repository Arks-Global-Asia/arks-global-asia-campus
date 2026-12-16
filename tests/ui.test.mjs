import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { api } from "../server/api.js";
import { readApiResponse } from "../src/api-response.js";
import { database, memoryBucket } from "../scripts/database.mjs";
test("an upstream non-JSON failure preserves the HTTP status and shows a useful message", async () => {
  await assert.rejects(readApiResponse(new Response("The service is unavailable.", { status: 503 })), {
    status: 503, message: /campus service is temporarily unavailable/,
  });
  await assert.rejects(readApiResponse(Response.json({ error: "Sign in to access your campus." }, { status: 401 })), {
    status: 401, message: "Sign in to access your campus.",
  });
});
test("student and administrator DOM workflows render and assessment interaction saves results", async () => {
  const dom = new JSDOM(await fs.readFile("index.html", "utf8"), {
    url: "https://campus.test",
  });
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    HTMLElement: dom.window.HTMLElement,
    sessionStorage: dom.window.sessionStorage,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  Object.defineProperty(globalThis, "navigator", {
    value: dom.window.navigator,
    configurable: true,
  });
  const env = {
    DB: await database(),
    BUCKET: memoryBucket(),
    LOCAL_DEV_OWNER: "true",
  };
  const originalFetch = globalThis.fetch;
  let readyToBoot;
  const initialBootstrap = new Promise((resolve) => { readyToBoot = resolve; });
  globalThis.fetch = async (path, options = {}) => {
    if (path === "/api/bootstrap") await initialBootstrap;
    const headers = new Headers(options.headers);
    headers.set("oai-authenticated-user-id", "owner");
    headers.set("oai-authenticated-user-email", "owner@arks.test");
    headers.set("oai-authenticated-user-full-name", "Campus Owner");
    return api(
      new Request(new URL(path, "https://campus.test"), {
        ...options,
        headers,
      }),
      env,
    );
  };
  await fs.mkdir(".local", { recursive: true });
  await build({
    entryPoints: ["src/main.jsx"],
    bundle: true,
    format: "esm",
    platform: "node",
    outfile: ".local/ui-test.mjs",
    packages: "external",
    loader: { ".css": "empty" },
  });
  const { act } = await import("react");
  async function settle(fn = () => {}) {
    await act(async () => {
      await fn();
      await new Promise((r) => setTimeout(r, 35));
    });
  }
  try {
    await settle(() => import("../.local/ui-test.mjs?test=" + Date.now()));
    const splash = document.getElementById("campus-startup");
    assert.equal(splash.hidden, false);
    assert.match(splash.querySelector(".campus-startup-mark").getAttribute("src"), /icon\.svg/);
    assert.equal(splash.querySelector(".campus-startup-lettering image").getAttribute("href"), "/campus-brand-lockup.png");
    await settle(() => readyToBoot());
    assert.equal(splash.hidden, true);
    assert.match(document.body.textContent, /Your next chapter starts here/);
    await settle(() =>
      document.querySelector('[aria-label="Close dialog"]').click(),
    );
    const button = (s) =>
      [...document.querySelectorAll("button")].find(
        (b) => b.textContent.trim() === s,
      );
    await settle(() => button("Skip").click());
    const portalInstall = () => document.querySelector('[aria-label="Install campus app"]');
    assert.ok(portalInstall());
    await settle(() => portalInstall().click());
    const installGuide = document.querySelector('[role="dialog"]');
    assert.match(installGuide.textContent, /Android.*Add to Home screen/);
    assert.match(installGuide.textContent, /iPhone or iPad.*Open as Web App/);
    await settle(() => document.querySelector('[aria-label="Close dialog"]').click());
    await settle(() => button("Switch to student view").click());
    await settle(() => button("Skip").click());
    assert.match(document.body.textContent, /Welcome back, Campus/);
    assert.ok(
      document.querySelector(".batch-select"),
      "Expected top-right batch switcher in Student View",
    );
    await env.DB.prepare("UPDATE users SET onboarded=1 WHERE id='owner'").run();
    env.DEEPSEEK_API_KEY = "fixture-key";
    await env.DB.prepare("UPDATE batches SET covered=15 WHERE id='sandbox'").run();
    await env.DB.prepare("UPDATE content SET topic_order=17 WHERE kind IN ('notes','slides')").run();
    await settle(() => button("Admin portal").click());
    assert.match(document.body.textContent, /Make room for what’s next/);
    assert.equal(
      document.querySelector(".batch-select"),
      null,
      "Expected top-right batch switcher to be hidden in Admin Mode",
    );
    // Verify all 6 Admin/Trainer Workspaces render in the sidebar
    for (const wsLabel of [
      "Overview",
      "Students & Team",
      "Curriculum & Batches",
      "Classroom & Content",
      "Assessments & Labs",
      "Queries & Activity",
    ]) {
      assert.ok(
        [...document.querySelectorAll("nav button")].some((b) =>
          b.textContent.includes(wsLabel),
        ),
        `Expected 6-workspace sidebar to include ${wsLabel}`,
      );
    }
    assert.equal(
      document.querySelector(".admin-tabs"),
      null,
      "Overview workspace should not render a redundant sub-tab bar",
    );
    await settle(() => button("Classroom & Content").click());
    assert.match(document.body.textContent, /Let the materials come to you/);
    await settle(() => button("Connect a batch folder").click());
    assert.ok(
      document.querySelector('input[placeholder="DevOps - Batch 01-11-26"]'),
    );
    await settle(() =>
      document.querySelector('[aria-label="Close dialog"]').click(),
    );
    await settle(() => button("Curriculum & Batches").click());
    assert.match(
      document.body.textContent,
      /Batches \/ Groups — Unified Cohort Hub/,
    );
    await settle(() => button("+ Create Batch / Group").click());
    assert.ok(document.querySelector('input[type="date"]'));
    await settle(() => button("Close Form").click());
    await env.DB.prepare(
      "INSERT INTO engine_jobs(id,kind,batch_id,entity_id,payload,created,status,result) VALUES ('weekly-status','generate_test','sandbox','weekly-preview',?,?,'running',?)",
    ).bind(
      JSON.stringify({ title: "Weekly assessment progress fixture", count: 50, source_ids: ["notes"] }),
      new Date().toISOString(),
      JSON.stringify({ questions: [{ prompt: "Question one" }], events: [{ stage: "batch_checked", at: new Date().toISOString(), accepted: 1, duplicates: 1, invalid: 0, saved: 1 }] }),
    ).run();
    await env.DB.prepare(
      "INSERT INTO engine_jobs(id,kind,batch_id,entity_id,payload,created,status,result) VALUES ('partial-test','generate_test','sandbox','partial-test',?,?,'failed',?)",
    ).bind(
      JSON.stringify({ title: "Short Git test", count: 20, kind: "daily", course_id: "devops", duration: 30,
        source_ids: ["notes-git"], topic_order: 17, concept_interview: true, question_types: ["mcq", "ordering"] }),
      new Date().toISOString(),
      JSON.stringify({ questions: Array.from({ length: 18 }, (_, i) => ({
        type: "mcq", prompt: `Git example ${i + 1}?`, options: ["git status", "git log"], answer: 0,
      })) }),
    ).run();
    await settle(() => button("Assessments & Labs").click());
    const details = [...document.querySelectorAll("details")].find((entry) =>
      entry.querySelector("summary")?.textContent === "Weekly assessment progress fixture",
    );
    assert.ok(details);
    assert.equal(details.open, false);
    await settle(() => details.querySelector("summary").click());
    assert.equal(details.open, true);
    assert.match(details.textContent, /1 saved, 1 duplicates skipped/);
    assert.match(details.querySelector("time").textContent, /IST/);
    await settle(() => button("Review & publish 18 saved · 100 marks").click());
    assert.match(document.body.textContent, /Git example 18/);
    assert.match(document.body.textContent, /5.56 marks/);
    window.confirm = () => false;
    await settle(() => button("Publish 18 questions").click());
    const savedTest = () => env.DB.prepare("SELECT published FROM tests WHERE id='partial-test'").first();
    assert.ok(!await savedTest());
    window.confirm = () => true;
    await settle(() => button("Publish 18 questions").click());
    assert.equal((await savedTest()).published, 1);
    await settle(() => button("AI Studio & 9 AM Schedule").click());
    await settle(() => button("Run 9 AM Daily Test").click());
    assert.match(document.body.textContent, /Latest eligible class/);
    assert.equal(button("Generate Daily Draft").disabled, false);
    assert.match(document.body.textContent, /Coverage is recorded through Day 15/);
    window.confirm = () => false;
    await settle(() => button("Confirm taught through Day 17").click());
    const coverage = async () => (await env.DB.prepare("SELECT covered FROM batches WHERE id='sandbox'").first()).covered;
    assert.equal(await coverage(), 15);
    window.confirm = () => true;
    await settle(() => button("Confirm taught through Day 17").click());
    assert.equal(await coverage(), 17);
    delete env.DEEPSEEK_API_KEY;
    assert.equal(document.querySelectorAll('input[name="question_type"]:checked').length, 8);
    assert.match(document.querySelector(".material-picker").textContent, /IST/);
    await settle(() => button("Switch to student view").click());
    await settle(() =>
      [...document.querySelectorAll("nav button")]
        .find((b) => b.textContent.startsWith("Assessments"))
        .click(),
    );
    assert.match(document.body.textContent, /Small checks/);
    await settle(() => button("Start test").click());
    assert.match(document.body.textContent, /Question 1 of 3/);
    assert.ok(
      document.querySelector('[aria-label="Question navigator palette"]'),
    );
    for (let i = 0; i < 3; i++) {
      await settle(() =>
        document.querySelectorAll(".quiz-options button")[i].click(),
      );
      await settle(() =>
        button(i === 2 ? "Submit assessment" : "Next question").click(),
      );
    }
    assert.match(document.body.textContent, /100 \/ 100 marks/);
    assert.match(document.body.textContent, /Submitted .*IST/);
    assert.match(document.body.textContent, /KEY STRENGTHS/);
    assert.match(document.body.textContent, /AREAS FOR IMPROVEMENT/);
    assert.match(
      document.body.textContent,
      /RECOMMENDED OFFICIAL DOCS, NOTES & VIDEO REFERENCES/,
    );
    assert.equal(
      (
        await env.DB.prepare(
          "SELECT score FROM attempts WHERE submitted IS NOT NULL",
        ).first()
      ).score,
      100,
    );
    const workingFetch = globalThis.fetch;
    let authApiAvailable = false;
    globalThis.fetch = (path, options) => path === "/api/auth/config"
      ? Promise.resolve(authApiAvailable
        ? Response.json({ google_ready: true })
        : new Response("The service is unavailable.", { status: 503 }))
      : workingFetch(path, options);
    await settle(() => button("Sign out").click());
    assert.match(document.querySelector('[role="alert"]').textContent, /campus service is temporarily unavailable/);
    assert.doesNotMatch(document.body.textContent, /awaiting configuration/);
    authApiAvailable = true;
    await settle(() => button("Retry sign-in connection").click());
    assert.ok(document.querySelector('a[href="/api/auth/google/start"]'));
    assert.ok(button("Install campus app"));
    let promptCalls = 0;
    await settle(() => {
      const event = new dom.window.Event("beforeinstallprompt", { cancelable: true });
      event.prompt = async () => {
        promptCalls++;
        return { outcome: "accepted" };
      };
      window.dispatchEvent(event);
      assert.equal(event.defaultPrevented, true);
    });
    await settle(() => button("Install campus app").click());
    assert.equal(promptCalls, 1);
    assert.equal(button("Install campus app"), undefined);
  } finally {
    globalThis.fetch = originalFetch;
    dom.window.close();
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  }
});

test("student fullscreen setup can fail and recover without consuming an attempt", async () => {
  const dom = new JSDOM(await fs.readFile("index.html", "utf8"), {
    url: "https://campus.test", pretendToBeVisual: true,
  });
  Object.assign(globalThis, {
    window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement,
    sessionStorage: dom.window.sessionStorage, IS_REACT_ACT_ENVIRONMENT: true,
  });
  Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });
  const env = { DB: await database(), BUCKET: memoryBucket(), LOCAL_DEV_OWNER: "true" };
  const originalFetch = globalThis.fetch;
  const startTokens = [];
  let pushPermission = "default";
  let permissionRequests = 0;
  let pushSaved = false;
  let deviceSubscription = null;
  dom.window.PushManager = function PushManager() {};
  dom.window.Notification = {
    get permission() { return pushPermission; },
    async requestPermission() {
      permissionRequests++;
      pushPermission = "granted";
      return pushPermission;
    },
  };
  Object.defineProperty(navigator, "serviceWorker", { value: {
    register: async () => {},
    addEventListener() {},
    removeEventListener() {},
    ready: Promise.resolve({ pushManager: {
      getSubscription: async () => deviceSubscription,
      async subscribe() {
        const endpoint = "https://fcm.googleapis.com/fcm/send/local-device";
        deviceSubscription = { endpoint, toJSON: () => ({ endpoint }) };
        return deviceSubscription;
      },
    } }),
  } });
  let interrupts = 0, fullscreen = null, denied = true, closeWhileStarting = false;
  Object.defineProperty(document, "fullscreenElement", { get: () => fullscreen });
  document.hasFocus = () => true;
  document.documentElement.requestFullscreen = async () => {
    if (denied) throw new Error("Fullscreen blocked");
    fullscreen = document.documentElement;
  };
  document.exitFullscreen = async () => { fullscreen = null; };
  const call = (path, options = {}, user = "student") => {
    const headers = new Headers(options.headers);
    headers.set("oai-authenticated-user-id", user);
    headers.set("oai-authenticated-user-email", user + "@arks.test");
    return api(new Request(new URL(path, "https://campus.test"), { ...options, headers }), env);
  };
  await call("/api/bootstrap", {}, "owner");
  await call("/api/admin/save", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ entity: "invitations", values: { email: "student@arks.test", batch_id: "sandbox", fee: 0 } }),
  }, "owner");
  globalThis.fetch = async (path, options) => {
    if (path === "/api/push/config") return Response.json({ public_key: "AA" });
    if (path === "/api/push/subscription") {
      const body = JSON.parse(options.body);
      if (body.check) return Response.json({ enabled: pushSaved && body.endpoint === deviceSubscription.endpoint });
      pushSaved = body.subscription?.endpoint === deviceSubscription.endpoint;
      return Response.json({ ok: pushSaved });
    }
    if (path === "/api/tests/start") {
      startTokens.push(JSON.parse(options.body).session);
      const response = await call(path, options);
      if (closeWhileStarting) fullscreen = null;
      return response;
    }
    if (path === "/api/tests/interrupt") interrupts++;
    return call(path, options);
  };
  const bundle = ".local/ui-test-fullscreen.mjs";
  await fs.mkdir(".local", { recursive: true });
  await build({ entryPoints: ["src/main.jsx"], bundle: true, format: "esm", platform: "node",
    outfile: bundle, packages: "external", loader: { ".css": "empty" } });
  const { act } = await import("react");
  const click = (label) => [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === label).click();
  const settle = (action) => act(async () => {
    await action();
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
  try {
    await settle(() => import("../" + bundle + "?test=" + Date.now()));
    await settle(() => document.querySelector('[aria-label="Close dialog"]').click());
    await settle(() => click("Skip"));
    assert.ok(document.querySelector(".push-opt-in"));
    assert.equal(permissionRequests, 0);
    await settle(() => click("Enable device notifications"));
    assert.equal(permissionRequests, 1);
    assert.equal(pushSaved, true);
    assert.equal(document.querySelector(".push-opt-in"), null);
    await settle(() => [...document.querySelectorAll("nav button")].find((b) => b.textContent.startsWith("Assessments")).click());
    await settle(() => click("Start test"));
    await settle(() => click("Check fullscreen"));
    assert.match(document.querySelector('[role="alert"]').textContent, /blocked fullscreen/);
    assert.equal(startTokens.length, 0);
    denied = false;
    await settle(() => click("Check fullscreen"));
    fullscreen = null;
    document.dispatchEvent(new dom.window.Event("fullscreenchange"));
    await settle(() => click("Start timed assessment"));
    assert.match(document.querySelector('[role="alert"]').textContent, /Fullscreen closed during setup/);
    assert.equal(startTokens.length, 0);
    assert.equal(interrupts, 0);
    assert.equal(document.querySelector(".push-opt-in"), null);
    await settle(() => click("Check fullscreen"));
    closeWhileStarting = true;
    await settle(() => click("Start timed assessment"));
    assert.match(document.querySelector('[role="alert"]').textContent, /continue the same timed session/);
    assert.doesNotMatch(document.body.textContent, /Question 1 of 3/);
    assert.equal(interrupts, 0);
    closeWhileStarting = false;
    await settle(() => click("Check fullscreen"));
    await settle(() => click("Start timed assessment"));
    assert.match(document.body.textContent, /Question 1 of 3/);
    assert.equal(startTokens.length, 2);
    assert.equal(startTokens[0], startTokens[1]);
    assert.equal((await env.DB.prepare("SELECT COUNT(*) AS total FROM attempts").first()).total, 1);
    await settle(() => {
      fullscreen = null;
      document.dispatchEvent(new dom.window.Event("fullscreenchange"));
    });
    assert.equal(interrupts, 1);
    assert.match(document.body.textContent, /Request an assessment retry/);
  } finally {
    globalThis.fetch = originalFetch;
    dom.window.close();
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  }
});

test("repository hygiene removes legacy OpenAI hosting clutter and includes Azure Static Web Apps config", async () => {
  for (const removedPath of [
    ".openai",
    "HANDOVER.json",
    "SOURCE-MANIFEST.json",
    "azure/pricing-2026-11-17.json",
    "public/docs",
  ]) {
    let exists = true;
    try {
      await fs.access(removedPath);
    } catch {
      exists = false;
    }
    assert.equal(
      exists,
      false,
      `Expected obsolete path ${removedPath} to be deleted`,
    );
  }
  const swaRaw = await fs.readFile("public/staticwebapp.config.json", "utf8");
  const swaConfig = JSON.parse(swaRaw);
  assert.equal(swaConfig.navigationFallback.rewrite, "/index.html");
  assert.equal(swaConfig.globalHeaders["X-Content-Type-Options"], "nosniff");
  assert.match(
    swaConfig.globalHeaders["Content-Security-Policy"] || "",
    /frame-src 'self'/,
  );
});

test("content inbox file-type filters, bulk select/approve/reject, and student inline image/PDF reader work in DOM", async () => {
  const dom = new JSDOM('<html><body><div id="root"></div></body></html>', {
    url: "https://campus.test",
  });
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    HTMLElement: dom.window.HTMLElement,
    sessionStorage: dom.window.sessionStorage,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  Object.defineProperty(globalThis, "navigator", {
    value: dom.window.navigator,
    configurable: true,
  });
  const env = {
    DB: await database(),
    BUCKET: memoryBucket(),
    LOCAL_DEV_OWNER: "true",
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (path, options = {}) => {
    const headers = new Headers(options.headers);
    headers.set("oai-authenticated-user-id", "owner");
    headers.set("oai-authenticated-user-email", "owner@arks.test");
    headers.set("oai-authenticated-user-full-name", "Campus Owner");
    return api(
      new Request(new URL(path, "https://campus.test"), {
        ...options,
        headers,
      }),
      env,
    );
  };
  await fs.mkdir(".local", { recursive: true });
  await build({
    entryPoints: ["src/main.jsx"],
    bundle: true,
    format: "esm",
    platform: "node",
    outfile: ".local/ui-test-inbox.mjs",
    packages: "external",
    loader: { ".css": "empty" },
  });
  const { act } = await import("react");
  async function settle(fn = () => {}) {
    await act(async () => {
      await fn();
      await new Promise((r) => setTimeout(r, 40));
    });
  }
  try {
    // Bootstrap & seed inbox items + published image & PDF files
    await globalThis.fetch("/api/bootstrap");
    const now = new Date().toISOString();
    await env.BUCKET.put("img-file-1", new TextEncoder().encode("pngdata"));
    await env.BUCKET.put("pdf-file-1", new TextEncoder().encode("%PDF-1.4"));
    await env.BUCKET.put("project-zip-1", new Uint8Array([80, 75, 5, 6]));
    await env.DB.prepare(
      "INSERT INTO files (id,owner_id,name,mime,size,created) VALUES (?,?,?,?,?,?)",
    ).bind("project-zip-1", "owner", "starter.zip", "application/zip", 4, now).run();
    for (const [id, title, file, day] of [
      ["project-source", "RealWorld_Project1_Docker starter code", "project-zip-1", 2],
      ["project-guide", "RealTime_Project01_Docker setup challenge", "pdf-file-1", 12],
      ["project-next", "RealTime_Project2_Next project", "pdf-file-1", 3],
    ]) {
      await env.DB.prepare(`INSERT INTO content (id,course_id,batch_id,kind,title,topic,topic_order,file_id,published,created)
        VALUES (?,'devops','sandbox','project',?,'Docker',?,?,1,?)`).bind(id, title, day, file, now).run();
    }
    await env.DB.prepare(
      "INSERT INTO files (id,owner_id,name,mime,size,created) VALUES (?,?,?,?,?,?)",
    )
      .bind("img-file-1", "owner", "k8s-arch.png", "image/png", 7, now)
      .run();
    await env.DB.prepare(
      "INSERT INTO files (id,owner_id,name,mime,size,created) VALUES (?,?,?,?,?,?)",
    )
      .bind("pdf-file-1", "owner", "docker-notes.pdf", "application/pdf", 8, now)
      .run();
    await env.DB.prepare(
      "INSERT INTO content (id,course_id,batch_id,kind,title,topic,topic_order,body,url,starts_at,duration,file_id,published,created) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
    )
      .bind(
        "c-img-1",
        "devops",
        "sandbox",
        "image",
        "K8s Architecture Diagram",
        "Kubernetes",
        2,
        "Cluster topology diagram",
        "",
        "",
        60,
        "img-file-1",
        1,
        now,
      )
      .run();
    await env.DB.prepare(
      "INSERT INTO content (id,course_id,batch_id,kind,title,topic,topic_order,body,url,starts_at,duration,file_id,published,created) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
    )
      .bind(
        "c-pdf-1",
        "devops",
        "sandbox",
        "notes",
        "Docker Deep Dive PDF",
        "Docker",
        2,
        "Full Docker class notes",
        "",
        "",
        60,
        "pdf-file-1",
        1,
        now,
      )
      .run();
    await env.DB.prepare(
      "INSERT INTO automation_sources (id,batch_id,folder_input,folder_id,enabled,config,created) VALUES (?,?,?,?,?,?,?)",
    )
      .bind("src-1", "sandbox", "DevOps Folder", "fld_1234567890", 1, "{}", now)
      .run();
    await env.DB.prepare(
      "INSERT INTO import_items (id,source_id,generation,drive_file_id,revision,kind,title,topic,topic_order,source_path,source_url,mime,size,status,class_date,created) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
    )
      .bind(
        "imp-1",
        "src-1",
        1,
        "drv_img_123456",
        "v1",
        "image",
        "VPC Diagram.png",
        "Networking",
        1,
        "batch/images",
        "https://drive.google.com/file/d/drv_img_123456/view",
        "image/png",
        100,
        "pending",
        "2026-11-22",
        now,
      )
      .run();
    await env.DB.prepare(
      "INSERT INTO import_items (id,source_id,generation,drive_file_id,revision,kind,title,topic,topic_order,source_path,source_url,mime,size,status,class_date,created) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
    )
      .bind(
        "imp-2",
        "src-1",
        1,
        "drv_pdf_123456",
        "v1",
        "notes",
        "Terraform Guide.pdf",
        "Terraform",
        1,
        "batch/notes",
        "https://drive.google.com/file/d/drv_pdf_123456/view",
        "application/pdf",
        200,
        "pending",
        "2026-11-22",
        now,
      )
      .run();

    await settle(() =>
      import("../.local/ui-test-inbox.mjs?test=" + Date.now()),
    );
    const closeBtn = document.querySelector('[aria-label="Close dialog"]');
    if (closeBtn) await settle(() => closeBtn.click());
    const button = (s) =>
      [...document.querySelectorAll("button")].find(
        (b) => b.textContent.trim() === s,
      );
    const skipBtn = button("Skip");
    if (skipBtn) await settle(() => skipBtn.click());

    // Open Classroom & Content -> Content inbox
    await settle(() => button("Classroom & Content").click());
    assert.match(document.body.textContent, /VPC Diagram\.png/);
    assert.match(document.body.textContent, /Terraform Guide\.pdf/);

    // File type filter select exists with expected options
    const selects = [...document.querySelectorAll(".inbox-filters select")];
    const fileTypeSelect = selects.find((s) =>
      [...s.options].some((o) => o.value === "pdf"),
    );
    assert.ok(fileTypeSelect, "Expected File type filter select");

    // Select all visible -> shows Approve Selected & Reject Selected
    await settle(() => button("Select all visible").click());
    assert.ok(
      [...document.querySelectorAll("button")].some((b) =>
        b.textContent.includes("Approve Selected (2)"),
      ),
      "Expected Approve Selected (2) button",
    );
    const rejectBtn = [...document.querySelectorAll("button")].find((b) =>
      b.textContent.includes("Reject Selected (2)"),
    );
    assert.ok(rejectBtn, "Expected Reject Selected (2) button");

    // Click Reject Selected (2)
    await settle(() => rejectBtn.click());
    assert.match(document.body.textContent, /Reject 2 selected imports\?/);
    await settle(() => button("Confirm rejection").click());
    assert.match(document.body.textContent, /Your review queue is clear/);
    const rejRows = (
      await env.DB.prepare(
        "SELECT id,status FROM import_items WHERE id IN ('imp-1','imp-2')",
      ).all()
    ).results;
    assert.equal(rejRows.length, 2);
    assert.ok(rejRows.every((r) => r.status === "rejected"));

    for (const [extension, mime] of [["m4a", "audio/mp4"], ["mp4", "video/mp4"]]) {
      const driveId = `drv_recording_${extension}`;
      await env.DB.prepare(
        "INSERT INTO import_items (id,source_id,generation,drive_file_id,revision,kind,title,topic,topic_order,source_path,source_url,mime,size,status,class_date,created) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      ).bind(
        driveId, "src-1", 1, driveId, "v1", "recording", "Docker class", "Docker", 2,
        `/DevOps Folder/recordings/Docker class.${extension}`,
        `https://drive.google.com/file/d/${driveId}/view`, mime, 200, "pending", "2026-11-22", now,
      ).run();
    }
    await settle(() => button("Refresh status").click());
    assert.match(document.body.textContent, /Audio · M4A/);
    assert.match(document.body.textContent, /Video · MP4/);
    assert.match(document.body.textContent, /DevOps Folder\/recordings\/Docker class\.m4a/);
    await settle(() => button("Select all visible").click());
    const videoCard = [...document.querySelectorAll(".import-card")]
      .find((card) => card.textContent.includes("Video · MP4"));
    await settle(() => videoCard.querySelector(".button").click());
    await settle(() => button("Reject this import").click());
    assert.equal((await env.DB.prepare("SELECT status FROM import_items WHERE id='drv_recording_mp4'").first()).status, "rejected");
    assert.equal((await env.DB.prepare("SELECT status FROM import_items WHERE id='drv_recording_m4a'").first()).status, "pending");
    await settle(() => {
      fileTypeSelect.value = "audio";
      fileTypeSelect.dispatchEvent(new window.Event("change", { bubbles: true }));
    });
    assert.match(document.body.textContent, /Audio · M4A/);
    assert.doesNotMatch(document.body.textContent, /Video · MP4/);

    await settle(() => button("Real-world projects").click());
    assert.match(document.body.textContent, /Docker starter code/);
    assert.doesNotMatch(document.body.textContent, /K8s Architecture Diagram/);
    await settle(() => button("Add project").click());
    assert.ok(document.querySelector('[aria-label="Source code ZIP"]'));
    assert.ok(document.querySelector('[aria-label="Setup guide or challenge PDF"]'));
    assert.equal(button("Save project").disabled, true);
    await settle(() => document.querySelector('[aria-label="Close dialog"]').click());

    // Switch to Student View -> Learning library -> verify Inline Image & PDF readers
    await settle(() => button("Switch to student view").click());
    const skip2 = button("Skip");
    if (skip2) await settle(() => skip2.click());
    const studentTab = (label) => [...document.querySelectorAll("nav button")]
      .find((item) => item.textContent.includes(label));
    await settle(() => studentTab("Real-world projects").click());
    assert.equal(document.querySelectorAll(".day-folder").length, 0);
    const firstProject = document.querySelector('.project-group[aria-label="Project 1"]');
    assert.match(firstProject.textContent, /Docker starter code/);
    assert.match(firstProject.textContent, /Docker setup challenge/);
    assert.doesNotMatch(firstProject.textContent, /Next project/);
    const zipCard = [...document.querySelectorAll(".resource-card")]
      .find((card) => card.textContent.includes("Docker starter code"));
    await settle(() => zipCard.click());
    assert.equal([...document.querySelectorAll("a")].find((a) =>
      a.textContent.trim() === "Download source code ZIP").getAttribute("href"), "/api/files/project-zip-1");
    await settle(() => document.querySelector('[aria-label="Close dialog"]').click());
    assert.equal(document.querySelector(".class-day-filter select"), null);
    await settle(() => [...document.querySelectorAll(".resource-card")]
      .find((card) => card.textContent.includes("Docker setup challenge")).click());
    assert.ok(document.querySelector(".document-reader"), "Expected in-app project PDF reader");
    await settle(() => document.querySelector('[aria-label="Close dialog"]').click());
    await settle(() =>
      [...document.querySelectorAll("nav button")]
        .find((b) => b.textContent.includes("Learning library"))
        .click(),
    );
    assert.equal(document.querySelectorAll(".resource-card").length, 0);
    await settle(() => document.querySelector('[aria-label="Open Day 2 folder"]').click());
    const folders = document.querySelector('[aria-label="Day 2 folders"]');
    assert.ok(folders.querySelector('[aria-label="Open Notes folder"]'));
    assert.ok(folders.querySelector('[aria-label="Open Images & diagrams folder"]'));
    assert.equal(document.querySelectorAll(".resource-card").length, 0);

    await settle(() => folders.querySelector('[aria-label="Open Images & diagrams folder"]').click());
    // Open Image resource -> inline image preview + Open Full Image + Download Image
    const imgCard = [...document.querySelectorAll(".resource-card")].find((el) =>
      el.textContent.includes("K8s Architecture Diagram"),
    );
    assert.ok(imgCard, "Expected K8s Architecture Diagram card in Learning library");
    await settle(() => imgCard.click());
    const previewImg = document.querySelector("img.inline-preview-img");
    assert.ok(previewImg, "Expected inline image viewer");
    assert.match(previewImg.getAttribute("src") || "", /\/api\/files\/img-file-1\?inline=1/);
    assert.match(document.body.textContent, /Open Full Image/);
    assert.match(document.body.textContent, /Download Image/);
    await settle(() =>
      document.querySelector('[aria-label="Close dialog"]').click(),
    );

    const images = document.querySelector('[aria-label="Day 2 Images & diagrams"]');
    assert.match(images.textContent, /K8s Architecture Diagram/);
    assert.doesNotMatch(images.textContent, /Docker Deep Dive PDF/);
    await settle(() => button("← Back to Day 2 folders").click());
    assert.equal(document.querySelectorAll(".resource-card").length, 0);
    await settle(() => document.querySelector('[aria-label="Open Notes folder"]').click());
    assert.doesNotMatch(document.querySelector('[aria-label="Day 2 Notes"]').textContent, /K8s Architecture Diagram/);
    // Open PDF resource -> in-app reader + Open PDF in New Tab + Download PDF
    const pdfCard = [...document.querySelectorAll(".resource-card")].find((el) =>
      el.textContent.includes("Docker Deep Dive PDF"),
    );
    assert.ok(pdfCard, "Expected Docker Deep Dive PDF card in Learning library");
    await settle(() => pdfCard.click());
    assert.ok(document.querySelector(".document-reader"), "Expected in-app PDF reader");
    assert.equal(document.querySelector("iframe.inline-preview-frame"), null);
    assert.match(document.body.textContent, /Open PDF in New Tab/);
    assert.match(document.body.textContent, /Download PDF/);
    await settle(() => document.querySelector('[aria-label="Close dialog"]').click());
    assert.ok(document.querySelector('[aria-label="Day 2 Notes"]'));
    await settle(() => button("← Back to Day 2 folders").click());
    await settle(() => button("← Back to day folders").click());
    assert.ok(document.querySelector('[aria-label="Open Day 2 folder"]'));
    assert.equal(document.querySelectorAll(".resource-card").length, 0);
  } finally {
    globalThis.fetch = originalFetch;
    dom.window.close();
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  }
});

test("Students & Team cleanly separates Students, Trainers & Admins, and Batch Groups assignment flow", async () => {
  const dom = new JSDOM('<html><body><div id="root"></div></body></html>', {
    url: "https://campus.test",
  });
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    HTMLElement: dom.window.HTMLElement,
    sessionStorage: dom.window.sessionStorage,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  Object.defineProperty(globalThis, "navigator", {
    value: dom.window.navigator,
    configurable: true,
  });
  const env = {
    DB: await database(),
    BUCKET: memoryBucket(),
    LOCAL_DEV_OWNER: "true",
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (path, options = {}) => {
    const headers = new Headers(options.headers);
    headers.set("oai-authenticated-user-id", "owner");
    headers.set("oai-authenticated-user-email", "owner@arks.test");
    headers.set("oai-authenticated-user-full-name", "Campus Owner");
    return api(
      new Request(new URL(path, "https://campus.test"), {
        ...options,
        headers,
      }),
      env,
    );
  };
  await fs.mkdir(".local", { recursive: true });
  await build({
    entryPoints: ["src/main.jsx"],
    bundle: true,
    format: "esm",
    platform: "node",
    outfile: ".local/ui-test-people.mjs",
    packages: "external",
    loader: { ".css": "empty" },
  });
  const { act } = await import("react");
  async function settle(fn = () => {}) {
    await act(async () => {
      await fn();
      await new Promise((r) => setTimeout(r, 40));
    });
  }
  try {
    await globalThis.fetch("/api/bootstrap");
    // Seed 1 student, 1 trainer, and 1 batch group
    await globalThis.fetch("/api/admin/users", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Rohan Learner",
        email: "rohan.learner@arks.test",
        role: "student",
      }),
    });
    await globalThis.fetch("/api/admin/users", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Meera Instructor",
        email: "meera.trainer@arks.test",
        role: "trainer",
      }),
    });
    await globalThis.fetch("/api/admin/group", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        batch_id: "sandbox",
        name: "Evening Cohort Group",
        members: "",
      }),
    });
    await globalThis.fetch("/api/admin/group-members", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ batch_id: "sandbox", action: "add", emails: ["rohan.learner@arks.test"] }),
    });
    await env.DB.prepare("UPDATE enrollments SET fee=120000 WHERE user_id=(SELECT id FROM users WHERE email='rohan.learner@arks.test')").run();

    await settle(() =>
      import("../.local/ui-test-people.mjs?test=" + Date.now()),
    );
    const closeBtn = document.querySelector('[aria-label="Close dialog"]');
    if (closeBtn) await settle(() => closeBtn.click());
    const button = (s) =>
      [...document.querySelectorAll("button")].find(
        (b) => b.textContent.trim() === s,
      );
    const skipBtn = button("Skip");
    if (skipBtn) await settle(() => skipBtn.click());

    await settle(() => document.querySelector('[aria-label="View campus updates"]').click());
    await settle(() => button("Send an alert").click());
    const alertForm = document.querySelector('[role="dialog"] form');
    alertForm.elements.title.value = "Campus reminder";
    alertForm.elements.message.value = "Check the updated schedule.";
    alertForm.elements.priority.value = "important";
    await settle(() => button("Send alert").click());
    assert.match(document.body.textContent, /Alert sent to 1 student/);
    const storedAlert = await env.DB.prepare("SELECT title,kind FROM campus_notifications").first();
    assert.deepEqual(storedAlert, { title: "Campus reminder", kind: "staff_alert_important" });
    await settle(() => document.querySelector('[aria-label="Close dialog"]').click());

    // Open Students & Team workspace -> Verify exact 5 Central Management tabs
    await settle(() => button("Students & Team").click());
    const subTabs = [...document.querySelectorAll(".admin-tabs button")].map(
      (b) => b.textContent.trim(),
    );
    assert.deepEqual(subTabs, [
      "Students",
      "Courses",
      "Batches / Groups",
      "Fee Payment Updation",
      "Creating Trainer & Admins",
    ]);

    // Tab 1: Students shows ONLY students, with Archive and Delete Permanently actions
    assert.match(document.body.textContent, /Rohan Learner/);
    assert.doesNotMatch(document.body.textContent, /Meera Instructor/);
    assert.ok(button("Create Student"), "Expected Create Student button");
    assert.ok(button("Archive"), "Expected Archive button for active student");
    assert.ok(
      button("Delete Permanently"),
      "Expected Delete Permanently button for Head/Admin",
    );

    // Tab 2: Courses shows Immutable Course Fee with Locked badge, Upload SOP / Edit Syllabus and Clone Course action
    await settle(() => button("Courses").click());
    assert.match(document.body.textContent, /DevOps Engineering Bootcamp/);
    assert.match(document.body.textContent, /Locked/);
    assert.ok(button("Clone Course"), "Expected Clone Course button");
    assert.ok(
      button("Upload SOP / Edit Syllabus"),
      "Expected Upload SOP / Edit Syllabus button",
    );
    await settle(() => button("Upload SOP / Edit Syllabus").click());
    assert.match(
      document.body.textContent,
      /Upload Course SOP \(PDF \/ DOCX \/ MD \/ TXT\) to Auto-Extract Weekly & Daily Goals/,
    );
    await settle(() =>
      document.querySelector('[aria-label="Close dialog"]').click(),
    );

    // Tab 3: Batches / Groups Unified Cohort Hub
    await settle(() => button("Batches / Groups").click());
    assert.match(
      document.body.textContent,
      /Batches \/ Groups — Unified Cohort Hub/,
    );
    assert.match(document.body.textContent, /1\. Tagged Course & Immutable Fee/);
    assert.match(document.body.textContent, /2\. Assigned Trainer/);
    assert.match(
      document.body.textContent,
      /3\. Trainer Google Drive Folder & Materials Sync/,
    );
    assert.match(
      document.body.textContent,
      /Flexible Schedule & Date Deviation Adjustment/,
    );
    assert.match(document.body.textContent, /4\. Add & Manage Students/);
    assert.match(document.body.textContent, /Rohan Learner/);

    // Tab 4: Fee Payment Updation (excludes staff/admin accounts from Student Fee Ledger)
    await settle(() => button("Fee Payment Updation").click());
    assert.match(document.body.textContent, /Student Fee Ledger/);
    assert.doesNotMatch(
      document.querySelector(".table-panel")?.textContent || "",
      /Campus Owner/,
    );
    assert.match(document.body.textContent, /Recorded Payments History/);
    assert.ok(button("Record payment"), "Expected Record payment button");
    const fetchCampus = globalThis.fetch;
    let paymentSubmitted = false;
    globalThis.fetch = async (path, options) => {
      if (paymentSubmitted && ["/api/admin/data", "/api/campus?batch=sandbox"].includes(path)) {
        return Response.json({ error: "Workspace refresh unavailable." }, { status: 503 });
      }
      const result = await fetchCampus(path, options);
      if (path === "/api/admin/payment") paymentSubmitted = true;
      return result;
    };
    await settle(() => button("Quick Record Payment").click());
    const field = (label) => [...document.querySelectorAll('[role="dialog"] label')].find((entry) => entry.textContent.startsWith(label)).querySelector("input");
    const setInput = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value").set;
    const submitPayment = () => document.querySelector('[role="dialog"] button[type="submit"]').click();
    await settle(() => submitPayment());
    assert.match(document.querySelector('[role="dialog"] [role="alert"]').textContent, /Enter a positive payment amount/);
    assert.equal(paymentSubmitted, false);
    await settle(() => {
      for (const [input, value] of [[field("Amount"), "1,050.25"], [field("Unique payment reference"), "PAYMENT-UI-TEST"]]) {
        setInput.call(input, value);
        input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
      }
    });
    await settle(() => submitPayment());
    assert.ok(paymentSubmitted);
    assert.equal(document.querySelector('[role="dialog"]'), null);
    assert.match(document.body.textContent, /Payment recorded\./);
    assert.match(document.querySelector(".table-panel").textContent, /PAYMENT-UI-TEST/);
    assert.match(document.querySelector(".table-panel").textContent, /1,050\.25/);
    assert.match(document.querySelector(".table-panel").textContent, /149\.75/);
    assert.equal((await env.DB.prepare("SELECT amount FROM payments WHERE reference='PAYMENT-UI-TEST'").first()).amount, 105025);
    globalThis.fetch = fetchCampus;
    const batchFilter = document.querySelector('[aria-label="Filter fee payments by batch"]');
    await settle(() => {
      batchFilter.value = "all";
      batchFilter.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
    });
    await settle(() => button("Find payment").click());
    await settle(() => {
      const reference = field("Bank or payment provider reference");
      setInput.call(reference, "PAYMENT-UI-TEST");
      reference.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    });
    await settle(() => submitPayment());
    assert.equal(batchFilter.value, "sandbox");
    assert.match(document.querySelector(".table-panel [role='status']").textContent, /Recorded payment found.*Rohan Learner.*1,050\.25/);
    assert.equal((await env.DB.prepare("SELECT COUNT(*) AS count FROM payments WHERE reference='PAYMENT-UI-TEST'").first()).count, 1);

    // Tab 5: Creating Trainer & Admins
    await settle(() => button("Creating Trainer & Admins").click());
    assert.match(document.body.textContent, /Meera Instructor/);
    assert.match(document.body.textContent, /Campus Owner/);
    assert.doesNotMatch(document.body.textContent, /Rohan Learner/);
    assert.ok(
      button("Create Trainer / Admin"),
      "Expected Create Trainer / Admin button",
    );
  } finally {
    globalThis.fetch = originalFetch;
    dom.window.close();
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  }
});
