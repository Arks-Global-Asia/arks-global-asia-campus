import { reconcilePublishedDays } from "./coverage.js";
import { materialTimes, releasedAt } from "./material-time.js";
import { classWindow, timestamp } from "../shared/class-time.js";
import { notifyCampus } from "./push.js";
import { announcePublishedResources, emitCampusNotification } from "./notifications.js";
import { sanitizeStudentFolderName } from "../shared/formats.js";
import {
  hasDirectDeepSeek,
  dispatchDirectEngineJob,
  DIRECT_GENERATION_LEASE,
  deepSeekModelOptions,
  acceptGenerationBatch,
  generationEvent,
  generationExhausted,
  generationBatchPlan,
  questionPromptKey,
  weeklyQuestionHistory,
  weeklyReviewProgress,
  weeklyFinalQuestions,
  assessmentDraftReview,
  applyAssessmentDraftReview,
  runDirectEngineJob,
} from "./deepseek.js";
import { checklistRoadmap, wordBodyText } from "./sop.js";
import {
  validQuestion,
  normalizeQuestions,
  written,
  objectiveCorrect,
  answerText,
  feedbackText,
} from "../shared/assessment.js";
import {
  one,
  rows,
  run,
  uid,
  hash,
  now,
  fail,
  json,
  member,
  admin,
  staff,
  isStaff,
  isBatchAssignedToTrainer,
  https,
  istDateInfo,
  restoreDriveEnrollment,
} from "./common.js";
import { setAdminPassword } from "./auth.js";
import { saveSource } from "./automation.js";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { DAILY_CONCEPT_INSTRUCTIONS, MIXED_TYPES, INTERVIEW_SOURCE_KINDS, INTERVIEW_INSTRUCTIONS, WEEKLY_INTERVIEW_INSTRUCTIONS, WEEKLY_REPLACEMENT_INSTRUCTIONS, WEEKLY_FINAL_QUESTION_INSTRUCTIONS, WRITTEN_GRADING_INSTRUCTIONS } from "../shared/interview.js";

const VERIFIED_DOC_FALLBACKS = [
  { match: /k8s|kubernetes|kubectl|pod|deployment|helm/i, url: "https://kubernetes.io/docs/home/", title: "Kubernetes Official Documentation" },
  { match: /docker|container|dockerfile|compose/i, url: "https://docs.docker.com/", title: "Docker Official Documentation" },
  { match: /azure|aks|arm|bicep|devops/i, url: "https://learn.microsoft.com/en-us/azure/", title: "Microsoft Azure Official Documentation" },
  { match: /terraform|hcl|iac/i, url: "https://developer.hashicorp.com/terraform/docs", title: "Terraform Official Documentation" },
  { match: /git|branch|rebase|commit|merge/i, url: "https://git-scm.com/doc", title: "Git Official Reference Documentation" },
  { match: /github|actions|workflow|ci\/cd/i, url: "https://docs.github.com/en/actions", title: "GitHub Actions Official Documentation" },
  { match: /ansible|playbook/i, url: "https://docs.ansible.com/", title: "Ansible Official Documentation" },
  { match: /linux|bash|shell|chmod|systemd/i, url: "https://man7.org/linux/man-pages/", title: "Linux Manual Pages & Shell Reference" },
];

export function calculateAssessmentSpec(resources = [], kind = "daily") {
  const countResources = Math.max(1, resources.length);
  const totalChars = resources.reduce(
    (sum, r) => sum + String(r.title || "").length + String(r.body || "").length,
    0,
  );
  const isWeekly = kind === "weekly";
  const minCount = isWeekly ? 25 : 20;
  const maxCount = isWeekly ? 50 : 40;
  const base = isWeekly ? 20 : 16;
  const perResource = isWeekly ? 3 : 4;
  const depthBonus = Math.floor(totalChars / 2500);
  const count = Math.max(
    minCount,
    Math.min(maxCount, base + countResources * perResource + depthBonus),
  );
  const duration = isWeekly
    ? Math.max(45, Math.min(120, Math.round(count * 1.5)))
    : Math.max(30, Math.min(90, Math.round(count * 1.5)));
  return {
    count,
    duration,
    question_types: [...MIXED_TYPES],
  };
}

export function sanitizeSummary(raw, questions = [], feedback = []) {
  const input = raw && typeof raw === "object" ? raw : {};
  let strengths = Array.isArray(input.strengths)
    ? input.strengths
        .map((s) => String(s || "").trim().slice(0, 400))
        .filter(Boolean)
        .slice(0, 8)
    : [];
  let improvements = Array.isArray(input.improvements)
    ? input.improvements
        .map((s) => String(s || "").trim().slice(0, 400))
        .filter(Boolean)
        .slice(0, 8)
    : [];
  let recommendations = Array.isArray(input.recommendations)
    ? input.recommendations
        .map((r) => {
          if (!r || typeof r !== "object") return null;
          const title = String(r.title || "").trim().slice(0, 200);
          if (!title) return null;
          const category = ["official_doc", "notes", "video"].includes(
            r.category,
          )
            ? r.category
            : "official_doc";
          let safeUrl = "";
          if (r.url && typeof r.url === "string") {
            try {
              const u = new URL(r.url.trim());
              if (u.protocol === "https:") safeUrl = u.href;
            } catch {}
          }
          if (category === "official_doc" && !safeUrl) {
            const matched = VERIFIED_DOC_FALLBACKS.find((f) =>
              f.match.test(title + " " + (r.description || "")),
            );
            safeUrl = matched ? matched.url : "https://kubernetes.io/docs/home/";
          }
          return {
            title,
            category,
            url: safeUrl,
            description: String(r.description || "").trim().slice(0, 500),
          };
        })
        .filter(Boolean)
        .slice(0, 8)
    : [];

  // Fallback synthesis if AI worker did not supply summary fields
  if (!strengths.length && questions.length && feedback.length) {
    const strongQs = questions.filter(
      (q, i) => (feedback[i]?.marks ?? 0) >= (q.marks || 1) * 0.7,
    );
    if (strongQs.length) {
      strengths = strongQs
        .slice(0, 3)
        .map((q) => `Solid understanding demonstrated on: ${String(q.prompt || "").slice(0, 120)}`);
    } else {
      strengths = ["Completed assessment attempt; review foundational concepts below."];
    }
  }
  if (!improvements.length && questions.length && feedback.length) {
    const weakQs = questions.filter(
      (q, i) => (feedback[i]?.marks ?? 0) < (q.marks || 1) * 0.7,
    );
    if (weakQs.length) {
      improvements = weakQs
        .slice(0, 3)
        .map((q) => `Review concept & syntax for: ${String(q.prompt || "").slice(0, 120)}`);
    } else {
      improvements = ["Strong performance across all evaluated topics. Continue practicing advanced YAML/CLI scenarios."];
    }
  }
  if (!recommendations.length && questions.length) {
    const allPrompts = questions.map((q) => q.prompt || "").join(" ");
    const matchedDocs = VERIFIED_DOC_FALLBACKS.filter((f) =>
      f.match.test(allPrompts),
    ).slice(0, 2);
    for (const doc of matchedDocs.length ? matchedDocs : [VERIFIED_DOC_FALLBACKS[0]]) {
      recommendations.push({
        title: doc.title,
        category: "official_doc",
        url: doc.url,
        description: "Review official reference guides and configuration specifications.",
      });
    }
    recommendations.push({
      title: "Batch Class Notes, Resource Creation Guides & Recordings",
      category: "notes",
      url: "",
      description: "Revisit your approved class notes and live session recordings in the Learning Library.",
    });
  }

  return { strengths, improvements, recommendations };
}

export async function wakeEngine(env, source_id = null) {
  if (!env.AZURE_ENGINE_URL || !env.AZURE_ENGINE_KEY) return false;
  const u = new URL(env.AZURE_ENGINE_URL);
  if (u.protocol !== "https:" || !u.hostname.endsWith(".azurewebsites.net"))
    fail(503, "Invalid Azure engine configuration.");
  let r;
  try {
    r = await fetch(u, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-functions-key": env.AZURE_ENGINE_KEY,
      },
      body: JSON.stringify({ source_id }),
      redirect: "error",
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    fail(
      503,
      "Azure engine could not be reached. The saved job can be retried.",
    );
  }
  if (!r.ok) {
    let snippet = "";
    try {
      const raw = await r.text();
      snippet = raw
        .replace(/[\r\n\t]+/g, " ")
        .replace(/(?:authorization|x-functions-key|x-arks-importer-token|cookie|set-cookie)\s*:\s*\S+/gi, "[redacted]")
        .trim()
        .slice(0, 200);
    } catch {}
    fail(
      503,
      `Azure rejected dispatch (HTTP ${r.status})${snippet ? `: ${snippet}` : ". Try again or check the engine."}`,
    );
  }
  return true;
}

export async function queueJob(db, kind, batch, entity, payload) {
  const existing = await one(
    db,
    "SELECT id FROM engine_jobs WHERE kind=? AND entity_id=? AND status IN ('pending','running')",
    kind,
    entity,
  );
  if (existing) return existing.id;
  const id = uid();
  const inserted = await run(
    db,
    "INSERT INTO engine_jobs(id,kind,batch_id,entity_id,payload,created) VALUES (?,?,?,?,?,?) ON CONFLICT DO NOTHING",
    id,
    kind,
    batch,
    entity,
    JSON.stringify(payload),
    now(),
  );
  if (inserted.meta?.changes) return id;
  const queued = await one(db, "SELECT id FROM engine_jobs WHERE kind=? AND entity_id=? ORDER BY created DESC LIMIT 1", kind, entity);
  return queued?.id || id;
}

async function dispatchSavedJobs(db, env, jobs) {
  const canUseDirect = hasDirectDeepSeek(env) && jobs.every((j) => ["generate_test", "evaluate_test"].includes(j.kind));
  const stageInPortal = canUseDirect && env.PORTAL_MANAGED_HTTP && jobs.every((j) => j.kind === "generate_test");
  let dispatchError = "";
  if (env.AZURE_ENGINE_URL && env.AZURE_ENGINE_KEY) {
    try {
      if (await wakeEngine(env)) return "";
    } catch (e) {
      dispatchError = e.status === 503 ? e.message : "The configured Azure engine endpoint is invalid.";
    }
  }
  if (stageInPortal) {
    for (const job of jobs) {
      await run(db, "UPDATE engine_jobs SET lease=?,result=COALESCE(result,?),error=NULL WHERE id=? AND status='pending'",
        DIRECT_GENERATION_LEASE, JSON.stringify({ directGeneration: true, questions: [] }), job.id);
    }
    return "";
  }
  if (canUseDirect) {
    for (const job of jobs) await dispatchDirectEngineJob(db, env, job.id);
    return "";
  }
  dispatchError ||= "The job was saved. Configure the Azure engine before dispatching it.";
  for (const job of jobs) {
    await run(db, "UPDATE engine_jobs SET error=? WHERE id=? AND status='pending'", dispatchError, job.id);
  }
  return dispatchError;
}

function validClassDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + "T00:00:00Z");
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function canReviewSavedQuestions(job, payload, progress) {
  const saved = progress.questions || [];
  return job.kind === "generate_test" && job.status === "failed" && payload.concept_interview &&
    saved.length > 0 && saved.length < payload.count &&
    (payload.question_types || []).every((type) => saved.some((question) => question.type === type));
}

function hasSavedSet(job, payload, progress) {
  const questions = progress.questions;
  return job.status === "failed" && payload.concept_interview &&
    Array.isArray(questions) && questions.length > 0 && questions.length <= payload.count &&
    questions.every(validQuestion) &&
    new Set(questions.map(q => questionPromptKey(q.prompt))).size === questions.length;
}

// Only the server's saved checkpoint can be published. A preview fingerprint
// prevents a stale tab from publishing a different set after a retry.
export async function savedAssessment(db, u, input, publish) {
  const job = await one(db, "SELECT * FROM engine_jobs WHERE id=? AND kind='generate_test'", input.id);
  if (!job?.batch_id) fail(404, "Generation job not found.");
  const batch = await member(db, u, job.batch_id);
  const payload = JSON.parse(job.payload);
  const progress = JSON.parse(job.result || "{}");
  if (!hasSavedSet(job, payload, progress) || batch.course_id !== payload.course_id)
    fail(409, "No valid saved set is available. Refresh the generation jobs.");
  if (await scheduledAssessmentBlock(db, job.entity_id))
    fail(409, "This assessment already exists or was previously published.");
  for (const id of payload.source_ids) {
    const source = await one(db, `SELECT kind FROM content WHERE id=? AND published=1
      AND course_id=? AND (batch_id=? OR batch_id IS NULL) AND topic_order<=?`,
      id, batch.course_id, batch.id, payload.topic_order);
    if (!source || !INTERVIEW_SOURCE_KINDS.includes(source.kind))
      fail(409, "A source is no longer approved for this assessment.");
  }
  const questions = normalizeQuestions(progress.questions);
  const fingerprint = await hash(JSON.stringify([job.id, job.payload, job.result]));
  if (!publish) return { questions, fingerprint, title: payload.title, batch: batch.name,
    duration: payload.duration, locked: payload.topic_order > batch.covered };
  if (input.fingerprint !== fingerprint) fail(409, "Review the current questions before publishing.");
  const published = now();
  const auditId = uid();
  const result = JSON.stringify(generationEvent({ questions, events: progress.events, publicationId: auditId },
    "staff_published", { saved: questions.length }));
  const finalPayload = JSON.stringify({ ...payload, original_question_count: payload.original_question_count ?? payload.count,
    count: questions.length, question_types: [...new Set(questions.map(q => q.type))] });
  // Claim this exact failed revision and create the test and audit entry atomically.
  await db.batch([
    db.prepare(`UPDATE engine_jobs SET status='complete',payload=?,result=?,finished=?,lease=NULL,error=NULL
      WHERE id=? AND status='failed' AND payload=? AND result=?
      AND NOT EXISTS (SELECT 1 FROM engine_jobs other WHERE other.kind='generate_test' AND other.entity_id=?
        AND other.id<>? AND other.status IN ('pending','running'))`)
      .bind(finalPayload, result, published, job.id, job.payload, job.result, job.entity_id, job.id),
    db.prepare(`INSERT INTO tests(id,course_id,title,kind,topic_order,duration,questions,published,batch_id,source_ids,ai_generated)
      SELECT entity_id,?,?,?,?,?,?,1,batch_id,?,1 FROM engine_jobs WHERE id=? AND result=?`)
      .bind(payload.course_id, payload.title, payload.kind, payload.topic_order, payload.duration,
        JSON.stringify(questions), JSON.stringify(payload.source_ids), job.id, result),
    db.prepare(`INSERT INTO audit(id,actor,action,entity,created)
      SELECT ?,?,'publish:tests',entity_id,? FROM engine_jobs WHERE id=? AND result=?`)
      .bind(auditId, u.id, published, job.id, result),
  ]);
  if (!await one(db, "SELECT id FROM audit WHERE id=?", auditId))
    fail(409, "This job changed. Refresh the generation jobs.");
  return { id: job.entity_id, batch_id: batch.id, course_id: batch.course_id, title: payload.title, duration: payload.duration };
}

async function scheduledAssessmentBlock(db, testId) {
  const test = await one(db, "SELECT published FROM tests WHERE id=?", testId);
  if (Number(test?.published) === 1) return "already_published";
  const publication = await one(db,
    "SELECT id FROM audit WHERE entity=? AND action IN ('publish:tests','unpublish:tests') LIMIT 1",
    testId);
  if (publication) return "already_published";
  return test ? "already_generated" : null;
}

export async function scheduleAssessmentsForCampus(db, env, options = {}) {
  const info = istDateInfo(options.reference_date || new Date());
  const isSunday = info.dayOfWeek === 0;
  const mode = options.mode || (isSunday ? "weekly" : "daily");
  if (!["daily", "weekly"].includes(mode)) fail(400, "Choose Daily or Weekly.");
  if (options.class_date && !validClassDate(options.class_date)) fail(400, "Choose a valid class date.");

  // Hard rule: Never run a Daily Test on Sunday unless explicitly forced via Studio date-picker
  if (isSunday && mode === "daily" && !options.force_daily_on_sunday) {
    return {
      mode: "skipped_sunday_daily",
      ist_date: info.dateKey,
      results: [],
      message: "Daily tests do not run on Sundays. Sunday 9:00 AM IST runs the Weekly Test.",
    };
  }

  if (!options.trainer_user) await reconcilePublishedDays(db);
  let activeBatches = options.batch_id
    ? await rows(
        db,
        "SELECT * FROM batches WHERE id=? AND status='active'",
        options.batch_id,
      )
    : await rows(db, "SELECT * FROM batches WHERE status='active'");

  if (options.trainer_user && options.trainer_user.role === "trainer") {
    activeBatches = activeBatches.filter((b) =>
      isBatchAssignedToTrainer(b, options.trainer_user),
    );
  }

  const results = [];
  const queuedJobIds = [];
  let queuedAny = false;

  for (const b of activeBatches) {
    if (!options.batch_id) {
      const srcRow = await one(
        db,
        "SELECT config FROM automation_sources WHERE batch_id=?",
        b.id,
      );
      if (srcRow?.config) {
        try {
          if (JSON.parse(srcRow.config).auto_daily_test === false) {
            results.push({
              batch_id: b.id,
              batch_name: b.name,
              kind: mode,
              status: "skipped",
              reason: "auto_schedule_disabled",
            });
            continue;
          }
        } catch {}
      }
    }
    if (mode === "weekly") {
      const requestedCount = options.count == null ? null : Number(options.count);
      if (requestedCount !== null && (!Number.isInteger(requestedCount) || requestedCount < 25 || requestedCount > 100)) {
        fail(400, "Choose a weekly question count between 25 and 100.");
      }
      const hasCustomStart = Boolean(options.week_start);
      const hasCustomEnd = Boolean(options.week_end);
      const weekStart = hasCustomStart
        ? String(options.week_start).trim()
        : info.weekMondayKey;
      const weekEnd = hasCustomEnd
        ? String(options.week_end).trim()
        : info.weekSaturdayKey;
      if (
        !validClassDate(weekStart) || !validClassDate(weekEnd)
      ) {
        fail(400, "Choose valid week start and end dates (YYYY-MM-DD).");
      }
      if (weekStart > weekEnd) {
        fail(400, "Start date must be on or before end date.");
      }
      const [sy, sm, sd] = weekStart.split("-").map(Number);
      const [ey, em, ed] = weekEnd.split("-").map(Number);
      const spanDays = Math.round(
        (Date.UTC(ey, em - 1, ed) - Date.UTC(sy, sm - 1, sd)) / 86400000,
      );
      if (spanDays > 7) {
        fail(400, "Choose a start and end date no more than one week apart.");
      }

      const [rangeStartUtc, rangeEndUtc] = classWindow(weekStart, weekEnd);
      const isCustomRange = spanDays !== 5 || new Date(weekStart + "T00:00:00Z").getUTCDay() !== 1;
      const entityId = isCustomRange
        ? `weekly-${b.id}-${weekStart}-to-${weekEnd}`
        : `weekly-${b.id}-${weekStart}`;

      const block = await scheduledAssessmentBlock(db, entityId);
      if (block) {
        results.push({ batch_id: b.id, batch_name: b.name, kind: "weekly", status: "skipped", reason: block, test_id: entityId });
        continue;
      }

      // Find all approved learning materials published within [weekStart, weekEnd] IST
      const weekMaterials = await rows(
        db,
        `SELECT c.* FROM content c
         ${materialTimes}
         WHERE c.course_id = ?
          AND (c.batch_id = ? OR c.batch_id IS NULL)
          AND c.published = 1
          AND c.kind IN ('notes','slides')
          AND (TRIM(COALESCE(c.body,'')) <> '' OR c.file_id IS NOT NULL)
          AND (
            (i.class_date >= ? AND i.class_date <= ?)
            OR (COALESCE(i.class_date, '') = '' AND COALESCE(${releasedAt}, c.created) >= ? AND COALESCE(${releasedAt}, c.created) < ?)
          )
         ORDER BY c.topic_order ASC, c.created ASC`,
        b.course_id,
        b.id,
        weekStart,
        weekEnd,
        rangeStartUtc,
        rangeEndUtc,
      );

      const uniqueMaterials = [
        ...new Map(weekMaterials.filter((m) => options.trainer_user || m.topic_order <= b.covered).map((m) => [m.id, m])).values(),
      ].slice(0, 30);

      if (!uniqueMaterials.length) {
        results.push({
          batch_id: b.id,
          batch_name: b.name,
          kind: "weekly",
          status: "skipped",
          reason: weekMaterials.length ? "topics_not_covered" : "no_classes_this_week",
          covered: b.covered,
          week_start: weekStart,
          week_end: weekEnd,
        });
        continue;
      }

      const spec = calculateAssessmentSpec(uniqueMaterials, "weekly");
      const count = requestedCount ?? spec.count;
      const maxTopicOrder = Math.max(
        1,
        ...uniqueMaterials.map((c) => Number(c.topic_order) || 1),
      );
      const jobId = await queueJob(db, "generate_test", b.id, entityId, {
        title: `Weekly Assessment (${weekStart} to ${weekEnd})`,
        kind: "weekly",
        count,
        question_types: spec.question_types,
        duration: Math.max(45, Math.min(120, Math.round(count * 1.5))),
        course_id: b.course_id,
        topic_order: maxTopicOrder,
        source_ids: uniqueMaterials.map((c) => c.id),
        concept_interview: true,
        auto_publish: false,
      });
      queuedAny = true;
      queuedJobIds.push(jobId);
      results.push({
        batch_id: b.id,
        batch_name: b.name,
        kind: "weekly",
        status: "queued",
        job_id: jobId,
        test_id: entityId,
        week_start: weekStart,
        week_end: weekEnd,
        count,
        source_count: uniqueMaterials.length,
      });
    } else {
      const targetClassDate = options.class_date
        ? String(options.class_date).trim()
        : info.prevDateKey;
      const entityId = `daily-${b.id}-${targetClassDate}`;
      const block = await scheduledAssessmentBlock(db, entityId);
      if (block) {
        results.push({ batch_id: b.id, batch_name: b.name, kind: "daily", status: "skipped", reason: block, test_id: entityId });
        continue;
      }

      const [windowStartUtc, windowEndUtc] = classWindow(targetClassDate);
      const dayMaterials = await rows(
        db,
        `SELECT c.* FROM content c
         ${materialTimes}
         WHERE c.course_id = ?
           AND (c.batch_id = ? OR c.batch_id IS NULL)
           AND c.published = 1
           AND c.kind IN ('notes','slides')
           AND (TRIM(COALESCE(c.body,'')) <> '' OR c.file_id IS NOT NULL)
           AND (
             i.class_date = ?
             OR (COALESCE(i.class_date, '') = '' AND COALESCE(${releasedAt}, c.created) >= ? AND COALESCE(${releasedAt}, c.created) < ?)
           )
         ORDER BY c.topic_order ASC, c.created ASC`,
        b.course_id,
        b.id,
        targetClassDate,
        windowStartUtc,
        windowEndUtc,
      );

      const uniqueMaterials = [
        ...new Map(dayMaterials.filter((item) => options.trainer_user || item.topic_order <= b.covered).map((item) => [item.id, item])).values(),
      ].slice(0, 30);

      if (!uniqueMaterials.length) {
        results.push({
          batch_id: b.id,
          batch_name: b.name,
          kind: "daily",
          status: "skipped",
          reason: dayMaterials.length ? "topics_not_covered" : "no_class_materials",
          covered: b.covered,
          class_date: targetClassDate,
        });
        continue;
      }

      const spec = calculateAssessmentSpec(uniqueMaterials, "daily");
      const minimumCount = options.trainer_user ? 10 : 20;
      const requestedCount = Number(options.count);
      const count = Number.isInteger(requestedCount) && requestedCount >= minimumCount
        ? Math.min(100, requestedCount) : spec.count;
      const maxTopicOrder = Math.max(
        1,
        ...uniqueMaterials.map((c) => Number(c.topic_order) || 1),
      );
      const jobId = await queueJob(db, "generate_test", b.id, entityId, {
        title: `Daily Assessment — ${targetClassDate}`,
        kind: "daily",
        count,
        question_types: spec.question_types,
        duration: spec.duration,
        course_id: b.course_id,
        topic_order: maxTopicOrder,
        source_ids: uniqueMaterials.map((c) => c.id),
        concept_interview: true,
        auto_publish: false,
      });
      queuedAny = true;
      queuedJobIds.push(jobId);
      results.push({
        batch_id: b.id,
        batch_name: b.name,
        kind: "daily",
        status: "queued",
        job_id: jobId,
        test_id: entityId,
        class_date: targetClassDate,
        count,
        source_count: uniqueMaterials.length,
      });
    }
  }

  const dispatchError = queuedAny
    ? await dispatchSavedJobs(db, env, queuedJobIds.map((id) => ({ id, kind: "generate_test" })))
    : "";

  const queuedCount = results.filter((r) => r.status === "queued").length;
  const skippedReason = results[0]?.reason || "";
  const message =
    queuedCount > 0
      ? dispatchError || `Saved ${queuedCount} ${mode} draft request${queuedCount > 1 ? "s" : ""}. Track generation in Assessments.`
      : skippedReason === "no_class_materials"
        ? `No published notes or slides on ${results[0]?.class_date || "the selected date"}.`
        : skippedReason === "no_classes_this_week"
          ? `No published notes or slides between ${results[0]?.week_start || ""} and ${results[0]?.week_end || ""}.`
          : skippedReason === "topics_not_covered"
            ? `Published notes or slides were found, but batch coverage ends at Day ${results[0].covered}. Update Topics covered in class for lessons already taught.`
            : skippedReason === "already_published"
            ? "An assessment for this batch and date or date range has already been published."
            : skippedReason === "already_generated"
              ? "A draft already exists. Review or delete it in Assessments before generating a replacement."
              : "Schedule check completed.";

  return {
    mode,
    ist_date: info.dateKey,
    results,
    dispatch_error: dispatchError,
    message,
  };
}

export function safeConfig(d) {
  const email = String(d.support_email || "").trim();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    fail(400, "Invalid support email.");
  const whatsapp = https(d.whatsapp_url);
  if (
    whatsapp &&
    !["chat.whatsapp.com", "wa.me", "api.whatsapp.com"].includes(
      new URL(whatsapp).hostname,
    )
  )
    fail(400, "Use an official WhatsApp link.");
  const roadmap = d.roadmap || [];
  if (
    !Array.isArray(roadmap) ||
    roadmap.length > 100 ||
    roadmap.some((r) => !r.title || !r.detail)
  )
    fail(400, "Each roadmap item needs a title and description.");
  const folder = d.submission_folder || "";
  if (folder && !/^[\w-]{10,200}$/.test(folder))
    fail(400, "Enter the destination Drive folder ID.");
  const trainerId = String(d.trainer_id || "").trim();
  const trainerIds = Array.isArray(d.trainer_ids)
    ? [...new Set(d.trainer_ids.map((x) => String(x || "").trim()).filter(Boolean))]
    : trainerId
      ? [trainerId]
      : [];
  return {
    support_email: email,
    whatsapp_url: whatsapp,
    overview: String(d.overview || "").slice(0, 30000),
    roadmap,
    submission_folder: folder,
    pass_mark: Math.min(100, Math.max(1, Number(d.pass_mark) || 70)),
    sop_content_id: d.sop_content_id || "",
    require_google_group: !!d.require_google_group,
    trainer_id: trainerId,
    trainer_ids: trainerIds,
  };
}

export async function ensureUnassignedCourse(db) {
  await run(
    db,
    "INSERT OR IGNORE INTO courses (id,title,description,syllabus,fee,currency) VALUES ('unassigned','Unassigned','Pending course assignment','[{\"title\":\"Pending\",\"detail\":\"Tag a course to this batch\"}]',0,'INR')",
  );
}

export async function decompressionBytes(bytes, format = "deflate-raw") {
  if (typeof DecompressionStream === "function") {
    try {
      const ds = new DecompressionStream(format);
      return new Uint8Array(await new Response(new Response(bytes).body.pipeThrough(ds)).arrayBuffer());
    } catch {}
  }
  return bytes;
}

export async function extractReadableTextFromSopBuffer(buf, fileName = "") {
  const lower = String(fileName || "").toLowerCase();
  if (/\.docx$/i.test(lower)) {
    try { return wordBodyText(buf); } catch { return ""; }
  }
  if (/\.pdf$/i.test(lower)) {
    const rawLatin = new TextDecoder("latin1").decode(buf);
    const extracted = [];
    const streamRegex = /stream[\r\n]+([\s\S]*?)[\r\n]+endstream/g;
    let m;
    while ((m = streamRegex.exec(rawLatin)) !== null) {
      const streamStr = m[1];
      let decodedStream = streamStr;
      try {
        const bytes = new Uint8Array(streamStr.length);
        for (let i = 0; i < streamStr.length; i++)
          bytes[i] = streamStr.charCodeAt(i) & 0xff;
        const inflated = await decompressionBytes(bytes, "deflate");
        decodedStream = new TextDecoder("latin1").decode(inflated);
      } catch {}
      const strLiterals = decodedStream.match(/\(([^()\\]|\\.)*\)/g) || [];
      if (strLiterals.length) {
        const line = strLiterals
          .map((lit) =>
            lit
              .slice(1, -1)
              .replace(/\\n/g, "\n")
              .replace(/\\r/g, " ")
              .replace(/\\\(/g, "(")
              .replace(/\\\)/g, ")"),
          )
          .join(" ")
          .replace(/\s+/g, " ")
          .trim();
        if (line.length > 2) extracted.push(line);
      }
    }
    if (extracted.length) return extracted.join("\n").trim();
    const asciiLines =
      rawLatin
        .match(/[A-Za-z0-9][A-Za-z0-9 ,.:;()\-_/|&+#]{4,}/g)
        ?.filter(
          (l) =>
            !/^(obj|endobj|stream|endstream|xref|trailer|startxref|Type|Font|Page|Parent|Resources|Filter|FlateDecode|Length)/i.test(
              l.trim(),
            ),
        ) || [];
    if (asciiLines.length) return asciiLines.join("\n").trim();
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(buf).trim();
}

export async function parseSopIntoWeeklyAndDailyGoals(rawText, env = {}) {
  const exact = checklistRoadmap(String(rawText || ""));
  if (exact.length) return exact;
  const cleanText = String(rawText || "")
    .replace(/\r\n/g, "\n")
    .trim()
    .slice(0, 45000);

  if (env?.DEEPSEEK_API_KEY) {
    try {
      const res = await fetch("https://api.deepseek.com/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${env.DEEPSEEK_API_KEY}`,
        },
        body: JSON.stringify({
          ...deepSeekModelOptions(env),
          temperature: 0.2,
          response_format: { type: "json_object" },
          messages: [
            {
              role: "system",
              content:
                'Extract a structured Course SOP Roadmap divided into Weekly Goals and Daily Goals. Return strict JSON: {"syllabus":[{"week":"Week 1 — Weekly Goal Title","weekly_goal":"Core outcome for the week","title":"Day 1 — Topic Title","daily_goal":"Specific daily goal and hands-on tasks","detail":"Weekly Goal: ... | Daily Goal: ..."}]} with 1 to 100 items. Do not use rigid calendar dates so batches can shift start/end dates flexibly.',
            },
            {
              role: "user",
              content: cleanText,
            },
          ],
        }),
        signal: AbortSignal.timeout(15000),
      });
      if (res.ok) {
        const data = await res.json();
        const parsed = JSON.parse(
          data.choices?.[0]?.message?.content || "{}",
        );
        if (Array.isArray(parsed.syllabus) && parsed.syllabus.length > 0) {
          const normalized = parsed.syllabus
            .slice(0, 100)
            .map((item, idx) => {
              const week = String(
                item.week || item.weekly_goal || `Week ${Math.floor(idx / 5) + 1}`,
              )
                .trim()
                .slice(0, 160);
              const rawTitle = String(
                item.title || `Day ${idx + 1} — Topic ${idx + 1}`,
              )
                .trim()
                .slice(0, 200);
              const dailyGoal = String(
                item.daily_goal || item.detail || "Complete daily guided practice and review.",
              )
                .trim()
                .slice(0, 800);
              const detail = String(
                item.detail ||
                  (week ? `Weekly Goal: ${week} · Daily Goal: ${dailyGoal}` : dailyGoal),
              )
                .trim()
                .slice(0, 1000);
              return {
                week,
                weekly_goal: String(item.weekly_goal || week).slice(0, 300),
                title: rawTitle,
                daily_goal: dailyGoal,
                detail,
              };
            })
            .filter((s) => s.title && s.detail);
          if (normalized.length) return normalized;
        }
      }
    } catch {}
  }

  // Deterministic Weekly & Daily Goal parser fallback
  const lines = cleanText
    .split(/\n+/)
    .map((l) => l.replace(/^[\s•*\-]+/, "").trim())
    .filter(Boolean);

  let currentWeek = "Week 1 — Core Foundations";
  let currentWeeklyGoal = "Establish foundational concepts and hands-on workflow";
  const items = [];
  let pendingItem = null;

  const flushPending = () => {
    if (!pendingItem) return;
    const dg =
      pendingItem.daily_goal.trim() ||
      `Master ${pendingItem.title} with guided hands-on lab tasks.`;
    items.push({
      week: pendingItem.week,
      weekly_goal: pendingItem.weekly_goal,
      title: pendingItem.title.slice(0, 200),
      daily_goal: dg.slice(0, 800),
      detail: `Weekly Goal: ${pendingItem.weekly_goal} | Daily Goal: ${dg}`.slice(
        0,
        1000,
      ),
    });
    pendingItem = null;
  };

  for (const rawLine of lines) {
    const line = rawLine.replace(/^#+\s*/, "").trim();
    if (!line) continue;

    const weekMatch = line.match(
      /^(?:week|module|phase|sprint|unit)\s*(\d+)\s*[:\-–—.]?\s*(.*)$/i,
    );
    if (weekMatch) {
      flushPending();
      const weekNum = weekMatch[1];
      const weekTitle =
        weekMatch[2]?.trim() || `Module ${weekNum} Milestone`;
      currentWeek = `Week ${weekNum} — ${weekTitle}`;
      currentWeeklyGoal = weekTitle;
      continue;
    }

    const weeklyGoalMatch = line.match(/^weekly\s*goal\s*[:\-–—]\s*(.+)$/i);
    if (weeklyGoalMatch) {
      currentWeeklyGoal = weeklyGoalMatch[1].trim();
      if (!currentWeek.includes(currentWeeklyGoal)) {
        currentWeek = `${currentWeek.split("—")[0].trim()} — ${currentWeeklyGoal}`;
      }
      continue;
    }

    const dayMatch = line.match(
      /^(?:day|session|topic|lecture|class)\s*(\d+)\s*[:\-–—.]?\s*(.*)$/i,
    );
    if (dayMatch) {
      flushPending();
      const dayNum = dayMatch[1];
      const rest = dayMatch[2]?.trim() || `Core Session ${dayNum}`;
      const [topicPart, ...goalParts] = rest.split(/\s*(?:\||—|–|->|:)\s*/);
      const titleText = `Day ${dayNum} — ${(topicPart || rest).trim()}`;
      const inlineGoal = goalParts.join(" — ").trim();
      pendingItem = {
        week: currentWeek,
        weekly_goal: currentWeeklyGoal,
        title: titleText,
        daily_goal: inlineGoal,
      };
      continue;
    }

    const dailyGoalMatch = line.match(
      /^(?:daily\s*goal|goal|objective|lab|task|deliverable|outcome)s?\s*[:\-–—]\s*(.+)$/i,
    );
    if (dailyGoalMatch) {
      if (pendingItem) {
        pendingItem.daily_goal = pendingItem.daily_goal
          ? `${pendingItem.daily_goal}; ${dailyGoalMatch[1].trim()}`
          : dailyGoalMatch[1].trim();
      } else {
        const dayIndex = items.length + 1;
        pendingItem = {
          week: currentWeek,
          weekly_goal: currentWeeklyGoal,
          title: `Day ${dayIndex} — ${dailyGoalMatch[1].trim().slice(0, 70)}`,
          daily_goal: dailyGoalMatch[1].trim(),
        };
      }
      continue;
    }

    if (pendingItem) {
      pendingItem.daily_goal = pendingItem.daily_goal
        ? `${pendingItem.daily_goal} · ${line}`
        : line;
    } else if (line.length >= 4) {
      const parts = line.split(/\s*[:\-–—|]\s*/);
      const dayIdx = items.length + 1;
      const weekIdx = Math.floor((dayIdx - 1) / 5) + 1;
      if (items.length > 0 && (dayIdx - 1) % 5 === 0 && currentWeek.startsWith("Week 1 ")) {
        currentWeek = `Week ${weekIdx} — Module ${weekIdx}`;
        currentWeeklyGoal = `Complete Week ${weekIdx} practical milestones`;
      }
      const topicTitle = parts[0].trim();
      const goalDetail =
        parts.slice(1).join(": ").trim() ||
        `Complete ${topicTitle} concepts and hands-on lab exercises.`;
      items.push({
        week: currentWeek,
        weekly_goal: currentWeeklyGoal,
        title: /^day\s*\d+/i.test(topicTitle)
          ? topicTitle.slice(0, 200)
          : `Day ${dayIdx} — ${topicTitle}`.slice(0, 200),
        daily_goal: goalDetail.slice(0, 800),
        detail: `Weekly Goal: ${currentWeeklyGoal} | Daily Goal: ${goalDetail}`.slice(
          0,
          1000,
        ),
      });
    }
  }
  flushPending();

  if (!items.length) {
    return [
      {
        week: "Week 1 — Course Foundations",
        weekly_goal: "Understand core workflow and environment setup",
        title: "Day 1 — Course Overview & Environment Setup",
        daily_goal: cleanText.slice(0, 400) || "Complete foundational setup",
        detail: `Weekly Goal: Understand core workflow and environment setup | Daily Goal: ${cleanText.slice(0, 400) || "Complete foundational setup"}`,
      },
    ];
  }
  return items.slice(0, 100);
}

export async function ensureDefaultBatchGroup(db, batchId, batchName) {
  let g = await one(
    db,
    "SELECT * FROM access_groups WHERE batch_id=? ORDER BY id LIMIT 1",
    batchId,
  );
  if (!g) {
    const gid = uid();
    const gname = String(batchName || batchId).trim().slice(0, 200) || "Batch Group";
    await run(
      db,
      "INSERT INTO access_groups (id,name,google_group,batch_id) VALUES (?,?,?,?)",
      gid,
      gname,
      "",
      batchId,
    );
    g = await one(db, "SELECT * FROM access_groups WHERE id=?", gid);
  }
  return g;
}

export async function featureRoutes(req, env, u) {
  const db = env.DB,
    p = new URL(req.url).pathname;
  if (p === "/api/admin/assessment-generation" && req.method === "GET") {
    staff(u);
    const batchId = new URL(req.url).searchParams.get("batch");
    const batches = batchId ? [await member(db, u, batchId)] : await rows(db, "SELECT id,config FROM batches");
    const allowed = batches.filter((batch) => isBatchAssignedToTrainer(batch, u)).map((batch) => batch.id);
    if (!allowed.length) return json({ jobs: [] });
    const jobs = await rows(db, `SELECT id,batch_id,entity_id,status,error,created,started,finished,payload,result,lease
      FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY entity_id ORDER BY
        CASE WHEN status IN ('pending','running') THEN 0 ELSE 1 END,
        created DESC, id DESC) AS position
        FROM engine_jobs WHERE kind='generate_test' AND batch_id IN (${allowed.map(() => "?").join(",")})) AS generations
      WHERE position=1 AND (status<>'complete' OR EXISTS (SELECT 1 FROM tests WHERE tests.id=generations.entity_id))
      ORDER BY CASE WHEN status IN ('pending','running') THEN 0 WHEN status='failed' THEN 1 ELSE 2 END, created DESC LIMIT 25`, ...allowed);
    return json({ jobs: jobs.map(({ payload, result, lease, started, ...job }) => {
      const request = JSON.parse(payload);
      const progress = JSON.parse(result || "{}");
      const age = Date.now() - Date.parse(started);
      const canAdvance = hasDirectDeepSeek(env) && (
        (job.status === "pending" && lease === DIRECT_GENERATION_LEASE) ||
        (job.status === "running" && progress.directGeneration && age > 120000)
      );
      const expired = job.status === "running" && age > 45 * 60000;
      const directUnavailable = job.status === "pending" && lease === DIRECT_GENERATION_LEASE && !hasDirectDeepSeek(env);
      return {
        ...job, started, title: request.title, question_count: request.count,
        original_question_count: request.original_question_count,
        source_count: request.source_ids?.length || 0,
        events: progress.events || [],
        generated_count: progress.questions?.length || 0, can_advance: Boolean(canAdvance),
        published_saved: Boolean(progress.publicationId),
        can_publish_saved: Boolean(hasSavedSet(job, request, progress)),
        can_review_saved: Boolean(canReviewSavedQuestions({ kind: "generate_test", status: job.status }, request, progress)),
        can_retry: job.status === "failed" || (job.status === "pending" && !canAdvance) || (expired && !canAdvance),
        error: job.error || (expired && !canAdvance ? "The generation job stopped reporting progress. Use Retry to resume." : directUnavailable ? "DeepSeek is no longer configured on the portal server." : null),
      };
    }) });
  }
  if (p === "/api/admin/assessment-generation" && req.method === "POST") {
    staff(u);
    if (!hasDirectDeepSeek(env)) fail(503, "DeepSeek is not configured on the portal server.");
    const { id } = await req.json();
    const job = await one(db, "SELECT batch_id FROM engine_jobs WHERE id=? AND kind='generate_test'", id);
    if (!job?.batch_id) fail(404, "Assessment job not found.");
    await member(db, u, job.batch_id);
    await runDirectEngineJob(db, env, id, true);
    return json({ ok: true });
  }
  if (p === "/api/admin/features" && req.method === "GET") {
    staff(u);
    let allBatches = await rows(db, "SELECT id,config FROM batches");
    if (u.role === "trainer") {
      allBatches = allBatches.filter((b) => isBatchAssignedToTrainer(b, u));
    }
    const allowedBatchIds = new Set(allBatches.map((b) => b.id));
    let groups = await rows(db, "SELECT * FROM access_groups");
    let members = await rows(db, "SELECT * FROM group_members");
    let jobs = await rows(
      db,
      "SELECT id,kind,batch_id,entity_id,status,error,created,finished FROM engine_jobs ORDER BY created DESC LIMIT 100",
    );
    let drive_sops = await rows(
      db,
      "SELECT i.id,i.title,i.kind,i.status,i.file_id,i.source_url,s.batch_id FROM import_items i JOIN automation_sources s ON s.id=i.source_id WHERE i.status IN ('pending','published') AND (i.kind='sop' OR lower(i.title) LIKE '%sop%' OR lower(i.title) LIKE '%syllabus%' OR lower(i.title) LIKE '%roadmap%' OR lower(i.title) LIKE '%curriculum%') ORDER BY i.created DESC LIMIT 50",
    );
    if (u.role === "trainer") {
      groups = groups.filter((g) => allowedBatchIds.has(g.batch_id));
      const allowedGroupIds = new Set(groups.map((g) => g.id));
      members = members.filter((m) => allowedGroupIds.has(m.group_id));
      jobs = jobs.filter((j) => !j.batch_id || allowedBatchIds.has(j.batch_id));
      drive_sops = drive_sops.filter((s) => allowedBatchIds.has(s.batch_id));
    }
    const azureReady = !!(env.AZURE_ENGINE_URL && env.AZURE_ENGINE_KEY);
    const deepseekDirect = hasDirectDeepSeek(env);
    return json({
      groups,
      members,
      jobs,
      drive_sops,
      engine_ready: azureReady || deepseekDirect,
      azure_engine_ready: azureReady,
      deepseek_direct: deepseekDirect,
      google_ready: !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
      auth_mode: env.AUTH_MODE || "google",
    });
  }
  if (p === "/api/admin/password" && req.method === "POST")
    return setAdminPassword(db, u, await req.json());
  if (p === "/api/admin/confirm-coverage" && req.method === "POST") {
    staff(u);
    const { batch_id, day } = await req.json();
    const batch = await member(db, u, batch_id);
    if (!Number.isInteger(day) || day < 1 || day > 100)
      fail(400, "Choose a class day from 1 to 100.");
    const changed = await run(db,
      "UPDATE batches SET covered=? WHERE id=? AND covered<?", day, batch.id, day);
    if (changed.meta?.changes) {
      await run(db, "INSERT INTO audit (id,actor,action,entity,created) VALUES (?,?,?,?,?)",
        uid(), u.id, `confirm:coverage:day-${day}`, batch.id, now());
    }
    return json({ message: `Coverage recorded through at least Day ${day} for ${batch.name}.` });
  }
  if (p === "/api/admin/batch-config" && req.method === "POST") {
    staff(u);
    const d = await req.json();
    const b = await member(db, u, d.batch_id);
    const oldCfg = JSON.parse(b.config || "{}");
    const mergedCfg = safeConfig({
      ...oldCfg,
      ...d,
      trainer_id:
        d.trainer_id !== undefined ? d.trainer_id : oldCfg.trainer_id || "",
      trainer_ids:
        d.trainer_ids !== undefined ? d.trainer_ids : oldCfg.trainer_ids,
    });
    if (d.covered !== undefined) {
      const cov = Math.max(0, Math.min(100, Math.floor(Number(d.covered) || 0)));
      await run(
        db,
        "UPDATE batches SET config=?, covered=? WHERE id=?",
        JSON.stringify(mergedCfg),
        cov,
        d.batch_id,
      );
    } else {
      await run(
        db,
        "UPDATE batches SET config=? WHERE id=?",
        JSON.stringify(mergedCfg),
        d.batch_id,
      );
    }
    return json({ ok: true });
  }
  if (p === "/api/admin/batch-trainer" && req.method === "POST") {
    staff(u);
    const d = await req.json();
    const batchId = String(d.batch_id || "").trim();
    const b = await one(db, "SELECT * FROM batches WHERE id=?", batchId);
    if (!b) fail(404, "Batch not found.");
    const oldCfg = JSON.parse(b.config || "{}");
    let nextTrainerId = oldCfg.trainer_id || "";
    let nextTrainerIds = Array.isArray(oldCfg.trainer_ids)
      ? oldCfg.trainer_ids
      : nextTrainerId
        ? [nextTrainerId]
        : [];
    if (d.trainer_id !== undefined) {
      admin(u);
      const tid = String(d.trainer_id || "").trim();
      if (tid) {
        const trainerUser = await one(
          db,
          "SELECT id,role FROM users WHERE id=?",
          tid,
        );
        if (!trainerUser || !["trainer", "admin"].includes(trainerUser.role))
          fail(400, "Choose a valid trainer or administrator.");
      }
      nextTrainerId = tid;
      nextTrainerIds = Array.isArray(d.trainer_ids)
        ? d.trainer_ids.map((x) => String(x || "").trim()).filter(Boolean)
        : tid
          ? [tid]
          : [];
    } else {
      await member(db, u, batchId);
    }
    const updatedCfg = safeConfig({
      ...oldCfg,
      trainer_id: nextTrainerId,
      trainer_ids: nextTrainerIds,
    });
    await run(
      db,
      "UPDATE batches SET config=? WHERE id=?",
      JSON.stringify(updatedCfg),
      batchId,
    );
    if (typeof d.drive_folder === "string" && d.drive_folder.trim()) {
      await saveSource(
        db,
        batchId,
        d.drive_folder.trim(),
        true,
        d.drive_config !== undefined ? d.drive_config : null,
      );
    }
    await run(
      db,
      "INSERT INTO audit (id,actor,action,entity,created) VALUES (?,?,?,?,?)",
      uid(),
      u.id,
      "assign_trainer:batch",
      batchId,
      now(),
    );
    return json({
      ok: true,
      batch_id: batchId,
      trainer_id: nextTrainerId,
      message: "Batch trainer and folder settings saved.",
    });
  }
  if (p === "/api/admin/batch-course" && req.method === "POST") {
    staff(u);
    const d = await req.json();
    const batchId = String(d.batch_id || "").trim();
    let courseId = String(d.course_id || "").trim();
    if (!courseId || courseId === "unassigned") {
      await ensureUnassignedCourse(db);
      courseId = "unassigned";
    }
    const b = await one(db, "SELECT * FROM batches WHERE id=?", batchId);
    const courseRow = await one(db, "SELECT * FROM courses WHERE id=?", courseId);
    if (!batchId || !b || !courseRow)
      fail(400, "Choose a valid batch and course.");
    await member(db, u, batchId);
    if (
      b.course_id &&
      b.course_id !== "unassigned" &&
      b.course_id !== courseId
    ) {
      const enrolledCount = await one(
        db,
        "SELECT COUNT(*) n FROM enrollments WHERE batch_id=?",
        batchId,
      );
      if (Number(enrolledCount?.n) > 0) {
        fail(
          400,
          "Course is locked because students are already enrolled in this batch.",
        );
      }
    }
    await run(
      db,
      "UPDATE batches SET course_id=? WHERE id=?",
      courseId,
      batchId,
    );
    const newFee = Math.max(0, Number(courseRow.fee) || 0);
    await run(
      db,
      "UPDATE enrollments SET fee=? WHERE batch_id=?",
      newFee,
      batchId,
    );
    await run(
      db,
      "UPDATE invitations SET fee=? WHERE batch_id=?",
      newFee,
      batchId,
    );
    await run(
      db,
      "INSERT INTO audit (id,actor,action,entity,created) VALUES (?,?,?,?,?)",
      uid(),
      u.id,
      "assign_course:batch",
      batchId,
      now(),
    );
    return json({
      ok: true,
      batch_id: batchId,
      course_id: courseId,
      fee: newFee,
      message: "Course assigned to batch.",
    });
  }
  if (p === "/api/admin/users" && req.method === "POST") {
    staff(u);
    const d = await req.json();
    const email = String(d.email || "")
      .trim()
      .toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
      fail(400, "Enter a valid email address.");
    const name = String(d.name || "").trim();
    if (!name || name.length > 100)
      fail(400, "Full name is required (maximum 100 characters).");
    const phone = String(d.phone || "")
      .trim()
      .slice(0, 30);
    const role = d.role === undefined || d.role === "" ? "student" : String(d.role);
    if (!["student", "trainer", "admin"].includes(role))
      fail(400, "Role must be student, trainer, or admin.");
    if (role !== "student") admin(u);
    const password =
      d.password !== undefined && d.password !== null
        ? String(d.password)
        : "";
    if (role !== "student" && password) {
      if (password.length < 14 || password.length > 256)
        fail(400, "Use a password of 14–256 characters.");
    }
    const existing = await one(
      db,
      "SELECT id FROM users WHERE lower(email)=?",
      email,
    );
    if (existing) fail(409, "A user with this email already exists.");
    const userId = uid();
    await run(
      db,
      "INSERT INTO users (id,email,name,role,phone,goal,active,onboarded,created) VALUES (?,?,?,?,?,?,1,0,?)",
      userId,
      email,
      name,
      role,
      phone,
      "",
      now(),
    );
    if (role !== "student" && password) {
      await setAdminPassword(db, u, { email, name, role, password });
    }
    await run(
      db,
      "INSERT INTO audit (id,actor,action,entity,created) VALUES (?,?,?,?,?)",
      uid(),
      u.id,
      "create:user",
      userId,
      now(),
    );
    return json({ ok: true, id: userId, role });
  }
  if (p === "/api/admin/group-members" && req.method === "POST") {
    staff(u);
    const d = await req.json();
    const action = d.action === "add" || d.action === "remove" ? d.action : null;
    if (!action) fail(400, "Action must be add or remove.");
    let g = null;
    if (d.group_id) {
      g = await one(
        db,
        "SELECT * FROM access_groups WHERE id=?",
        String(d.group_id || ""),
      );
      if (!g) fail(404, "Batch group not found.");
    } else if (d.batch_id) {
      const bRow = await member(db, u, String(d.batch_id));
      g = await ensureDefaultBatchGroup(db, bRow.id, bRow.name);
    }
    if (!g) fail(404, "Batch group not found.");
    await member(db, u, g.batch_id);
    const emailSet = new Set();
    if (Array.isArray(d.user_ids)) {
      for (const targetUid of d.user_ids) {
        if (typeof targetUid !== "string" || !targetUid.trim()) continue;
        const person = await one(
          db,
          "SELECT email FROM users WHERE id=?",
          targetUid.trim(),
        );
        if (person?.email) emailSet.add(String(person.email).trim().toLowerCase());
      }
    }
    if (Array.isArray(d.emails)) {
      for (const rawEmail of d.emails) {
        const cleaned = String(rawEmail || "")
          .trim()
          .toLowerCase();
        if (!cleaned) continue;
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleaned))
          fail(400, `Invalid email address: ${cleaned}`);
        emailSet.add(cleaned);
      }
    }
    if (action === "add" && Array.isArray(d.new_students)) {
      if (d.new_students.length > 500)
        fail(400, "Up to 500 new students can be added at once.");
      for (const entry of d.new_students) {
        const cleaned = String(entry?.email || "")
          .trim()
          .toLowerCase();
        if (!cleaned) continue;
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleaned))
          fail(400, `Invalid email address: ${cleaned}`);
        const existing = await one(
          db,
          "SELECT id FROM users WHERE lower(email)=?",
          cleaned,
        );
        if (!existing) {
          const name =
            String(entry?.name || "")
              .trim()
              .slice(0, 120) || cleaned.split("@")[0];
          const phone = String(entry?.phone || "")
            .trim()
            .slice(0, 30);
          await run(
            db,
            "INSERT INTO users (id,email,name,role,phone,goal,active,onboarded,created) VALUES (?,?,?,'student',?,'',1,0,?)",
            uid(),
            cleaned,
            name,
            phone,
            now(),
          );
        }
        emailSet.add(cleaned);
      }
    }
    const resolvedEmails = [...emailSet];
    if (!resolvedEmails.length || resolvedEmails.length > 2000)
      fail(400, "Select at least one valid user or email address.");
    if (resolvedEmails.some((e) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)))
      fail(400, "Enter valid member email addresses.");
    if (action === "add") {
      const courseRow = await one(
        db,
        "SELECT c.fee FROM courses c JOIN batches b ON b.course_id=c.id WHERE b.id=?",
        g.batch_id,
      );
      const fee = Math.max(0, Number(courseRow?.fee) || 0);
      for (const email of resolvedEmails) {
        await run(
          db,
          "INSERT OR IGNORE INTO group_members (group_id,email) VALUES (?,?)",
          g.id,
          email,
        );
        const person = await one(
          db,
          "SELECT id FROM users WHERE lower(email)=?",
          email,
        );
        if (person) {
          await run(
            db,
            "INSERT OR IGNORE INTO enrollments (id,user_id,batch_id,fee,created) VALUES (?,?,?,?,?)",
            uid(),
            person.id,
            g.batch_id,
            fee,
            now(),
          );
          await restoreDriveEnrollment(db, person.id, g.batch_id);
        }
        await run(
          db,
          "INSERT OR IGNORE INTO invitations (id,email,batch_id,role,fee) VALUES (?,?,?,'student',?)",
          uid(),
          email,
          g.batch_id,
          fee,
        );
      }
      if (g.google_group) {
        await queueJob(db, "google_group_update", g.batch_id, g.id, {
          google_group: g.google_group,
          add: resolvedEmails,
          remove: [],
        });
        if (env.AZURE_ENGINE_URL) {
          try {
            await wakeEngine(env);
          } catch {}
        }
      }
    } else {
      const allBatchGroups = await rows(
        db,
        "SELECT id FROM access_groups WHERE batch_id=?",
        g.batch_id,
      );
      for (const email of resolvedEmails) {
        if (d.batch_id && !d.group_id) {
          for (const bg of allBatchGroups) {
            await run(
              db,
              "DELETE FROM group_members WHERE group_id=? AND lower(email)=?",
              bg.id,
              email,
            );
          }
        } else {
          await run(
            db,
            "DELETE FROM group_members WHERE group_id=? AND lower(email)=?",
            g.id,
            email,
          );
        }
        const person = await one(
          db,
          "SELECT id FROM users WHERE lower(email)=?",
          email,
        );
        if (person) {
          const enr = await one(
            db,
            "SELECT id FROM enrollments WHERE user_id=? AND batch_id=?",
            person.id,
            g.batch_id,
          );
          if (enr) {
            const hasPaid = await one(
              db,
              "SELECT id FROM payments WHERE enrollment_id=?",
              enr.id,
            );
            if (!hasPaid) {
              await run(db, "DELETE FROM enrollments WHERE id=?", enr.id);
            } else if (d.batch_id && !d.group_id) {
              await run(
                db,
                "INSERT INTO settings(key,value) VALUES (?,'1') ON CONFLICT(key) DO NOTHING",
                `drive-offboarded:${enr.id}`,
              );
            }
          }
        }
        await run(
          db,
          "DELETE FROM invitations WHERE lower(email)=? AND batch_id=?",
          email,
          g.batch_id,
        );
      }
      if (g.google_group) {
        await queueJob(db, "google_group_update", g.batch_id, g.id, {
          google_group: g.google_group,
          add: [],
          remove: resolvedEmails,
        });
        if (env.AZURE_ENGINE_URL) {
          try {
            await wakeEngine(env);
          } catch {}
        }
      }
    }
    await run(
      db,
      "INSERT INTO audit (id,actor,action,entity,created) VALUES (?,?,?,?,?)",
      uid(),
      u.id,
      `group_members:${action}`,
      g.id,
      now(),
    );
    return json({ ok: true, count: resolvedEmails.length, group_id: g.id });
  }
  if (p === "/api/admin/access" && req.method === "POST") {
    admin(u);
    const d = await req.json();
    const owner = await one(db, "SELECT value FROM settings WHERE key='owner'");
    if (d.user_id === u.id || d.user_id === owner?.value)
      fail(400, "You cannot disable yourself or the campus owner.");
    await run(
      db,
      "UPDATE users SET active=? WHERE id=?",
      d.active ? 1 : 0,
      d.user_id,
    );
    if (!d.active)
      await run(db, "DELETE FROM auth_sessions WHERE user_id=?", d.user_id);
    return json({ ok: true });
  }
  if (p === "/api/admin/group" && req.method === "POST") {
    staff(u);
    const d = await req.json();
    await member(db, u, d.batch_id);
    if (!d.name?.trim()) fail(400, "Group name is required.");
    const group = d.id || uid();
    const emailSet = new Set(
      String(d.members || "")
        .split(/[\s,;]+/)
        .map((e) => e.trim().toLowerCase())
        .filter(Boolean),
    );
    if (Array.isArray(d.user_ids)) {
      for (const targetUid of d.user_ids) {
        if (typeof targetUid !== "string" || !targetUid.trim()) continue;
        const person = await one(
          db,
          "SELECT email FROM users WHERE id=?",
          targetUid.trim(),
        );
        if (person?.email) emailSet.add(String(person.email).trim().toLowerCase());
      }
    }
    if (Array.isArray(d.new_students)) {
      if (d.new_students.length > 500)
        fail(400, "Up to 500 new students can be added at once.");
      for (const entry of d.new_students) {
        const cleaned = String(entry?.email || "")
          .trim()
          .toLowerCase();
        if (!cleaned) continue;
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleaned))
          fail(400, `Invalid email address: ${cleaned}`);
        const existing = await one(
          db,
          "SELECT id FROM users WHERE lower(email)=?",
          cleaned,
        );
        if (!existing) {
          const name =
            String(entry?.name || "")
              .trim()
              .slice(0, 120) || cleaned.split("@")[0];
          const phone = String(entry?.phone || "")
            .trim()
            .slice(0, 30);
          await run(
            db,
            "INSERT INTO users (id,email,name,role,phone,goal,active,onboarded,created) VALUES (?,?,?,'student',?,'',1,0,?)",
            uid(),
            cleaned,
            name,
            phone,
            now(),
          );
        }
        emailSet.add(cleaned);
      }
    }
    const emails = [...emailSet];
    if (
      emails.length > 2000 ||
      emails.some((e) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e))
    )
      fail(400, "Enter valid member email addresses.");
    const courseRow = await one(
      db,
      "SELECT c.fee FROM courses c JOIN batches b ON b.course_id=c.id WHERE b.id=?",
      d.batch_id,
    );
    const fee = Math.max(0, Number(courseRow?.fee) || 0);
    const old = await one(db, "SELECT * FROM access_groups WHERE id=?", group);
    if (old && old.batch_id !== d.batch_id)
      fail(400, "Create a new group to change its batch.");
    const remote = String(d.google_group || "")
      .trim()
      .toLowerCase();
    if (remote && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(remote))
      fail(400, "Enter the Google Group email.");
    const previous = old
      ? await rows(
          db,
          "SELECT email FROM group_members WHERE group_id=?",
          group,
        )
      : [];
    if (remote) {
      if (
        await one(
          db,
          "SELECT id FROM engine_jobs WHERE kind='google_group_update' AND entity_id=? AND status IN ('pending','running')",
          group,
        )
      )
        fail(
          409,
          "A group update is already queued. Wait for it to finish before saving another change.",
        );
      if (old && old.google_group !== remote)
        await run(db, "DELETE FROM group_members WHERE group_id=?", group);
      await run(
        db,
        "INSERT INTO access_groups (id,name,google_group,batch_id) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,google_group=excluded.google_group",
        group,
        d.name.trim().slice(0, 200),
        remote,
        d.batch_id,
      );
      const cfg = JSON.parse((await member(db, u, d.batch_id)).config || "{}");
      cfg.require_google_group = true;
      await run(
        db,
        "UPDATE batches SET config=? WHERE id=?",
        JSON.stringify(cfg),
        d.batch_id,
      );
      for (const email of emails) {
        const person = await one(
          db,
          "SELECT id FROM users WHERE lower(email)=?",
          email,
        );
        if (person) {
          await run(
            db,
            "INSERT OR IGNORE INTO enrollments(id,user_id,batch_id,fee,created) VALUES (?,?,?,?,?)",
            uid(),
            person.id,
            d.batch_id,
            fee,
            now(),
          );
        }
        await run(
          db,
          "INSERT OR IGNORE INTO invitations (id,email,batch_id,role,fee) VALUES (?,?,?,'student',?)",
          uid(),
          email,
          d.batch_id,
          fee,
        );
      }
      await queueJob(db, "google_group_update", d.batch_id, group, {
        google_group: remote,
        add: emails.filter((e) => !previous.some((p) => p.email === e)),
        remove: previous.map((p) => p.email).filter((e) => !emails.includes(e)),
      });
      const dispatched = await wakeEngine(env);
      return json({
        id: group,
        ok: true,
        message: dispatched
          ? "Google Group update queued; access changes after verified sync."
          : "Group update queued. Configure the Azure engine and Workspace delegation to apply it.",
      });
    }
    await db.batch([
      db
        .prepare(
          "INSERT INTO access_groups (id,name,google_group,batch_id) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,google_group=excluded.google_group",
        )
        .bind(
          group,
          d.name.trim().slice(0, 200),
          String(d.google_group || "").slice(0, 200),
          d.batch_id,
        ),
      db.prepare("DELETE FROM group_members WHERE group_id=?").bind(group),
      ...emails.map((email) =>
        db.prepare("INSERT INTO group_members (group_id,email) VALUES (?,?)").bind(group, email),
      ),
    ]);
    for (const email of emails) {
      const person = await one(
        db,
        "SELECT id FROM users WHERE lower(email)=?",
        email,
      );
      if (person)
        await run(
          db,
          "INSERT OR IGNORE INTO enrollments(id,user_id,batch_id,fee,created) VALUES (?,?,?,?,?)",
          uid(),
          person.id,
          d.batch_id,
          fee,
          now(),
        );
      await run(
        db,
        "INSERT OR IGNORE INTO invitations (id,email,batch_id,role,fee) VALUES (?,?,?,'student',?)",
        uid(),
        email,
        d.batch_id,
        fee,
      );
    }
    return json({ id: group, ok: true, count: emails.length });
  }
  if (p === "/api/admin/sessions" && req.method === "POST") {
    staff(u);
    const d = await req.json(),
      b = await member(db, u, d.batch_id);
    if (d.action === "cancel" || d.action === "restore") {
      const changed = await run(
        db,
        "UPDATE content SET session_status=? WHERE kind='live' AND batch_id=? AND (id=? OR (?=1 AND series_id=?))",
        d.action === "cancel" ? "cancelled" : "scheduled",
        b.id,
        d.id,
        d.whole_series ? 1 : 0,
        d.series_id || "",
      );
      if (changed.meta?.changes) await notifyCampus(env, { batchId: b.id });
      return json({ ok: true });
    }
    const dates = d.dates;
    if (
      !Array.isArray(dates) ||
      !dates.length ||
      dates.length > 180 ||
      dates.some((s) => isNaN(Date.parse(s)))
    )
      fail(400, "Choose 1–180 valid session dates.");
    if (!d.title?.trim()) fail(400, "Class name is required.");
    const series = uid();
    await db.batch(
      dates.map((date, i) =>
        db
          .prepare(
            "INSERT INTO content(id,course_id,batch_id,kind,title,topic,topic_order,body,url,starts_at,duration,published,created,series_id) VALUES (?,?,?,'live',?,?,?,?,?,?,?,1,?,?)",
          )
          .bind(
            uid(),
            b.course_id,
            b.id,
            d.title.replaceAll("{n}", String(i + 1)),
            String(d.topic || "Live class"),
            Math.max(1, Math.min(100, Number(d.topic_order) || 1)),
            String(d.body || "").slice(0, 5000),
            https(d.url),
            new Date(date).toISOString(),
            Math.max(1, Math.min(1440, Number(d.duration) || 60)),
            now(),
            series,
          ),
      ),
    );
    await announcePublishedResources(db, env, {
      batchId: b.id, courseId: b.course_id,
      resources: dates.map((_, index) => ({ kind: "live", title: d.title.replaceAll("{n}", String(index + 1)) })),
    });
    return json({ ok: true, count: dates.length });
  }
  if (p === "/api/admin/generate-test" && req.method === "POST") {
    staff(u);
    const azureReady = Boolean(env.AZURE_ENGINE_URL && env.AZURE_ENGINE_KEY);
    const deepseekDirect = hasDirectDeepSeek(env);
    if (!azureReady && !deepseekDirect)
      fail(
        503,
        "Configure DEEPSEEK_API_KEY or the Azure engine before generating assessments.",
      );
    const d = await req.json(),
      b = await member(db, u, d.batch_id);
    if (!["daily", "weekly", "monthly"].includes(d.kind))
      fail(400, "Choose daily, weekly or monthly.");
    const ids = [...new Set(Array.isArray(d.source_ids) ? d.source_ids : [])];
    if (!ids.length || ids.length > 30)
      fail(400, "Choose 1–30 approved resources.");
    const selected = [];
    for (const id of ids) {
      const c = await one(
        db,
        "SELECT * FROM content WHERE id=? AND published=1 AND course_id=? AND (batch_id=? OR batch_id IS NULL)",
        id,
        b.course_id,
        b.id,
      );
      if (!c || !INTERVIEW_SOURCE_KINDS.includes(c.kind) ||
          (!String(c.body || "").trim() && !c.file_id))
        fail(400, "Choose published class notes or slides with text or a file from this batch.");
      selected.push(c);
    }
    const spec = calculateAssessmentSpec(selected, d.kind);
    const count = d.count !== undefined ? Number(d.count) : spec.count;
    if (!Number.isInteger(count) || count < 1 || count > 100)
      fail(400, "Choose 1–100 questions.");
    const types = [
      ...new Set(
        Array.isArray(d.question_types) && d.question_types.length ? d.question_types : spec.question_types.slice(0, count),
      ),
    ];
    if (
      !types.length ||
      types.some((t) => !MIXED_TYPES.includes(t)) ||
      types.length > count
    )
      fail(
        400,
        "Choose question types supported by this assessment and at least one question per selected type.",
      );
    const id = await queueJob(db, "generate_test", b.id, uid(), {
      title: String(d.title || "Class assessment").slice(0, 200),
      kind: d.kind,
      count,
      question_types: types,
      duration: Math.max(1, Math.min(180, Number(d.duration) || spec.duration)),
      course_id: b.course_id,
      topic_order: Math.max(...selected.map((c) => c.topic_order)),
      source_ids: ids,
      concept_interview: true,
      auto_publish: false,
    });
    const dispatchError = await dispatchSavedJobs(db, env, [{ id, kind: "generate_test" }]);
    return json({
      id,
      dispatched: !dispatchError,
      message: dispatchError || "Draft request saved. Track generation in Assessments.",
    });
  }
  if (p === "/api/admin/trigger-scheduled-tests" && req.method === "POST") {
    staff(u);
    const d = await req.json();
    await member(db, u, d.batch_id);
    if ((d.mode === "daily" && !validClassDate(d.class_date)) || (d.mode === "weekly" && (!validClassDate(d.week_start) || !validClassDate(d.week_end))) || !["daily", "weekly"].includes(d.mode)) {
      fail(400, "Choose the class date or both dates for the assessment week.");
    }
    const outcome = await scheduleAssessmentsForCampus(db, env, {
      ...d,
      auto_publish: false,
      trainer_user: u,
    });
    return json(outcome);
  }
  if (p === "/api/admin/extract-sop" && req.method === "POST") {
    staff(u);
    const d = await req.json(),
      b = await member(db, u, d.batch_id);
    const c = await one(
      db,
      "SELECT * FROM content WHERE id=? AND kind IN ('sop','guide','notes') AND course_id=? AND (batch_id=? OR (batch_id IS NULL AND published=1))",
      d.content_id,
      b.course_id,
      b.id,
    );
    if (!c) fail(400, "Choose an approved SOP, guide, or notes resource for this batch.");
    const file = c.file_id && await one(db, "SELECT name FROM files WHERE id=?", c.file_id);
    const object = file && await env.BUCKET?.get(c.file_id);
    const source = object
      ? await extractReadableTextFromSopBuffer(new Uint8Array(await new Response(object.body).arrayBuffer()), file.name)
      : c.body;
    const roadmap = checklistRoadmap(source || "");
    if (roadmap.length) {
      const id = uid();
      await run(db, "INSERT INTO engine_jobs(id,kind,batch_id,entity_id,payload,created,status,result,finished) VALUES (?,'extract_sop',?,?,?,?,'complete',?,?)",
        id, b.id, c.id, JSON.stringify({ content_id: c.id }), now(), JSON.stringify({ roadmap }), now());
      return json({ id, dispatched: false, complete: true });
    }
    const id = await queueJob(db, "extract_sop", b.id, c.id, { content_id: c.id });
    const dispatched = await wakeEngine(env);
    return json({ id, dispatched });
  }
  if (p === "/api/admin/parse-course-sop" && req.method === "POST") {
    staff(u);
    let rawText = "",
      fileName = "",
      courseId = "";
    const ct = req.headers.get("content-type") || "";
    if (ct.includes("multipart/form-data")) {
      const form = await req.formData();
      const file = form.get("file");
      courseId = String(form.get("course_id") || "").trim();
      const extraText = String(form.get("text") || "").trim();
      if (file && typeof file === "object" && typeof file.arrayBuffer === "function") {
        fileName = String(file.name || "sop.txt");
        const buf = new Uint8Array(await file.arrayBuffer());
        rawText = await extractReadableTextFromSopBuffer(buf, fileName);
      }
      if (extraText) rawText = rawText ? `${rawText}\n${extraText}` : extraText;
    } else {
      const d = await req.json();
      courseId = String(d.course_id || "").trim();
      rawText = String(d.text || "").trim();
      if (d.file_id) {
        const f = await one(db, "SELECT * FROM files WHERE id=?", String(d.file_id));
        if (!f || (u.role !== "admin" && f.owner_id !== u.id)) fail(404, "Uploaded SOP file not found.");
        fileName = f.name || "sop.txt";
        const obj = await env.BUCKET?.get(f.id);
        if (obj) {
          const buf =
            obj.body instanceof Uint8Array
              ? obj.body
              : new Uint8Array(await new Response(obj.body).arrayBuffer());
          const extracted = await extractReadableTextFromSopBuffer(buf, fileName);
          rawText = rawText ? `${rawText}\n${extracted}` : extracted;
        }
      }
    }
    if (!rawText || !rawText.trim()) {
      fail(
        400,
        "Provide SOP text or upload a readable SOP document (.pdf, .docx, .md, .txt, .csv).",
      );
    }
    const syllabus = await parseSopIntoWeeklyAndDailyGoals(rawText, env);
    if (courseId && courseId !== "unassigned") {
      admin(u);
      const existingCourse = await one(
        db,
        "SELECT id FROM courses WHERE id=?",
        courseId,
      );
      if (existingCourse) {
        await run(
          db,
          "UPDATE courses SET syllabus=? WHERE id=?",
          JSON.stringify(syllabus),
          courseId,
        );
      }
    }
    return json({
      ok: true,
      file_name: fileName,
      count: syllabus.length,
      syllabus,
    });
  }
  if (p === "/api/admin/apply-roadmap" && req.method === "POST") {
    staff(u);
    const d = await req.json(),
      j = await one(
        db,
        "SELECT * FROM engine_jobs WHERE id=? AND kind='extract_sop' AND status='complete'",
        d.job_id,
      );
    if (!j) fail(400, "Choose a completed SOP extraction.");
    const b = await member(db, u, j.batch_id),
      config = JSON.parse(b.config || "{}");
    config.roadmap = JSON.parse(j.result).roadmap;
    config.sop_content_id = j.entity_id;
    await run(
      db,
      "UPDATE batches SET config=? WHERE id=?",
      JSON.stringify(safeConfig(config)),
      b.id,
    );
    await notifyCampus(env, { batchId: b.id });
    return json({ ok: true });
  }
  if (p === "/api/admin/job-result" && req.method === "GET") {
    staff(u);
    const job = await one(db, "SELECT id,batch_id,status,result,error FROM engine_jobs WHERE id=?",
      new URL(req.url).searchParams.get("id"));
    if (!job) fail(404, "Job not found.");
    if (job.batch_id) await member(db, u, job.batch_id);
    else admin(u);
    return json(job);
  }
  if (p === "/api/admin/retry-job" && req.method === "POST") {
    staff(u);
    const d = await req.json();
    const job = await one(db, "SELECT id,batch_id,entity_id,kind,status,result,payload FROM engine_jobs WHERE id=?", d.id);
    if (!job) fail(404, "Job not found.");
    if (job.batch_id) await member(db, u, job.batch_id);
    else admin(u);
    if (job.kind === "generate_test") {
      const block = await scheduledAssessmentBlock(db, job.entity_id);
      if (block === "already_published") fail(409, "This assessment has already been published.");
      if (block) fail(409, "A draft for this assessment already exists. Open it in Assessments.");
    }
    const progress = JSON.parse(job.result || "{}");
    const useSaved = d.use_saved_questions === true;
    const payload = JSON.parse(job.payload);
    if (useSaved && !canReviewSavedQuestions(job, payload, progress)) {
      fail(409, "This job does not have a complete mix of saved questions to review.");
    }
    const updatedPayload = useSaved
      ? JSON.stringify({ ...payload, original_question_count: payload.original_question_count ?? payload.count, count: progress.questions.length })
      : job.payload;
    const retryResult = job.kind === "generate_test"
      ? JSON.stringify(generationEvent({
          ...progress, sequence: progress.sequence ?? progress.attempts ?? 0,
          attempts: 0, emptyAttempts: 0, reviewRounds: 0,
          ...(useSaved && { uniquenessReviewed: false, reviewedCount: 0 }),
        }, useSaved ? "review_saved" : "retry_queued", useSaved ? { saved: progress.questions.length } : {}))
      : job.result;
    const reset = await run(
      db,
      `UPDATE engine_jobs SET status='pending',error=NULL,lease=NULL,finished=NULL,result=?,payload=?
       WHERE id=? AND (status='failed' OR status='pending' OR (status='running' AND started<?))
       AND (? = 0 OR status='failed')
       AND NOT EXISTS (SELECT 1 FROM engine_jobs AS active WHERE active.kind=? AND active.entity_id=?
         AND active.id<>? AND active.status IN ('pending','running'))`,
      retryResult,
      updatedPayload,
      d.id,
      new Date(Date.now() - 45 * 60000).toISOString(),
      Number(useSaved),
      job.kind, job.entity_id, job.id,
    );
    if (!reset.meta?.changes) fail(409, "This job is already running or complete.");
    const dispatchError = await dispatchSavedJobs(db, env, [job]);
    return json({ ok: true, dispatched: !dispatchError, message: dispatchError ||
      (useSaved ? "Saved questions queued for review." : "Job retry requested.") });
  }
  if (p.startsWith("/api/result-pdf/") && req.method === "GET") {
    const a = await one(
      db,
      "SELECT a.*,t.title,u.name FROM attempts a JOIN tests t ON t.id=a.test_id JOIN users u ON u.id=a.user_id WHERE a.id=?",
      p.split("/").pop(),
    );
    if (!a || !a.submitted || (!isStaff(u) && a.user_id !== u.id))
      fail(404, "Result not found.");
    await member(db, u, a.batch_id);
    return resultPdf(a);
  }
  return null;
}

export async function engineRoutes(req, env) {
  const db = env.DB,
    p = new URL(req.url).pathname;
  if (p === "/api/automation/schedule-assessments" && req.method === "POST") {
    let body = {};
    try {
      body = await req.json();
    } catch {}
    return json(await scheduleAssessmentsForCampus(db, env, { ...body, trainer_user: null }));
  }
  if (p === "/api/automation/groups" && req.method === "GET")
    return json({
      groups: await rows(
        db,
        "SELECT * FROM access_groups WHERE google_group<>''",
      ),
    });
  if (p === "/api/automation/groups/snapshot" && req.method === "POST") {
    const d = await req.json(),
      g = await one(
        db,
        "SELECT * FROM access_groups WHERE id=? AND google_group=?",
        d.id,
        d.google_group,
      );
    if (!g) fail(409, "Group mapping changed.");
    if (
      !Array.isArray(d.members) ||
      d.members.length > 2000 ||
      d.members.some(
        (e) => typeof e !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e),
      )
    )
      fail(400, "Invalid group membership snapshot.");
    const emails = [...new Set(d.members.map((e) => e.toLowerCase()))];
    await db.batch([
      db.prepare("DELETE FROM group_members WHERE group_id=?").bind(g.id),
      ...emails.map((e) =>
        db.prepare("INSERT INTO group_members (group_id,email) VALUES (?,?)").bind(g.id, e),
      ),
    ]);
    for (const email of emails) {
      const u = await one(db, "SELECT id FROM users WHERE email=?", email);
      if (u)
        await run(
          db,
          "INSERT OR IGNORE INTO enrollments(id,user_id,batch_id,fee,created) SELECT ?,?,?,c.fee,? FROM courses c JOIN batches b ON b.course_id=c.id WHERE b.id=?",
          uid(),
          u.id,
          g.batch_id,
          now(),
          g.batch_id,
        );
    }
    return json({ ok: true });
  }
  if (!p.startsWith("/api/automation/jobs")) return null;
  if (req.method === "GET")
    return json({
      jobs: await rows(
        db,
        "SELECT id,kind FROM engine_jobs WHERE (status='pending' AND COALESCE(lease,'')<>?) OR (status='running' AND started<?) ORDER BY created LIMIT 30",
        DIRECT_GENERATION_LEASE,
        new Date(Date.now() - 45 * 60000).toISOString(),
      ),
    });
  const d = await req.json();
  if (p.endsWith("/claim")) {
    const lease = uid();
    const r = await run(
      db,
      "UPDATE engine_jobs SET status='running',started=?,lease=?,error=NULL WHERE id=? AND ((status='pending' AND COALESCE(lease,'')<>?) OR (status='running' AND started<?))",
      now(),
      lease,
      d.id,
      DIRECT_GENERATION_LEASE,
      new Date(Date.now() - 45 * 60000).toISOString(),
    );
    if (!r.meta?.changes) fail(409, "Job is already claimed.");
    const j = await one(db, "SELECT * FROM engine_jobs WHERE id=?", d.id),
      payload = JSON.parse(j.payload);
    if (j.kind === "generate_test") {
      payload.resources = [];
      if (payload.concept_interview) {
        payload.interview_instructions = payload.kind === "weekly" ? WEEKLY_INTERVIEW_INSTRUCTIONS :
          payload.kind === "daily" ? DAILY_CONCEPT_INSTRUCTIONS : INTERVIEW_INSTRUCTIONS;
        if (payload.kind === "weekly") {
          payload.replacement_instructions = WEEKLY_REPLACEMENT_INSTRUCTIONS;
          payload.final_question_instructions = WEEKLY_FINAL_QUESTION_INSTRUCTIONS;
        }
      }
      const batch = payload.concept_interview
        ? await one(db, "SELECT course_id FROM batches WHERE id=?", j.batch_id)
        : null;
      if (payload.kind === "weekly") {
        payload.prior_weekly_questions_to_avoid = (await weeklyQuestionHistory(db, j, payload))
          .map((q) => q.prompt.slice(0, 200));
      }
      for (const id of payload.source_ids) {
        const c = await one(
          db,
          "SELECT c.*,f.name AS file_name FROM content c LEFT JOIN files f ON f.id=c.file_id WHERE c.id=? AND c.published=1",
          id,
        );
        if (!c || (payload.concept_interview && (!batch || c.course_id !== batch.course_id ||
            (c.batch_id && c.batch_id !== j.batch_id) || c.topic_order > payload.topic_order ||
            !INTERVIEW_SOURCE_KINDS.includes(c.kind)))) {
          const error = "A selected source changed or is no longer published for this batch. Select the materials again.";
          await run(db, "UPDATE engine_jobs SET status='failed',error=?,finished=? WHERE id=? AND lease=?", error, now(), j.id, lease);
          fail(409, error);
        }
        payload.resources.push(c);
      }
    }
    if (j.kind === "extract_sop") {
      const resource = await one(db, "SELECT c.*,f.name AS file_name FROM content c LEFT JOIN files f ON f.id=c.file_id WHERE c.id=? AND (c.published=1 OR c.batch_id=?)", j.entity_id, j.batch_id);
      if (!resource) fail(404, "SOP source is unavailable.");
      payload.resources = [resource];
    }
    if (j.kind === "evaluate_test") {
      const a = await one(db, "SELECT * FROM attempts WHERE id=?", j.entity_id);
      payload.questions = JSON.parse(a.snapshot).questions;
      payload.answers = JSON.parse(a.answers);
      payload.score = a.score;
      payload.written_grading_instructions = WRITTEN_GRADING_INSTRUCTIONS;
    }
    if (j.kind === "drive_submission") {
      const s = await one(
        db,
        "SELECT * FROM submissions WHERE id=?",
        j.entity_id,
      );
      const fileRow = await one(db, "SELECT * FROM files WHERE id=?", s.file_id);
      const studentUser = await one(
        db,
        "SELECT name FROM users WHERE id=?",
        s.user_id,
      );
      const b = await one(
        db,
        "SELECT config FROM batches WHERE id=?",
        s.batch_id,
      );
      const srcRow = await one(
        db,
        "SELECT folder_id FROM automation_sources WHERE batch_id=? AND enabled=1",
        s.batch_id,
      );
      const resolvedStudentName =
        studentUser?.name || payload.student_name || s.user_id;
      payload.file = fileRow;
      payload.folder_id =
        payload.folder_id ||
        JSON.parse(b?.config || "{}").submission_folder ||
        srcRow?.folder_id ||
        "";
      payload.student_id = s.user_id;
      payload.student_name = resolvedStudentName;
      payload.student_folder = sanitizeStudentFolderName(resolvedStudentName);
      payload.standardized_name =
        fileRow?.name || payload.standardized_name || "";
      payload.submission_id = s.id;
    }
    return json({ ...j, payload });
  }
  const j = await one(
    db,
    "SELECT * FROM engine_jobs WHERE id=? AND lease=? AND status='running'",
    d.id,
    d.lease,
  );
  if (!j) fail(409, "Job lease is invalid.");
  if (p.endsWith("/generation-progress")) {
    if (j.kind !== "generate_test") fail(400, "Assessment generation job required.");
    let progress = { ...JSON.parse(j.result || "{}"), directGeneration: false };
    const payload = JSON.parse(j.payload);
    const history = await weeklyQuestionHistory(db, j, payload);
    const weekly = payload.kind === "weekly";
    if (weekly) progress = await weeklyReviewProgress(progress, history);
    const questions = progress.questions || [];
    const reviewedCount = weekly ? progress.reviewedCount || 0 : 0;
    const batchSize = 10;
    let next;
    let review;
    let plan;
    if (d.stage === "batch_checked") {
      if (!Array.isArray(d.candidates) || d.candidates.length > 20 || JSON.stringify(d.candidates).length > 60000) {
        fail(400, "Generation batch is too large or invalid.");
      }
      next = acceptGenerationBatch(payload, progress, d.candidates, batchSize, history);
    } else if (d.stage === "reviewing_uniqueness" || d.stage === "uniqueness_checked") {
      if ((!payload.concept_interview && !weekly) || questions.length <= reviewedCount ||
          (!weekly && (questions.length !== payload.count || (progress.reviewRounds || 0) >= 5)))
        fail(400, "The draft is unavailable for review.");
      if (d.stage === "reviewing_uniqueness") {
        review = assessmentDraftReview(questions, history, payload.concept_interview, reviewedCount);
        next = generationEvent({ ...progress, reviewFingerprint: await hash(JSON.stringify(review.input)) }, d.stage, { saved: questions.length });
      } else {
        const current = assessmentDraftReview(questions, history, payload.concept_interview, reviewedCount);
        if (progress.reviewFingerprint !== await hash(JSON.stringify(current.input)))
          fail(409, "The weekly question bank changed during review. Retry the uniqueness check.");
        try {
          next = applyAssessmentDraftReview(progress, history, d.review_result, payload.concept_interview, weekly);
        } catch (error) {
          fail(400, error.message);
        }
      }
    } else {
      const stages = ["reading_sources", "requesting_questions", "finishing_draft"];
      if (!stages.includes(d.stage)) fail(400, "Unknown generation stage.");
      const counts = { saved: questions.length };
      if (d.stage === "requesting_questions") {
        plan = generationBatchPlan(payload, progress, batchSize);
        counts.requested = plan.types.length;
        if (plan.pool) counts.filling = plan.slots;
      }
      next = generationEvent(progress, d.stage, counts);
    }
    const updated = await run(db,
      "UPDATE engine_jobs SET result=? WHERE id=? AND lease=? AND status='running' AND COALESCE(result,'')=?",
      JSON.stringify(next), j.id, j.lease, j.result || "");
    if (!updated.meta?.changes) fail(409, "Generation progress has changed.");
    return json({
      questions: next.questions || [],
      exhausted: generationExhausted(next, payload.count, batchSize, weekly),
      attempts: next.attempts || 0,
      sequence: next.sequence ?? next.attempts ?? 0,
      uniqueness_reviewed: Boolean(next.uniquenessReviewed),
      review_rounds: next.reviewRounds || 0,
      reviewed_count: next.reviewedCount || 0,
      final_weekly_questions: Boolean(weeklyFinalQuestions(payload, next)),
      rejected_prompts: next.rejectedPrompts || [],
      review,
      plan,
    });
  }
  if (d.error) {
    await run(
      db,
      "UPDATE engine_jobs SET status='failed',error=?,finished=? WHERE id=? AND lease=? AND status='running'",
      String(d.error).slice(0, 500),
      now(),
      j.id,
      j.lease,
    );
    if (j.kind === "evaluate_test")
      await run(
        db,
        "UPDATE attempts SET grading_status='feedback_failed' WHERE id=?",
        j.entity_id,
      );
    if (j.kind === "drive_submission")
      await run(
        db,
        "UPDATE submissions SET drive_status='failed' WHERE id=?",
        j.entity_id,
      );
    return json({ ok: true });
  }
  if (JSON.stringify(d.result || {}).length > 200000)
    fail(400, "Job result is too large.");
  let result = d.result || {};
  const payload = JSON.parse(j.payload);
  if (j.kind === "generate_test") {
    const checkpoint = JSON.parse(j.result || "{}");
    if (payload.kind === "weekly" || payload.concept_interview) {
      if (!checkpoint.uniquenessReviewed)
        fail(400, "The draft must pass the DeepSeek review before saving.");
      if (payload.kind === "weekly" && checkpoint.reviewHistory) {
        const bank = await weeklyQuestionHistory(db, j, payload);
        if ((await weeklyReviewProgress(checkpoint, bank)).reviewHistory !== checkpoint.reviewHistory)
          fail(409, "The weekly question bank changed during generation. Retry to review against the updated questions.");
      }
      result = { questions: checkpoint.questions };
    }
    if (
      !Array.isArray(result.questions) ||
      result.questions.length !== payload.count ||
      result.questions.some((q) => !validQuestion(q)) ||
      new Set(result.questions.map((q) => questionPromptKey(q.prompt))).size !== payload.count
    )
      fail(400, "Generated questions do not match the requested schema.");
    const qs = normalizeQuestions(result.questions);
    result = { questions: qs, events: JSON.parse(j.result || "{}").events || [] };
    if (
      payload.question_types?.length &&
      payload.question_types.some((type) => !qs.some((q) => q.type === type))
    )
      fail(
        400,
        "The generated assessment is missing a requested question type.",
      );
    for (const id of payload.source_ids)
      if (
        !(await one(
          db,
          "SELECT id FROM content WHERE id=? AND published=1",
          id,
        ))
      )
        fail(409, "Source approval changed.");
    const inserted = await run(
      db,
      "INSERT INTO tests(id,course_id,title,kind,topic_order,duration,questions,published,batch_id,source_ids,ai_generated) VALUES (?,?,?,?,?,?,?,?,?,?,1) ON CONFLICT(id) DO NOTHING",
      j.entity_id,
      payload.course_id,
      payload.title,
      payload.kind,
      payload.topic_order,
      payload.duration,
      JSON.stringify(qs),
      0,
      j.batch_id,
      JSON.stringify(payload.source_ids),
    );
    if (inserted.meta?.changes) {
      await emitCampusNotification(db, env, {
        audience: "staff",
        batchId: j.batch_id,
        courseId: payload.course_id,
        kind: "draft_test_ready",
        title: `Draft assessment ready for review: ${payload.title}`,
        body: `${qs.length} questions · 100 pts · Review & publish in Assessments.`,
        linkTab: "tests",
        entityId: j.entity_id,
        pushTarget: j.batch_id ? { staffBatchId: j.batch_id } : null,
      });
    }
  }
  if (j.kind === "evaluate_test") {
    const a = await one(db, "SELECT * FROM attempts WHERE id=?", j.entity_id),
      qs = JSON.parse(a.snapshot).questions,
      answers = JSON.parse(a.answers);
    if (!Array.isArray(result.feedback) || result.feedback.length !== qs.length)
      fail(400, "Feedback must cover every question.");
    let score = 0;
    const feedback = result.feedback.map((v, i) => {
      const q = qs[i],
        text = feedbackText(v);
      if (!text || text.length > 3000) fail(400, "Invalid feedback.");
      let marks = objectiveCorrect(q, answers[i]) ? q.marks : 0;
      if (written(q) && String(answers[i] ?? "").trim()) {
        if (
          typeof v !== "object" ||
          typeof v.marks !== "number" ||
          !Number.isFinite(v.marks) ||
          v.marks < 0 ||
          v.marks > q.marks
        )
          fail(
            400,
            "Written answer marks are outside the question allocation.",
          );
        marks = Math.round(v.marks * 100) / 100;
      }
      score += marks;
      return { feedback: text, marks, max_marks: q.marks };
    });
    const diagnosticSummary = sanitizeSummary(result.summary, qs, feedback);
    const roundedScore = Math.round(score * 100) / 100;
    await run(
      db,
      "UPDATE attempts SET feedback=?,summary=?,score=?,grading_status='complete' WHERE id=?",
      JSON.stringify(feedback),
      JSON.stringify(diagnosticSummary),
      roundedScore,
      j.entity_id,
    );
    const testRow = await one(
      db,
      "SELECT title, course_id FROM tests WHERE id=?",
      a.test_id,
    );
    await emitCampusNotification(db, env, {
      audience: "user",
      userId: a.user_id,
      batchId: a.batch_id,
      courseId: testRow?.course_id || null,
      kind: "test_evaluated",
      title: `Assessment evaluated: ${testRow?.title || "Assessment"}`,
      body: `Points: ${roundedScore} / 100 pts · Your DeepSeek coaching report is ready.`,
      linkTab: "tests",
      entityId: a.id,
      pushTarget: { userId: a.user_id },
    });
    if (a.batch_id) {
      await emitCampusNotification(db, env, {
        audience: "staff",
        batchId: a.batch_id,
        courseId: testRow?.course_id || null,
        kind: "test_evaluated",
        title: `DeepSeek evaluation complete: ${testRow?.title || "Assessment"}`,
        body: `Scored ${roundedScore} / 100 pts · Inspect diagnostics in Results & Grading.`,
        linkTab: "reports",
        entityId: a.id,
      });
    }
  }
  if (j.kind === "extract_sop") safeConfig({ roadmap: result.roadmap });
  if (j.kind === "drive_submission") {
    const url = https(result.url);
    if (!/^https:\/\/drive\.google\.com\/file\/d\/[\w-]+/.test(url))
      fail(400, "Invalid uploaded Drive URL.");
    await run(
      db,
      "UPDATE submissions SET drive_url=?,drive_status='uploaded' WHERE id=?",
      url,
      j.entity_id,
    );
  }
  await run(
    db,
    "UPDATE engine_jobs SET status='complete',result=?,finished=? WHERE id=? AND lease=? AND status='running'",
    JSON.stringify(result),
    now(),
    j.id,
    j.lease,
  );
  return json({ ok: true });
}

export async function engineFile(req, env) {
  const id = new URL(req.url).searchParams.get("file_id"),
    jobId = new URL(req.url).searchParams.get("job_id"),
    lease = new URL(req.url).searchParams.get("lease");
  const j = await one(
    env.DB,
    "SELECT * FROM engine_jobs WHERE id=? AND lease=? AND status='running'",
    jobId,
    lease,
  );
  if (!j) fail(403, "Active job required.");
  const payload = JSON.parse(j.payload);
  let allowed = [];
  if (j.kind === "drive_submission") {
    const s = await one(
      env.DB,
      "SELECT file_id FROM submissions WHERE id=?",
      j.entity_id,
    );
    allowed = [s?.file_id];
  } else {
    for (const cid of payload.source_ids || [payload.content_id]) {
      const c = await one(
        env.DB,
        "SELECT file_id FROM content WHERE id=? AND (published=1 OR (batch_id=? AND ?='extract_sop'))",
        cid,
        j.batch_id,
        j.kind,
      );
      allowed.push(c?.file_id);
    }
  }
  if (!allowed.includes(id)) fail(403, "File is not a source for this job.");
  const obj = await env.BUCKET.get(id);
  if (!obj) fail(404, "File unavailable.");
  return new Response(obj.body, {
    headers: {
      "Content-Type": "application/octet-stream",
      "Cache-Control": "no-store",
    },
  });
}

async function resultPdf(a) {
  const doc = await PDFDocument.create(),
    regular = await doc.embedFont(StandardFonts.Helvetica),
    bold = await doc.embedFont(StandardFonts.HelveticaBold),
    navy = rgb(0.05, 0.25, 0.36);
  let page, y;
  const clean = (t) => String(t || "").replace(/[^\x20-\x7E\n]/g, " ");
  function newPage() {
    page = doc.addPage([595, 842]);
    page.drawRectangle({ x: 0, y: 785, width: 595, height: 57, color: navy });
    page.drawText("ARKS GLOBAL ASIA INSTITUTES", {
      x: 38,
      y: 805,
      size: 16,
      font: bold,
      color: rgb(1, 1, 1),
    });
    page.drawText("LEARNING CAMPUS  |  Diagnostic Assessment Report", {
      x: 38,
      y: 30,
      size: 9,
      font: regular,
      color: navy,
    });
    y = 755;
  }
  function text(s, strong = false) {
    const font = strong ? bold : regular;
    for (const paragraph of clean(s).split("\n")) {
      let line = "";
      for (const word of paragraph.split(" ")) {
        if (font.widthOfTextAtSize(line + " " + word, 11) > 510 && line) {
          if (y < 65) newPage();
          page.drawText(line, { x: 38, y, size: 11, font, color: navy });
          y -= 17;
          line = "";
        }
        line += (line ? " " : "") + word;
      }
      if (y < 65) newPage();
      page.drawText(line, { x: 38, y, size: 11, font, color: navy });
      y -= 20;
    }
  }
  newPage();
  text(a.title, true);
  text("Student: " + a.name);
  text(
    "Points: " +
      a.score +
      " / " +
      a.total +
      " pts | Grading: " +
      a.grading_status,
  );
  if (a.started) text("Started: " + timestamp(a.started));
  text("Submitted: " + timestamp(a.submitted));

  let summary = {};
  try {
    summary = JSON.parse(a.summary || "{}");
  } catch {}
  if (Array.isArray(summary.strengths) && summary.strengths.length) {
    y -= 8;
    text("Key Strengths", true);
    for (const item of summary.strengths) {
      text("- " + item);
    }
  }
  if (Array.isArray(summary.improvements) && summary.improvements.length) {
    y -= 8;
    text("Areas for Improvement", true);
    for (const item of summary.improvements) {
      text("- " + item);
    }
  }
  if (
    Array.isArray(summary.recommendations) &&
    summary.recommendations.length
  ) {
    y -= 8;
    text("Recommended Documentation, Notes & Learning Resources", true);
    for (const rec of summary.recommendations) {
      const label = rec.title;
      text("- " + label + (rec.description ? ": " + rec.description : ""));
    }
  }

  const qs = JSON.parse(a.snapshot).questions,
    ans = JSON.parse(a.answers),
    feedback = JSON.parse(a.feedback || "[]");
  qs.forEach((q, i) => {
    y -= 10;
    text(`${i + 1}. ${q.prompt}`, true);
    text(
      "Marks: " +
        (feedback[i]?.marks ??
          (written(q)
            ? "Pending"
            : objectiveCorrect(q, ans[i])
              ? q.marks
              : 0)) +
        " / " +
        q.marks,
    );
    text("Your answer: " + answerText(q, ans[i]));
    text("Correct answer: " + answerText(q, q.answer, true));
    text(
      written(q)
        ? "Written response"
        : objectiveCorrect(q, ans[i])
          ? "Correct"
          : "Incorrect",
    );
    if (q.explanation) text("Explanation: " + q.explanation);
    if (feedback[i]) text("Feedback: " + feedbackText(feedback[i]));
  });
  return new Response(await doc.save(), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="arks-result-${a.id}.pdf"`,
      "Cache-Control": "private, no-store",
    },
  });
}
