import { eligibleDates, materialDate, timestamp } from "../shared/class-time.js";
import { campusUrl } from "./session.js";
import CampusPolicies from "./CampusPolicies.jsx";
import { readApiResponse } from "./api-response.js";
import { QUESTION_TYPES, answerText, written } from "../shared/assessment.js";
import { MIXED_TYPES, INTERVIEW_SOURCE_KINDS } from "../shared/interview.js";
import { detectResourceFormat } from "../shared/formats.js";
import React, { useEffect, useRef, useState } from "react";

export async function request(path, body) {
  const r = await fetch(
    campusUrl("/api/" + path),
    body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : {},
  );
  return readApiResponse(r);
}

function SavedSetReview({ job, refresh }) {
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function review() {
    setBusy(true);
    setError("");
    try {
      setPreview(await request("admin/preview-saved-test", { id: job.id }));
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function publish() {
    if (!window.confirm(`Publish “${preview.title}” to ${preview.batch} with ${preview.questions.length} questions for 100 marks? Students will be notified.`)) return;
    setBusy(true);
    setError("");
    try {
      await request("admin/publish-saved-test", { id: job.id, fingerprint: preview.fingerprint });
      setPreview(null);
      refresh();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div>
      {!preview ? (
        <button type="button" className="button" disabled={busy} onClick={review}>
          Review &amp; publish {job.generated_count} saved · 100 marks
        </button>
      ) : (
        <section className="builder-item" style={{ overflowWrap: "anywhere" }}>
          <h4>{preview.batch} · {preview.questions.length} questions · 100 marks · {preview.duration} min</h4>
          <p>Marks are scaled to 100 using the saved question weights. Check the answers, sources and repeated questions before publishing. This skips further AI review and may omit requested formats.</p>
          {preview.locked && <p>Students can start this test once batch coverage reaches its topic.</p>}
          <ol style={{ maxHeight: "45vh", overflowY: "auto", paddingLeft: "1.6rem" }}>
            {preview.questions.map((q, index) => (
              <li key={index}>
                <strong>{q.prompt}</strong>
                <p>{QUESTION_TYPES[q.type]} · {q.marks.toFixed(2)} marks</p>
                {Array.isArray(q.options) && q.options.length > 0 && <p>{q.options.join(" · ")}</p>}
                <p>Answer — {written(q) ? q.answer : answerText(q, q.answer, true)}</p>
                {typeof q.rubric === "string" && <p>{q.rubric}</p>}
                {q.source_quote && <blockquote>{q.source_quote}</blockquote>}
              </li>
            ))}
          </ol>
          <div className="row gap wrap">
            <button type="button" className="button" disabled={busy} onClick={publish}>Publish {preview.questions.length} questions</button>
            <button type="button" className="button secondary" disabled={busy} onClick={() => setPreview(null)}>Cancel</button>
          </div>
        </section>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

export function AssessmentGenerationStatus({ batchId, onDraftReady }) {
  const [jobs, setJobs] = useState([]);
  const [working, setWorking] = useState("");
  const [retrying, setRetrying] = useState("");
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const stepInFlight = useRef(null);
  const refreshDrafts = useRef(onDraftReady);
  refreshDrafts.current = onDraftReady;
  const refreshStatus = () => setRevision((value) => value + 1);

  useEffect(() => {
    let active = true;
    let timer;
    const refreshed = new Set();
    const query = batchId ? "?batch=" + encodeURIComponent(batchId) : "";
    async function poll() {
      let delay = 5000;
      try {
        const result = await request("admin/assessment-generation" + query);
        if (!active) return;
        setJobs(result.jobs);
        setError("");
        const ready = result.jobs.filter((job) => job.status === "complete" && !refreshed.has(job.id));
        if (ready.length) {
          await refreshDrafts.current?.(ready.map((job) => job.entity_id));
          ready.forEach((job) => refreshed.add(job.id));
        }
        const next = result.jobs.find((job) => job.can_advance);
        if (active && next && !stepInFlight.current) {
          setWorking(next.id);
          stepInFlight.current = request("admin/assessment-generation", { id: next.id })
            .catch((e) => {
              if (active) setError(e instanceof SyntaxError ? "The portal did not return a generation status. Checking again shortly." : e.message);
            })
            .finally(() => {
              stepInFlight.current = null;
              setWorking("");
            });
        }
        if (stepInFlight.current || result.jobs.some((job) => job.status === "running")) delay = 2000;
      } catch (e) {
        if (active) setError(e instanceof SyntaxError ? "The portal did not return a generation status. Checking again shortly." : e.message);
      } finally {
        if (active) {
          timer = setTimeout(poll, delay);
        }
      }
    }
    poll();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [batchId, revision]);

  async function retry(id, useSaved = false) {
    setRetrying(id);
    try {
      await request("admin/retry-job", { id, use_saved_questions: useSaved });
      refreshStatus();
    } catch (e) {
      setError(e.message);
    } finally {
      setRetrying("");
    }
  }

  function eventLabel(event) {
    switch (event.stage) {
      case "retry_queued": return "Retry requested. Any saved questions will be reused.";
      case "staff_published": return `Staff published ${event.saved} saved questions for 100 marks.`;
      case "review_saved": return `Question target set to ${event.saved}. The saved questions will go through review.`;
      case "reading_sources": return "Reading approved class materials.";
      case "requesting_questions": return event.filling
        ? `DeepSeek is trying up to ${event.requested} alternatives for ${event.filling === 1 ? "the final slot" : `${event.filling} remaining slots`}.`
        : `DeepSeek is generating up to ${event.requested} ${event.requested === 1 ? "question" : "questions"}.`;
      case "batch_checked": return `${event.accepted} saved, ${event.duplicates} duplicates skipped, ${event.invalid} invalid or unneeded. ${event.saved} saved in total.`;
      case "reviewing_uniqueness": return "DeepSeek is reviewing the draft for repeated questions and checking lesson evidence.";
      case "uniqueness_checked": return event.duplicates || event.unsupported
        ? `DeepSeek flagged ${event.duplicates || 0} repeated and ${event.unsupported || 0} unsupported questions. Generating replacements.`
        : "DeepSeek completed the draft review.";
      case "finishing_draft": return "Preparing the draft for review and publishing.";
      default: return "Generation status updated.";
    }
  }

  return (
    <section className="panel">
      <div className="row between wrap gap">
        <h3>Assessment generation jobs</h3>
        <button type="button" className="button secondary" onClick={refreshStatus}>Refresh status</button>
      </div>
      {error && <p role="alert">{error}</p>}
      {!jobs.length && !error && <p>No assessment generation jobs to display.</p>}
      {(working || jobs.some((job) => job.can_advance)) && (
      <p>Keep AI Studio or Assessments open while the portal generates questions with DeepSeek.</p>
      )}
      {jobs.map((job) => (
        <div className="session-row" key={job.id}>
          <div className="grow">
            <details>
              <summary><b>{job.title || "Assessment draft"}</b></summary>
              <p>{job.source_count} approved source materials · Requested {timestamp(job.created)}{job.started && <> · Started {timestamp(job.started)}</>}{job.finished && <> · Finished {timestamp(job.finished)}</>}</p>
              {job.events?.length ? (
                <ol aria-label="Generation activity">
                  {[...job.events].reverse().map((event, i) => (
                    <li key={`${event.at}-${job.events.length - i}`}>
                      <time dateTime={event.at}>{timestamp(event.at)}</time>
                      {" · "}{eventLabel(event)}
                    </li>
                  ))}
                </ol>
              ) : (
                <p>{job.status === "pending" ? "Waiting for a worker to start." : "Earlier versions did not record detailed activity for this job."}</p>
              )}
            </details>
            <p aria-live="polite">
              {working === job.id || job.status === "running"
                ? "Generating with DeepSeek…"
                : { pending: "Queued", failed: "Generation failed", complete: job.published_saved ? "Published saved questions · 100 marks" : "Draft generated" }[job.status] || job.status}
              {job.question_count > 0 && ` · ${job.generated_count} of ${job.question_count} questions saved`}
              {job.original_question_count > 0 && ` · Originally requested ${job.original_question_count}`}
            </p>
            {job.error && <p>{job.error}</p>}
            {job.can_publish_saved && <SavedSetReview job={job} refresh={refreshStatus} />}
          </div>
          <div className="row gap wrap">
            {job.can_review_saved && (
              <button type="button" className="button secondary" disabled={Boolean(retrying)} onClick={() => retry(job.id, true)}>
                Run AI review on {job.generated_count} saved questions
              </button>
            )}
            {job.can_retry && (
              <button type="button" className="button secondary" disabled={Boolean(retrying)} onClick={() => retry(job.id)}>
                {retrying === job.id ? "Retrying…" : "Retry"}
              </button>
            )}
          </div>
        </div>
      ))}
    </section>
  );
}

function Field({ label, children, ...props }) {
  return (
    <label>
      {label}
      {children || <input {...props} />}
    </label>
  );
}

function Select({ label, value, onChange, options }) {
  return (
    <Field label={label}>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map(([id, name]) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
      </select>
    </Field>
  );
}

export function Login({ onLogin, installApp }) {
  const [config, setConfig] = useState(null),
    [configError, setConfigError] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  async function checkSignIn() {
    setConfigError("");
    try {
      setConfig(await request("auth/config"));
    } catch (e) {
      setConfigError(e.message);
    }
  }
  useEffect(() => { checkSignIn(); }, []);
  return (
    <main className="login-page">
      <section className="panel login-panel">
        <img
          src="/brand.png"
          className="login-logo"
          alt="Arks Global Asia Institutes"
        />
        <h1>Your learning starts here.</h1>
        <p>
          Students & instructors: sign in with the Google account enrolled by
          your institute.
        </p>
        {configError ? (
          <div className="info-strip" role="alert">
            <p>{configError}</p>
            <button type="button" className="button secondary" onClick={checkSignIn}>Retry sign-in connection</button>
          </div>
        ) : !config ? (
          <p role="status">Checking sign-in availability…</p>
        ) : config.google_ready ? (
          <a className="button" href={campusUrl("/api/auth/google/start")}>
            Continue with Google
          </a>
        ) : (
          <p className="info-strip">
            Google sign-in is awaiting configuration by your administrator.
          </p>
        )}
        {installApp && (
          <button type="button" className="button secondary login-install" onClick={installApp}>
            Install campus app
          </button>
        )}
        <hr />
        <h2>Administrator & Trainer sign-in</h2>
        <form
          className="form"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError("");
            try {
              await request(
                "auth/admin",
                Object.fromEntries(new FormData(e.target)),
              );
              await onLogin();
            } catch (e) {
              setError(e.message);
            } finally {
              setBusy(false);
            }
          }}
        >
          <Field
            label="Staff email (Admin or Trainer)"
            name="email"
            type="email"
            autoComplete="username"
            required
          />
          <Field
            label="Password"
            name="password"
            type="password"
            autoComplete="current-password"
            required
          />
          <button className="button" disabled={busy}>
            {busy ? "Signing in…" : "Open staff portal"}
          </button>
          {error && (
            <p role="alert" className="form-error">
              {error}
            </p>
          )}
        </form>
        <details className="spaced">
          <summary>Campus policies</summary>
          <CampusPolicies />
        </details>
      </section>
    </main>
  );
}

export function Tour({ user, adminMode, onNavigate, blocked }) {
  const key = "arks-tour-" + user.id + "-" + (adminMode ? "admin" : "student"),
    [step, setStep] = useState(0),
    [open, setOpen] = useState(() => {
      try {
        return localStorage.getItem(key) !== "hidden";
      } catch {
        return true;
      }
    });
  const steps = adminMode
    ? [
        [
          "Your command centre",
          "Enroll students, organize batches, manage curriculum and publish class resources across 6 focused workspaces.",
          "dashboard",
        ],
        [
          "Drive Sync Up & 1-Click Day Approval",
          "Sync Up imports notes, PPTs, diagrams, guides and recordings. Override categories or approve an entire day in one click.",
          "dashboard",
        ],
        [
          "Automated 9:00 AM IST Assessments",
          "Daily tests (20+ Qs Mon–Sat) and Sunday Weekly tests (25+ Qs) run automatically with DeepSeek diagnostic coaching.",
          "dashboard",
        ],
      ]
    : [
        [
          "Welcome to your campus",
          "Your batch selector keeps your classes, resources and progress together.",
          "dashboard",
        ],
        [
          "Your classroom and library",
          "Join live sessions, replay recordings and read or download approved learning materials.",
          "resources",
        ],
        [
          "Practice and assessments",
          "Upload lab solutions and take each assessment with the question palette and diagnostic coaching report.",
          "tests",
        ],
        [
          "See your progress",
          "Follow your batch roadmap, check your course fees and contact your support team.",
          "progress",
        ],
      ];
  if (!open || blocked) return null;
  return (
    <div className="tour-backdrop">
      <section
        className="panel tour-card"
        role="dialog"
        aria-modal="true"
        aria-label="Campus guided tour"
      >
        <small>
          YOUR CAMPUS GUIDE · {step + 1}/{steps.length}
        </small>
        <h2>{steps[step][0]}</h2>
        <p>{steps[step][1]}</p>
        <div className="row gap wrap">
          <button
            className="button"
            onClick={() => {
              onNavigate(steps[step][2]);
              if (step === steps.length - 1) setOpen(false);
              else setStep(step + 1);
            }}
          >
            {step === steps.length - 1 ? "Get started" : "Next"}
          </button>
          <button className="button secondary" onClick={() => setOpen(false)}>
            Skip
          </button>
          <button
            className="text-btn"
            onClick={() => {
              try {
                localStorage.setItem(key, "hidden");
              } catch {}
              setOpen(false);
            }}
          >
            Don’t show again
          </button>
        </div>
      </section>
    </div>
  );
}

export function SupportLinks({ batch }) {
  const c = JSON.parse(batch?.config || "{}");
  return (
    <section className="panel">
      <h2>Reach your support team</h2>
      <div className="row gap wrap">
        {c.support_email && (
          <a className="button" href={"mailto:" + c.support_email}>
            Email support
          </a>
        )}
        {c.whatsapp_url && (
          <a
            className="button secondary"
            href={c.whatsapp_url}
            target="_blank"
            rel="noreferrer"
          >
            Open WhatsApp group
          </a>
        )}
        {!c.support_email && !c.whatsapp_url && (
          <p>
            Your administrator hasn’t added contact links yet. You can submit a
            query below.
          </p>
        )}
      </div>
    </section>
  );
}

export function Assessments({ tests, attempts, render }) {
  const [kind, setKind] = useState("all"),
    [status, setStatus] = useState("all");
  const filtered = tests.filter((t) => {
    const submittedAttempt = attempts.find(
      (a) => a.test_id === t.id && a.submitted,
    );
    const activeAttempt = attempts.find(
      (a) => a.test_id === t.id && !a.submitted,
    );
    const s = submittedAttempt
      ? "completed"
      : activeAttempt?.interruption
        ? "retry_requested"
        : activeAttempt
          ? "progress"
          : "new";
    return (
      (kind === "all" || t.kind === kind) &&
      (status === "all" || status === s)
    );
  });
  return (
    <>
      <div className="filter-bar wrap">
        {[
          ["all", "All tests"],
          ["daily", "Daily"],
          ["weekly", "Weekly"],
        ].map(([id, label]) => (
          <button
            key={id}
            className={kind === id ? "active" : ""}
            onClick={() => setKind(id)}
          >
            {label}
          </button>
        ))}
        <select
          aria-label="Assessment status"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
        >
          {[
            ["all", "All statuses"],
            ["new", "New"],
            ["progress", "In progress"],
            ["completed", "Completed"],
            ["retry_requested", "Disrupted / Retry requested"],
          ].map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
      </div>
      {filtered.length ? (
        render(filtered)
      ) : (
        <section className="panel">
          <h3>No assessments match these filters.</h3>
        </section>
      )}
    </>
  );
}

export function Roadmap({ batch, course, data }) {
  const cfg = JSON.parse(batch.config || "{}"),
    roadmap = cfg.roadmap?.length ? cfg.roadmap : JSON.parse(course.syllabus),
    done = new Set(data.completions.map((c) => c.content_id));
  return (
    <section className="panel">
      <h2>
        {cfg.roadmap?.length ? "Your batch SOP roadmap" : "Your course roadmap"}
      </h2>
      <p>
        {cfg.roadmap?.length
          ? "Published from the batch SOP and reviewed by your instructor."
          : "Your instructor can extract and approve a roadmap from this batch’s SOP."}
      </p>
      <div className="roadmap">
        {roadmap.map((s, i) => {
          const resources = data.content.filter(
            (c) =>
              c.topic_order === i + 1 &&
              ["notes", "slides", "guide", "recording", "lab", "image"].includes(
                c.kind,
              ),
          );
          const complete = resources.filter((c) => done.has(c.id)).length;
          return (
            <div className="roadmap-item" key={i}>
              <div
                className={
                  "road-number " + (i < batch.covered ? "covered" : "")
                }
              >
                {i + 1}
              </div>
              <div>
                {s.week && roadmap[i - 1]?.week !== s.week && <><h3>{s.week}</h3>{s.weekly_goal && <p>{s.weekly_goal}</p>}</>}
                <h4>{s.title}</h4>
                <p className="prewrap">{s.detail}</p>
                {s.week_notes?.length > 0 && <p className="prewrap">{s.week_notes.join("\n")}</p>}
                <small>
                  {i < batch.covered ? "Covered in class" : "Upcoming"} ·{" "}
                  {complete}/{resources.length} tasks completed
                </small>
                <progress
                  max={Math.max(1, resources.length)}
                  value={complete}
                />
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function zoned(date, time, zone) {
  const [yy, mm, dd] = date.split("-").map(Number),
    [hh, mi] = time.split(":").map(Number);
  const target = Date.UTC(yy, mm - 1, dd, hh, mi);
  let timestamp = target;
  for (let n = 0; n < 3; n++) {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat("en-GB", {
        timeZone: zone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      })
        .formatToParts(new Date(timestamp))
        .map((p) => [p.type, p.value]),
    );
    timestamp +=
      target -
      Date.UTC(
        +parts.year,
        +parts.month - 1,
        +parts.day,
        +parts.hour,
        +parts.minute,
      );
  }
  return new Date(timestamp).toISOString();
}

export function AdminTools({
  tab,
  data,
  batchId,
  user,
  refresh,
  edit,
  onNavigateTab,
  onSelectBatch,
}) {
  const [features, setFeatures] = useState(null),
    [notice, setNotice] = useState(""),
    [pending, setPending] = useState(false),
    [preferredGroupId, setPreferredGroupId] = useState("");
  const batch = data.batches.find((b) => b.id === batchId) || data.batches[0];
  async function load() {
    setFeatures(await request("admin/features"));
  }
  useEffect(() => {
    load().catch((e) => setNotice(e.message));
  }, []);
  const activeJobs = features?.jobs.some((job) => job.batch_id === batch?.id && job.kind !== "generate_test" && ["pending", "running"].includes(job.status));
  useEffect(() => {
    if (!activeJobs || !["engine", "settings"].includes(tab)) return;
    const timer = setInterval(async () => {
      try {
        const next = await request("admin/features");
        setFeatures(next);
      } catch (e) {
        setNotice(e.message);
      }
    }, 5000);
    return () => clearInterval(timer);
  }, [activeJobs, batch?.id, tab]);
  async function save(path, body) {
    setPending(true);
    try {
      const result = await request(path, body);
      setNotice(result.message || "Saved successfully.");
      if (path !== "admin/trigger-scheduled-tests" || result.results?.some((item) => item.status === "queued")) {
        await load();
        await refresh();
      }
      return result;
    } catch (e) {
      setNotice(e.message);
      return null;
    } finally {
      setPending(false);
    }
  }
  if (!features) return <p>{notice || "Loading campus controls…"}</p>;
  return (
    <div className="feature-tools">
      <div className="row between wrap">
        <h2>
          {
            {
              batches: "Batches / Groups — Unified Cohort Hub",
              settings: "Batch experience & roadmap",
              schedule: "Live session planner & recordings",
              engine: "AI Assessment Studio & 9:00 AM IST Scheduler",
              access: "Batches / Groups",
              create_group: "Create Batch / Group",
            }[tab]
          }
        </h2>
      </div>
      {batch && ["settings", "schedule"].includes(tab) && <label className="row gap"><span>Batch</span><select aria-label="Select teaching batch" value={batch.id} onChange={(e) => onSelectBatch(e.target.value)}>{data.batches.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}</select></label>}
      {notice && (
        <p role="status" className="info-strip">
          {notice}
        </p>
      )}
      {tab === "batches" ? (
        <UnifiedBatchesGroups
          batch={batch}
          data={data}
          user={user}
          save={save}
          pending={pending}
          features={features}
          edit={edit}
          onNavigateTab={onNavigateTab}
          onSelectBatch={onSelectBatch}
        />
      ) : !batch ? (
        <p>Create a batch first.</p>
      ) : (
        <>
          {tab === "settings" && (
            <BatchSettings
              key={batch.id + "-" + batch.config}
              batch={batch}
              data={data}
              save={save}
              pending={pending}
              features={features}
            />
          )}
          {tab === "schedule" && (
            <Schedule
              key={batch.id}
              batch={batch}
              data={data}
              save={save}
              pending={pending}
              edit={edit}
            />
          )}
          {tab === "engine" && (
            <Studio
              key={batch.id}
              batch={batch}
              data={data}
              save={save}
              features={features}
              pending={pending}
              refreshJobs={async () => { await load(); await refresh(); }}
            />
          )}
          {tab === "access" && (
            <GroupsMembers
              key={batch.id}
              batch={batch}
              data={data}
              user={user}
              save={save}
              pending={pending}
              features={features}
              preferredGroupId={preferredGroupId}
              onNavigateTab={onNavigateTab}
            />
          )}
          {tab === "create_group" && (
            <CreateGroup
              key={batch.id}
              batch={batch}
              data={data}
              features={features}
              save={save}
              pending={pending}
              preferredGroupId={preferredGroupId}
              onGroupCreated={(id) => {
                setPreferredGroupId(id);
              }}
              onNavigateTab={onNavigateTab}
            />
          )}
        </>
      )}
    </div>
  );
}

function BatchSettings({ batch, data, save, pending, features }) {
  const cfg = JSON.parse(batch.config || "{}");
  const course = (data.courses || []).find((c) => c.id === batch.course_id);
  const courseSyllabus = (() => {
    try {
      const parsed = JSON.parse(course?.syllabus || "[]");
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  })();
  const [roadmapItems, setRoadmapItems] = useState(() =>
    Array.isArray(cfg.roadmap) ? cfg.roadmap : [],
  );
  const [coveredCount, setCoveredCount] = useState(() =>
    Number(batch.covered || 0),
  );
  const [uploadingSop, setUploadingSop] = useState(false);
  const [sopMsg, setSopMsg] = useState("");

  const approvedSops = (data.content || []).filter(
    (c) =>
      (c.published || (c.kind === "sop" && c.batch_id === batch.id)) &&
      c.course_id === batch.course_id &&
      (!c.batch_id || c.batch_id === batch.id) &&
      (c.kind === "sop" ||
        c.kind === "guide" ||
        /sop|syllabus|roadmap|curriculum/i.test(c.title || "")),
  );
  const pendingDriveSops = (features.drive_sops || []).filter(
    (s) => s.batch_id === batch.id && s.status === "pending",
  );

  function updateTopic(index, key, value) {
    setRoadmapItems((prev) =>
      prev.map((item, i) => (i === index ? { ...item, [key]: value } : item)),
    );
  }

  async function approveAndExtractDriveSop(driveItem) {
    setUploadingSop(true);
    setSopMsg("");
    try {
      const reviewed = await request("admin/automation/review", {
        id: driveItem.id,
        action: "approve",
        kind: "sop",
        confirmed_student_safe: true,
        note: "Approved from Batch Experience for SOP roadmap extraction.",
      });
      await save("admin/extract-sop", {
        batch_id: batch.id,
        content_id: reviewed.content_id,
      });
      setSopMsg(
        `Approved "${driveItem.title}" for roadmap review.`,
      );
    } catch (e) {
      setSopMsg(e.message || "Could not approve and extract Drive SOP.");
    } finally {
      setUploadingSop(false);
    }
  }

  async function uploadDirectSop(file) {
    if (!file) return;
    setUploadingSop(true);
    setSopMsg("");
    try {
      const fd = new FormData();
      fd.append("file", file);
      const upRes = await fetch(campusUrl("/api/upload"), { method: "POST", body: fd });
      const upData = await upRes.json();
      if (!upRes.ok) throw new Error(upData.error || "File upload failed.");
      const saved = await request("admin/save", {
        entity: "content",
        values: {
          course_id: batch.course_id,
          batch_id: batch.id,
          kind: "sop",
          title: file.name.replace(/\.[^.]+$/, ""),
          topic: "Bootcamp SOP",
          topic_order: 1,
          body: "Uploaded directly in Batch Experience for SOP roadmap extraction.",
          url: "",
          file_id: upData.id,
          published: 0,
        },
      });
      await save("admin/extract-sop", {
        batch_id: batch.id,
        content_id: saved.id,
      });
      setSopMsg(
        `Uploaded "${file.name}" and queued AI roadmap extraction.`,
      );
    } catch (e) {
      setSopMsg(e.message || "SOP upload failed.");
    } finally {
      setUploadingSop(false);
    }
  }

  return (
    <>
      <form
        className="panel form"
        onSubmit={(e) => {
          e.preventDefault();
          const fd = new FormData(e.target);
          const d = Object.fromEntries(fd);
          d.roadmap = roadmapItems
            .map((r) => ({
              title: String(r.title || "").trim(),
              detail: String(r.detail || "").trim(),
            }))
            .filter((r) => r.title || r.detail);
          d.covered = coveredCount;
          d.require_google_group = fd.get("require_google_group") === "on";
          save("admin/batch-config", { ...d, batch_id: batch.id });
        }}
      >
        <h3>Course guide and support</h3>
        <label className="row gap">
          <input
            type="checkbox"
            name="require_google_group"
            defaultChecked={cfg.require_google_group}
          />
          Require access-group membership for this batch
        </label>
        <Field
          label="Support email"
          name="support_email"
          type="email"
          defaultValue={cfg.support_email || ""}
        />
        <Field
          label="WhatsApp group link"
          name="whatsapp_url"
          type="url"
          defaultValue={cfg.whatsapp_url || ""}
        />
        <Field label="Full course overview">
          <textarea
            name="overview"
            rows={5}
            defaultValue={cfg.overview || ""}
          />
        </Field>
        <Field
          label="Lab submissions destination: Shared Drive folder ID"
          name="submission_folder"
          defaultValue={cfg.submission_folder || ""}
        />
        <p className="help-note">
          Students upload PDF/DOCX in the portal. The Azure engine transfers
          submissions to this private folder.
        </p>

        <div className="builder">
          <div className="row between wrap gap">
            <div>
              <h3>Visual Batch Roadmap Builder</h3>
              <p>
                Organize topics in order and check off topics already covered in
                class ({coveredCount} of {roadmapItems.length} covered).
              </p>
            </div>
            <div className="row gap wrap">
              {roadmapItems.length === 0 && courseSyllabus.length > 0 && (
                <button
                  type="button"
                  className="button secondary"
                  onClick={() => setRoadmapItems(courseSyllabus)}
                >
                  Load from Course Syllabus
                </button>
              )}
              <button
                type="button"
                className="button secondary"
                onClick={() =>
                  setRoadmapItems((prev) => [
                    ...prev,
                    { title: "", detail: "" },
                  ])
                }
              >
                + Add Topic
              </button>
            </div>
          </div>

          {roadmapItems.length === 0 ? (
            <p className="help-note">
              No custom batch roadmap yet. Click <b>Load from Course Syllabus</b>,{" "}
              <b>+ Add Topic</b>, or extract a roadmap from your SOP below.
            </p>
          ) : (
            roadmapItems.map((item, i) => (
              <div className="builder-item" key={i}>
                <div className="row between wrap gap">
                  <span className="badge blue">Topic {i + 1}</span>
                  <div className="row gap">
                    <label className="row gap">
                      <input
                        type="checkbox"
                        checked={i < coveredCount}
                        onChange={(e) =>
                          setCoveredCount(
                            e.target.checked
                              ? Math.max(coveredCount, i + 1)
                              : Math.min(coveredCount, i),
                          )
                        }
                      />
                      Covered in class
                    </label>
                    <button
                      type="button"
                      className="text-btn"
                      onClick={() =>
                        setRoadmapItems((prev) =>
                          prev.filter((_, idx) => idx !== i),
                        )
                      }
                    >
                      Remove
                    </button>
                  </div>
                </div>
                <label>
                  Topic title
                  <input
                    value={item.title || ""}
                    placeholder="e.g., Linux Fundamentals & Shell Scripting"
                    onChange={(e) => updateTopic(i, "title", e.target.value)}
                  />
                </label>
                <label>
                  Topic detail
                  <textarea
                    rows={2}
                    value={item.detail || ""}
                    placeholder="Key concepts, tools, and labs covered in this topic"
                    onChange={(e) => updateTopic(i, "detail", e.target.value)}
                  />
                </label>
              </div>
            ))
          )}
        </div>

        <input
          type="hidden"
          name="sop_content_id"
          value={cfg.sop_content_id || ""}
        />
        <button className="button" disabled={pending}>
          Save batch experience
        </button>
      </form>

      <section className="panel form">
        <h3>SOP &amp; Drive Roadmap Extraction</h3>
        <p className="help-note">
          Extract a structured batch roadmap from an approved SOP,
          a synced Google Drive SOP file, or by uploading an SOP document
          directly.
        </p>
        {sopMsg && (
          <p role="status" className="info-strip">
            {sopMsg}
          </p>
        )}

        <label>
          Direct SOP Upload (PDF, DOCX, TXT, MD)
          <input
            type="file"
            accept=".pdf,.docx,.doc,.txt,.md"
            disabled={pending || uploadingSop}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) uploadDirectSop(file);
              e.target.value = "";
            }}
          />
        </label>

        {pendingDriveSops.length > 0 && (
          <div>
            <h4>Pending SOPs synced from Google Drive</h4>
            {pendingDriveSops.map((s) => (
              <div className="row between wrap gap" key={s.id}>
                <span>
                  <b>{s.title}</b>{" "}
                  <small className="muted">
                    ({s.file_id ? "Ready for AI extraction" : "Drive link"})
                  </small>
                </span>
                <button
                  type="button"
                  className="button"
                  disabled={pending || uploadingSop}
                  onClick={() => approveAndExtractDriveSop(s)}
                >
                  Approve Drive SOP &amp; Extract Roadmap
                </button>
              </div>
            ))}
          </div>
        )}

        <div>
          <h4>SOP and guide sources</h4>
          {approvedSops.length ? (
            approvedSops.map((c) => (
              <div className="row between wrap gap" key={c.id}>
                <span>
                  <b>{c.title}</b>{" "}
                  <small className="muted">({c.kind})</small>
                </span>
                <button
                  type="button"
                  className="button secondary"
                  disabled={pending || uploadingSop}
                  onClick={() =>
                    save("admin/extract-sop", {
                      batch_id: batch.id,
                      content_id: c.id,
                    })
                  }
                >
                  Extract roadmap
                </button>
              </div>
            ))
          ) : (
            <p className="help-note">
              No approved SOP or guide found for this batch yet. Upload one
              above or approve a synced Drive SOP.
            </p>
          )}
        </div>

        {features.jobs
          .filter((j) => j.batch_id === batch.id && j.kind === "extract_sop")
          .map((j) => (
            <SopJob key={j.id} job={j} save={save} pending={pending} />
          ))}
      </section>
    </>
  );
}

function SopJob({ job, save, pending }) {
  const [result, setResult] = useState(null);
  const [loadError, setLoadError] = useState("");

  useEffect(() => {
    let active = true;
    if (job.status === "complete") {
      request("admin/job-result?id=" + job.id)
        .then((r) => {
          if (active && r?.result) setResult(JSON.parse(r.result));
        })
        .catch((e) => {
          if (active) setLoadError(e.message || "Could not load roadmap preview.");
        });
    }
    return () => {
      active = false;
    };
  }, [job.id, job.status]);

  return (
    <div className="panel">
      <div className="row between wrap gap">
        <b>SOP extraction · {job.status}</b>
        {job.created && <small>Requested {timestamp(job.created)}</small>}
        {job.finished && (
          <small className="muted">
            Finished {timestamp(job.finished)}
          </small>
        )}
      </div>
      {job.error && <p className="form-error">{job.error}</p>}
      {loadError && <p className="form-error">{loadError}</p>}
      {job.status === "complete" && result?.roadmap?.length > 0 && (
        <>
          <ol>
            {result.roadmap.map((r, i) => (
              <li key={i}>
                <b>{r.title}</b>
                {r.week && result.roadmap[i - 1]?.week !== r.week && <p>{r.week} · {r.weekly_goal}</p>}
                <p className="prewrap">{r.detail}</p>
                {r.week_notes?.length > 0 && <p className="prewrap">{r.week_notes.join("\n")}</p>}
              </li>
            ))}
          </ol>
          <button
            type="button"
            className="button"
            disabled={pending}
            onClick={() => save("admin/apply-roadmap", { job_id: job.id })}
          >
            Apply Extracted Roadmap to Batch
          </button>
        </>
      )}
    </div>
  );
}

function Schedule({ batch, data, save, pending, edit }) {
  const [error, setError] = useState(""),
    [completingId, setCompletingId] = useState(null),
    [recUrl, setRecUrl] = useState("");
  return (
    <>
      <form
        className="panel form"
        onSubmit={(e) => {
          e.preventDefault();
          try {
            const d = Object.fromEntries(new FormData(e.target)),
              days = new FormData(e.target).getAll("weekday").map(Number),
              dates = [];
            for (let i = 0; i < Number(d.days); i++) {
              const date = new Date(d.start + "T12:00:00Z");
              date.setUTCDate(date.getUTCDate() + i);
              const key = date.toISOString().slice(0, 10);
              if (
                days.includes(date.getUTCDay()) &&
                !d.exclude.split(/[\s,]+/).includes(key)
              )
                dates.push(zoned(key, d.time, batch.timezone));
            }
            save("admin/sessions", { ...d, batch_id: batch.id, dates });
            setError("");
          } catch (e) {
            setError(e.message);
          }
        }}
      >
        <h3>Create a flexible class series (9:30 PM – 10:30 PM IST default)</h3>
        <div className="two-col">
          <Field
            label="Class title ({n} adds the session number)"
            name="title"
            defaultValue="DevOps · Class {n}"
            required
          />
          <Field label="Start date" name="start" type="date" required />
          <Field
            label={"Class time · " + batch.timezone}
            name="time"
            type="time"
            defaultValue="21:30"
            required
          />
          <Field
            label="Calendar days"
            name="days"
            type="number"
            min="1"
            max="180"
            defaultValue="30"
          />
          <Field
            label="Duration in minutes"
            name="duration"
            type="number"
            min="1"
            max="1440"
            defaultValue="60"
          />
          <Field label="Meeting link" name="url" type="url" />
        </div>
        <div className="row gap wrap">
          {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((day, i) => (
            <label className="row gap" key={day}>
              <input name="weekday" type="checkbox" value={i} defaultChecked={i !== 0} />
              {day}
            </label>
          ))}
        </div>
        <Field
          label="Skip dates (YYYY-MM-DD, separated by commas)"
          name="exclude"
        />
        <Field label="Class brief">
          <textarea name="body" rows={3} />
        </Field>
        {error && <p className="form-error">{error}</p>}
        <button className="button" disabled={pending}>
          Create sessions
        </button>
      </form>
      <section className="panel">
        <h3>Scheduled classes</h3>
        {data.content
          .filter((c) => c.kind === "live" && c.batch_id === batch.id)
          .sort((a, b) => a.starts_at.localeCompare(b.starts_at))
          .map((c) => (
            <div key={c.id}>
              <div className="session-row">
                <div className="grow">
                  <h3>{c.title}</h3>
                  <p>
                    {c.starts_at
                      ? new Date(c.starts_at).toLocaleString("en-IN", {
                          timeZone: batch.timezone,
                        })
                      : "Unscheduled"}{" "}
                    · {c.session_status}
                  </p>
                </div>
                {c.session_status !== "completed" && (
                  <button
                    className="button"
                    type="button"
                    onClick={() => {
                      setCompletingId(completingId === c.id ? null : c.id);
                      setRecUrl("");
                    }}
                  >
                    Complete & attach recording
                  </button>
                )}
                <button
                  className="button secondary"
                  onClick={() => edit("content", c)}
                >
                  Modify
                </button>
                <button
                  className="text-btn"
                  disabled={pending}
                  onClick={() =>
                    save("admin/sessions", {
                      batch_id: batch.id,
                      id: c.id,
                      action:
                        c.session_status === "cancelled" ? "restore" : "cancel",
                    })
                  }
                >
                  {c.session_status === "cancelled" ? "Restore" : "Cancel"}
                </button>
                {c.series_id && (
                  <button
                    className="text-btn"
                    onClick={() => {
                      if (window.confirm("Cancel every class in this series?"))
                        save("admin/sessions", {
                          batch_id: batch.id,
                          id: c.id,
                          series_id: c.series_id,
                          whole_series: true,
                          action: "cancel",
                        });
                    }}
                  >
                    Cancel series
                  </button>
                )}
              </div>
              {completingId === c.id && (
                <form
                  className="panel form"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    const res = await save("admin/complete-session", {
                      session_id: c.id,
                      recording_url: recUrl,
                      advance_covered: true,
                    });
                    if (res) setCompletingId(null);
                  }}
                >
                  <h4>Complete session & publish recording</h4>
                  <Field
                    label="Recording HTTPS URL (Drive / YouTube / Meet recording link, optional)"
                    type="url"
                    value={recUrl}
                    onChange={(e) => setRecUrl(e.target.value)}
                    placeholder="https://drive.google.com/file/d/..."
                  />
                  <div className="row gap">
                    <button className="button" disabled={pending}>
                      Mark completed & publish recording
                    </button>
                    <button
                      type="button"
                      className="button secondary"
                      onClick={() => setCompletingId(null)}
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              )}
            </div>
          ))}
      </section>
    </>
  );
}

function istScheduleDefaults() {
  const istMs = Date.now() + 330 * 60 * 1000;
  const ist = new Date(istMs);
  const fmt = (d) =>
    `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
  const prev = new Date(istMs - 24 * 3600 * 1000);
  const dow = ist.getUTCDay();
  const daysSinceMon = dow === 0 ? 6 : dow - 1;
  const mon = new Date(istMs - daysSinceMon * 24 * 3600 * 1000);
  const sat = new Date(mon.getTime() + 5 * 24 * 3600 * 1000);
  return {
    yesterday: fmt(prev),
    today: fmt(ist),
    weekStart: fmt(mon),
    weekEnd: fmt(sat),
  };
}

function SourceTime({ resource }) {
  return <small>Class {materialDate(resource)} · {resource.published_at ? "Published" : "Created"} {timestamp(resource.published_at || resource.created)}</small>;
}

function CoverageNotice({ candidates, batch, pending, save }) {
  const day = Math.max(0, ...candidates.map(c => c.topic_order));
  if (day <= batch.covered) return null;
  return (
    <div>
      <p>Coverage is recorded through Day {batch.covered}. You can generate a draft now.
        Students can start it once it’s published and coverage reaches Day {day}.</p>
      <button type="button" className="button secondary" disabled={pending} onClick={() => {
        if (window.confirm(`Have you taught all topics through Day ${day} in ${batch.name}? This unlocks published assessments and test links through that day for students. Drafts stay private.`))
          save("admin/confirm-coverage", { batch_id: batch.id, day });
      }}>Confirm taught through Day {day}</button>
    </div>
  );
}

function ScheduledSources({ candidates, batch, pending, save }) {
  const eligible = [...candidates].sort((a, b) => a.topic_order - b.topic_order || a.created.localeCompare(b.created)).slice(0, 30);
  return (
    <div className="info-strip" style={{ marginBottom: 0 }}>
      <div>
        <p>{eligible.length} eligible published {eligible.length === 1 ? "source" : "sources"}</p>
        {eligible.length > 0 && (
          <details>
            <summary>View notes and slides</summary>
            <ul>{eligible.map((c) => <li key={c.id}>Day {c.topic_order} · {c.title}<br /><SourceTime resource={c} /></li>)}</ul>
          </details>
        )}
        {candidates.length > 30 && <p>Using the first 30 sources by topic and creation time. Narrow the dates to change this selection.</p>}
        <CoverageNotice candidates={eligible} batch={batch} pending={pending} save={save} />
        {!candidates.length && (
          <p>No notes or slides with text or a file match these dates. Check the class date in Drive Sync &amp; Inbox. Recordings and links alone cannot supply questions.</p>
        )}
      </div>
    </div>
  );
}

function Studio({
  batch,
  data,
  save,
  features,
  pending,
  refreshJobs,
}) {
  const defaults = istScheduleDefaults();
  const [jobError, setJobError] = useState("");
  const [scheduleModal, setScheduleModal] = useState(null);
  const [selectedDate, setDailyClassDate] = useState(null);
  const [dailyQuestionCount, setDailyQuestionCount] = useState("");
  const [weekStart, setWeekStart] = useState(defaults.weekStart);
  const [weekEnd, setWeekEnd] = useState(defaults.weekEnd);
  const [weeklyQuestionCount, setWeeklyQuestionCount] = useState("50");
  const [chosen, setChosen] = useState([]),
    [kind, setKind] = useState("daily"),
    [count, setCount] = useState(20);
  const materials = data.content.filter(
    (c) =>
      c.published &&
      c.course_id === batch.course_id &&
      (!c.batch_id || c.batch_id === batch.id) &&
      INTERVIEW_SOURCE_KINDS.includes(c.kind) &&
      (String(c.body || "").trim() || c.file_id),
  );
  const dates = eligibleDates(materials);
  const latest = dates[0];
  const availableClassDates = dates.slice(0, 8);
  const dailyClassDate = selectedDate ?? (dates.includes(defaults.yesterday) ? defaults.yesterday : latest || defaults.yesterday);
  const dailyMatchingMaterials = materials.filter((c) =>
    materialDate(c) === dailyClassDate,
  );
  const validDailyCount = dailyQuestionCount === "" ||
    (Number.isInteger(Number(dailyQuestionCount)) && Number(dailyQuestionCount) >= 10 && Number(dailyQuestionCount) <= 100);
  const validWeeklyCount = Number.isInteger(Number(weeklyQuestionCount)) &&
    Number(weeklyQuestionCount) >= 25 && Number(weeklyQuestionCount) <= 100;
  const weeklyMatchingMaterials = materials.filter((c) =>
    materialDate(c) >= weekStart && materialDate(c) <= weekEnd,
  );

  return (
    <>
      <section className="panel">
        <div className="row between wrap gap">
          <div>
            <h3>Automated 9:00 AM IST Daily &amp; Sunday Weekly Schedule</h3>
            <p>
              <b>Mon–Sat 9:00 AM IST:</b> Generates a 20–40+ question{" "}
              <b>Draft</b> quiz on interview concepts using a mix of question types
              and published notes or slides. Automatic runs use recorded coverage. Staff can draft from any published notes or slides in this batch. Trainers review
              &amp; publish before students see it.
              <br />
              <b>Sunday 9:00 AM IST:</b> Generates a 25–50+ question{" "}
              <b>Draft</b> Weekly Assessment covering Monday–Saturday topics (or
              any custom date range below).
              <br />
              Class dates take priority. Drive imports can use the file date. Otherwise, the publication date in IST applies, so 12:10 AM belongs to the new day.
            </p>
          </div>
          <div className="row gap wrap">
            <button
              className={
                scheduleModal === "daily" ? "button" : "button secondary"
              }
              type="button"
              disabled={pending}
              onClick={() =>
                setScheduleModal(scheduleModal === "daily" ? null : "daily")
              }
            >
              Run 9 AM Daily Test
            </button>
            <button
              className={
                scheduleModal === "weekly" ? "button" : "button secondary"
              }
              type="button"
              disabled={pending}
              onClick={() =>
                setScheduleModal(scheduleModal === "weekly" ? null : "weekly")
              }
            >
              Run Weekly Test
            </button>
          </div>
        </div>

        {scheduleModal === "daily" && (
          <div
            className="builder-item"
            style={{ marginTop: "18px", marginBottom: 0 }}
          >
            <div className="row between wrap gap">
              <div>
                <h4>Daily Test Date Selector — {batch.name}</h4>
                <p>
                  Choose which day’s approved class materials DeepSeek should
                  use to generate this batch’s Daily Assessment draft.
                </p>
              </div>
              <span className="badge amber">Creates Draft for Review</span>
            </div>
            <div className="form-grid">
              <Field
                label="Class date (IST)"
                type="date"
                aria-label="Daily assessment class date"
                value={dailyClassDate}
                onChange={(e) => setDailyClassDate(e.target.value)}
              />
              <Field
                label="Question count (optional, 10–100)"
                type="number"
                min={10}
                max={100}
                placeholder="Automatic"
                value={dailyQuestionCount}
                onChange={(e) => setDailyQuestionCount(e.target.value)}
              />
              <div>
                <small style={{ display: "block", marginBottom: "8px" }}>
                  Recent dates with published materials in {batch.name}
                </small>
                <div className="row gap wrap">
                  {availableClassDates.length ? (
                    availableClassDates.map((dKey) => (
                      <button
                        key={dKey}
                        type="button"
                        className={
                          "badge " + (dailyClassDate === dKey ? "blue" : "")
                        }
                        style={{ cursor: "pointer", padding: "6px 10px" }}
                        onClick={() => setDailyClassDate(dKey)}
                      >
                        {dKey} · {materials.filter(c => materialDate(c) === dKey).length}
                      </button>
                    ))
                  ) : (
                    <small className="muted">
                      No dated materials published yet
                    </small>
                  )}
                </div>
              </div>
            </div>
            {latest && (
              <div className="row gap wrap">
                <small>Latest eligible class · {latest}{latest === defaults.today ? " (today)" : ""}</small>
                {dailyClassDate !== latest && (
                  <button type="button" className="text-btn" onClick={() => setDailyClassDate(latest)}>Use latest date</button>
                )}
                {selectedDate === null && !dates.includes(defaults.yesterday) && (
                  <small>No eligible material yesterday. Showing the latest class.</small>
                )}
              </div>
            )}
            <ScheduledSources candidates={dailyMatchingMaterials} batch={batch} pending={pending} save={save} />
            <div className="row gap wrap">
              <button
                type="button"
                className="button"
                disabled={pending || !dailyClassDate || !validDailyCount || !features.engine_ready ||
                  !dailyMatchingMaterials.length}
                onClick={async () => {
                  const res = await save("admin/trigger-scheduled-tests", {
                    batch_id: batch.id,
                    mode: "daily",
                    class_date: dailyClassDate,
                    ...(dailyQuestionCount && { count: Number(dailyQuestionCount) }),
                    force_daily_on_sunday: true,
                  });
                  if (res?.results?.some((item) => item.status === "queued")) setScheduleModal(null);
                }}
              >
                {pending ? "Submitting…" : "Generate Daily Draft"}
              </button>
              <button
                type="button"
                className="button secondary"
                disabled={pending}
                onClick={() => setScheduleModal(null)}
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {scheduleModal === "weekly" && (
          <div
            className="builder-item"
            style={{ marginTop: "18px", marginBottom: 0 }}
          >
            <div className="row between wrap gap">
              <div>
                <h4>Weekly Test Date Range Selector — {batch.name}</h4>
                <p>
                  Select the start and end dates (IST) of approved class
                  materials to include in this Weekly Assessment draft.
                </p>
              </div>
              <span className="badge amber">Creates Draft for Review</span>
            </div>
            <div className="form-grid">
              <Field
                label="Week start date (IST)"
                type="date"
                aria-label="Weekly assessment start date"
                value={weekStart}
                onChange={(e) => setWeekStart(e.target.value)}
              />
              <Field
                label="Week end date (IST)"
                type="date"
                aria-label="Weekly assessment end date"
                value={weekEnd}
                onChange={(e) => setWeekEnd(e.target.value)}
              />
              <Field
                label="Question count (25–100)"
                type="number"
                min={25}
                max={100}
                value={weeklyQuestionCount}
                onChange={(e) => setWeeklyQuestionCount(e.target.value)}
              />
            </div>
            {weekStart && weekEnd && weekStart > weekEnd && (
              <p className="form-error">
                Start date must be on or before the end date.
              </p>
            )}
            <ScheduledSources candidates={weeklyMatchingMaterials} batch={batch} pending={pending} save={save} />
            <div className="row gap wrap">
              <button
                type="button"
                className="button"
                disabled={
                  pending ||
                  !weekStart ||
                  !weekEnd ||
                  weekStart > weekEnd ||
                  !validWeeklyCount ||
                  !features.engine_ready ||
                  !weeklyMatchingMaterials.length
                }
                onClick={async () => {
                  const res = await save("admin/trigger-scheduled-tests", {
                    batch_id: batch.id,
                    mode: "weekly",
                    week_start: weekStart,
                    week_end: weekEnd,
                    count: Number(weeklyQuestionCount),
                  });
                  if (res?.results?.some((item) => item.status === "queued")) setScheduleModal(null);
                }}
              >
                {pending ? "Submitting…" : "Generate Weekly Draft"}
              </button>
              <button
                type="button"
                className="button secondary"
                disabled={pending}
                onClick={() => setScheduleModal(null)}
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </section>
      <AssessmentGenerationStatus
        batchId={batch.id}
        onDraftReady={async (ids) => {
          if (ids.some((id) => !data.tests.some((test) => test.id === id))) await refreshJobs();
        }}
      />
      <form
        className="panel form"
        onSubmit={(e) => {
          e.preventDefault();
          save("admin/generate-test", {
            ...Object.fromEntries(new FormData(e.target)),
            batch_id: batch.id,
            source_ids: chosen,
            question_types: new FormData(e.target).getAll("question_type"),
            auto_publish: false,
          });
        }}
      >
        <h3>Generate an assessment from published materials</h3>
        <p>
          DeepSeek uses published notes and slides. Daily, weekly and monthly tests mix objective questions, practical scenarios and written answers by default.
        </p>
        {!features.engine_ready && (
          <p className="info-strip">
            DeepSeek / Azure engine connection is not configured yet. Configure{" "}
            <code>DEEPSEEK_API_KEY</code> (or Azure Engine URL &amp; key) in
            server settings to generate AI assessments.
          </p>
        )}
        <div className="two-col">
          <Field label="Assessment title" name="title" required />
          <Field label="Assessment type">
            <select
              name="kind"
              value={kind}
              onChange={(e) => {
                const nextKind = e.target.value;
                setKind(nextKind);
                if (nextKind === "weekly" && count < 25) setCount(25);
                else if (nextKind === "daily" && count < 20) setCount(20);
              }}
            >
              <option value="daily">Daily (20+ recommended)</option>
              <option value="weekly">Weekly (25+ recommended)</option>
              <option value="monthly">Monthly</option>
            </select>
          </Field>
          <Field
            label="Question count"
            name="count"
            type="number"
            min="1"
            max="100"
            value={count}
            onChange={(e) => setCount(Number(e.target.value))}
          />
          <Field
            label="Time limit (minutes)"
            name="duration"
            type="number"
            min="1"
            max="180"
            defaultValue="45"
          />
        </div>
        <p>
          <b>
            100 points · one attempt · Draft-first Trainer review · DeepSeek
            Diagnostic Coach
          </b>
        </p>
        <fieldset key={kind}>
          <legend>Question types</legend>
          <div className="question-type-picker">
            {MIXED_TYPES.map((type) => (
              <label className="row gap" key={type}>
                <input
                  type="checkbox"
                  name="question_type"
                  value={type}
                  defaultChecked
                />
                {QUESTION_TYPES[type]}
              </label>
            ))}
          </div>
          <small>
            Choose at least one type. Question count must cover every selected
            type.
          </small>
        </fieldset>
        <div className="row between wrap">
          <b>Select published notes and slides ({chosen.length} selected)</b>
          <div className="row gap">
            <button
              type="button"
              className="text-btn"
              onClick={() => setChosen(materials.slice(0, 30).map((c) => c.id))}
            >
              Select all ({Math.min(30, materials.length)})
            </button>
            <button
              type="button"
              className="text-btn"
              onClick={() => setChosen([])}
            >
              Clear
            </button>
          </div>
        </div>
        <CoverageNotice candidates={materials.filter(c => chosen.includes(c.id))} batch={batch} pending={pending} save={save} />
        <div className="material-picker">
          {materials.map((c) => {
            const fmt = detectResourceFormat(c);
            return (
              <label className="row gap" key={c.id}>
                <input
                  type="checkbox"
                  checked={chosen.includes(c.id)}
                  onChange={(e) =>
                    setChosen(
                      e.target.checked
                        ? [...chosen, c.id]
                        : chosen.filter((id) => id !== c.id),
                    )
                  }
                />
                <span>
                  Topic {c.topic_order}: {c.title}{" "}
                  <small>
                    ({c.kind} · {fmt.label})
                  </small><br /><SourceTime resource={c} />
                </span>
              </label>
            );
          })}
        </div>
        <button
          className="button"
          disabled={pending || !chosen.length || !features.engine_ready}
        >
          Generate draft assessment
        </button>
      </form>
      <section className="panel">
        <div className="row between wrap gap">
          <h3>Evaluation and other jobs</h3>
          <button
            className="button secondary"
            onClick={() => refreshJobs().catch((e) => setJobError(e.message))}
          >
            Refresh status
          </button>
        </div>
        {jobError && <p role="alert">{jobError}</p>}
        {!features.jobs.some((job) => job.batch_id === batch.id && job.kind !== "generate_test") && (
          <p>No jobs for this batch yet.</p>
        )}
        {features.jobs
          .filter((j) => j.batch_id === batch.id && j.kind !== "generate_test")
          .map((j) => (
              <div className="session-row" key={j.id}>
                <div className="grow">
                  <b>{j.kind.replaceAll("_", " ")}</b>
                  <p>
                    {j.status}
                    {j.error ? " · " + j.error : ""}
                  </p>
                </div>
                {j.status === "failed" && (
                  <button
                    className="button secondary"
                    onClick={() => save("admin/retry-job", { id: j.id })}
                  >
                    Retry
                  </button>
                )}
              </div>
          ))}
      </section>
    </>
  );
}

function parseStudentInviteLines(text) {
  const list = [];
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const parts = line.split(",").map((s) => s.trim());
    const email = (parts[0] || "").toLowerCase();
    if (!email) continue;
    list.push({
      email,
      name: parts[1] || "",
      phone: parts[2] || "",
    });
  }
  return list;
}

function buildNewStudentsPayload(singleName, singleEmail, singlePhone, multiText) {
  const map = new Map();
  const oneEmail = String(singleEmail || "").trim().toLowerCase();
  if (oneEmail) {
    map.set(oneEmail, {
      email: oneEmail,
      name: String(singleName || "").trim(),
      phone: String(singlePhone || "").trim(),
    });
  }
  for (const entry of parseStudentInviteLines(multiText)) {
    if (!map.has(entry.email)) {
      map.set(entry.email, entry);
    }
  }
  return [...map.values()];
}

function GroupsMembers({
  batch,
  data,
  features,
  save,
  pending,
  preferredGroupId,
  onNavigateTab,
}) {
  const allGroups = features.groups || [];
  const batchGroups = allGroups.filter((g) => g.batch_id === batch.id);
  const selectableGroups = batchGroups.length > 0 ? batchGroups : allGroups;

  const [groupId, setGroupId] = useState(
    () =>
      (preferredGroupId &&
        allGroups.some((g) => g.id === preferredGroupId) &&
        preferredGroupId) ||
      selectableGroups[0]?.id ||
      "",
  );

  // Add students state
  const [userSearch, setUserSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState("students");
  const [selectedUserIds, setSelectedUserIds] = useState([]);
  const [quickEmail, setQuickEmail] = useState("");
  const [quickName, setQuickName] = useState("");

  useEffect(() => {
    if (
      preferredGroupId &&
      allGroups.some((g) => g.id === preferredGroupId)
    ) {
      setGroupId(preferredGroupId);
      setSelectedUserIds([]);
      return;
    }
    if (!groupId && selectableGroups.length) {
      setGroupId(selectableGroups[0].id);
    } else if (groupId && !allGroups.some((g) => g.id === groupId)) {
      setGroupId(selectableGroups[0]?.id || "");
    }
  }, [batch.id, allGroups.length, batchGroups.length, preferredGroupId, groupId]);

  const selectedGroup = allGroups.find((g) => g.id === groupId) || null;
  const targetBatch =
    (selectedGroup &&
      data.batches.find((b) => b.id === selectedGroup.batch_id)) ||
    batch;
  const attachedCourse = (data.courses || []).find(
    (c) => c.id === targetBatch?.course_id,
  );
  const [selectedCourseId, setSelectedCourseId] = useState(
    () => targetBatch?.course_id || data.courses?.[0]?.id || "",
  );

  useEffect(() => {
    setSelectedCourseId(targetBatch?.course_id || data.courses?.[0]?.id || "");
  }, [targetBatch?.id, targetBatch?.course_id, data.courses?.length]);

  const currentMembers = selectedGroup
    ? (features.members || []).filter((m) => m.group_id === selectedGroup.id)
    : [];
  const memberEmailSet = new Set(
    currentMembers.map((m) => String(m.email || "").toLowerCase()),
  );

  const allUsers = data.users || [];
  const rolePool =
    roleFilter === "students"
      ? allUsers.filter((u) => u.role === "student")
      : allUsers;

  const q = userSearch.trim().toLowerCase();
  const filteredUsers = rolePool.filter(
    (u) =>
      !q ||
      String(u.name || "")
        .toLowerCase()
        .includes(q) ||
      String(u.email || "")
        .toLowerCase()
        .includes(q),
  );
  const availableUsers = filteredUsers.filter(
    (u) => !memberEmailSet.has(String(u.email || "").toLowerCase()),
  );

  const quickNewStudents = buildNewStudentsPayload(
    quickName,
    quickEmail,
    "",
    "",
  );
  const totalToAdd = selectedUserIds.length + quickNewStudents.length;

  function memberCountFor(gId) {
    return (features.members || []).filter((m) => m.group_id === gId).length;
  }

  return (
    <>
      <section className="panel form">
        <div className="row between wrap gap">
          <div>
            <h3>Select Group</h3>
            <p className="help-note">
              Choose a group in <b>{batch.name}</b> to manage students and its
              attached course.
            </p>
          </div>
          {onNavigateTab && (
            <button
              type="button"
              className="button"
              onClick={() => onNavigateTab("create_group")}
            >
              + Create New Group
            </button>
          )}
        </div>

        {batchGroups.length === 0 ? (
          <div className="builder">
            <p className="help-note">
              No groups exist for <b>{batch.name}</b> yet. Click{" "}
              <b>+ Create New Group</b> to create an empty group first.
            </p>
            {allGroups.length > 0 && (
              <Select
                label="Select a Group from Another Batch"
                value={groupId}
                onChange={(nextId) => {
                  setGroupId(nextId);
                  setSelectedUserIds([]);
                }}
                options={allGroups.map((g) => {
                  const bName =
                    data.batches.find((b) => b.id === g.batch_id)?.name ||
                    g.batch_id;
                  const count = memberCountFor(g.id);
                  return [
                    g.id,
                    `${g.name} — ${bName} (${count} ${count === 1 ? "student" : "students"})`,
                  ];
                })}
              />
            )}
          </div>
        ) : (
          <Select
            label="Selected Group"
            value={groupId}
            onChange={(nextId) => {
              setGroupId(nextId);
              setSelectedUserIds([]);
            }}
            options={batchGroups.map((g) => {
              const count = memberCountFor(g.id);
              const base = g.google_group
                ? `${g.name} (${g.google_group})`
                : g.name;
              return [
                g.id,
                `${base} · ${count} ${count === 1 ? "student" : "students"}`,
              ];
            })}
          />
        )}
      </section>

      <form
        className="panel form"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!targetBatch?.id || !selectedCourseId) return;
          await save("admin/batch-course", {
            batch_id: targetBatch.id,
            course_id: selectedCourseId,
          });
        }}
      >
        <div className="row between wrap gap">
          <div>
            <h3>Attached Course for Batch ({targetBatch.name})</h3>
            <p className="help-note">
              Attach or change the curriculum course assigned to{" "}
              <b>{targetBatch.name}</b>.
            </p>
          </div>
          <span className={attachedCourse ? "badge green" : "badge"}>
            {attachedCourse ? attachedCourse.title : "No course attached"}
          </span>
        </div>
        <div className="row between wrap gap" style={{ alignItems: "flex-end" }}>
          <div className="grow" style={{ minWidth: "220px" }}>
            <Select
              label="Course"
              value={selectedCourseId}
              onChange={setSelectedCourseId}
              options={(data.courses || []).map((c) => [c.id, c.title])}
            />
          </div>
          <button
            className="button"
            disabled={pending || !selectedCourseId}
          >
            Assign / Change Course
          </button>
        </div>
      </form>

      {selectedGroup && (
        <>
          <form
            className="panel form"
            onSubmit={async (e) => {
              e.preventDefault();
              if (!totalToAdd) return;
              const res = await save("admin/group-members", {
                group_id: selectedGroup.id,
                action: "add",
                user_ids: selectedUserIds,
                new_students: quickNewStudents,
              });
              if (res?.ok) {
                setSelectedUserIds([]);
                setQuickEmail("");
                setQuickName("");
              }
            }}
          >
            <div className="row between wrap gap">
              <div>
                <h3>Add Students to Group — “{selectedGroup.name}”</h3>
                <p className="help-note">
                  Select existing students or quickly add a new student by email
                  &amp; name. Students added here are automatically enrolled in{" "}
                  <b>{targetBatch.name}</b>.
                </p>
              </div>
              <span className="badge blue">{targetBatch.name}</span>
            </div>

            <div className="row between wrap gap">
              <input
                type="search"
                aria-label="Search existing users to add"
                placeholder="Search students by name or email…"
                value={userSearch}
                onChange={(e) => setUserSearch(e.target.value)}
                style={{ flex: "1 1 240px" }}
              />
              <div
                className="row gap wrap"
                role="group"
                aria-label="Filter users by role"
              >
                <button
                  type="button"
                  className={
                    roleFilter === "students" ? "button" : "button secondary"
                  }
                  onClick={() => setRoleFilter("students")}
                >
                  Students only
                </button>
                <button
                  type="button"
                  className={
                    roleFilter === "all" ? "button" : "button secondary"
                  }
                  onClick={() => setRoleFilter("all")}
                >
                  All users (incl. Trainers &amp; Admins)
                </button>
              </div>
            </div>

            <div className="row gap">
              <button
                type="button"
                className="text-btn"
                disabled={!availableUsers.length}
                onClick={() =>
                  setSelectedUserIds(availableUsers.map((u) => u.id))
                }
              >
                Select all available ({availableUsers.length})
              </button>
              <button
                type="button"
                className="text-btn"
                disabled={!selectedUserIds.length}
                onClick={() => setSelectedUserIds([])}
              >
                Clear
              </button>
            </div>

            {rolePool.length === 0 ? (
              <p className="help-note">
                No student accounts exist yet. Add a new student by email &amp;
                name below.
              </p>
            ) : filteredUsers.length === 0 ? (
              <p className="help-note">No students match “{userSearch}”.</p>
            ) : (
              <div className="material-picker">
                {filteredUsers.map((u) => {
                  const inGroup = memberEmailSet.has(
                    String(u.email || "").toLowerCase(),
                  );
                  const checked = inGroup || selectedUserIds.includes(u.id);
                  return (
                    <label className="row between gap" key={u.id}>
                      <span className="row gap">
                        <input
                          type="checkbox"
                          disabled={inGroup}
                          checked={checked}
                          onChange={(e) =>
                            setSelectedUserIds((prev) =>
                              e.target.checked
                                ? [...prev, u.id]
                                : prev.filter((id) => id !== u.id),
                            )
                          }
                        />
                        <span>
                          <b>{u.name}</b> · <small>{u.email}</small>
                          {roleFilter === "all" && u.role !== "student" && (
                            <>
                              {" "}
                              <span className="badge">{u.role}</span>
                            </>
                          )}
                        </span>
                      </span>
                      {inGroup && <span className="badge green">In group</span>}
                    </label>
                  );
                })}
              </div>
            )}

            <div className="two-col">
              <Field
                label="Quick Add New Student Email (optional)"
                type="email"
                value={quickEmail}
                onChange={(e) => setQuickEmail(e.target.value)}
                placeholder="student@example.com"
              />
              <Field
                label="Quick Add New Student Name (optional)"
                value={quickName}
                onChange={(e) => setQuickName(e.target.value)}
                placeholder="e.g., Priya Nair"
              />
            </div>

            <button className="button" disabled={pending || !totalToAdd}>
              Add Students to Group{totalToAdd > 0 ? ` (${totalToAdd})` : ""}
            </button>
          </form>

          <section className="panel">
            <div className="row between wrap gap">
              <h3>
                Current Group Members — “{selectedGroup.name}” (
                {currentMembers.length})
              </h3>
              <span className="badge blue">{targetBatch.name}</span>
            </div>
            {currentMembers.length === 0 ? (
              <p className="help-note">
                No students assigned to “{selectedGroup.name}” yet.
              </p>
            ) : (
              currentMembers.map((m) => {
                const person = allUsers.find(
                  (u) =>
                    String(u.email || "").toLowerCase() ===
                    String(m.email || "").toLowerCase(),
                );
                return (
                  <div className="session-row" key={m.email}>
                    <div className="grow">
                      <div className="row gap wrap">
                        <b>{person?.name || m.email}</b>
                        {person?.role && (
                          <span className="badge">{person.role}</span>
                        )}
                      </div>
                      <p>{m.email}</p>
                    </div>
                    <button
                      type="button"
                      className="button secondary"
                      disabled={pending}
                      onClick={() =>
                        save("admin/group-members", {
                          group_id: selectedGroup.id,
                          action: "remove",
                          emails: [m.email],
                        })
                      }
                    >
                      Remove
                    </button>
                  </div>
                );
              })
            )}
          </section>
        </>
      )}
    </>
  );
}

function CreateGroup({
  batch,
  data,
  features,
  save,
  pending,
  preferredGroupId,
  onGroupCreated,
  onNavigateTab,
}) {
  const [targetBatchId, setTargetBatchId] = useState(batch.id);
  const [newGroupName, setNewGroupName] = useState("");
  const [newGoogleGroup, setNewGoogleGroup] = useState("");

  useEffect(() => {
    setTargetBatchId(batch.id);
  }, [batch.id]);

  const targetBatch =
    data.batches.find((b) => b.id === targetBatchId) || batch;

  const allGroups = features?.groups || [];
  const batchGroups = allGroups.filter((g) => g.batch_id === targetBatch.id);

  const [selectedGroupId, setSelectedGroupId] = useState(() => {
    if (
      preferredGroupId &&
      batchGroups.some((g) => g.id === preferredGroupId)
    ) {
      return preferredGroupId;
    }
    return batchGroups[0]?.id || "";
  });

  useEffect(() => {
    if (
      preferredGroupId &&
      batchGroups.some((g) => g.id === preferredGroupId)
    ) {
      setSelectedGroupId(preferredGroupId);
      return;
    }
    if (
      !selectedGroupId ||
      !batchGroups.some((g) => g.id === selectedGroupId)
    ) {
      setSelectedGroupId(batchGroups[0]?.id || "");
    }
  }, [targetBatch.id, batchGroups.length, preferredGroupId]);

  const selectedGroup =
    batchGroups.find((g) => g.id === selectedGroupId) || null;
  const currentMembers = selectedGroup
    ? (features?.members || []).filter((m) => m.group_id === selectedGroup.id)
    : [];
  const memberEmailSet = new Set(
    currentMembers.map((m) => String(m.email || "").toLowerCase()),
  );

  // Panel 2 — Add Students to Group state
  const [studentSearch, setStudentSearch] = useState("");
  const [selectedUserIds, setSelectedUserIds] = useState([]);
  const [quickEmail, setQuickEmail] = useState("");
  const [quickName, setQuickName] = useState("");

  const allUsers = data.users || [];
  const studentUsers = allUsers.filter((u) => u.role === "student");
  const sq = studentSearch.trim().toLowerCase();
  const filteredStudents = studentUsers.filter(
    (u) =>
      !sq ||
      String(u.name || "")
        .toLowerCase()
        .includes(sq) ||
      String(u.email || "")
        .toLowerCase()
        .includes(sq),
  );
  const availableStudents = filteredStudents.filter(
    (u) => !memberEmailSet.has(String(u.email || "").toLowerCase()),
  );

  const quickNewStudents = buildNewStudentsPayload(
    quickName,
    quickEmail,
    "",
    "",
  );
  const totalStudentsToAdd = selectedUserIds.length + quickNewStudents.length;

  // Panel 3 — Assign Course to Batch state
  const attachedCourse = (data.courses || []).find(
    (c) => c.id === targetBatch.course_id,
  );
  const [courseId, setCourseId] = useState(
    () => targetBatch.course_id || data.courses?.[0]?.id || "",
  );
  useEffect(() => {
    setCourseId(targetBatch.course_id || data.courses?.[0]?.id || "");
  }, [targetBatch.id, targetBatch.course_id, data.courses?.length]);

  function memberCountFor(gId) {
    return (features?.members || []).filter((m) => m.group_id === gId).length;
  }

  return (
    <>
      {/* Panel 1 — Create Group (Group Details Only) */}
      <form
        className="panel form"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!newGroupName.trim()) return;
          const res = await save("admin/group", {
            batch_id: targetBatchId,
            name: newGroupName.trim(),
            google_group: newGoogleGroup.trim(),
          });
          if (res?.id) {
            setNewGroupName("");
            setNewGoogleGroup("");
            setSelectedGroupId(res.id);
            setSelectedUserIds([]);
            onGroupCreated?.(res.id);
          }
        }}
      >
        <div className="row between wrap gap">
          <div>
            <h3>1. Create Group</h3>
            <p className="help-note">
              Step 1: Create an empty group for your batch first, then add
              students and assign a course below.
            </p>
          </div>
          {onNavigateTab && (
            <button
              type="button"
              className="button secondary"
              onClick={() => onNavigateTab("access")}
            >
              View Groups &amp; Members
            </button>
          )}
        </div>

        <Select
          label="Batch"
          value={targetBatchId}
          onChange={(nextBatchId) => {
            setTargetBatchId(nextBatchId);
            setSelectedUserIds([]);
          }}
          options={data.batches.map((b) => [b.id, b.name])}
        />

        <div className="two-col">
          <Field
            label="Group Name"
            value={newGroupName}
            onChange={(e) => setNewGroupName(e.target.value)}
            placeholder="e.g., DevOps Morning Group A"
            required
          />
          <Field
            label="Google Group Email (optional)"
            type="email"
            value={newGoogleGroup}
            onChange={(e) => setNewGoogleGroup(e.target.value)}
            placeholder="batch-group@arksglobalasia.cloud"
          />
        </div>

        <button className="button" disabled={pending || !newGroupName.trim()}>
          Create Group
        </button>
      </form>

      {/* Panel 2 — Add Students to Group */}
      <section className="panel form">
        <div className="row between wrap gap">
          <div>
            <h3>2. Add Students to Group</h3>
            <p className="help-note">
              Step 2: Select your group and add students to it.
            </p>
          </div>
          <span className="badge blue">{targetBatch.name}</span>
        </div>

        {batchGroups.length === 0 ? (
          <p className="help-note">
            Create a group above first to add students.
          </p>
        ) : (
          <>
            <Select
              label="Select Group"
              value={selectedGroupId}
              onChange={(nextId) => {
                setSelectedGroupId(nextId);
                setSelectedUserIds([]);
              }}
              options={batchGroups.map((g) => {
                const count = memberCountFor(g.id);
                return [
                  g.id,
                  `${g.name} (${count} ${count === 1 ? "student" : "students"})`,
                ];
              })}
            />

            {selectedGroup && (
              <>
                <form
                  className="form"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!totalStudentsToAdd) return;
                    const res = await save("admin/group-members", {
                      group_id: selectedGroup.id,
                      action: "add",
                      user_ids: selectedUserIds,
                      new_students: quickNewStudents,
                    });
                    if (res?.ok) {
                      setSelectedUserIds([]);
                      setQuickEmail("");
                      setQuickName("");
                    }
                  }}
                >
                  <div className="row between wrap gap">
                    <input
                      type="search"
                      aria-label="Search students to add to group"
                      placeholder="Search existing students by name or email…"
                      value={studentSearch}
                      onChange={(e) => setStudentSearch(e.target.value)}
                      style={{ flex: "1 1 240px" }}
                    />
                    <div className="row gap">
                      <button
                        type="button"
                        className="text-btn"
                        disabled={!availableStudents.length}
                        onClick={() =>
                          setSelectedUserIds(availableStudents.map((u) => u.id))
                        }
                      >
                        Select all available ({availableStudents.length})
                      </button>
                      <button
                        type="button"
                        className="text-btn"
                        disabled={!selectedUserIds.length}
                        onClick={() => setSelectedUserIds([])}
                      >
                        Clear
                      </button>
                    </div>
                  </div>

                  {studentUsers.length === 0 ? (
                    <p className="help-note">
                      No existing student accounts yet. Use the quick email
                      &amp; name fields below to add new students.
                    </p>
                  ) : filteredStudents.length === 0 ? (
                    <p className="help-note">
                      No students match “{studentSearch}”.
                    </p>
                  ) : (
                    <div className="material-picker">
                      {filteredStudents.map((u) => {
                        const inGroup = memberEmailSet.has(
                          String(u.email || "").toLowerCase(),
                        );
                        const checked =
                          inGroup || selectedUserIds.includes(u.id);
                        return (
                          <label className="row between gap" key={u.id}>
                            <span className="row gap">
                              <input
                                type="checkbox"
                                disabled={inGroup}
                                checked={checked}
                                onChange={(e) =>
                                  setSelectedUserIds((prev) =>
                                    e.target.checked
                                      ? [...prev, u.id]
                                      : prev.filter((id) => id !== u.id),
                                  )
                                }
                              />
                              <span>
                                <b>{u.name}</b> · <small>{u.email}</small>
                              </span>
                            </span>
                            {inGroup && (
                              <span className="badge green">In group</span>
                            )}
                          </label>
                        );
                      })}
                    </div>
                  )}

                  <div className="two-col">
                    <Field
                      label="Add New Student Email (optional)"
                      type="email"
                      value={quickEmail}
                      onChange={(e) => setQuickEmail(e.target.value)}
                      placeholder="student@example.com"
                    />
                    <Field
                      label="Add New Student Name (optional)"
                      value={quickName}
                      onChange={(e) => setQuickName(e.target.value)}
                      placeholder="e.g., Kabir Verma"
                    />
                  </div>

                  <button
                    className="button"
                    disabled={pending || !totalStudentsToAdd}
                  >
                    Add Students to Group
                    {totalStudentsToAdd > 0 ? ` (${totalStudentsToAdd})` : ""}
                  </button>
                </form>

                {currentMembers.length > 0 && (
                  <div className="builder">
                    <h4>
                      Students in “{selectedGroup.name}” ({currentMembers.length}
                      )
                    </h4>
                    {currentMembers.map((m) => {
                      const person = allUsers.find(
                        (u) =>
                          String(u.email || "").toLowerCase() ===
                          String(m.email || "").toLowerCase(),
                      );
                      return (
                        <div className="session-row" key={m.email}>
                          <div className="grow">
                            <b>{person?.name || m.email}</b>
                            <p>{m.email}</p>
                          </div>
                          <button
                            type="button"
                            className="button secondary"
                            disabled={pending}
                            onClick={() =>
                              save("admin/group-members", {
                                group_id: selectedGroup.id,
                                action: "remove",
                                emails: [m.email],
                              })
                            }
                          >
                            Remove
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </>
            )}
          </>
        )}
      </section>

      {/* Panel 3 — Assign Course to Batch */}
      <form
        className="panel form"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!targetBatch.id || !courseId) return;
          await save("admin/batch-course", {
            batch_id: targetBatch.id,
            course_id: courseId,
          });
        }}
      >
        <div className="row between wrap gap">
          <div>
            <h3>3. Assign Course to Batch</h3>
            <p className="help-note">
              Step 3: Attach or update the course for <b>{targetBatch.name}</b>.
            </p>
          </div>
          <span className={attachedCourse ? "badge green" : "badge"}>
            {attachedCourse ? attachedCourse.title : "No course attached"}
          </span>
        </div>

        <Select
          label="Course"
          value={courseId}
          onChange={setCourseId}
          options={(data.courses || []).map((c) => [c.id, c.title])}
        />

        <button className="button" disabled={pending || !courseId}>
          Assign Course to Batch
        </button>
      </form>
    </>
  );
}

const fmtMoney = (n, c = "INR") =>
  new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: c || "INR",
    maximumFractionDigits: 0,
  }).format((Number(n) || 0) / 100);

function UnifiedBatchesGroups({
  batch,
  data,
  user,
  save,
  pending,
  features,
  edit,
  onNavigateTab,
  onSelectBatch,
}) {
  const isHeadAdmin = user?.role === "admin";
  const allBatches = data.batches || [];
  const allCourses = (data.courses || []).filter((c) => c.id !== "unassigned");
  const allStaff = (data.users || []).filter(
    (u) => u.role === "trainer" || u.role === "admin",
  );
  const allStudents = (data.users || []).filter(
    (u) => u.role === "student" && u.active !== 0,
  );
  const [selectedBatchId, setSelectedBatchId] = useState(
    () => batch?.id || allBatches[0]?.id || "",
  );
  const [showCreateForm, setShowCreateForm] = useState(false);

  // Create Batch / Group inline form state
  const [newName, setNewName] = useState("");
  const [newStart, setNewStart] = useState(() =>
    new Date().toISOString().slice(0, 10),
  );
  const [newEnd, setNewEnd] = useState(() =>
    new Date(Date.now() + 90 * 86400000).toISOString().slice(0, 10),
  );
  const [newTimezone, setNewTimezone] = useState("Asia/Kolkata");
  const [newCourseId, setNewCourseId] = useState("unassigned");
  const [newTrainerId, setNewTrainerId] = useState("");
  const [newDriveFolder, setNewDriveFolder] = useState("");

  useEffect(() => {
    if (batch?.id && allBatches.some((b) => b.id === batch.id)) {
      setSelectedBatchId(batch.id);
    } else if (
      !selectedBatchId ||
      !allBatches.some((b) => b.id === selectedBatchId)
    ) {
      setSelectedBatchId(allBatches[0]?.id || "");
    }
  }, [batch?.id, allBatches.length]);

  const currentBatch =
    allBatches.find((b) => b.id === selectedBatchId) || allBatches[0] || null;
  const currentCfg = (() => {
    try {
      return JSON.parse(currentBatch?.config || "{}");
    } catch {
      return {};
    }
  })();

  const taggedCourse =
    currentBatch?.course_id && currentBatch.course_id !== "unassigned"
      ? allCourses.find((c) => c.id === currentBatch.course_id) || null
      : null;

  const batchEnrollments = currentBatch
    ? (data.enrollments || []).filter((e) => e.batch_id === currentBatch.id)
    : [];
  const batchGroups = features.groups.filter((group) => group.batch_id === currentBatch?.id);
  const batchGroupIds = new Set(batchGroups.map((group) => group.id));
  const groupEmails = new Set(features.members
    .filter((membership) => batchGroupIds.has(membership.group_id))
    .map((membership) => membership.email.trim().toLowerCase()));
  const localGroup = batchGroups.find((group) => !group.google_group);
  const isCourseLocked =
    Boolean(taggedCourse) && batchEnrollments.length > 0;

  const [coursePickId, setCoursePickId] = useState(
    () => currentBatch?.course_id || allCourses[0]?.id || "unassigned",
  );
  const [trainerPickId, setTrainerPickId] = useState(
    () => currentCfg.trainer_id || "",
  );
  const currentSource = currentBatch
    ? (data.automation_sources || []).find(
        (s) => s.batch_id === currentBatch.id,
      )
    : null;
  const [driveInput, setDriveInput] = useState(
    () => currentSource?.folder_input || "",
  );
  const [editStartDate, setEditStartDate] = useState(
    () => currentBatch?.start_date || "",
  );
  const [editEndDate, setEditEndDate] = useState(
    () => currentBatch?.end_date || "",
  );
  const [editBatchStatus, setEditBatchStatus] = useState(
    () => currentBatch?.status || "active",
  );
  const [studentSearch, setStudentSearch] = useState("");
  const [selectedUserIds, setSelectedUserIds] = useState([]);

  useEffect(() => {
    setCoursePickId(
      currentBatch?.course_id && currentBatch.course_id !== "unassigned"
        ? currentBatch.course_id
        : allCourses[0]?.id || "unassigned",
    );
    let cfg = {};
    try {
      cfg = JSON.parse(currentBatch?.config || "{}");
    } catch {}
    setTrainerPickId(cfg.trainer_id || "");
    const src = (data.automation_sources || []).find(
      (s) => s.batch_id === currentBatch?.id,
    );
    setDriveInput(src?.folder_input || "");
    setEditStartDate(currentBatch?.start_date || "");
    setEditEndDate(currentBatch?.end_date || "");
    setEditBatchStatus(currentBatch?.status || "active");
    setSelectedUserIds([]);
  }, [
    currentBatch?.id,
    currentBatch?.course_id,
    currentBatch?.config,
    currentBatch?.start_date,
    currentBatch?.end_date,
    currentBatch?.status,
    currentSource?.folder_input,
    allCourses.length,
  ]);

  const enrolledUserIds = new Set(batchEnrollments.map((e) => e.user_id));
  const sq = studentSearch.trim().toLowerCase();
  const filteredStudents = allStudents.filter(
    (u) =>
      !sq ||
      String(u.name || "")
        .toLowerCase()
        .includes(sq) ||
      String(u.email || "")
        .toLowerCase()
        .includes(sq),
  );
  const availableStudents = filteredStudents.filter(
    (u) => !enrolledUserIds.has(u.id),
  );

  function selectBatch(bId) {
    setSelectedBatchId(bId);
    onSelectBatch?.(bId);
  }

  return (
    <>
      <section className="panel">
        <div className="row between wrap gap">
          <div>
            <h3>All Batches / Groups ({allBatches.length})</h3>
            <p className="help-note">
              Each Batch / Group unifies its tagged Course, immutable Fee,
              assigned Trainer, Google Drive folder, and enrolled Students in
              one place.
            </p>
          </div>
          <div className="row gap wrap">
            {isHeadAdmin && (
              <button
                type="button"
                className="button"
                onClick={() => setShowCreateForm(!showCreateForm)}
              >
                {showCreateForm ? "Close Form" : "+ Create Batch / Group"}
              </button>
            )}
          </div>
        </div>

        {showCreateForm && (
          <form
            className="panel form"
            style={{ marginTop: "14px" }}
            onSubmit={async (e) => {
              e.preventDefault();
              if (!newName.trim()) return;
              const res = await save("admin/save", {
                entity: "batches",
                values: {
                  name: newName.trim(),
                  start_date: newStart,
                  end_date: newEnd,
                  timezone: newTimezone || "Asia/Kolkata",
                  course_id: newCourseId || "unassigned",
                  trainer_id: newTrainerId || "",
                  drive_folder: newDriveFolder.trim(),
                  covered: 0,
                  status: "active",
                },
              });
              if (res?.id) {
                setNewName("");
                setNewDriveFolder("");
                setShowCreateForm(false);
                selectBatch(res.id);
              }
            }}
          >
            <h4>Create New Batch / Group</h4>
            <div className="two-col">
              <Field
                label="Batch / Group Name"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="e.g., DevOps Morning Cohort A"
                required
              />
              <Field
                label="Course (optional — can be tagged later)"
                children={
                  <select
                    value={newCourseId}
                    onChange={(e) => setNewCourseId(e.target.value)}
                  >
                    <option value="unassigned">
                      Tag course below (Unassigned)
                    </option>
                    {allCourses.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.title} ({fmtMoney(c.fee, c.currency)}Locked)
                      </option>
                    ))}
                  </select>
                }
              />
              <Field
                label="Start Date"
                type="date"
                value={newStart}
                onChange={(e) => setNewStart(e.target.value)}
                required
              />
              <Field
                label="Target End Date (optional — flexible if schedule deviates)"
                type="date"
                value={newEnd}
                onChange={(e) => setNewEnd(e.target.value)}
              />
              <Field
                label="Timezone"
                value={newTimezone}
                onChange={(e) => setNewTimezone(e.target.value)}
                required
              />
              <Field
                label="Assigned Trainer (optional)"
                children={
                  <select
                    value={newTrainerId}
                    onChange={(e) => setNewTrainerId(e.target.value)}
                  >
                    <option value="">Unassigned (All Trainers / Admin)</option>
                    {allStaff.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name} ({t.role})
                      </option>
                    ))}
                  </select>
                }
              />
            </div>
            <Field
              label="Google Drive Folder Name or Link (optional)"
              value={newDriveFolder}
              onChange={(e) => setNewDriveFolder(e.target.value)}
              placeholder="https://drive.google.com/drive/folders/... or exact folder name"
            />
            <div className="row gap">
              <button className="button" disabled={pending || !newName.trim()}>
                Save Batch / Group
              </button>
              <button
                type="button"
                className="button secondary"
                onClick={() => setShowCreateForm(false)}
              >
                Cancel
              </button>
            </div>
          </form>
        )}

        {allBatches.length > 0 && (
          <div className="table-wrap" style={{ marginTop: "12px" }}>
            <table>
              <thead>
                <tr>
                  <th>Batch / Group</th>
                  <th>Tagged Course &amp; Immutable Fee</th>
                  <th>Assigned Trainer</th>
                  <th>Drive Folder</th>
                  <th>Enrolled Students</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {allBatches.map((b) => {
                  const bCourse =
                    b.course_id && b.course_id !== "unassigned"
                      ? allCourses.find((c) => c.id === b.course_id)
                      : null;
                  let bCfg = {};
                  try {
                    bCfg = JSON.parse(b.config || "{}");
                  } catch {}
                  const bTrainer = allStaff.find(
                    (t) => t.id === bCfg.trainer_id,
                  );
                  const bSource = (data.automation_sources || []).find(
                    (s) => s.batch_id === b.id,
                  );
                  const bEnrolledCount = (data.enrollments || []).filter(
                    (e) => e.batch_id === b.id,
                  ).length;
                  const isSelected = currentBatch?.id === b.id;
                  return (
                    <tr
                      key={b.id}
                      style={
                        isSelected
                          ? { background: "rgba(37, 99, 235, 0.06)" }
                          : undefined
                      }
                    >
                      <td>
                        <button
                          type="button"
                          className="text-btn"
                          onClick={() => selectBatch(b.id)}
                        >
                          <b>{b.name}</b>
                        </button>
                        <br />
                        <small className="muted">
                          {b.start_date} to {b.end_date || "Flexible / Open"}
                        </small>
                      </td>
                      <td>
                        {bCourse ? (
                          <>
                            <b>{bCourse.title}</b>
                            <br />
                            <span className="badge green">
                              {fmtMoney(bCourse.fee, bCourse.currency)} · Locked
                            </span>
                          </>
                        ) : (
                          <span className="badge amber">
                            Unassigned (Tag a course)
                          </span>
                        )}
                      </td>
                      <td>
                        {bTrainer ? (
                          <span className="badge purple">{bTrainer.name}</span>
                        ) : (
                          <small className="muted">Not assigned</small>
                        )}
                      </td>
                      <td>
                        {bSource?.folder_input ? (
                          <span className="badge blue">
                            {bSource.folder_name || bSource.folder_input}
                          </span>
                        ) : (
                          <small className="muted">No folder connected</small>
                        )}
                      </td>
                      <td>
                        <b>{bEnrolledCount}</b>{" "}
                        {bEnrolledCount === 1 ? "student" : "students"}
                      </td>
                      <td>
                        <div className="row gap wrap">
                          <button
                            type="button"
                            className={
                              isSelected ? "button" : "button secondary"
                            }
                            onClick={() => selectBatch(b.id)}
                          >
                            {isSelected ? "Managing" : "Manage Cohort"}
                          </button>
                          <button
                            type="button"
                            className="text-btn"
                            onClick={() => edit("batches", b)}
                          >
                            Edit Dates
                          </button>
                          {isHeadAdmin &&
                            !(data.payments || []).some((p) =>
                              (data.enrollments || []).some(
                                (e) => e.id === p.enrollment_id && e.batch_id === b.id,
                              ),
                            ) && (
                              <button
                                type="button"
                                className="text-btn"
                                onClick={() =>
                                  save("admin/delete", {
                                    entity: "batches",
                                    id: b.id,
                                  })
                                }
                              >
                                Delete
                              </button>
                            )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {currentBatch && (
        <>
          {/* Card 1: Course & Trainer Assignment */}
          <div className="two-col">
            <form
              className="panel form"
              onSubmit={async (e) => {
                e.preventDefault();
                if (!coursePickId) return;
                await save("admin/batch-course", {
                  batch_id: currentBatch.id,
                  course_id: coursePickId,
                });
              }}
            >
              <div className="row between wrap gap">
                <div>
                  <h3>1. Tagged Course &amp; Immutable Fee</h3>
                  <p className="help-note">
                    Tagging a course sets the immutable fee for all students in{" "}
                    <b>{currentBatch.name}</b>.
                  </p>
                </div>
                {taggedCourse ? (
                  <span className="badge green">
                    {taggedCourse.title} ·{" "}
                    {fmtMoney(taggedCourse.fee, taggedCourse.currency)}
                  </span>
                ) : (
                  <span className="badge amber">Unassigned</span>
                )}
              </div>

              <label>
                Course
                <select
                  value={coursePickId}
                  disabled={isCourseLocked}
                  onChange={(e) => setCoursePickId(e.target.value)}
                >
                  <option value="unassigned">Unassigned (Tag a course)</option>
                  {allCourses.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.title} — {fmtMoney(c.fee, c.currency)} (Immutable)
                    </option>
                  ))}
                </select>
              </label>

              {isCourseLocked ? (
                <p className="info-strip">
                  <b>Locked (Students Enrolled):</b> Course cannot be changed
                  because {batchEnrollments.length}{" "}
                  {batchEnrollments.length === 1 ? "student is" : "students are"}{" "}
                  already enrolled in this batch.
                </p>
              ) : (
                <button
                  className="button"
                  disabled={pending || !coursePickId}
                >
                  Tag Course to Batch / Group
                </button>
              )}
            </form>

            <form
              className="panel form"
              onSubmit={async (e) => {
                e.preventDefault();
                await save("admin/batch-trainer", {
                  batch_id: currentBatch.id,
                  trainer_id: trainerPickId,
                });
              }}
            >
              <div className="row between wrap gap">
                <div>
                  <h3>2. Assigned Trainer</h3>
                  <p className="help-note">
                    Assign a Trainer to <b>{currentBatch.name}</b>. Trainers
                    only see and manage their assigned batches.
                  </p>
                </div>
                {currentCfg.trainer_id ? (
                  <span className="badge purple">
                    {allStaff.find((t) => t.id === currentCfg.trainer_id)
                      ?.name || "Assigned"}
                  </span>
                ) : (
                  <span className="badge">No specific trainer</span>
                )}
              </div>

              <label>
                Trainer / Instructor
                <select
                  value={trainerPickId}
                  disabled={!isHeadAdmin}
                  onChange={(e) => setTrainerPickId(e.target.value)}
                >
                  <option value="">Unassigned (Open to Staff)</option>
                  {allStaff.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} ({t.email} · {t.role})
                    </option>
                  ))}
                </select>
              </label>

              {isHeadAdmin ? (
                <button className="button" disabled={pending}>
                  Save Trainer
                </button>
              ) : (
                <p className="help-note">
                  Assigned by Head / Administrator. You can connect and sync
                  your Google Drive folder below.
                </p>
              )}
            </form>
          </div>

          {/* Card 2: Trainer Google Drive Folder & Materials Sync */}
          <form
            className="panel form"
            onSubmit={async (e) => {
              e.preventDefault();
              if (!driveInput.trim()) return;
              await save("admin/automation/source", {
                batch_id: currentBatch.id,
                folder_input: driveInput.trim(),
                enabled: true,
              });
            }}
          >
            <div className="row between wrap gap">
              <div>
                <h3>
                  3. Trainer Google Drive Folder &amp; Materials Sync —{" "}
                  {currentBatch.name}
                </h3>
                <p className="help-note">
                  Connect the Google Drive folder containing class notes, PPTs,
                  diagrams, labs, and recordings. Approved materials
                  immediately load for all students enrolled in this batch.
                </p>
              </div>
              {currentSource && (
                <span className="badge blue">
                  Status: {currentSource.status || "connected"}
                </span>
              )}
            </div>

            <Field
              label="Google Drive Folder Name or Link"
              value={driveInput}
              onChange={(e) => setDriveInput(e.target.value)}
              placeholder="https://drive.google.com/drive/folders/... or exact folder name"
              required
            />

            <div className="row gap wrap">
              <button
                className="button"
                disabled={pending || !driveInput.trim()}
              >
                Save Drive Folder
              </button>
              {currentSource && (
                <button
                  type="button"
                  className="button secondary"
                  disabled={pending}
                  onClick={() =>
                    save("admin/automation/sync", {
                      source_id: currentSource.id,
                    })
                  }
                >
                  Sync Up Now
                </button>
              )}
              {onNavigateTab && (
                <button
                  type="button"
                  className="button secondary"
                  onClick={() => onNavigateTab("automation")}
                >
                  Open Drive Sync &amp; Inbox
                </button>
              )}
            </div>
          </form>

          {/* Card 2.5: Flexible Schedule & Date Adjustment */}
          <form
            className="panel form"
            onSubmit={async (e) => {
              e.preventDefault();
              await save("admin/save", {
                entity: "batches",
                values: {
                  ...currentBatch,
                  start_date: editStartDate,
                  end_date: editEndDate,
                  status: editBatchStatus,
                },
              });
            }}
          >
            <div className="row between wrap gap">
              <div>
                <h3>
                  Flexible Schedule &amp; Date Deviation Adjustment —{" "}
                  {currentBatch.name}
                </h3>
                <p className="help-note">
                  Because courses follow <b>Weekly Goals &amp; Daily Goals</b>,
                  you can shift or extend start and end dates anytime if a
                  cohort deviates from its initial schedule.
                </p>
              </div>
              <span className="badge green">{editBatchStatus}</span>
            </div>
            <div className="two-col">
              <Field
                label="Start Date"
                type="date"
                value={editStartDate}
                onChange={(e) => setEditStartDate(e.target.value)}
                required
              />
              <Field
                label="Target End Date (optional / flexible)"
                type="date"
                value={editEndDate}
                onChange={(e) => setEditEndDate(e.target.value)}
              />
              <Field
                label="Schedule Status"
                children={
                  <select
                    value={editBatchStatus}
                    onChange={(e) => setEditBatchStatus(e.target.value)}
                  >
                    <option value="active">Active</option>
                    <option value="upcoming">Upcoming</option>
                    <option value="extended">Extended / Flexible Schedule</option>
                    <option value="archived">Archived</option>
                  </select>
                }
              />
            </div>
            <button className="button secondary" disabled={pending}>
              Update Batch Dates &amp; Schedule Status
            </button>
          </form>

          {/* Card 3: Add & Manage Students in This Batch / Group */}
          <form
            className="panel form"
            onSubmit={async (e) => {
              e.preventDefault();
              if (!selectedUserIds.length) return;
              const res = await save("admin/group-members", {
                batch_id: currentBatch.id,
                action: "add",
                user_ids: selectedUserIds,
              });
              if (res?.ok) {
                setSelectedUserIds([]);
              }
            }}
          >
            <div className="row between wrap gap">
              <div>
                <h3>
                  4. Add &amp; Manage Students in {currentBatch.name}
                </h3>
                <p className="help-note">
                  Select active students from the Students directory. Enrolling
                  a student automatically assigns the tagged Course’s immutable
                  fee (
                  <b>
                    {taggedCourse
                      ? fmtMoney(taggedCourse.fee, taggedCourse.currency)
                      : fmtMoney(0, "INR")}
                  </b>
                  ) and grants instant access to published course &amp; batch
                  materials.
                </p>
              </div>
              <span className="badge blue">
                {batchEnrollments.length} Enrolled
              </span>
            </div>

            <div className="row between wrap gap">
              <input
                type="search"
                aria-label="Search students to add to batch"
                placeholder="Search active students by name or email…"
                value={studentSearch}
                onChange={(e) => setStudentSearch(e.target.value)}
                style={{ flex: "1 1 240px" }}
              />
              <div className="row gap">
                <button
                  type="button"
                  className="text-btn"
                  disabled={!availableStudents.length}
                  onClick={() =>
                    setSelectedUserIds(availableStudents.map((u) => u.id))
                  }
                >
                  Select all available ({availableStudents.length})
                </button>
                <button
                  type="button"
                  className="text-btn"
                  disabled={!selectedUserIds.length}
                  onClick={() => setSelectedUserIds([])}
                >
                  Clear
                </button>
              </div>
            </div>

            {allStudents.length === 0 ? (
              <p className="help-note">
                No active students yet. Create student accounts in the{" "}
                <b>Students</b> tab first.
              </p>
            ) : filteredStudents.length === 0 ? (
              <p className="help-note">
                No students match “{studentSearch}”.
              </p>
            ) : (
              <div className="material-picker">
                {filteredStudents.map((u) => {
                  const inBatch = enrolledUserIds.has(u.id);
                  const checked = inBatch || selectedUserIds.includes(u.id);
                  return (
                    <label className="row between gap" key={u.id}>
                      <span className="row gap">
                        <input
                          type="checkbox"
                          disabled={inBatch}
                          checked={checked}
                          onChange={(e) =>
                            setSelectedUserIds((prev) =>
                              e.target.checked
                                ? [...prev, u.id]
                                : prev.filter((id) => id !== u.id),
                            )
                          }
                        />
                        <span>
                          <b>{u.name}</b> · <small>{u.email}</small>
                          {u.phone ? <small> · {u.phone}</small> : null}
                        </span>
                      </span>
                      {inBatch && <span className="badge green">In batch</span>}
                    </label>
                  );
                })}
              </div>
            )}

            <button
              className="button"
              disabled={pending || !selectedUserIds.length}
            >
              Add Selected Students to Batch / Group
              {selectedUserIds.length > 0
                ? ` (${selectedUserIds.length})`
                : ""}
            </button>
          </form>

          <section className="panel">
            <div className="row between wrap gap">
              <h3>
                Enrolled Students in {currentBatch.name} (
                {batchEnrollments.length})
              </h3>
              {taggedCourse && (
                <span className="badge green">
                  Immutable Course Fee:{" "}
                  {fmtMoney(taggedCourse.fee, taggedCourse.currency)}
                </span>
              )}
            </div>
            {batchEnrollments.length === 0 ? (
              <p className="help-note">
                No students enrolled in {currentBatch.name} yet.
              </p>
            ) : (
              batchEnrollments.map((enr) => {
                const person = (data.users || []).find(
                  (u) => u.id === enr.user_id,
                );
                const needsGroup = currentCfg.require_google_group && person?.email &&
                  !groupEmails.has(person.email.trim().toLowerCase());
                return (
                  <div className="session-row" key={enr.id}>
                    <div className="grow">
                      <b>{person?.name || enr.user_id}</b>
                      <p>
                        {person?.email || ""} · Fee:{" "}
                        {fmtMoney(
                          enr.fee,
                          taggedCourse?.currency || "INR",
                        )}
                      </p>
                      {needsGroup && <p>Access group membership required.</p>}
                    </div>
                    {needsGroup && person.active !== 0 && (localGroup || !batchGroups.length) && (
                      <button
                        type="button"
                        className="button secondary"
                        disabled={pending}
                        onClick={() => save("admin/group-members", {
                          batch_id: currentBatch.id,
                          group_id: localGroup?.id,
                          action: "add",
                          user_ids: [person.id],
                        })}
                      >
                        Add to access group
                      </button>
                    )}
                    {person?.email && (
                      <button
                        type="button"
                        className="button secondary"
                        disabled={pending}
                        onClick={() =>
                          save("admin/group-members", {
                            batch_id: currentBatch.id,
                            action: "remove",
                            emails: [person.email],
                          })
                        }
                      >
                        Remove from Batch / Group
                      </button>
                    )}
                  </div>
                );
              })
            )}
          </section>
        </>
      )}
    </>
  );
}
