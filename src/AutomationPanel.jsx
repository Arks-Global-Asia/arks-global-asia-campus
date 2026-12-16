import { advancesCoverage, namedClassDay } from "../shared/classroom.js";
import { timestamp } from "../shared/class-time.js";
import { campusUrl } from "./session.js";
import React, { useEffect, useState } from "react";
import { detectResourceFormat } from "../shared/formats.js";
import ClassroomDayFilter from "./ClassroomDayFilter.jsx";
import {
  ArrowRight,
  Check,
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  FolderOpen,
  LoaderCircle,
  Plus,
  RefreshCw,
  ShieldCheck,
  X,
} from "lucide-react";

async function request(path, body) {
  const r = await fetch(
    campusUrl("/api/admin/automation/" + path),
    body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : {},
  );
  const d = await r.json();
  if (!r.ok) throw new Error(d.error);
  return d;
}

async function adminRequest(path, body) {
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
  const d = await r.json();
  if (!r.ok) throw new Error(d.error);
  return d;
}

const when = (value) => timestamp(value) || "Not yet";

const label = {
  notes: "Notes",
  slides: "Presentation",
  lab: "Practice lab",
  guide: "Resource Creation Guide",
  project: "Real-world project",
  recording: "Recording",
  image: "Image / Diagram",
  sop: "Bootcamp guide",
  test_link: "External assessment",
  private: "Instructor only",
};

const studentKindOptions = [
  ["notes", "Notes / Code / Config"],
  ["slides", "Presentation (PPT/Slides)"],
  ["lab", "Practice Lab"],
  ["guide", "Resource Creation Guide"],
  ["project", "Real-world Project ZIP / PDF"],
  ["recording", "Class Recording"],
  ["image", "Image / Architecture Diagram"],
  ["sop", "Bootcamp Guide / SOP"],
  ["test_link", "External Google Form Test"],
];

const fileTypeOptions = [
  ["all", "All file formats & types"],
  ["pdf", "PDF (.pdf)"],
  ["zip", "ZIP archive (.zip)"],
  ["docx", "Word / Google Doc (.docx / .doc)"],
  ["pptx", "Presentations / Slides (.pptx / .ppt)"],
  ["form", "Google Forms"],
  ["sheet", "Spreadsheets / CSV (.xlsx / .csv)"],
  ["image", "Images (PNG / JPG / SVG / WEBP)"],
  ["script", "YAML / Shell / Python / JSON"],
  ["text", "Markdown / Text (.md / .txt)"],
  ["audio", "Audio recordings"],
  ["video", "Video recordings"],
  ["recording", "All recordings"],
  ["lab", "Practice Labs"],
  ["guide", "Guides & SOPs"],
  ["project", "Real-world Projects"],
  ["private", "Instructor Only / Restricted"],
];

function matchesFileType(i, fileType) {
  if (fileType === "all") return true;
  const fmt = detectResourceFormat(i);
  switch (fileType) {
    case "pdf":
      return fmt.group === "pdf";
    case "docx":
      return fmt.group === "docx";
    case "pptx":
    case "slides":
      return fmt.group === "pptx" || i.kind === "slides";
    case "form":
      return fmt.group === "form" || i.kind === "test_link";
    case "sheet":
      return fmt.group === "sheet";
    case "image":
      return fmt.group === "image" || i.kind === "image";
    case "script":
      return fmt.group === "script";
    case "text":
      return fmt.group === "text";
    case "notes":
      return (
        i.kind === "notes" ||
        ["docx", "script", "text"].includes(fmt.group)
      );
    case "lab":
      return i.kind === "lab" || fmt.group === "lab";
    case "recording":
      return fmt.group === "recording" || i.kind === "recording";
    case "audio":
    case "video":
      return fmt.id === fileType;
    case "guide":
      return i.kind === "guide" || i.kind === "sop";
    case "project":
      return i.kind === "project";
    case "zip":
      return fmt.id === "zip";
    case "private":
      return i.kind === "private" || i.status === "restricted";
    default:
      return true;
  }
}

function ImportSource({ item }) {
  const fullPath = String(item.source_path || "");
  const hasOriginalName = fullPath.startsWith("/");
  const relativeFolder = fullPath.replace(/^batch(?:\/|$)/, "");
  const path = hasOriginalName
    ? fullPath.slice(1)
    : [item.source_folder_name, relativeFolder].filter(Boolean).join("/");
  return (
    <div className="import-source">
      <small><strong>{hasOriginalName ? "Drive file path" : "Drive folder path"}</strong></small>
      <small className="source-path">{path || "Folder path unavailable"}</small>
      {!hasOriginalName && <small>Sync again to recover the original filename.</small>}
      {item.drive_file_id && <small>Drive file ID ending in <code>{item.drive_file_id.slice(-8)}</code></small>}
      {item.source_folder_id && (
        <a className="text-btn" href={`https://drive.google.com/drive/folders/${encodeURIComponent(item.source_folder_id)}`}
          target="_blank" rel="noreferrer">
          Open mapped Drive folder <ExternalLink size={13} />
        </a>
      )}
    </div>
  );
}

const statusTone = (s) =>
  ["ready", "published", "succeeded"].includes(s)
    ? "green"
    : ["restricted", "failed", "partial"].includes(s)
      ? "amber"
      : "blue";

function parseCfg(raw) {
  if (!raw)
    return {
      excluded_folders: [
        "do_not_share",
        "trainer_only",
        "lab_answers",
        "student_submissions",
      ],
      excluded_extensions: [],
      auto_daily_test: true,
    };
  if (typeof raw === "object") return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return {
      excluded_folders: [
        "do_not_share",
        "trainer_only",
        "lab_answers",
        "student_submissions",
      ],
      excluded_extensions: [],
      auto_daily_test: true,
    };
  }
}

export default function AutomationPanel({ batches, onPublished }) {
  const [state, setState] = useState(null),
    [tab, setTab] = useState("inbox"),
    [filter, setFilter] = useState("pending"),
    [batch, setBatch] = useState("all"),
    [classDate, setClassDate] = useState("all"),
    [classDay, setClassDay] = useState("all"),
    [fileType, setFileType] = useState("all"),
    [selectedIds, setSelectedIds] = useState([]),
    [bunchSafe, setBunchSafe] = useState(true),
    [source, setSource] = useState(null),
    [review, setReview] = useState(null),
    [bulkReject, setBulkReject] = useState(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [message, setMessage] = useState("");

  async function load() {
    try {
      setState(await request("state"));
      setError("");
    } catch (e) {
      setError(e.message);
    }
  }
  useEffect(() => {
    load();
  }, []);
  useEffect(() => {
    setSelectedIds([]);
  }, [batch, classDate, classDay, filter, fileType]);

  async function action(fn, success) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = await fn();
      await load();
      if (onPublished) {
        try {
          await onPublished();
        } catch {}
      }
      setMessage(result?.message || success);
      return true;
    } catch (e) {
      setError(e.message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  if (!state)
    return (
      <div className="loading">
        {error ? (
          <>
            <p>{error}</p>
            <button onClick={load}>Retry</button>
          </>
        ) : (
          <>
            <LoaderCircle className="spin" /> Opening your automation workspace…
          </>
        )}
      </div>
    );

  const scopedItems = state.items.filter(
    (i) => batch === "all" || i.batch_id === batch,
  );
  const scopedSources = state.sources.filter(
    (s) => batch === "all" || s.batch_id === batch,
  );
  const scopedRuns = state.runs.filter(
    (r) => batch === "all" || r.batch_id === batch,
  );

  const classDates = [
    ...new Set(scopedItems.map((i) => i.class_date).filter(Boolean)),
  ].sort((a, b) => b.localeCompare(a));

  const items = scopedItems.filter(
    (i) =>
      (classDate === "all" || i.class_date === classDate) &&
      (classDay === "all" || String(i.topic_order) === classDay) &&
      (filter === "all" || i.status === filter) &&
      matchesFileType(i, fileType),
  );

  const selectableItems = items.filter(
    (i) => i.status === "pending" || i.status === "restricted",
  );
  const selectedItems = selectableItems.filter((i) =>
    selectedIds.includes(i.id),
  );
  const selectedPendingIds = selectedItems
    .filter(
      (i) =>
        i.status === "pending" &&
        i.kind !== "private" &&
        i.kind !== "test_link",
    )
    .map((i) => i.id);
  const allVisibleSelected =
    selectableItems.length > 0 &&
    selectableItems.every((i) => selectedIds.includes(i.id));

  const bunchEligible = items.filter(
    (i) =>
      i.status === "pending" &&
      i.kind !== "private" &&
      i.kind !== "test_link",
  );

  return (
    <>
      <div className="page-heading">
        <div>
          <div className="eyebrow">YOUR TEACHING, WITH LESS BUSYWORK</div>
          <h1>Let the materials come to you.</h1>
          <p>
            Connect each batch’s Drive folder. Review what arrives, override
            categories, or approve a full day’s class materials in one click.
          </p>
        </div>
        <button
          className="button"
          onClick={() => {
            setSource({
              batch_id:
                batch !== "all" ? batch : batches[0]?.id || "",
              folder_input: "",
              enabled: true,
              config: parseCfg(null),
            });
            setTab("sources");
          }}
        >
          <Plus size={16} /> Connect a batch folder
        </button>
      </div>
      <div className="automation-banner">
        <div className="automation-banner-icon">
          <ShieldCheck size={28} />
        </div>
        <div>
          <h3>You have the final say.</h3>
          <p>
            Automatic imports arrive as drafts (notes, presentations, images,
            diagrams, resource creation guides, labs, and recordings). Approve
            individual items or bunch-approve an entire class day in one click.
          </p>
        </div>
        <span className="badge green">TRAINER / ADMIN APPROVAL</span>
      </div>
      {error && (
        <div className="error-banner" role="alert">
          {error}
        </div>
      )}
      {message && (
        <div className="info-strip" role="status">
          <CheckCircle2 size={17} />
          {message}
        </div>
      )}
      <div className="automation-stats">
        {[
          [
            "Awaiting review",
            scopedItems.filter((i) => i.status === "pending").length,
          ],
          ["Connected batches", scopedSources.length],
          [
            "Released resources",
            scopedItems.filter((i) => i.status === "published").length,
          ],
          [
            "Sources needing attention",
            scopedSources.filter((s) =>
              ["failed", "partial"].includes(s.status),
            ).length,
          ],
        ].map(([title, n]) => (
          <div className="stat" key={title}>
            <span>{title}</span>
            <b>{n}</b>
          </div>
        ))}
      </div>
      <div className="automation-toolbar">
        <div className="filter-bar">
          {[
            ["inbox", "Content inbox"],
            ["sources", "Batch folders"],
            ["history", "Run history"],
          ].map(([id, title]) => (
            <button
              key={id}
              className={tab === id ? "active" : ""}
              onClick={() => setTab(id)}
            >
              {title}
            </button>
          ))}
        </div>
        <div className="row gap wrap">
          <label className="row gap" style={{ fontSize: "11px", color: "#56788f" }}>
            <span>Batch</span>
            <select
              aria-label="Filter Drive Sync by batch"
              value={batch}
              onChange={(e) => {
                setBatch(e.target.value);
                setClassDate("all");
                setClassDay("all");
              }}
              style={{
                background: "#ffffffab",
                border: "1px solid #dfe8ef",
                borderRadius: "7px",
                padding: "7px 11px",
                fontSize: "11px",
                color: "#56788f",
              }}
            >
              <option value="all">All batches</option>
              {batches.map((b) => (
                <option value={b.id} key={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </label>
          <button className="text-btn" disabled={busy} onClick={load}>
            <RefreshCw size={14} /> Refresh status
          </button>
        </div>
      </div>
      {tab === "sources" ? (
        <>
          <div className="info-strip">
            <FolderOpen size={19} />
            <span>
              Use the exact Drive folder name, or paste its link for an exact
              match. Configure subfolder and file-type exclusion filters per
              batch so private trainer folders are skipped automatically.
            </span>
          </div>
          {!state.importer_configured && (
            <div className="error-banner">
              Background import credentials are not configured yet. You can save
              folder mappings now.
            </div>
          )}
          {scopedSources.length ? (
            <div className="two-col">
              {scopedSources.map((s) => {
                const cfg = parseCfg(s.config);
                return (
                  <section className="panel source-card" key={s.id}>
                    <div className="row between">
                      <Badge value={s.enabled ? s.status : "paused"} />
                      <button
                        className="text-btn"
                        onClick={() =>
                          setSource({
                            ...s,
                            enabled: !!s.enabled,
                            config: cfg,
                          })
                        }
                      >
                        Edit mapping & filters
                      </button>
                    </div>
                    <h2>{s.batch_name}</h2>
                    <p className="source-folder">
                      <FolderOpen size={17} />
                      {s.folder_name || s.folder_input}
                    </p>
                    <dl>
                      <dt>Last scan</dt>
                      <dd>{when(s.last_sync)}</dd>
                      <dt>Folder match</dt>
                      <dd>
                        {s.folder_id
                          ? "Resolved"
                          : "Awaiting background lookup"}
                      </dd>
                      <dt>Excluded subfolders</dt>
                      <dd>
                        {(cfg.excluded_folders || []).join(", ") || "None"}
                      </dd>
                      <dt>Excluded file extensions</dt>
                      <dd>
                        {(cfg.excluded_extensions || []).join(", ") || "None"}
                      </dd>
                    </dl>
                    {s.last_error && (
                      <p className="form-error">{s.last_error}</p>
                    )}
                    <div className="row between">
                      <span className="muted">
                        {s.sync_requested
                          ? "Scan requested · next scheduled run"
                          : "Automatic checks enabled"}
                      </span>
                      <button
                        className="button secondary"
                        disabled={busy || !s.enabled}
                        onClick={() =>
                          action(
                            () => request("sync", { source_id: s.id }),
                            "Scan requested. The next scheduled check will process this folder.",
                          )
                        }
                      >
                        <RefreshCw size={14} /> Sync Up
                      </button>
                    </div>
                  </section>
                );
              })}
            </div>
          ) : (
            <div className="empty">
              <FolderOpen size={30} />
              <h3>One folder for each batch</h3>
              <p>
                Connect your first batch folder to start collecting materials
                for approval.
              </p>
            </div>
          )}
        </>
      ) : tab === "history" ? (
        <section className="panel table-panel">
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Batch</th>
                  <th>Started</th>
                  <th>Status</th>
                  <th>Discovered</th>
                  <th>Details</th>
                </tr>
              </thead>
              <tbody>
                {scopedRuns.map((r) => (
                  <tr key={r.id}>
                    <td>{r.batch_name}</td>
                    <td>{when(r.started)}{r.finished && <div><small>Finished {when(r.finished)}</small></div>}</td>
                    <td>
                      <Badge value={r.status} />
                    </td>
                    <td>{r.discovered}</td>
                    <td className="run-message">
                      {r.message || "Scan in progress"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!scopedRuns.length && (
              <div className="empty">
                <Clock size={29} />
                <h3>Your first scan is ahead</h3>
                <p>
                  Each background check will appear here, including incomplete
                  scans and the reason for any failure.
                </p>
              </div>
            )}
          </div>
        </section>
      ) : (
        <>
          <div className="inbox-filters">
            <ClassroomDayFilter items={scopedItems} value={classDay} onChange={setClassDay} />
            <label>
              Class date
              <select
                value={classDate}
                onChange={(e) => setClassDate(e.target.value)}
              >
                <option value="all">All class dates</option>
                {classDates.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Show
              <select
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              >
                {[
                  ["pending", "Awaiting review"],
                  ["published", "Released"],
                  ["unpublished", "Unpublished"],
                  ["restricted", "Instructor only / Excluded"],
                  ["rejected", "Rejected"],
                  ["superseded", "Older versions"],
                  ["all", "All imports"],
                ].map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
            </label>
            <label>
              File format / type
              <select
                value={fileType}
                onChange={(e) => setFileType(e.target.value)}
              >
                {fileTypeOptions.map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
            </label>
            <span className="muted">{items.length} items · newest first</span>
          </div>

          {selectableItems.length > 0 && (
            <section className="panel bunch-approval-bar">
              <div className="row between wrap gap">
                <div>
                  <h3>
                    Bulk Review & Single-Click Approval ({selectableItems.length}{" "}
                    reviewable · {bunchEligible.length} ready to publish)
                  </h3>
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={bunchSafe}
                      onChange={(e) => setBunchSafe(e.target.checked)}
                    />{" "}
                    I confirm these pending class materials are safe to publish
                    to students.
                  </label>
                  <small>Publishing lesson materials advances each batch to its highest published day and unlocks published tests through that day.</small>
                </div>
                <div className="row gap wrap">
                  <button
                    className="button secondary"
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      setSelectedIds(
                        allVisibleSelected
                          ? []
                          : selectableItems.map((i) => i.id),
                      )
                    }
                  >
                    {allVisibleSelected
                      ? "Clear selection"
                      : "Select all visible"}
                  </button>
                  {selectedItems.length > 0 && (
                    <>
                      <button
                        className="button"
                        type="button"
                        disabled={
                          busy || !bunchSafe || selectedPendingIds.length === 0
                        }
                        onClick={() =>
                          action(async () => {
                            const r = await request("approve-batch", {
                              item_ids: selectedPendingIds,
                              confirmed_student_safe: bunchSafe,
                            });
                            setSelectedIds([]);
                            return {
                              message: `Approved and published ${r.approved_count} selected materials.`,
                            };
                          })
                        }
                      >
                        <Check size={15} /> Approve Selected (
                        {selectedPendingIds.length})
                      </button>
                      <button
                        className="button danger"
                        type="button"
                        disabled={busy}
                        onClick={() => setBulkReject(selectedItems)}
                      >
                        <X size={15} /> Reject Selected ({selectedItems.length})
                      </button>
                    </>
                  )}
                  {bunchEligible.length > 0 && (
                    <button
                      className="button secondary"
                      type="button"
                      disabled={busy || !bunchSafe}
                      onClick={() =>
                        action(async () => {
                          const r = await request("approve-batch", {
                            item_ids: bunchEligible.map((i) => i.id),
                            confirmed_student_safe: bunchSafe,
                          });
                          setSelectedIds([]);
                          return {
                            message: `Approved and published ${r.approved_count} materials in one click.`,
                          };
                        })
                      }
                    >
                      <CheckCircle2 size={16} /> Approve All Pending (
                      {bunchEligible.length})
                    </button>
                  )}
                </div>
              </div>
            </section>
          )}

          {items.length ? (
            <div className="import-grid">
              {items.map((i) => {
                const fmt = detectResourceFormat(i);
                return (
                <section className="panel import-card" key={i.id}>
                  <div className="row between wrap gap">
                    <label className="row gap wrap">
                      {(i.status === "pending" ||
                        i.status === "restricted") && (
                        <input
                          type="checkbox"
                          aria-label={`Select ${i.title}`}
                          checked={selectedIds.includes(i.id)}
                          onChange={(e) =>
                            setSelectedIds(
                              e.target.checked
                                ? [...selectedIds, i.id]
                                : selectedIds.filter((id) => id !== i.id),
                            )
                          }
                        />
                      )}
                      <span className="badge blue">
                        {label[i.kind] || i.kind}
                      </span>
                      <span className={"badge " + (fmt.tone || "")}>
                        {fmt.label}
                      </span>
                    </label>
                    <Badge value={i.status} />
                  </div>
                  <h3>{i.title}</h3>
                  <p>
                    {i.batch_name} · {i.topic}
                    {i.class_date ? ` · Class ${i.class_date}` : ""}
                  </p>
                  <ImportSource item={i} />
                  <div className="import-meta">
                    <span>
                      {i.file_id ? "Attachment copied to portal" : "Drive link"}{" "}
                      · Imported {when(i.created)}
                      {i.reviewed_at && <> · {i.status === "published" ? "Published" : "Reviewed"} {when(i.reviewed_at)}</>}
                    </span>
                    {i.file_id && (
                      <a
                        href={campusUrl("/api/files/" + i.file_id + "?inline=1")}
                        target="_blank"
                        rel="noreferrer"
                        className="text-btn"
                      >
                        <Download size={14} /> Preview file
                      </a>
                    )}
                    <a
                      href={i.source_url}
                      target="_blank"
                      rel="noreferrer"
                      className="text-btn"
                    >
                      Open Drive file <ExternalLink size={13} />
                    </a>
                  </div>
                  {i.status === "published" && i.content_id ? (
                    <button
                      className="button secondary"
                      disabled={busy}
                      onClick={() =>
                        action(async () => {
                          await adminRequest("admin/unpublish-content", {
                            ids: [i.content_id],
                          });
                        }, "Resource reverted to draft.")
                      }
                    >
                      Unpublish
                    </button>
                  ) : ["pending", "restricted", "unpublished"].includes(i.status) ? (
                    <button
                      className="button secondary"
                      onClick={() => {
                        setError("");
                        setReview(i);
                      }}
                    >
                      {i.status === "restricted"
                        ? "Override category & release"
                        : i.status === "unpublished" ? "Review & republish" : "Review & release"}{" "}
                      <ArrowRight size={15} />
                    </button>
                  ) : (
                    <p className="help-note">
                      {i.review_note}
                    </p>
                  )}
                </section>
                );
              })}
            </div>
          ) : (
            <div className="empty">
              <CheckCircle2 size={32} />
              <h3>
                {filter === "pending"
                  ? "Your review queue is clear"
                  : "No matching imports"}
              </h3>
              <p>
                New files appear after a background scan. Changing a source file
                creates a new revision for review.
              </p>
            </div>
          )}
          <p className="help-note">
            This view shows the latest 500 imported revisions and 100 runs. New
            releases never happen without trainer or administrator approval.
          </p>
        </>
      )}
      {source && (
        <Dialog title="Connect a batch to Drive" close={() => setSource(null)}>
          <SourceForm
            initial={source}
            batches={batches}
            save={async (values) => {
              if (
                await action(
                  () => request("source", values),
                  "Batch folder and exclusion filters saved. A scan has been requested.",
                )
              )
                setSource(null);
            }}
          />
        </Dialog>
      )}
      {review && (
        <Dialog
          title="Review before release"
          close={() => {
            setReview(null);
            setError("");
          }}
        >
          <ReviewForm
            item={review}
            busy={busy}
            error={error}
            submit={async (values) => {
              if (
                await action(
                  () => request("review", values.action === "reject"
                    ? { id: review.id, action: "reject", note: values.note }
                    : { ...values, id: review.id }),
                  values.action === "approve"
                    ? "Resource released to this batch."
                    : "Import rejected. Students cannot see it.",
                )
              ) {
                setSelectedIds([]);
                setReview(null);
              }
            }}
          />
        </Dialog>
      )}
      {bulkReject && (
        <Dialog title={`Reject ${bulkReject.length} selected ${bulkReject.length === 1 ? "import" : "imports"}?`} close={() => setBulkReject(null)}>
          <ul>{bulkReject.map((item) => <li key={item.id}>{item.title}</li>)}</ul>
          {error && <div className="error-banner" role="alert">{error}</div>}
          <button type="button" className="button danger" disabled={busy} onClick={async () => {
            if (await action(async () => {
              const result = await request("reject-batch", { item_ids: bulkReject.map((item) => item.id) });
              return { message: `Rejected ${result.rejected_count} selected imports.` };
            })) {
              setSelectedIds([]);
              setBulkReject(null);
            }
          }}>Confirm rejection</button>
        </Dialog>
      )}
    </>
  );
}

function Badge({ value }) {
  return (
    <span className={"badge " + statusTone(value)}>
      {value.replaceAll("_", " ")}
    </span>
  );
}

function Dialog({ title, close, children }) {
  const ref = React.useRef();
  useEffect(() => {
    const old = document.activeElement;
    ref.current?.focus();
    document.body.style.overflow = "hidden";
    const fn = (e) => {
      if (e.key === "Escape") close();
      if (e.key === "Tab") {
        const nodes = ref.current.querySelectorAll(
            "button:not(:disabled),input,select,textarea,a[href]",
          ),
          first = nodes[0],
          last = nodes[nodes.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last?.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first?.focus();
        }
      }
    };
    document.addEventListener("keydown", fn);
    return () => {
      document.body.style.overflow = "";
      document.removeEventListener("keydown", fn);
      old?.focus();
    };
  }, []);
  return (
    <div className="modal-backdrop">
      <section
        className="modal"
        ref={ref}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="automation-dialog-title"
      >
        <div className="modal-header">
          <h2 id="automation-dialog-title">{title}</h2>
          <button
            className="icon-btn"
            aria-label="Close dialog"
            onClick={close}
          >
            <X size={21} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
      </section>
    </div>
  );
}

function SourceForm({ initial, batches, save }) {
  const initialCfg = parseCfg(initial.config);
  const [v, setV] = useState({
      ...initial,
      excluded_folders_text: (initialCfg.excluded_folders || []).join(", "),
      excluded_extensions_text: (initialCfg.excluded_extensions || []).join(
        ", ",
      ),
      auto_daily_test: initialCfg.auto_daily_test !== false,
    }),
    [busy, setBusy] = useState(false);
  return (
    <form
      className="form"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
          await save({
            batch_id: v.batch_id,
            folder_input: v.folder_input,
            enabled: v.enabled,
            config: {
              excluded_folders: v.excluded_folders_text
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean),
              excluded_extensions: v.excluded_extensions_text
                .split(",")
                .map((s) => s.trim().replace(/^\.+/, ""))
                .filter(Boolean),
              auto_daily_test: v.auto_daily_test,
            },
          });
        } finally {
          setBusy(false);
        }
      }}
    >
      <label>
        Batch
        <select
          required
          disabled={!!initial.id}
          value={v.batch_id}
          onChange={(e) => setV({ ...v, batch_id: e.target.value })}
        >
          <option value="">Choose a batch</option>
          {batches.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Drive folder name or link
        <input
          required
          value={v.folder_input}
          onChange={(e) => setV({ ...v, folder_input: e.target.value })}
          placeholder="DevOps - Batch 01-11-26"
        />
        <small>
          Exact name works. A folder link avoids ambiguity if names are
          repeated.
        </small>
      </label>
      <label>
        Excluded subfolders (comma-separated)
        <input
          value={v.excluded_folders_text}
          onChange={(e) =>
            setV({ ...v, excluded_folders_text: e.target.value })
          }
          placeholder="do_not_share, trainer_only, lab_answers, student_submissions"
        />
        <small>
          All other folders (notes, slides, images, resource_creation, labs,
          recordings) are scanned automatically.
        </small>
      </label>
      <label>
        Excluded file extensions (optional, comma-separated)
        <input
          value={v.excluded_extensions_text}
          onChange={(e) =>
            setV({ ...v, excluded_extensions_text: e.target.value })
          }
          placeholder="tmp, bak"
        />
      </label>
      <label className="checkbox-row">
        <input
          type="checkbox"
          checked={!!v.enabled}
          onChange={(e) => setV({ ...v, enabled: e.target.checked })}
        />{" "}
        Check this folder automatically
      </label>
      <label className="checkbox-row">
        <input
          type="checkbox"
          checked={!!v.auto_daily_test}
          onChange={(e) => setV({ ...v, auto_daily_test: e.target.checked })}
        />{" "}
        Auto-generate 9:00 AM IST Daily (Mon–Sat) & Sunday Weekly tests from
        approved materials
      </label>
      <div className="info-strip">
        Import automatically → trainer/admin reviews (or 1-click bunch approves)
        → students receive approved materials.
      </div>
      {initial.id && (
        <p className="help-note">
          Changing the folder starts a fresh import history. Old published
          resources remain available; unpublish them separately if necessary.
        </p>
      )}
      <button className="button" disabled={busy}>
        {busy ? "Saving…" : "Save folder mapping"}
        <Check size={16} />
      </button>
    </form>
  );
}

function ReviewForm({ item: i, submit, busy, error }) {
  const [v, setV] = useState({
    title: i.title,
    kind: i.kind === "private" ? "notes" : i.kind,
    topic: i.topic,
    topic_order: i.topic_order,
    body: "",
    student_url: "",
    confirmed_student_safe: false,
    note: "",
  });
  const namedDay = namedClassDay(v.title, i.source_path);
  return (
    <form
      className="form"
      onSubmit={(e) => {
        e.preventDefault();
        submit({ ...v, action: "approve" });
      }}
    >
      <div className="row between">
        <span className="badge blue">{label[v.kind] || v.kind}</span>
        <span className="badge">{detectResourceFormat(i).label}</span>
        <span className="muted">{i.batch_name}</span>
      </div>
      <ImportSource item={i} />
      <div className="info-strip">{i.warning}</div>
      <div className="row gap">
        {i.file_id && (
          <a
            className="button secondary"
            href={campusUrl("/api/files/" + i.file_id + "?inline=1")}
            target="_blank"
            rel="noreferrer"
          >
            <Download size={15} /> Preview / download file
          </a>
        )}
        <a
          className="button secondary"
          href={i.source_url}
          target="_blank"
          rel="noreferrer"
        >
          Open Drive source <ExternalLink size={14} />
        </a>
      </div>
      <div className="form-grid">
        <label>
          Student-facing title
          <input
            required
            maxLength={200}
            value={v.title}
            onChange={(e) => setV({ ...v, title: e.target.value })}
          />
        </label>
        <label>
          Resource category
          <select
            value={v.kind}
            onChange={(e) => setV({ ...v, kind: e.target.value })}
          >
            {studentKindOptions.map(([val, text]) => (
              <option key={val} value={val}>
                {text}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="form-grid">
        <label>
          Topic
          <input
            required
            value={v.topic}
            onChange={(e) => setV({ ...v, topic: e.target.value })}
          />
        </label>
        <label>
          Topic number {namedDay && "(from title or filename)"}
          <input
            required
            min="1"
            max="100"
            type="number"
            value={namedDay ?? v.topic_order}
            readOnly={Boolean(namedDay)}
            onChange={(e) => setV({ ...v, topic_order: e.target.value })}
          />
        </label>
      </div>
      {advancesCoverage(v.kind) && <small>Publishing marks this batch as taught through Day {namedDay ?? v.topic_order} and unlocks published tests through that day.</small>}
      <label>
        Instructions for students
        <textarea
          rows={3}
          value={v.body}
          onChange={(e) => setV({ ...v, body: e.target.value })}
          placeholder="What should students focus on?"
        />
      </label>
      {v.kind === "test_link" && (
        <label>
          Published student Google Form link
          <input
            required
            type="url"
            value={v.student_url}
            onChange={(e) => setV({ ...v, student_url: e.target.value })}
            placeholder="https://forms.gle/... or https://docs.google.com/forms/d/…/viewform"
          />
          <small>
            Use the published student response link (https://forms.gle/... or
            https://docs.google.com/forms/d/…/viewform). Never publish an edit
            link, answer key or response sheet.
          </small>
        </label>
      )}
      <label>
        Review note
        <textarea
          rows={2}
          value={v.note}
          onChange={(e) => setV({ ...v, note: e.target.value })}
        />
      </label>
      <label className="checkbox-row">
        <input
          required
          type="checkbox"
          checked={v.confirmed_student_safe}
          onChange={(e) =>
            setV({ ...v, confirmed_student_safe: e.target.checked })
          }
        />{" "}
        I reviewed this revision, including presenter notes, and confirm it is
        ready for students.
      </label>
      {error && (
        <div className="error-banner" role="alert">
          {error}
        </div>
      )}
      <div className="row between">
        <button
          className="button secondary"
          type="button"
          disabled={busy}
          onClick={() => submit({ ...v, action: "reject" })}
        >
          Reject this import
        </button>
        <button className="button" disabled={busy}>
          {busy ? "Saving…" : "Approve & release"}
          <Check size={16} />
        </button>
      </div>
    </form>
  );
}
