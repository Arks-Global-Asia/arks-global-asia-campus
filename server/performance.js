import { one, rows, member, fail, json, isStaff } from "./common.js";
import { detectResourceFormat } from "../shared/formats.js";

const catalog = [
  [
    /\bkubernetes\b|\bk8s\b|\bkubectl\b|\bhelm\b/i,
    "Kubernetes documentation",
    "https://kubernetes.io/docs/home/",
  ],
  [
    /\bdocker\b|\bdockerfile\b|\bcompose\b/i,
    "Docker documentation",
    "https://docs.docker.com/",
  ],
  [
    /\bazure\b|\bbicep\b|\baks\b/i,
    "Microsoft Azure documentation",
    "https://learn.microsoft.com/en-us/azure/",
  ],
  [
    /\bazure pipelines\b|\bazure devops\b/i,
    "Azure Pipelines documentation",
    "https://learn.microsoft.com/en-us/azure/devops/pipelines/",
  ],
  [
    /\bterraform\b|\bhcl\b/i,
    "Terraform documentation",
    "https://developer.hashicorp.com/terraform/docs",
  ],
  [/\bgit\b|\brebase\b/i, "Git reference", "https://git-scm.com/doc"],
  [
    /\bgithub actions\b/i,
    "GitHub Actions documentation",
    "https://docs.github.com/en/actions",
  ],
  [
    /\bjenkins\b|\bjenkinsfile\b/i,
    "Jenkins Pipeline documentation",
    "https://www.jenkins.io/doc/book/pipeline/",
  ],
  [
    /\bansible\b|\bplaybook\b/i,
    "Ansible documentation",
    "https://docs.ansible.com/",
  ],
  [
    /\blinux\b|\bbash\b|\bchmod\b/i,
    "GNU Bash manual",
    "https://www.gnu.org/software/bash/manual/",
  ],
  [
    /\bkubernetes\b|\bk8s\b/i,
    "How Kubernetes works by Microsoft Azure",
    "https://www.youtube.com/watch?v=daVUONZqn88",
  ],
];

async function verifiedReference([, title, url]) {
  const video = url.startsWith("https://www.youtube.com/");
  const check = video
    ? "https://www.youtube.com/oembed?format=json&url=" +
      encodeURIComponent(url)
    : url;
  try {
    const response = await fetch(check, {
      redirect: "error",
      signal: AbortSignal.timeout(3500),
    });
    const valid =
      response.ok &&
      (video
        ? Boolean((await response.json()).title)
        : response.headers.get("content-type")?.includes("text/html"));
    if (!video) await response.body?.cancel();
    return valid
      ? { title, url, category: video ? "video" : "official_doc" }
      : null;
  } catch {
    return null;
  }
}

const ratio = (value, total) =>
  total ? Math.round((100 * value) / total) : null;

export async function assessmentPerformance(db, user, attemptId) {
  const attempt = await one(
    db,
    "SELECT a.*,t.source_ids,t.topic_order,t.title FROM attempts a JOIN tests t ON t.id=a.test_id WHERE a.id=? AND a.submitted IS NOT NULL",
    attemptId,
  );
  if (!attempt || (!isStaff(user) && attempt.user_id !== user.id))
    fail(404, "Result not found.");
  const batch = await member(db, user, attempt.batch_id);
  const items = await rows(
    db,
    "SELECT c.*,f.name AS file_name,f.mime AS file_mime FROM content c LEFT JOIN files f ON f.id=c.file_id WHERE c.course_id=? AND (c.batch_id IS NULL OR c.batch_id=?) AND c.published=1 AND c.kind IN ('notes','guide','slides','image','recording','lab') ORDER BY c.topic_order,c.created",
    batch.course_id,
    batch.id,
  );
  const reviewed = await rows(
    db,
    "SELECT DISTINCT content_id FROM submissions WHERE user_id=? AND batch_id=? AND status='accepted'",
    attempt.user_id,
    batch.id,
  );
  const done = await rows(
    db,
    "SELECT content_id FROM completions WHERE user_id=? AND batch_id=?",
    attempt.user_id,
    batch.id,
  );
  const history = await rows(
    db,
    "SELECT score,total FROM attempts WHERE user_id=? AND batch_id=? AND submitted IS NOT NULL AND grading_status='complete'",
    attempt.user_id,
    batch.id,
  );

  const learning = items.filter((item) => item.kind !== "lab");
  const labs = items.filter((item) => item.kind === "lab");
  const learningDone = new Set(done.map((entry) => entry.content_id));
  const labsAccepted = new Set(reviewed.map((entry) => entry.content_id));
  const metrics = [
    {
      title: "Graded assessment average",
      weight: 60,
      value: ratio(
        history.reduce((sum, result) => sum + result.score, 0),
        history.reduce((sum, result) => sum + result.total, 0),
      ),
      count: history.length,
    },
    {
      title: "Learning materials completed",
      weight: 25,
      value: ratio(
        learning.filter((item) => learningDone.has(item.id)).length,
        learning.length,
      ),
      count: learning.length,
    },
    {
      title: "Labs accepted",
      weight: 15,
      value: ratio(
        labs.filter((item) => labsAccepted.has(item.id)).length,
        labs.length,
      ),
      count: labs.length,
    },
  ];
  const included = metrics.filter((metric) => metric.value !== null);
  const weight = included.reduce((sum, metric) => sum + metric.weight, 0);
  const overall = weight
    ? Math.round(
        included.reduce(
          (sum, metric) => sum + metric.value * metric.weight,
          0,
        ) / weight,
      )
    : null;
  const questionList = JSON.parse(attempt.snapshot).questions;
  const feedback = JSON.parse(attempt.feedback || "[]");
  const summary = JSON.parse(attempt.summary || "{}");
  const weak = questionList.filter(
    (q, index) => feedback[index] && feedback[index].marks < q.marks * 0.7,
  );
  const focus = weak.length ? weak : questionList;
  const sources = new Set(JSON.parse(attempt.source_ids || "[]"));
  const internal = [
    ...items.filter((item) => sources.has(item.id)),
    ...items.filter(
      (item) =>
        !sources.has(item.id) && item.topic_order === attempt.topic_order,
    ),
  ].slice(0, 8);
  const external = (
    await Promise.all(
      catalog
        .map((entry) => ({
          entry,
          relevance:
            focus.filter((question) => entry[0].test(question.prompt)).length *
              2 +
            Number(entry[0].test(attempt.title)),
        }))
        .filter((reference) => reference.relevance > 0)
        .sort((left, right) => right.relevance - left.relevance)
        .slice(0, 6)
        .map(({ entry }) => verifiedReference(entry)),
    )
  ).filter(Boolean);
  return json({
    id: attempt.id,
    title: attempt.title,
    score: attempt.score,
    total: attempt.total,
    grading_status: attempt.grading_status,
    overall,
    metrics,
    internal: internal.map((item) => ({
      ...item,
      format: detectResourceFormat(item),
    })),
    external,
    strengths: summary.strengths || [],
    improvements: summary.improvements || [],
  });
}

export async function studentBatchPerformance(
  db,
  user,
  batchId,
  targetUserId = null,
) {
  if (!batchId) fail(400, "Batch is required.");
  if (targetUserId && targetUserId !== user.id && !isStaff(user)) {
    fail(403, "Access denied.");
  }
  const batch = await member(db, user, batchId);
  const subjectUserId = targetUserId || user.id;
  if (subjectUserId !== user.id) {
    const enrolled = await one(
      db,
      "SELECT id FROM enrollments WHERE user_id=? AND batch_id=?",
      subjectUserId,
      batch.id,
    );
    if (!enrolled) {
      const anyAttempt = await one(
        db,
        "SELECT id FROM attempts WHERE user_id=? AND batch_id=?",
        subjectUserId,
        batch.id,
      );
      if (!anyAttempt) fail(404, "Student not found in this batch.");
    }
  }

  const attemptsRows = await rows(
    db,
    "SELECT a.id, a.test_id, a.started, a.submitted, a.score, a.total, a.grading_status, a.summary, a.feedback, a.snapshot, a.interruption, a.retry_status, t.title, t.kind, t.topic_order, t.source_ids, t.ai_generated FROM attempts a LEFT JOIN tests t ON t.id = a.test_id WHERE a.user_id = ? AND a.batch_id = ? AND a.submitted IS NOT NULL ORDER BY a.submitted DESC",
    subjectUserId,
    batch.id,
  );
  const items = await rows(
    db,
    "SELECT c.*, f.name AS file_name, f.mime AS file_mime FROM content c LEFT JOIN files f ON f.id = c.file_id WHERE c.course_id = ? AND (c.batch_id IS NULL OR c.batch_id = ?) AND c.published = 1 AND c.kind IN ('notes','guide','slides','image','recording','lab') ORDER BY c.topic_order, c.created",
    batch.course_id,
    batch.id,
  );
  const reviewed = await rows(
    db,
    "SELECT DISTINCT content_id FROM submissions WHERE user_id = ? AND batch_id = ? AND status = 'accepted'",
    subjectUserId,
    batch.id,
  );
  const done = await rows(
    db,
    "SELECT content_id FROM completions WHERE user_id = ? AND batch_id = ?",
    subjectUserId,
    batch.id,
  );

  const learning = items.filter((item) => item.kind !== "lab");
  const labs = items.filter((item) => item.kind === "lab");
  const learningDone = new Set(done.map((entry) => entry.content_id));
  const labsAccepted = new Set(reviewed.map((entry) => entry.content_id));

  const tests_taken = attemptsRows.length;
  const total_points_earned =
    Math.round(
      attemptsRows.reduce((sum, a) => sum + (Number(a.score) || 0), 0) * 100,
    ) / 100;
  const total_points_possible =
    Math.round(
      attemptsRows.reduce((sum, a) => sum + (Number(a.total) || 100), 0) * 100,
    ) / 100;
  const average_points = tests_taken
    ? Math.round(
        (attemptsRows.reduce(
          (sum, a) =>
            sum + ((Number(a.score) || 0) / (Number(a.total) || 100)) * 100,
          0,
        ) /
          tests_taken) *
          10,
      ) / 10
    : null;

  const materials_completed = learning.filter((item) =>
    learningDone.has(item.id),
  ).length;
  const materials_total = learning.length;
  const labs_accepted = labs.filter((item) => labsAccepted.has(item.id)).length;
  const labs_total = labs.length;

  const gradedRows = attemptsRows.filter(
    (a) => !a.grading_status || a.grading_status === "complete",
  );
  const metrics = [
    {
      title: "Assessment points average",
      weight: 60,
      value: ratio(
        gradedRows.reduce((sum, r) => sum + (Number(r.score) || 0), 0),
        gradedRows.reduce((sum, r) => sum + (Number(r.total) || 100), 0),
      ),
      count: gradedRows.length,
    },
    {
      title: "Learning materials completed",
      weight: 25,
      value: ratio(materials_completed, materials_total),
      count: materials_total,
    },
    {
      title: "Labs accepted",
      weight: 15,
      value: ratio(labs_accepted, labs_total),
      count: labs_total,
    },
  ];
  const included = metrics.filter((metric) => metric.value !== null);
  const totalWeight = included.reduce((sum, metric) => sum + metric.weight, 0);
  const overall_readiness = totalWeight
    ? Math.round(
        included.reduce(
          (sum, metric) => sum + metric.value * metric.weight,
          0,
        ) / totalWeight,
      )
    : null;

  const strengths = [];
  const seenStrengths = new Set();
  const improvements = [];
  const seenImprovements = new Set();
  const prioritySourceIds = new Set();
  const priorityTopics = new Set();
  const secondarySourceIds = new Set();
  const secondaryTopics = new Set();
  const externalMap = new Map();
  const weakPrompts = [];

  for (const a of attemptsRows) {
    let parsedSummary = {};
    try {
      parsedSummary = JSON.parse(a.summary || "{}");
    } catch {}
    for (const s of parsedSummary.strengths || []) {
      const clean = String(s || "").trim();
      const key = clean.toLowerCase();
      if (clean && !seenStrengths.has(key) && strengths.length < 8) {
        seenStrengths.add(key);
        strengths.push(clean);
      }
    }
    for (const imp of parsedSummary.improvements || []) {
      const clean = String(imp || "").trim();
      const key = clean.toLowerCase();
      if (clean && !seenImprovements.has(key) && improvements.length < 8) {
        seenImprovements.add(key);
        improvements.push(clean);
      }
    }
    for (const rec of parsedSummary.recommendations || []) {
      const recUrl = String(rec?.url || "").trim();
      if (recUrl.startsWith("https://") && !externalMap.has(recUrl)) {
        externalMap.set(recUrl, {
          title: String(rec.title || "Official Reference").trim(),
          url: recUrl,
          category:
            rec.category === "video" || recUrl.includes("youtube.com")
              ? "video"
              : "official_doc",
          description: String(rec.description || "").trim(),
        });
      }
    }

    let srcIds = [];
    try {
      srcIds = JSON.parse(a.source_ids || "[]");
    } catch {}
    const needsFocus = (Number(a.score) || 0) < 85;
    for (const sid of srcIds) {
      if (needsFocus) prioritySourceIds.add(sid);
      else secondarySourceIds.add(sid);
    }
    if (a.topic_order) {
      if (needsFocus) priorityTopics.add(a.topic_order);
      else secondaryTopics.add(a.topic_order);
    }

    try {
      const qs = JSON.parse(a.snapshot || '{"questions":[]}').questions || [];
      const fb = JSON.parse(a.feedback || "[]");
      qs.forEach((q, idx) => {
        if (!fb[idx] || (Number(fb[idx].marks) || 0) < (Number(q.marks) || 1)) {
          weakPrompts.push(String(q.prompt || ""));
        }
      });
    } catch {}
    if (a.title) weakPrompts.push(String(a.title));
  }

  const orderedInternal = [];
  const seenInternal = new Set();
  const pushInternal = (list) => {
    for (const item of list) {
      if (!seenInternal.has(item.id) && orderedInternal.length < 10) {
        seenInternal.add(item.id);
        orderedInternal.push({
          ...item,
          completed:
            item.kind === "lab"
              ? labsAccepted.has(item.id)
              : learningDone.has(item.id),
          format: detectResourceFormat(item),
        });
      }
    }
  };
  pushInternal(items.filter((i) => prioritySourceIds.has(i.id)));
  pushInternal(items.filter((i) => priorityTopics.has(i.topic_order)));
  pushInternal(items.filter((i) => secondarySourceIds.has(i.id)));
  pushInternal(items.filter((i) => secondaryTopics.has(i.topic_order)));
  if (orderedInternal.length < 4 && items.length > 0) {
    pushInternal(
      items.filter((i) =>
        i.kind === "lab" ? !labsAccepted.has(i.id) : !learningDone.has(i.id),
      ),
    );
  }

  for (const [pattern, title, refUrl] of catalog) {
    if (externalMap.size >= 8) break;
    if (
      !externalMap.has(refUrl) &&
      weakPrompts.some((text) => pattern.test(text))
    ) {
      externalMap.set(refUrl, {
        title,
        url: refUrl,
        category: refUrl.startsWith("https://www.youtube.com/")
          ? "video"
          : "official_doc",
        description: "",
      });
    }
  }

  const attempts = attemptsRows.map((a) => {
    let summary = {};
    try {
      summary = JSON.parse(a.summary || "{}");
    } catch {}
    return {
      id: a.id,
      test_id: a.test_id,
      title: a.title || "Assessment",
      kind: a.kind || "daily",
      topic_order: a.topic_order || 1,
      ai_generated: Boolean(a.ai_generated),
      started: a.started,
      submitted: a.submitted,
      score: a.score,
      total: a.total || 100,
      grading_status: a.grading_status || "complete",
      retry_status: a.retry_status || null,
      summary,
    };
  });

  return json({
    user_id: subjectUserId,
    batch_id: batch.id,
    tests_taken,
    total_points_earned,
    total_points_possible,
    average_points,
    materials_completed,
    materials_total,
    labs_accepted,
    labs_total,
    overall_readiness,
    metrics,
    strengths,
    improvements,
    internal: orderedInternal,
    external: [...externalMap.values()].slice(0, 8),
    attempts,
  });
}
