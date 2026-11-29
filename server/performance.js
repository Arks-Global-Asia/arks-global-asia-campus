import { one, rows, member, fail, json, isStaff } from "./common.js";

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
    internal,
    external,
    strengths: summary.strengths || [],
    improvements: summary.improvements || [],
  });
}
