import { timestamp } from "../shared/class-time.js";
import { campusUrl, isStandalone } from "./session.js";
import PushPreferences from "./PushPreferences.jsx";
import StaffAlertForm from "./StaffAlertForm.jsx";
import { ALERT_PRIORITIES, alertPriority } from "../shared/notifications.js";
import { readApiResponse } from "./api-response.js";
import ResourcePreview from "./ResourcePreview.jsx";
import ClassroomDayFilter from "./ClassroomDayFilter.jsx";
import { advancesCoverage, namedClassDay, groupByClassDay, groupProjectMaterials, numberedProject, projectAssetKind } from "../shared/classroom.js";
import CampusPolicies from "./CampusPolicies.jsx";
import { QuestionInput, MixedQuestionBuilder } from "./QuestionControls.jsx";
import {
  QUESTION_TYPES,
  normalizeQuestions,
  written,
  objectiveCorrect,
  answerText,
  feedbackText,
} from "../shared/assessment.js";
import {
  detectResourceFormat,
  expectedLabFileName,
  matchesLabFileName,
  sanitizeStudentFolderName,
  logicalLabAnswerPath,
} from "../shared/formats.js";
import {
  Login,
  Tour,
  SupportLinks,
  Assessments,
  Roadmap,
  AdminTools,
  AssessmentGenerationStatus,
} from "./Features.jsx";
import AutomationPanel from "./AutomationPanel.jsx";
import React, { useState, useEffect, useLayoutEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import {
  LayoutDashboard,
  Video,
  Play,
  Library,
  FlaskConical,
  ClipboardCheck,
  ChartNoAxesCombined,
  Wallet,
  MessageCircle,
  BookOpen,
  Settings,
  ChevronRight,
  ArrowUpRight,
  ArrowRight,
  Search,
  Bell,
  Menu,
  X,
  Check,
  Plus,
  Download,
  Clock,
  CalendarDays,
  ChevronDown,
  FileText,
  Layers,
  LogOut,
  ExternalLink,
  LoaderCircle,
  Upload,
  Lock,
  Terminal,
  GitBranch,
  Box,
  Folder,
  Cloud,
  CheckCircle2,
} from "lucide-react";
import "./styles.css";

const icons = {
  dashboard: LayoutDashboard,
  live: Video,
  recording: Play,
  resources: Library,
  projects: Box,
  lab: FlaskConical,
  tests: ClipboardCheck,
  progress: ChartNoAxesCombined,
  fees: Wallet,
  tickets: MessageCircle,
  sop: BookOpen,
  admin: Settings,
  overview: LayoutDashboard,
  curriculum: BookOpen,
  classroom: Video,
  assessments: ClipboardCheck,
  people: Layers,
  support: MessageCircle,
};

const nav = [
  ["dashboard", "Overview"],
  ["live", "Live sessions"],
  ["recording", "Recordings"],
  ["resources", "Learning library"],
  ["projects", "Real-world projects"],
  ["lab", "Practice labs"],
  ["tests", "Assessments"],
  ["progress", "My progress"],
  ["fees", "Course & fees"],
  ["tickets", "Queries & concerns"],
  ["sop", "Bootcamp guide"],
];

const ADMIN_WORKSPACES = [
  {
    id: "overview",
    label: "Overview",
    defaultTab: "overview",
    tabs: ["overview"],
  },
  {
    id: "people",
    label: "Students & Team",
    defaultTab: "students",
    tabs: ["students", "courses", "batches", "payments", "staff"],
  },
  {
    id: "curriculum",
    label: "Curriculum & Batches",
    defaultTab: "batches",
    tabs: ["batches", "settings", "courses"],
  },
  {
    id: "classroom",
    label: "Classroom & Content",
    defaultTab: "automation",
    tabs: ["automation", "content", "projects", "schedule"],
  },
  {
    id: "assessments",
    label: "Assessments & Labs",
    defaultTab: "engine",
    tabs: ["engine", "tests", "retries", "reports", "submissions"],
  },
  {
    id: "support",
    label: "Queries & Activity",
    defaultTab: "tickets",
    tabs: ["tickets", "audit"],
  },
];

const kindName = {
  live: "Live session",
  recording: "Recording",
  notes: "Notes",
  lab: "Practice lab",
  slides: "Presentation",
  guide: "Resource Creation Guide",
  project: "Real-world project",
  image: "Image / Diagram",
  sop: "Bootcamp guide",
  test_link: "External assessment",
};

const isStaffRole = (role) => role === "admin" || role === "trainer";

async function api(path, body) {
  const r = await fetch(
    campusUrl("/api/" + path),
    body instanceof FormData
      ? { method: "POST", body }
      : body
        ? {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }
        : {},
  );
  return readApiResponse(r);
}

function date(value) {
  if (!value) return "Not scheduled";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return timestamp(value);
  return new Intl.DateTimeFormat("en", {
    timeZone: "Asia/Kolkata", month: "short", day: "numeric", year: "numeric",
  }).format(new Date(value));
}

function ResourceTime({ item }) {
  if (!item.published_at && !item.created) return null;
  return <small>{item.class_date && <>Class {item.class_date} · </>}{item.published && item.published_at ? "Published " + timestamp(item.published_at) : "Created " + timestamp(item.created)}</small>;
}

const money = (n, c = "INR") =>
  new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: c,
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format((n || 0) / 100);

const paidForEnrollment = (data, enrollmentId) =>
  data.payment_totals?.[enrollmentId] ??
  data.payments.filter((p) => p.enrollment_id === enrollmentId).reduce((sum, p) => sum + Number(p.amount), 0);

function Badge({ children, tone = "" }) {
  return <span className={"badge " + tone}>{children}</span>;
}

function Empty({ title, body, action }) {
  return (
    <div className="empty">
      <div className="empty-mark">
        <Layers size={28} />
      </div>
      <h3>{title}</h3>
      <p>{body}</p>
      {action}
    </div>
  );
}

function Button({ children, onClick, secondary = false, ...props }) {
  return (
    <button
      className={secondary ? "button secondary" : "button"}
      onClick={onClick}
      {...props}
    >
      {children}
    </button>
  );
}

function isAnswered(val) {
  if (val === null || val === undefined || val === "") return false;
  if (Array.isArray(val)) return val.length > 0 && val.every((x) => x !== -1);
  return true;
}

const libraryFolders = {
  notes: "Notes",
  slides: "Presentations",
  guide: "Resource creation guides",
  image: "Images & diagrams",
  recording: "Recordings",
  lab: "Practice labs",
};

function ResourceFolder({ title, count, onClick }) {
  return (
    <button type="button" className="day-folder" aria-label={`Open ${title} folder`} onClick={onClick}>
      <Folder size={27} aria-hidden="true" />
      <span>
        <strong>{title}</strong>
        <small>{count} {count === 1 ? "resource" : "resources"}</small>
      </span>
      <ChevronRight size={18} aria-hidden="true" />
    </button>
  );
}

function App() {
  const [adminTab, setAdminTab] = useState("overview");
  const [workspaceId, setWorkspaceId] = useState("overview");
  const [paymentBatch, setPaymentBatch] = useState("all");
  const [locatedPayment, setLocatedPayment] = useState(null);
  const [resourceSelection, setResourceSelection] = useState([]);
  const [resourceLocations, setResourceLocations] = useState({});
  const [contentBatchFilter, setContentBatchFilter] = useState("all");
  const [contentDayFilter, setContentDayFilter] = useState("all");
  const [contentFormatFilter, setContentFormatFilter] = useState("all");
  const [contentStatusFilter, setContentStatusFilter] = useState("all");
  const [assessmentBatchFilter, setAssessmentBatchFilter] = useState("all");
  const [testStatusFilter, setTestStatusFilter] = useState("all");
  const [testKindFilter, setTestKindFilter] = useState("all");
  const [seenNotifAt, setSeenNotifAt] = useState("");
  const [inbox, setInbox] = useState(null);
  const [reportTestId, setReportTestId] = useState("all");
  const [reportStudentId, setReportStudentId] = useState("all");
  const [submissionStudentFilter, setSubmissionStudentFilter] = useState("all");
  const [submissionStatusFilter, setSubmissionStatusFilter] = useState("all");
  const [retryRequestFilter, setRetryRequestFilter] = useState("pending");
  const [studentTestTab, setStudentTestTab] = useState("active");
  const [userBatchFilter, setUserBatchFilter] = useState("all");
  const [studentStatusFilter, setStudentStatusFilter] = useState("active");
  const [studentSearch, setStudentSearch] = useState("");
  const [navDepth, setNavDepth] = useState(0);
  const navPosition = useRef(0);
  const campusAccount = useRef(null);
  const [boot, setBoot] = useState(null),
    [data, setData] = useState(null),
    [page, setPage] = useState("dashboard"),
    [batchId, setBatchId] = useState(""),
    [adminMode, setAdminMode] = useState(false),
    [adminData, setAdminData] = useState(null),
    [mobile, setMobile] = useState(false),
    [modal, setModal] = useState(null),
    [notice, setNotice] = useState(""),
    [error, setError] = useState(""),
    [search, setSearch] = useState(""),
    [busy, setBusy] = useState(false),
    [onboarding, setOnboarding] = useState(false),
    [install, setInstall] = useState(null);
  const [appInstalled, setAppInstalled] = useState(isStandalone);
  const noticeTimer = useRef();
  const examRunning = useRef(null);
  const examStarting = useRef(false);
  const [examNotice, setExamNotice] = useState("");
  const [campusLoadError, setCampusLoadError] = useState("");
  const [adminLoadError, setAdminLoadError] = useState("");
  const workspaceError = adminMode ? adminLoadError : campusLoadError;
  const firstLogin = useRef(true);
  const [loginRequired, setLoginRequired] = useState(false);
  const [pushPromptDismissed, setPushPromptDismissed] = useState(false);
  const openingCampus = !boot && !loginRequired && !error;
  useLayoutEffect(() => {
    document.getElementById("campus-startup")?.toggleAttribute("hidden", !openingCampus);
  }, [openingCampus]);
  const batch = boot?.batches.find((b) => b.id === batchId),
    course = boot?.courses.find((c) => c.id === batch?.course_id),
    syllabus = course ? JSON.parse(course.syllabus) : [];

  function toast(s) {
    setNotice(s);
    clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(""), 4500);
  }

  async function init() {
    try {
      const b = await api("bootstrap");
      if (campusAccount.current !== b.user.id) {
        campusAccount.current = b.user.id;
        let dismissed = false;
        try { dismissed = window.sessionStorage.getItem("arks-push-dismissed-" + b.user.id) === "1"; } catch {}
        setPushPromptDismissed(dismissed);
        navPosition.current = 0;
        setNavDepth(0);
        setAdminTab("overview");
        setWorkspaceId("overview");
        setPage("dashboard");
        setAdminData(null);
        setResourceLocations({});
        setResourceSelection([]);
        setPaymentBatch("all");
        setLocatedPayment(null);
        setContentBatchFilter("all");
        setContentFormatFilter("all");
        setContentStatusFilter("all");
        setAssessmentBatchFilter("all");
        setTestStatusFilter("all");
        setTestKindFilter("all");
        setReportTestId("all");
        setReportStudentId("all");
        setSubmissionStudentFilter("all");
        setSubmissionStatusFilter("all");
        setRetryRequestFilter("pending");
        setStudentTestTab("active");
      }
      setBoot(b);
      try {
        const storedSeen = window.localStorage.getItem(
          "arks-notif-seen-" + b.user.id,
        );
        setSeenNotifAt(storedSeen || "");
      } catch {}
      setLoginRequired(false);
      if (firstLogin.current) {
        setAdminMode(isStaffRole(b.user.role));
        firstLogin.current = false;
      }
      setBatchId((old) =>
        b.batches.some((v) => v.id === old) ? old : b.batches[0]?.id || "",
      );
      setOnboarding(!b.user.onboarded);
      setError("");
    } catch (e) {
      setError(e.message);
      if (e.status === 401) setLoginRequired(true);
    }
  }

  async function logout() {
    if (navigator.serviceWorker) {
      try {
        const registration = await navigator.serviceWorker.getRegistration();
        const subscription = await registration?.pushManager?.getSubscription();
        if (subscription) {
          try { await api("push/subscription", { endpoint: subscription.endpoint, remove: true }); }
          finally { await subscription.unsubscribe(); }
        }
      } catch {}
    }
    await api("auth/logout", {});
    try { window.sessionStorage.removeItem("arks-push-dismissed-" + boot?.user.id); } catch {}
    campusAccount.current = null;
    setBatchId("");
    setData(null);
    setAdminMode(false);
    setAdminData(null);
    setExamNotice("");
    setCampusLoadError("");
    setAdminLoadError("");
    setModal(null);
    setOnboarding(false);
    setBoot(null);
    setLoginRequired(true);
  }

  async function refresh() {
    await Promise.all([
      batchId && api("campus?batch=" + encodeURIComponent(batchId)).then(setData),
      adminMode && api("admin/data").then(setAdminData),
    ]);
  }

  const activeNotifications = inbox?.userId === boot?.user.id && inbox
    ? inbox.notifications
    : (adminMode ? adminData?.notifications : data?.notifications) || [];
  const updatesOpen = modal?.type === "updates";
  useEffect(() => {
    const userId = boot?.user.id;
    if (!userId) return;
    let active = true;
    let inFlight = false;
    async function syncInbox() {
      if (inFlight || document.hidden || navigator.onLine === false) return;
      inFlight = true;
      try {
        const result = await api("notifications");
        if (active && Array.isArray(result.notifications)) setInbox({ userId, notifications: result.notifications });
      } catch {
        // Keep the last successful inbox until the connection recovers.
      } finally {
        inFlight = false;
      }
    }
    syncInbox();
    const timer = window.setInterval(syncInbox, 30000);
    function noticeReceived(event) {
      if (event.data?.type === "campus-notification-received") syncInbox();
    }
    navigator.serviceWorker?.addEventListener("message", noticeReceived);
    document.addEventListener("visibilitychange", syncInbox);
    window.addEventListener("focus", syncInbox);
    return () => {
      active = false;
      window.clearInterval(timer);
      navigator.serviceWorker?.removeEventListener("message", noticeReceived);
      document.removeEventListener("visibilitychange", syncInbox);
      window.removeEventListener("focus", syncInbox);
    };
  }, [boot?.user.id, updatesOpen]);

  useEffect(() => {
    if (!updatesOpen || !boot) return;
    const latest = activeNotifications[0]?.created;
    if (latest && latest > seenNotifAt) {
      setSeenNotifAt(latest);
      try { window.localStorage.setItem("arks-notif-seen-" + boot.user.id, latest); } catch {}
    }
  }, [updatesOpen, activeNotifications, seenNotifAt, boot]);

  function showRecordedPayment(record, message, locateBatch = true) {
    const { payment, batch_id, paid_total, fee } = record;
    const updateHistory = (payments) => [payment, ...payments.filter((row) => row.id !== payment.id)];
    setAdminData((previous) => previous && ({
      ...previous,
      payments: updateHistory(previous.payments),
      payment_totals: { ...previous.payment_totals, [payment.enrollment_id]: paid_total },
    }));
    setData((previous) => previous?.enrollment?.id === payment.enrollment_id
      ? { ...previous, payments: updateHistory(previous.payments), enrollment: { ...previous.enrollment, fee } }
      : previous);
    if (locateBatch) setPaymentBatch(batch_id);
    setLocatedPayment({ ...record, message });
    setModal(null);
  }

  async function retryWorkspace() {
    setError("");
    const setLoadError = adminMode ? setAdminLoadError : setCampusLoadError;
    setLoadError("");
    try {
      if (adminMode) setAdminData(await api("admin/data"));
      else if (batchId) setData(await api("campus?batch=" + encodeURIComponent(batchId)));
      else await init();
    } catch (e) {
      setLoadError(e.message);
    }
  }

  useEffect(() => {
    init();
    if ("serviceWorker" in navigator)
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    const fn = (e) => {
      e.preventDefault();
      setInstall(e);
    };
    function onInstalled() {
      setAppInstalled(true);
      setInstall(null);
      setModal((current) => current?.type === "install_app" ? null : current);
    }
    window.addEventListener("beforeinstallprompt", fn);
    window.addEventListener("appinstalled", onInstalled);
    function openUpdates(event) {
      if (event.data?.type === "open-campus-updates" && !examRunning.current) setModal({ type: "updates" });
    }
    navigator.serviceWorker?.addEventListener("message", openUpdates);
    if (new URL(window.location.href).searchParams.get("updates") === "1") setModal({ type: "updates" });
    return () => {
      window.removeEventListener("beforeinstallprompt", fn);
      window.removeEventListener("appinstalled", onInstalled);
      navigator.serviceWorker?.removeEventListener("message", openUpdates);
    };
  }, []);

  async function installCampus() {
    if (appInstalled) return;
    if (!install) {
      setModal({ type: "install_app" });
      return;
    }
    setInstall(null);
    try {
      const choice = (await install.prompt()) ?? (await install.userChoice);
      if (choice?.outcome === "accepted") setAppInstalled(true);
    } catch {
      setModal({ type: "install_app" });
    }
  }

  useEffect(() => {
    let active = true;
    if (batchId) {
      setData(null);
      setCampusLoadError("");
      api("campus?batch=" + encodeURIComponent(batchId))
        .then((d) => {
          if (active) setData(d);
        })
        .catch((e) => {
          if (active) setCampusLoadError(e.message);
        });
    }
    return () => {
      active = false;
    };
  }, [batchId]);

  useEffect(() => {
    if (!adminMode) return;
    let active = true;
    setAdminLoadError("");
    api("admin/data")
      .then((result) => { if (active) setAdminData(result); })
      .catch((e) => { if (active) setAdminLoadError(e.message); });
    return () => { active = false; };
  }, [adminMode]);

  async function act(fn, msg) {
    setBusy(true);
    try {
      await fn();
      await refresh();
      if (msg) toast(msg);
      return true;
    } catch (e) {
      toast(e.message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  function applyLocation(location) {
    if (location.adminTab !== adminTab) {
      setResourceSelection([]);
      if (location.adminTab === "projects" || adminTab === "projects") {
        setContentDayFilter("all");
        setContentFormatFilter("all");
        setContentStatusFilter("all");
      }
    }
    setPage(location.page);
    setAdminMode(location.adminMode);
    setAdminTab(location.adminTab);
    setWorkspaceId(location.workspaceId);
    setMobile(false);
    setSearch("");
  }

  function move(location) {
    if (location.page === page && location.adminMode === adminMode && location.adminTab === adminTab && location.workspaceId === workspaceId) {
      setMobile(false);
      return;
    }
    const account = campusAccount.current;
    window.history.replaceState({ campus: { page, adminMode, adminTab, workspaceId }, position: navPosition.current, account }, "");
    navPosition.current += 1;
    window.history.pushState({ campus: location, position: navPosition.current, account }, "");
    setNavDepth(navPosition.current);
    applyLocation(location);
  }

  function navigate(p) {
    move({ page: p, adminMode: false, adminTab, workspaceId });
  }

  function navigateAdmin(tab, workspace) {
    const current = ADMIN_WORKSPACES.find((w) => w.id === workspaceId);
    const next = workspace || (current?.tabs.includes(tab) ? current.id : ADMIN_WORKSPACES.find((w) => w.tabs.includes(tab))?.id) || "overview";
    move({ page: "dashboard", adminMode: true, adminTab: tab, workspaceId: next });
  }

  useEffect(() => {
    function back(event) {
      if (!event.state?.campus || event.state.account !== campusAccount.current) return;
      navPosition.current = event.state.position;
      setNavDepth(navPosition.current);
      setModal(null);
      applyLocation(event.state.campus);
    }
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, []);

  function download(name, content, type = "text/plain") {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([content], { type }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  function openResource(c) {
    setModal({ type: "resource", item: c });
  }

  function assessmentSetupIssue(fullscreen) {
    if (document.hidden || !document.hasFocus())
      return "Return to the assessment window and check fullscreen again.";
    if (fullscreen && !document.fullscreenElement)
      return "Fullscreen closed during setup. Return to this window and try again.";
    return "";
  }

  function leaveAssessmentFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  }

  async function prepareAssessment() {
    if (examStarting.current) return;
    examStarting.current = true;
    setBusy(true);
    const setup = modal.setup || {};
    const fullscreen = typeof document.documentElement.requestFullscreen === "function";
    let issue = "";
    try {
      if (fullscreen && !document.fullscreenElement)
        await document.documentElement.requestFullscreen();
      issue = assessmentSetupIssue(fullscreen);
    } catch {
      issue = "Your browser or device blocked fullscreen. Try again in your approved browser, or ask your trainer for help.";
    } finally {
      setModal((current) => current === modal
        ? { ...current, setup: { ...setup, fullscreen, ready: !issue, issue } }
        : current);
      examStarting.current = false;
      setBusy(false);
    }
  }

  async function startAssessment(test, setup) {
    if (examStarting.current) return;
    const studentExam = !isStaffRole(boot.user.role);
    if (studentExam && !setup?.ready) return;
    const issue = studentExam ? assessmentSetupIssue(setup.fullscreen) : "";
    if (issue) {
      setModal({ type: "assessment-start", item: test, setup: { ...setup, ready: false, issue } });
      return;
    }
    examStarting.current = true;
    setBusy(true);
    const session = studentExam ? setup.session || crypto.randomUUID() : null;
    try {
      const attempt = await api("tests/start", { test_id: test.id, batch_id: batchId, session });
      const startIssue = studentExam ? assessmentSetupIssue(setup.fullscreen) : "";
      if (startIssue) {
        setModal({ type: "assessment-start", item: test, setup: {
          ...setup, session, ready: false,
          issue: startIssue + " Return promptly to continue the same timed session.",
        } });
        return;
      }
      if (studentExam) examRunning.current = { ...attempt, fullscreen: setup.fullscreen };
      setModal({ type: "quiz", test: attempt });
    } catch (e) {
      if (studentExam) {
        leaveAssessmentFullscreen();
        setModal({ type: "assessment-start", item: test, setup: { ...setup, session, ready: false, issue: e.message } });
      } else toast(e.message);
      await refresh().catch(() => {});
    } finally {
      examStarting.current = false;
      setBusy(false);
    }
  }

  function endAssessment() {
    examRunning.current = null;
    leaveAssessmentFullscreen();
  }

  async function interruptAssessment(reason) {
    const running = examRunning.current;
    if (!running) return;
    endAssessment();
    const messages = {
      hidden: "The assessment was hidden or the app was minimized.",
      blur: "Focus moved away from the assessment.",
      fullscreen: "Full-screen mode was exited.",
      closed: "The assessment page was closed or reloaded.",
      navigation: "You left the assessment.",
      connection: "The assessment lost its connection.",
    };
    const interruptionText = messages[reason] || messages.closed;
    const payload = JSON.stringify({ attempt_id: running.id, session: running.session, reason });
    setExamNotice(interruptionText);
    if (reason === "closed") {
      setModal(null);
    } else {
      setModal({
        type: "request-retry",
        item: {
          id: running.id,
          title: running.title,
          interruption: interruptionText,
        },
      });
    }
    try {
      await fetch(campusUrl("/api/tests/interrupt"), {
        method: "POST", credentials: "same-origin", keepalive: true,
        headers: { "Content-Type": "application/json" }, body: payload,
      });
      if (reason !== "closed") await refresh();
    } catch {
      // The server expires the session if the close request cannot be delivered.
    }
  }

  useEffect(() => {
    if (modal?.type !== "quiz" || !modal.test.session) return;
    const visibility = () => { if (document.hidden) interruptAssessment("hidden"); };
    let focusCheck;
    const focus = () => clearTimeout(focusCheck);
    const blur = () => {
      focus();
      focusCheck = setTimeout(() => {
        if (!document.hasFocus()) interruptAssessment(document.hidden ? "hidden" : "blur");
      }, 500);
    };
    const fullscreen = () => { if (examRunning.current?.fullscreen && !document.fullscreenElement) interruptAssessment("fullscreen"); };
    const close = () => interruptAssessment("closed");
    const back = () => interruptAssessment("navigation");
    document.addEventListener("visibilitychange", visibility);
    document.addEventListener("fullscreenchange", fullscreen);
    window.addEventListener("blur", blur);
    window.addEventListener("focus", focus);
    window.addEventListener("pagehide", close);
    window.addEventListener("popstate", back);
    const heartbeat = setInterval(() => {
      if (examRunning.current && navigator.onLine !== false) api("tests/heartbeat", {
        attempt_id: modal.test.id, session: modal.test.session,
      }).catch(() => interruptAssessment("connection"));
    }, 10_000);
    return () => {
      clearInterval(heartbeat);
      focus();
      document.removeEventListener("visibilitychange", visibility);
      document.removeEventListener("fullscreenchange", fullscreen);
      window.removeEventListener("blur", blur);
      window.removeEventListener("focus", focus);
      window.removeEventListener("pagehide", close);
      window.removeEventListener("popstate", back);
    };
  }, [modal?.type, modal?.test?.id]);

  const done = new Set(data?.completions.map((c) => c.content_id) || []),
    trackable =
      data?.content.filter((c) =>
        ["notes", "slides", "recording", "guide", "lab", "image"].includes(
          c.kind,
        ),
      ) || [],
    completed = trackable.filter((c) => done.has(c.id)).length,
    percent = trackable.length
      ? Math.round((completed / trackable.length) * 100)
      : 0;
  const sessions =
      data?.content
        .filter((c) => c.kind === "live")
        .sort((a, b) => a.starts_at.localeCompare(b.starts_at)) || [],
    upcoming = sessions.filter(
      (s) =>
        s.session_status !== "cancelled" &&
        new Date(s.starts_at).getTime() + s.duration * 60000 > Date.now(),
    ),
    tests = data?.tests || [],
    results =
      data?.attempts.filter(
        (a) =>
          a.submitted && (!a.grading_status || a.grading_status === "complete"),
      ) || [],
    average = results.length
      ? Math.round(
          (results.reduce(
            (s, a) =>
              s + ((Number(a.score) || 0) / (Number(a.total) || 100)) * 100,
            0,
          ) /
            results.length) *
            10,
        ) / 10
      : 0;

  if (loginRequired)
    return (
      <>
        <Login
          installApp={appInstalled ? null : installCampus}
          onLogin={() => {
            firstLogin.current = true;
            init();
          }}
        />
        {modal?.type === "install_app" && (
          <Modal title="Install the campus app" close={() => setModal(null)}>
            <InstallInstructions />
          </Modal>
        )}
      </>
    );

  if (openingCampus) return null;
  if (!boot)
    return (
      <div className="loading-page">
        <img src="/icon.svg?v=2" width="76" height="66" alt="Arks Global Asia" />
        <p role="alert">{error}</p>
        <button className="button" onClick={() => setLoginRequired(true)}>Sign in to your campus</button>
        <button onClick={init}>Retry</button>
      </div>
    );

  const activeWorkspace =
    ADMIN_WORKSPACES.find((w) => w.id === workspaceId) ||
    ADMIN_WORKSPACES[0];

  function ResourceCard({ c }) {
    const fmt = detectResourceFormat(c);
    if (c.kind === "recording")
      return (
        <article className="resource-card recording">
          <div className="resource-art">
            <span className="resource-type">Recording</span>
            {fmt.label && fmt.id !== "recording" && (
              <span
                className={"badge " + (fmt.tone || "")}
                style={{ position: "relative", zIndex: 2, marginLeft: "6px" }}
              >
                {fmt.label}
              </span>
            )}
            <div className="art-symbol">
              <Play />
            </div>
            <span className="art-label">ARKS / LEARN</span>
          </div>
          <div className="resource-body">
            <div className="row between" style={{ borderTop: 0, paddingTop: 0, marginBottom: "4px" }}>
              <small>{c.topic}</small>
              <Badge tone={fmt.tone}>{fmt.label}</Badge>
            </div>
            <h3>{c.title}</h3>
          <ResourceTime item={c} />
            <p className="card-brief">
              {c.body || "Revisit this class at your own pace."}
            </p>
            <div className="row gap wrap">
              {c.url ? (
                <a
                  className="button"
                  href={c.url}
                  target="_blank"
                  rel="noreferrer"
                >
                  <Play size={15} /> Play recording
                </a>
              ) : (
                <span>Recording link pending</span>
              )}
              <button className="text-btn" onClick={() => openResource(c)}>
                {done.has(c.id)
                  ? "Completed · details"
                  : "Details & completion"}
              </button>
            </div>
          </div>
        </article>
      );
    return (
      <button
        className={"resource-card " + c.kind}
        onClick={() => openResource(c)}
      >
        <div className="resource-art">
          <span className="resource-type">
            {kindName[c.kind] || c.kind}
          </span>
          {fmt.label &&
            fmt.label.toLowerCase() !==
              String(kindName[c.kind] || c.kind).toLowerCase() && (
              <span
                className={"badge " + (fmt.tone || "")}
                style={{ position: "relative", zIndex: 2, marginLeft: "6px" }}
              >
                {fmt.label}
              </span>
            )}
          <div className="art-symbol">
            {c.kind === "slides" ? (
              <Layers />
            ) : c.kind === "recording" ? (
              <Play />
            ) : c.kind === "lab" ? (
              <Terminal />
            ) : (
              <FileText />
            )}
          </div>
          <span className="art-label">ARKS / LEARN</span>
        </div>
        <div className="resource-body">
          <small>{c.topic}</small>
          <h3>{c.title}</h3>
          <ResourceTime item={c} />
          <div className="row between">
            <span>
              {c.kind === "lab"
                ? "Hands-on practice"
                : c.kind === "image"
                  ? "View diagram"
                  : c.kind === "project" && projectAssetKind(c) === "zip"
                    ? "Get the source code"
                  : "Open resource"}{" "}
              <ArrowUpRight size={13} />
            </span>
            {done.has(c.id) && <CheckCircle2 size={17} className="green" />}
          </div>
        </div>
      </button>
    );
  }

  function SessionCard({ s }) {
    const live =
      Date.now() >= new Date(s.starts_at).getTime() &&
      Date.now() < new Date(s.starts_at).getTime() + s.duration * 60000;
    return (
      <div className="session-row">
        <div className="date-tile">
          <span>
            {s.starts_at
              ? new Date(s.starts_at).toLocaleDateString("en", {
                  month: "short", timeZone: batch.timezone,
                })
              : "TBD"}
          </span>
          <b>{s.starts_at ? new Date(s.starts_at).toLocaleDateString("en", { day: "numeric", timeZone: batch.timezone }) : "—"}</b>
        </div>
        <div className="grow">
          <Badge tone={live ? "green" : ""}>
            {s.session_status === "cancelled"
              ? "Cancelled"
              : s.session_status === "completed"
                ? "Completed"
                : live
                  ? "Happening now"
                  : s.topic}
          </Badge>
          <h3>{s.title}</h3>
          <p>
            {s.starts_at
              ? new Date(s.starts_at).toLocaleTimeString("en", {
                  hour: "2-digit",
                  minute: "2-digit",
                  timeZone: batch.timezone,
                }) +
                " · " +
                batch.timezone
              : "Schedule to be announced"}{" "}
            · {s.duration} min
          </p>
        </div>
        {s.session_status === "cancelled" ? (
          <Badge>Class cancelled</Badge>
        ) : s.url ? (
          <a
            className="button secondary"
            href={s.url}
            target="_blank"
            rel="noreferrer"
          >
            Join session <ArrowUpRight size={15} />
          </a>
        ) : (
          <Badge>Link pending</Badge>
        )}
        <button
          className="icon-btn"
          disabled={s.session_status === "cancelled"}
          aria-label="Download calendar event"
          onClick={() => {
            const fmt = (s) =>
              new Date(s).toISOString().replace(/[-:]/g, "").split(".")[0] +
              "Z";
            if (!s.starts_at)
              return toast("This session is not scheduled yet.");
            download(
              "arks-session.ics",
              `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//ARKS//Campus//EN\r\nBEGIN:VEVENT\r\nUID:${s.id}@arks\r\nDTSTAMP:${fmt(new Date())}\r\nDTSTART:${fmt(s.starts_at)}\r\nDTEND:${fmt(new Date(new Date(s.starts_at).getTime() + s.duration * 60000))}\r\nSUMMARY:${s.title.replace(/[\r\n,;]/g, " ")}\r\nURL:${s.url}\r\nEND:VEVENT\r\nEND:VCALENDAR`,
              "text/calendar",
            );
          }}
        >
          <CalendarDays size={18} />
        </button>
      </div>
    );
  }

  function TestCards({ list = tests }) {
    return (
      <div className="test-grid">
        {list.map((t) => {
          const r = data.attempts.filter(
            (a) => a.test_id === t.id && a.submitted,
          );
          const attempt = data.attempts.find((a) => a.test_id === t.id && !a.submitted);
          const blocked = Boolean(attempt?.interruption && attempt.retry_status !== "approved");
          return (
            <div className="panel test-card" key={t.id}>
              <div className="row between">
                <Badge
                  tone={
                    t.kind === "daily"
                      ? "green"
                      : t.kind === "weekly"
                        ? "blue"
                        : "purple"
                  }
                >
                  {t.kind} test
                </Badge>
                {t.locked ? <Lock size={17} /> : <ClipboardCheck size={19} />}
              </div>
              <h3>{t.title}</h3>
              {t.published_at && <small>Published {timestamp(t.published_at)}</small>}
              {r[0]?.submitted && <div><small>Submitted {timestamp(r[0].submitted)}</small></div>}
              <p>{t.duration} minutes · 100 points · One attempt</p>
              {blocked && <p role="status">Attempt blocked. {attempt.interruption}{attempt.retry_status === "denied" ? " Your retry request was declined." : ""}</p>}
              <div className="test-bottom">
                {r.length > 0 ? (
                  <button
                    className="text-btn"
                    onClick={() => viewResult(r[0].id)}
                  >
                    {r[0].grading_status !== "complete"
                      ? "Grading / feedback pending"
                      : `${r[0].score} / ${r[0].total || 100} pts`}{" "}
                    ↗
                  </button>
                ) : (
                  <span className="muted">
                    {t.locked ? "Available after class" : "Ready when you are"}
                  </span>
                )}
                {r[0] && <Button secondary onClick={() => viewResult(r[0].id, "performance")}>Performance</Button>}
                {blocked ? (
                  <Button secondary disabled={busy || attempt.retry_status === "pending"}
                    onClick={() => setModal({ type: "request-retry", item: attempt })}>
                    {attempt.retry_status === "pending" ? "Retry under review" : "Request a retry"}
                  </Button>
                ) : (
                  <Button secondary disabled={t.locked || busy || r.length >= 1 || data.assessment_schema_ready === false}
                    onClick={() => isStaffRole(boot.user.role) ? startAssessment(t) : setModal({ type: "assessment-start", item: t })}>
                    {t.locked ? "Locked" : r.length ? "Submitted" : attempt?.retry_status === "approved" ? "Start approved retry" : "Start test"}
                    <ArrowRight size={15} />
                  </Button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    );
  }

  async function viewResult(id, type = "result") {
    await act(async () => setModal({ type, result: await api(type === "performance" ? "performance/" + id : "results/" + id) }));
  }

  function Report() {
    const body = [
      `Arks Global Asia Institutes — Completion Report`,
      `Student: ${boot.user.name}`,
      `Course: ${course?.title}`,
      `Batch: ${batch?.name}`,
      `Generated: ${new Date().toISOString()}`,
      `Resources completed: ${completed}/${trackable.length} (${percent}%)`,
      `Tests submitted: ${results.length}`,
      `Average assessment points: ${average} / 100 pts`,
      "",
      ...trackable.map(
        (c) => `${done.has(c.id) ? "Completed" : "Pending"} | ${c.title}`,
      ),
      "",
      ...results.map(
        (a) =>
          `${tests.find((t) => t.id === a.test_id)?.title || "Assessment"} | ${a.score} / ${a.total || 100} pts | ${date(a.submitted)}`,
      ),
    ].join("\n");
    download("arks-completion-report.txt", body);
  }

  function Overview() {
    const next = trackable.find((c) => !done.has(c.id));
    return (
      <>
        <div className="welcome">
          <div>
            <div className="eyebrow">YOUR LEARNING SPACE</div>
            <h1>
              Welcome back, {boot.user.name.split(" ")[0]}
              <span className="welcome-dot">.</span>
            </h1>
            <p>A little progress, every day. Let’s build what’s next.</p>
          </div>
          <span className="today">
            <CalendarDays size={16} />
            {date(new Date())}
          </span>
        </div>
        <section className="hero">
          <div className="hero-copy">
            <div className="hero-label">
              <span className="live-dot" /> YOUR NEXT CHAPTER STARTS HERE
            </div>
            <h2>
              Learn it. Build it.
              <br />
              <span>Make it happen.</span>
            </h2>
            <p>
              Your DevOps journey, all in one place.
              <br />
              Turn today’s learning into tomorrow’s possibilities.
            </p>
            <Button
              onClick={() =>
                next ? openResource(next) : navigate("resources")
              }
            >
              Continue learning <ArrowRight size={17} />
            </Button>
          </div>
          <div className="hero-visual" aria-hidden="true">
            <div className="orb orb-one" />
            <div className="orb orb-two" />
            <div className="orbit-ring" />
            <div className="pipeline-card card-code">
              <div className="tiny-dots">
                <i />
                <i />
                <i />
              </div>
              <span>
                <b>~/</b> your-next-chapter
              </span>
              <code>
                <em>$</em> git commit -m
                <br /> <strong>"keep growing"</strong>
                <br />
                <span className="code-success">✓ progress saved</span>
              </code>
            </div>
            <div className="float-pill">
              <span className="pill-check">
                <Check size={14} />
              </span>{" "}
              Build successful
            </div>
            <div className="pipeline-node node-git">
              <GitBranch size={23} />
            </div>
            <div className="pipeline-node node-box">
              <Box size={25} />
            </div>
            <div className="pipeline-node node-cloud">
              <Cloud size={25} />
            </div>
            <div className="hero-caption">COMMIT TO YOUR FUTURE</div>
          </div>
        </section>
        <section className="stats">
          <div className="stat">
            <span>
              Course completion{" "}
              <span className="stat-icon blue">
                <ChartNoAxesCombined size={17} />
              </span>
            </span>
            <div>
              <b>
                {percent}
                <small>%</small>
              </b>
              <span>
                {completed} of {trackable.length} resources
              </span>
            </div>
            <div className="progress-track">
              <i style={{ width: percent + "%" }} />
            </div>
          </div>
          <div className="stat">
            <span>
              Practice labs{" "}
              <span className="stat-icon purple">
                <FlaskConical size={17} />
              </span>
            </span>
            <div>
              <b>
                {
                  data.content.filter((c) => c.kind === "lab" && done.has(c.id))
                    .length
                }
                <small>
                  {" "}
                  / {data.content.filter((c) => c.kind === "lab").length}
                </small>
              </b>
              <span>Accepted submissions</span>
            </div>
            <small className="stat-note">Build confidence with practice</small>
          </div>
          <div className="stat">
            <span>
              Assessment points{" "}
              <span className="stat-icon green">
                <ClipboardCheck size={17} />
              </span>
            </span>
            <div>
              <b>
                {results.length ? average : "—"}
                <small>{results.length ? " / 100 pts" : ""}</small>
              </b>
              <span>{results.length} tests completed</span>
            </div>
            <small className="stat-note">Your knowledge, put to work</small>
          </div>
          <div className="stat">
            <span>
              Topics covered{" "}
              <span className="stat-icon amber">
                <BookOpen size={17} />
              </span>
            </span>
            <div>
              <b>
                {Math.min(batch.covered, syllabus.length)}
                <small> / {syllabus.length}</small>
              </b>
              <span>In your classroom</span>
            </div>
            <small className="stat-note">One step closer to your goals</small>
          </div>
        </section>
        <div className="dashboard-grid">
          <section className="panel course-panel">
            <div className="section-heading">
              <h2>Your learning journey</h2>
              <button onClick={() => navigate("progress")} className="text-btn">
                View roadmap <ArrowUpRight size={14} />
              </button>
            </div>
            <div className="row gap">
              <div className="course-icon">
                <Terminal size={26} />
              </div>
              <div>
                <Badge tone="blue">ENROLLED COURSE</Badge>
                <h3>{course.title}</h3>
                <p>{batch.name}</p>
              </div>
            </div>
            <div className="course-progress">
              <span>Keep moving forward</span>
              <b>{percent}% complete</b>
            </div>
            <div className="progress-track">
              <i style={{ width: percent + "%" }} />
            </div>
            <div className="journey-steps">
              {syllabus.slice(0, 4).map((s, i) => (
                <div
                  key={s.title}
                  className={i < batch.covered ? "covered" : ""}
                >
                  <span>
                    {i < batch.covered ? (
                      <Check size={13} />
                    ) : (
                      String(i + 1).padStart(2, "0")
                    )}
                  </span>
                  <small>{s.title}</small>
                </div>
              ))}
            </div>
            <div className="course-footer">
              <span>
                <span className="small-dot" /> {syllabus.length} topics ·
                Hands-on learning
              </span>
              <button
                className="text-btn"
                onClick={() => navigate("resources")}
              >
                Explore course <ArrowRight size={15} />
              </button>
            </div>
          </section>
          <section className="panel next-session">
            <div className="section-heading">
              <h2>Up next</h2>
              <Badge tone="green">LIVE CLASSROOM</Badge>
            </div>
            {upcoming.length ? (
              <>
                <div className="session-illustration">
                  <Video size={32} />
                  <span>See you in class.</span>
                </div>
                <h3>{upcoming[0].title}</h3>
                <p>
                  {date(upcoming[0].starts_at)} · {upcoming[0].duration} min
                </p>
                <Button secondary onClick={() => navigate("live")}>
                  View session <ArrowRight size={15} />
                </Button>
              </>
            ) : (
              <>
                <div className="session-illustration">
                  <Video size={32} />
                  <span>Great things are ahead.</span>
                </div>
                <h3>Your next class is on its way</h3>
                <p>
                  New sessions will appear here as soon as your instructor
                  schedules them.
                </p>
                <button className="text-btn" onClick={() => navigate("live")}>
                  View classroom <ArrowRight size={15} />
                </button>
              </>
            )}
          </section>
        </div>
        <div className="section-heading">
          <div>
            <h2>Pick up something new</h2>
            <p>Your notes, presentations, diagrams and guides, together.</p>
          </div>
          <button className="text-btn" onClick={() => navigate("resources")}>
            Browse library <ArrowRight size={15} />
          </button>
        </div>
        <div className="resource-grid">
          {data.content
            .filter((c) =>
              ["notes", "slides", "guide", "image"].includes(c.kind),
            )
            .slice(0, 3)
            .map((c) => (
              <ResourceCard key={c.id} c={c} />
            ))}
        </div>
        <div className="bottom-note">
          <span className="small-dot" /> A space to learn. The confidence to
          build.
        </div>
      </>
    );
  }

  function Resources({ kind }) {
    const projects = kind === "project";
    const kinds = kind ? [kind] : Object.keys(libraryFolders);
    const locationKey = batch.id + "/" + (kind || "library");
    const { day: dayFilter = "all", category } = resourceLocations[locationKey] || {};
    const openFolder = (day, category) =>
      setResourceLocations((locations) => ({ ...locations, [locationKey]: { day, category } }));
    const dayTitle = `Day ${dayFilter}`;
    const folderTitle = category && libraryFolders[category];
    const resources = data.content.filter((c) => {
      const isProject = c.kind === "project" || (numberedProject(c.title) && projectAssetKind(c));
      return projects ? isProject : !isProject && kinds.includes(c.kind);
    });
    const dayItems = resources.filter(
      (c) =>
        (dayFilter === "all" || String(c.topic_order) === dayFilter) &&
        (!search ||
          (c.title + " " + c.topic + " " + c.body)
            .toLowerCase()
            .includes(search.toLowerCase())),
    );
    const items = category ? dayItems.filter((c) => c.kind === category) : dayItems;
    return (
      <>
        <PageHeading
          title={
            kind === "recording"
              ? "Your classroom, on replay"
              : kind === "lab"
                ? "Learn by doing"
                : kind === "project"
                  ? "Real-world projects"
                  : "Learning library"
          }
          subtitle={
            kind === "lab"
              ? "Turn concepts into practical skills. Submit your work and get feedback."
              : kind === "recording"
                ? "Revisit a concept, catch up on a class, or learn at your own pace."
                : kind === "project"
                  ? "Find the source code ZIP and the setup guide or challenge PDF for each project."
                  : "Choose a class day, then open a resource folder."
          }
        />
        <div className="filter-bar">
          {!projects && <ClassroomDayFilter items={resources} value={dayFilter} onChange={openFolder} />}
          <span className="muted">
            {items.length} {items.length === 1 ? "resource" : "resources"}
          </span>
        </div>
        {dayFilter !== "all" && (
          <div className="resource-day-heading row between wrap gap">
            <h2>{dayTitle}{folderTitle && ` › ${folderTitle}`}</h2>
            <Button secondary onClick={() => openFolder(folderTitle ? dayFilter : "all")}>
              {folderTitle ? `← Back to ${dayTitle} folders` : "← Back to day folders"}
            </Button>
          </div>
        )}
        {items.length ? projects ? groupProjectMaterials(items).map(([title, files]) => (
          <section key={title} className="project-group" aria-label={title}>
            <h2>{title}</h2>
            <div className="resource-grid">
              {files.map((c) => <ResourceCard key={c.id} c={{ ...c, kind: "project" }} />)}
            </div>
          </section>
        )) : dayFilter === "all" ? (
          <div className="day-folder-grid">
            {groupByClassDay(items).map(([day, entries]) => (
              <ResourceFolder key={day} title={`Day ${day}`} count={entries.length}
                onClick={() => openFolder(String(day))} />
            ))}
          </div>
        ) : !kind && !category ? (
          <section className="day-folder-grid" aria-label={`${dayTitle} folders`}>
            {Object.entries(libraryFolders).map(([type, title]) => {
              const count = dayItems.filter((c) => c.kind === type).length;
              return count > 0 && (
                <ResourceFolder key={type} title={title} count={count}
                  onClick={() => openFolder(dayFilter, type)} />
              );
            })}
          </section>
        ) : (
          <section className="resource-grid" aria-label={folderTitle ? `${dayTitle} ${folderTitle}` : `${dayTitle} resources`}>
            {items.map((c) => <ResourceCard key={c.id} c={c} />)}
          </section>
        ) : (
          <Empty
            title={
              kind === "recording"
                ? "The replay library is ready for your classes"
                : "No resources here yet"
            }
            body={
              kind === "recording"
                ? "Your instructor can add a recording link after each live session."
                : "Published course materials will appear here."
            }
          />
        )}
      </>
    );
  }

  function PageHeading({ title, subtitle, action }) {
    return (
      <div className="page-heading">
        <div>
          <div className="eyebrow">
            {adminMode ? "CAMPUS MANAGEMENT" : "ARKS CAMPUS"}
          </div>
          <h1>{title}</h1>
          <p>{subtitle}</p>
        </div>
        {action}
      </div>
    );
  }

  function Progress() {
    return (
      <>
        <PageHeading
          title="Look how far you can go."
          subtitle="A clear picture of your learning, practice and results."
          action={
            <Button secondary onClick={Report}>
              <Download size={16} /> Download report
            </Button>
          }
        />
        <div className="progress-overview panel">
          <div
            className="progress-ring"
            style={{ "--progress": percent * 3.6 + "deg" }}
          >
            <div>
              <b>{percent}%</b>
              <span>complete</span>
            </div>
          </div>
          <div>
            <h2>{course.title}</h2>
            <p>
              {completed} of {trackable.length} resources completed ·{" "}
              {results.length} assessments submitted
            </p>
            <Badge tone="green">{batch.name}</Badge>
          </div>
        </div>
        <div className="two-col">
          <Roadmap batch={batch} course={course} data={data} />
          <section className="panel">
            <h2>Assessment results</h2>
            {results.length ? (
              results.map((a) => (
                <button
                  className="result-row"
                  key={a.id}
                  onClick={() => viewResult(a.id)}
                >
                  <div>
                    <h3>
                      {tests.find((t) => t.id === a.test_id)?.title ||
                        "Assessment"}
                    </h3>
                    <small>{date(a.submitted)}</small>
                  </div>
                  <b>
                    {a.score} / {a.total || 100} pts{" "}
                    <ChevronRight size={16} />
                  </b>
                </button>
              ))
            ) : (
              <Empty
                title="Your first milestone awaits"
                body="Complete an assessment to see your results here."
                action={
                  <Button secondary onClick={() => navigate("tests")}>
                    Explore assessments
                  </Button>
                }
              />
            )}
          </section>
        </div>
      </>
    );
  }

  function Fees() {
    const paid = data.payments.reduce((s, p) => s + Number(p.amount), 0),
      total = data.enrollment?.fee || 0;
    return (
      <>
        <PageHeading
          title="Your course, at a glance"
          subtitle="Enrollment details and a transparent record of your fees."
        />
        <div className="two-col">
          <section className="panel">
            <Badge tone="blue">YOUR ENROLLMENT</Badge>
            <h2>{course.title}</h2>
            <p>{course.description}</p>
            <dl>
              <dt>Batch</dt>
              <dd>{batch.name}</dd>
              <dt>Duration</dt>
              <dd>
                {date(batch.start_date)} — {date(batch.end_date)}
              </dd>
              <dt>Timezone</dt>
              <dd>{batch.timezone}</dd>
              <dt>Status</dt>
              <dd>
                <Badge tone="green">{batch.status}</Badge>
              </dd>
            </dl>
          </section>
          <section className="panel">
            <div className="section-heading">
              <h2>Fee summary</h2>
              <Badge tone="green">
                {total - paid > 0 ? "In progress" : "Up to date"}
              </Badge>
            </div>
            <div className="fee-total">
              {money(paid, course.currency)}{" "}
              <small>paid of {money(total, course.currency)}</small>
            </div>
            <div className="progress-track">
              <i
                style={{ width: (total ? (paid / total) * 100 : 100) + "%" }}
              />
            </div>
            <dl>
              <dt>Total course fee</dt>
              <dd>{money(total, course.currency)}</dd>
              <dt>Amount paid</dt>
              <dd className="green">{money(paid, course.currency)}</dd>
              <dt>Remaining balance</dt>
              <dd>{money(total - paid, course.currency)}</dd>
            </dl>
            <p className="help-note">
              Payments are recorded by your administrator. Contact support to
              confirm a payment or ask about your balance.
            </p>
            <button className="text-btn" onClick={() => navigate("tickets")}>
              Ask about fees <ArrowUpRight size={14} />
            </button>
          </section>
        </div>
      </>
    );
  }

  function Tickets() {
    const [replyBody, setReplyBody] = useState({});
    return (
      <>
        <PageHeading
          title="You don’t have to figure it out alone."
          subtitle="Ask a question, share a concern, or get help with your learning."
          action={
            <Button onClick={() => setModal({ type: "ticket" })}>
              <Plus size={16} /> New query
            </Button>
          }
        />
        <SupportLinks batch={batch} />
        {data.tickets.length ? (
          data.tickets.map((t) => {
            let thread = [];
            try {
              thread = JSON.parse(t.messages || "[]");
            } catch {}
            return (
              <section className="panel ticket-card" key={t.id}>
                <div className="row between">
                  <div className="row gap">
                    <Badge tone={t.status === "resolved" ? "green" : "amber"}>
                      {t.status}
                    </Badge>
                    {t.category && <Badge tone="blue">{t.category}</Badge>}
                  </div>
                  <small>{date(t.created)}</small>
                </div>
                <h2>{t.subject}</h2>
                {thread.length > 0 ? (
                  <div className="ticket-thread">
                    {thread.map((m) => (
                      <div
                        key={m.id || m.created}
                        className={
                          isStaffRole(m.role) ? "reply" : "ticket-message"
                        }
                      >
                        <b>
                          {isStaffRole(m.role)
                            ? `${m.author_name || "Instructor"} (${m.role})`
                            : m.author_name || "You"}{" "}
                          · <small>{date(m.created)}</small>
                        </b>
                        <p className="prewrap">{m.body}</p>
                      </div>
                    ))}
                  </div>
                ) : (
                  <>
                    <p className="prewrap">{t.body}</p>
                    {t.reply && (
                      <div className="reply">
                        <b>From your support team</b>
                        <p className="prewrap">{t.reply}</p>
                      </div>
                    )}
                  </>
                )}
                <form
                  className="row gap"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const msg = (replyBody[t.id] || "").trim();
                    if (!msg) return;
                    act(async () => {
                      await api("tickets", {
                        ticket_id: t.id,
                        body: msg,
                      });
                      setReplyBody({ ...replyBody, [t.id]: "" });
                    }, "Follow-up message sent.");
                  }}
                >
                  <input
                    value={replyBody[t.id] || ""}
                    onChange={(e) =>
                      setReplyBody({ ...replyBody, [t.id]: e.target.value })
                    }
                    placeholder="Add a follow-up message…"
                  />
                  <Button secondary type="submit" disabled={busy}>
                    Reply
                  </Button>
                </form>
              </section>
            );
          })
        ) : (
          <Empty
            title="A little help goes a long way"
            body="Your questions and replies from the team will stay together here."
            action={
              <Button onClick={() => setModal({ type: "ticket" })}>
                Start a conversation <ArrowRight size={16} />
              </Button>
            }
          />
        )}
      </>
    );
  }

  function Content() {
    if (adminMode) return Admin();
    if (!batchId) {
      const pending = boot.pending_group_batches || [];
      return (
        <Empty
          title={pending.length ? "Your enrollment is recorded" : "No batch enrollment for this account"}
          body={
            <>
              Signed in as <strong>{boot.user.email}</strong>.{" "}
              {pending.length
                ? `Group access is still required for ${pending.map((batch) => batch.name).join(", ")}. Ask your administrator to check the batch group for this email, then check again.`
                : "Use the Google account listed on your enrollment, or ask your administrator to enroll this address."}
            </>
          }
          action={
            <div className="row gap wrap">
              <Button onClick={init}>Check enrollment</Button>
              <Button secondary onClick={() => logout().catch((e) => toast(e.message))}>Switch Google account</Button>
            </div>
          }
        />
      );
    }
    if (!data && workspaceError) return null;
    if (!data)
      return (
        <div className="loading">
          <LoaderCircle className="spin" /> Loading your learning space…
        </div>
      );
    if (search)
      return (
        <>
          <PageHeading
            title={`Search results for “${search}”`}
            subtitle="Search across your current batch’s learning materials."
          />
          <div className="resource-grid">
            {data.content
              .filter(
                (c) =>
                  c.kind !== "test_link" &&
                  (c.title + " " + c.topic + " " + c.body)
                    .toLowerCase()
                    .includes(search.toLowerCase()),
              )
              .map((c) => (
                <ResourceCard key={c.id} c={c} />
              ))}
          </div>
          {!data.content.some(
            (c) =>
              c.kind !== "test_link" &&
              (c.title + " " + c.topic + " " + c.body)
                .toLowerCase()
                .includes(search.toLowerCase()),
          ) && (
            <Empty
              title="No matching resources"
              body="Try a topic such as Git or DevOps."
            />
          )}
        </>
      );
    switch (page) {
      case "dashboard":
        return <Overview />;
      case "resources":
        return <Resources />;
      case "projects":
        return <Resources kind="project" />;
      case "recording":
        return <Resources kind="recording" />;
      case "lab":
        return <Resources kind="lab" />;
      case "live":
        return (
          <>
            <PageHeading
              title="A seat in your live classroom"
              subtitle="Learn together, ask questions and build with your instructor."
            />
            {sessions.length ? (
              <section className="panel">
                {sessions.map((s) => (
                  <SessionCard key={s.id} s={s} />
                ))}
              </section>
            ) : (
              <Empty
                title="Your classroom is getting ready"
                body="Your instructor will publish session times and meeting links here."
              />
            )}
          </>
        );
      case "tests":
        return (
          <>
            <PageHeading
              title="Small checks. Lasting knowledge."
              subtitle="Daily (9:00 AM IST Mon–Sat) and Weekly assessments based on your approved classes — scored strictly in points out of 100."
            />
            <div className="admin-tabs" style={{ marginBottom: "18px" }}>
              <button
                type="button"
                className={studentTestTab === "active" ? "active" : ""}
                onClick={() => setStudentTestTab("active")}
              >
                Active Assessments ({tests.length})
              </button>
              <button
                type="button"
                className={studentTestTab === "results" ? "active" : ""}
                onClick={() => setStudentTestTab("results")}
              >
                Assessment Results (
                {data.attempts.filter((a) => a.submitted).length})
              </button>
            </div>
            {studentTestTab === "results" ? (
              <StudentAssessmentResults
                batchId={batchId}
                attemptsCount={
                  data.attempts.filter((a) => a.submitted).length
                }
                onViewResult={(id) => viewResult(id)}
                onOpenResource={(resource) => openResource(resource)}
              />
            ) : (
              <>
                <div className="info-strip">
                  <ClipboardCheck size={20} />
                  <span>
                    Each assessment is worth <b>100 points</b> and runs in
                    supervised full-screen mode. Exiting full-screen, switching
                    tabs/windows, or minimizing immediately ends the attempt and
                    requires trainer review to retry.
                  </span>
                </div>
                <Assessments
                  tests={tests}
                  attempts={data.attempts}
                  render={(list) => <TestCards list={list} />}
                />
              </>
            )}
          </>
        );
      case "progress":
        return <Progress />;
      case "fees":
        return <Fees />;
      case "tickets":
        return <Tickets />;
      case "sop":
        return (
          <>
            <PageHeading
              title="A clear path from day one"
              subtitle="Your course scope, expectations and the way we learn together."
            />
            <section className="panel prose">
              <h2>{course.title}</h2>
              <p className="prewrap">
                {JSON.parse(batch.config || "{}").overview ||
                  course.description}
              </p>
              <Roadmap batch={batch} course={course} data={data} />
            </section>
            {data.content
              .filter((c) => c.kind === "sop")
              .map((c) => (
                <section className="panel prose" key={c.id}>
                  <h2>{c.title}</h2>
                  <ResourceTime item={c} />
                  <p className="prewrap">{c.body}</p>
                  {c.url && (
                    <a href={c.url} target="_blank" rel="noreferrer">
                      Open full guide ↗
                    </a>
                  )}
                  {c.file_id && (
                    <a href={campusUrl("/api/files/" + c.file_id)}>Download document</a>
                  )}
                </section>
              ))}
          </>
        );
      default:
        return <Overview />;
    }
  }

  function Admin() {
    if (!adminData && workspaceError) return null;
    if (!adminData)
      return (
        <div className="loading">
          <LoaderCircle className="spin" /> Opening administration…
        </div>
      );
    const a = adminData;
    const isHeadAdmin = boot.user.role === "admin";
    const projectTab = adminTab === "projects";
    const resourceTab = adminTab === "content" || projectTab;
    const allTabs = [
      ["overview", "Overview"],
      ["students", "Students"],
      ["courses", "Courses"],
      ["batches", "Batches / Groups"],
      ["payments", "Fee Payment Updation"],
      ["staff", "Creating Trainer & Admins"],
      ["settings", "Batch experience"],
      ["automation", "Drive Sync & Inbox"],
      ["content", "Published Library"],
      ["projects", "Real-world projects"],
      ["schedule", "Live Sessions & Recordings"],
      ["engine", "AI Studio & 9 AM Schedule"],
      ["tests", "Assessments"],
      ["retries", "Retry Requests"],
      ["reports", "Results & Grading"],
      ["submissions", "Lab Reviews"],
      ["tickets", "Student Queries"],
      ["audit", "Activity Log"],
    ].filter(([id]) => isHeadAdmin || !["payments", "staff", "audit"].includes(id));
    const workspaceTabs = activeWorkspace.tabs
      .map((id) => allTabs.find(([tid]) => tid === id))
      .filter(Boolean);

    const labels = {
      batches: "Batches / Groups",
      invitations: "Welcome your next cohort",
      content: "Your teaching toolkit",
      projects: "Real-world projects",
      tests: "Build meaningful assessments",
      retries: "Full-Screen Disruption & Retry Requests",
      submissions: "Help every student grow",
      tickets: "Conversations that matter",
      payments: "Fee Payment Updation",
      students: "Students",
      staff: "Creating Trainer & Admins",
      courses: "Courses",
      reports: "Assessment Results, Diagnostics & Grading Center",
      audit: "Campus activity",
    };

    function name(id) {
      return a.users.find((u) => u.id === id)?.name || id;
    }
    function title(id) {
      return a.content.find((c) => c.id === id)?.title || id;
    }
    function batchName(id) {
      return a.batches.find((b) => b.id === id)?.name || id;
    }
    function edit(entity, item) {
      setModal({ type: "editor", entity, item });
    }
    function cloneCourse(courseItem) {
      setModal({
        type: "editor",
        entity: "courses",
        item: {
          title: `${courseItem.title} (Copy)`,
          description: courseItem.description,
          syllabus: courseItem.syllabus,
          currency: courseItem.currency,
          fee: courseItem.fee,
        },
      });
    }
    function removeEntity(entity, itemId, labelText) {
      act(
        () => api("admin/delete", { entity, id: itemId }),
        `Deleted ${labelText || entity}.`,
      ).then((saved) => {
        if (saved && entity === "payments" && locatedPayment?.payment.id === itemId)
          setLocatedPayment(null);
      });
    }

    function csv() {
      const escape = (v) =>
        '"' +
        String(v ?? "")
          .replace(/^[=+@-]/, "'")
          .replace(/"/g, '""') +
        '"';
      const scopedEnrollments = a.enrollments.filter((e) => {
        if (
          assessmentBatchFilter !== "all" &&
          assessmentBatchFilter !== "course_wide" &&
          e.batch_id !== assessmentBatchFilter
        )
          return false;
        if (reportStudentId !== "all" && e.user_id !== reportStudentId)
          return false;
        return true;
      });
      const rowsData = scopedEnrollments.map((e) => {
        const b = a.batches.find((b) => b.id === e.batch_id);
        const resources = a.content.filter(
          (c) =>
            c.course_id === b?.course_id &&
            (!c.batch_id || c.batch_id === b.id) &&
            c.published &&
            ["notes", "slides", "guide", "recording", "lab", "image"].includes(
              c.kind,
            ),
        );
        const learningIds = new Set(
          resources.filter((c) => c.kind !== "lab").map((c) => c.id),
        );
        const labIds = new Set(
          resources.filter((c) => c.kind === "lab").map((c) => c.id),
        );
        const doneMaterials = a.completions.filter(
          (c) =>
            c.user_id === e.user_id &&
            c.batch_id === e.batch_id &&
            learningIds.has(c.content_id),
        ).length;
        const acceptedLabs = new Set(
          a.submissions
            .filter(
              (s) =>
                s.user_id === e.user_id &&
                s.batch_id === e.batch_id &&
                s.status === "accepted" &&
                labIds.has(s.content_id),
            )
            .map((s) => s.content_id),
        ).size;
        const studentAttempts = a.attempts.filter(
          (at) =>
            at.submitted &&
            at.user_id === e.user_id &&
            at.batch_id === e.batch_id &&
            (reportTestId === "all" || at.test_id === reportTestId),
        );
        const earned =
          Math.round(
            studentAttempts.reduce((s, x) => s + (Number(x.score) || 0), 0) *
              100,
          ) / 100;
        const possible =
          Math.round(
            studentAttempts.reduce(
              (s, x) => s + (Number(x.total) || 100),
              0,
            ) * 100,
          ) / 100;
        const avgPts = studentAttempts.length
          ? Math.round(
              (studentAttempts.reduce(
                (s, x) =>
                  s + ((Number(x.score) || 0) / (Number(x.total) || 100)) * 100,
                0,
              ) /
                studentAttempts.length) *
                10,
            ) / 10
          : 0;
        return [
          name(e.user_id),
          a.users.find((u) => u.id === e.user_id)?.email || "",
          batchName(e.batch_id),
          studentAttempts.length,
          earned,
          possible,
          avgPts,
          `${acceptedLabs}/${labIds.size}`,
          `${doneMaterials}/${learningIds.size}`,
        ];
      });
      download(
        "arks-assessment-points-report.csv",
        [
          [
            "Student",
            "Email",
            "Batch",
            "Tests Taken",
            "Total Points Earned",
            "Total Points Possible",
            "Average Points (out of 100)",
            "Labs Accepted",
            "Materials Completed",
          ],
          ...rowsData,
        ]
          .map((r) => r.map(escape).join(","))
          .join("\r\n"),
        "text/csv",
      );
    }

    const pendingRetriesCount = (a.attempts || []).filter(
      (at) => at.interruption && !at.submitted && at.retry_status === "pending",
    ).length;

    const AdminSubNav = () => {
      if (workspaceTabs.length <= 1) return null;
      return (
        <div className="admin-tabs">
          {workspaceTabs.map(([id, label]) => (
            <button
              key={id}
              className={adminTab === id ? "active" : ""}
              onClick={() => navigateAdmin(id)}
            >
              {label}
              {id === "retries" && pendingRetriesCount > 0 && (
                <span
                  className="badge amber"
                  style={{ marginLeft: "6px", padding: "2px 6px" }}
                >
                  {pendingRetriesCount}
                </span>
              )}
              {id === "tests" &&
                a.tests.some((t) => !t.published && t.ai_generated) && (
                  <span className="small-dot" />
                )}
              {id === "submissions" &&
                a.submissions.some((s) => s.status === "submitted") && (
                  <span className="small-dot" />
                )}
            </button>
          ))}
        </div>
      );
    };

    const effectiveEngineBatchId =
      assessmentBatchFilter !== "all" &&
      assessmentBatchFilter !== "course_wide" &&
      a.batches.some((b) => b.id === assessmentBatchFilter)
        ? assessmentBatchFilter
        : a.batches.some((b) => b.id === batchId)
          ? batchId
          : a.batches[0]?.id || "";

    const assessmentInBatch = (test) => {
      if (assessmentBatchFilter === "all") return true;
      if (assessmentBatchFilter === "course_wide") return !test.batch_id;
      if (test.batch_id) return test.batch_id === assessmentBatchFilter;
      return a.batches.some((b) => b.id === assessmentBatchFilter && b.course_id === test.course_id);
    };

    const AssessmentBatchFilterBar = () => {
      if (
        !["engine", "tests", "retries", "reports", "submissions"].includes(
          adminTab,
        )
      )
        return null;
      const draftCount = a.tests.filter(
        (t) =>
          !t.published && assessmentInBatch(t),
      ).length;
      const scopedRetryCount = (a.attempts || []).filter(
        (at) =>
          at.interruption &&
          !at.submitted &&
          at.retry_status === "pending" &&
          (assessmentBatchFilter === "all" ||
            assessmentBatchFilter === "course_wide" ||
            at.batch_id === assessmentBatchFilter),
      ).length;
      return (
        <div
          className="row between wrap gap panel"
          style={{ padding: "12px 18px", marginBottom: "18px" }}
        >
          <div className="row gap wrap">
            <label className="row gap" style={{ fontSize: "11px", color: "#56788f" }}>
              <b>Batch Filter</b>
              <select
                aria-label={
                  adminTab === "engine"
                    ? "Select teaching batch"
                    : "Filter assessments workspace by batch"
                }
                value={
                  adminTab === "engine"
                    ? effectiveEngineBatchId
                    : assessmentBatchFilter
                }
                onChange={(e) => {
                  const next = e.target.value;
                  setAssessmentBatchFilter(next);
                  if (
                    next !== "all" &&
                    next !== "course_wide" &&
                    a.batches.some((b) => b.id === next)
                  ) {
                    setBatchId(next);
                  }
                  if (reportTestId !== "all") setReportTestId("all");
                  if (reportStudentId !== "all") setReportStudentId("all");
                  if (submissionStudentFilter !== "all")
                    setSubmissionStudentFilter("all");
                }}
                style={{
                  background: "#f6f9fb",
                  border: "1px solid #dfe8ef",
                  borderRadius: "7px",
                  padding: "7px 11px",
                  fontSize: "11px",
                  color: "#42617a",
                }}
              >
                {adminTab !== "engine" && (
                  <option value="all">All batches</option>
                )}
                {adminTab === "tests" && (
                  <option value="course_wide">
                    Course-wide (All batches)
                  </option>
                )}
                {a.batches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </label>
            {draftCount > 0 && adminTab !== "tests" && (
              <button
                type="button"
                className="badge amber"
                style={{ cursor: "pointer", padding: "6px 10px" }}
                onClick={() => {
                  setTestStatusFilter("draft");
                  navigateAdmin("tests");
                }}
              >
                {draftCount} draft assessment{draftCount > 1 ? "s" : ""} ready to
                preview &amp; publish →
              </button>
            )}
            {scopedRetryCount > 0 && adminTab !== "retries" && (
              <button
                type="button"
                className="badge amber"
                style={{ cursor: "pointer", padding: "6px 10px" }}
                onClick={() => navigateAdmin("retries")}
              >
                {scopedRetryCount} retry request
                {scopedRetryCount > 1 ? "s" : ""} awaiting review →
              </button>
            )}
          </div>
          <small className="muted">
            Shared cohort filter across AI Studio, Assessments, Retry Requests,
            Results &amp; Grading, and Lab Reviews
          </small>
        </div>
      );
    };

    if (
      [
        "batches",
        "settings",
        "schedule",
        "engine",
        "access",
        "create_group",
      ].includes(adminTab)
    )
      return (
        <>
          <AdminSubNav />
          <AssessmentBatchFilterBar />
          <AdminTools
            tab={adminTab}
            data={a}
            batchId={
              adminTab === "engine" ? effectiveEngineBatchId : batchId
            }
            user={boot.user}
            refresh={async () => {
              await init();
              await refresh();
            }}
            edit={edit}
            onNavigateTab={navigateAdmin}
            onSelectBatch={(nextBatchId) => {
              setBatchId(nextBatchId);
              if (adminTab === "engine") setAssessmentBatchFilter(nextBatchId);
            }}
          />
        </>
      );

    if (adminTab === "automation")
      return (
        <>
          <AdminSubNav />
          <AutomationPanel
            batches={a.batches}
            onPublished={async () => {
              await refresh();
            }}
          />
        </>
      );

    const create = [
      ...(isHeadAdmin ? ["courses"] : []),
      "batches",
      "invitations",
      "content",
      "tests",
    ].includes(adminTab);

    return (
      <>
        <AdminSubNav />
        <AssessmentBatchFilterBar />
        {resourceTab && resourceSelection.length > 0 && <div className="row gap spaced"><Button secondary disabled={busy} onClick={async () => {
          if (await act(() => api("admin/unpublish-content", { ids: resourceSelection }), "Selected resources unpublished.")) setResourceSelection([]);
        }}>Unpublish selected ({resourceSelection.length})</Button><button className="text-btn" onClick={() => setResourceSelection([])}>Clear selection</button></div>}
        <PageHeading
          title={
            adminTab === "overview"
              ? isHeadAdmin ? "Make room for what’s next." : "Trainer workspace"
              : labels[adminTab]
          }
          subtitle={
            adminTab === "overview"
              ? isHeadAdmin ? "Your students, classes, Drive Sync Up and 9:00 AM IST assessments — thoughtfully connected." : "Manage your batches, release class materials, generate assessments, and review student work."
              : projectTab
                ? "Add a source code ZIP and a setup guide or challenge PDF for a batch and class day."
                : "Manage your campus with changes saved across devices."
          }
          action={
            projectTab ? (
              <Button onClick={() => setModal({ type: "project_upload" })}>
                <Plus size={16} /> Add project
              </Button>
            ) : create ? (
              <Button onClick={() => edit(adminTab, null)}>
                <Plus size={16} />
                {adminTab === "invitations"
                  ? "Enroll by email"
                  : adminTab === "content"
                    ? "Add resource"
                    : adminTab === "tests"
                      ? "Create assessment"
                      : adminTab === "batches"
                        ? "Create batch"
                        : "Create course"}
              </Button>
            ) : adminTab === "students" ? (
              <Button onClick={() => setModal({ type: "create_student" })}>
                <Plus size={16} /> Create Student
              </Button>
            ) : adminTab === "staff" && isHeadAdmin ? (
              <Button onClick={() => setModal({ type: "create_staff" })}>
                <Plus size={16} /> Create Trainer / Admin
              </Button>
            ) : adminTab === "payments" && isHeadAdmin ? (
              <div className="row gap wrap">
                <Button secondary onClick={() => setModal({ type: "payment_lookup" })}>Find payment</Button>
                <Button onClick={() => setModal({ type: "payment" })}>
                  <Plus size={16} /> Record payment
                </Button>
              </div>
            ) : adminTab === "reports" ? (
              <Button onClick={csv}>
                <Download size={16} /> Export CSV
              </Button>
            ) : null
          }
        />
        {adminTab === "overview" ? (
          <>
            <div className="info-strip">
              <Layers size={20} />
              <span>
                <b>
                  {isHeadAdmin
                    ? "Head / Administrator Command Center"
                    : "Trainer / Instructor Workspace"}
                  .
                </b>{" "}
                Use the 6 workspaces on the left to sync Google Drive folders,
                approve daily materials in one click, manage 9:00 AM IST daily
                & Sunday weekly assessments, and mentor your cohorts.
              </span>
            </div>
            <div className="stats admin-stats">
              {[
                [
                  "Enrolled students",
                  new Set(a.enrollments.map((e) => e.user_id)).size,
                ],
                [
                  "Active batches",
                  a.batches.filter((b) => b.status === "active").length,
                ],
                [
                  "Labs to review",
                  a.submissions.filter((s) => s.status === "submitted").length,
                ],
                [
                  "Open queries",
                  a.tickets.filter((t) => t.status === "open").length,
                ],
              ].map(([label, value]) => (
                <div className="stat" key={label}>
                  <span>{label}</span>
                  <b>{value}</b>
                </div>
              ))}
            </div>
            <div className="two-col">
              <section className="panel">
                <h2>Daily Teaching & Operations Workflow</h2>
                {[
                  [
                    "01",
                    "Drive Sync Up & 1-Click Day Approval",
                    "Sync class notes, PPTs, images, guides and recordings from Drive.",
                    "automation",
                  ],
                  [
                    "02",
                    "9:00 AM IST Daily & Sunday Weekly Tests",
                    "Manage 20+ question daily tests and 25+ question Sunday weekly tests.",
                    "engine",
                  ],
                  [
                    "03",
                    "Results, Diagnostics & Retakes",
                    "Inspect DeepSeek student reports, override grades, or grant retakes.",
                    "reports",
                  ],
                  [
                    "04",
                    "Create Students & Assign Batch Groups",
                    "Create student accounts first, then assign them to Batch Groups.",
                    "students",
                  ],
                ].map(([num, title, body, tab]) => (
                  <button
                    className="admin-step"
                    key={num}
                    onClick={() => navigateAdmin(tab)}
                  >
                    <span>{num}</span>
                    <div>
                      <h3>{title}</h3>
                      <p>{body}</p>
                    </div>
                    <ArrowRight size={18} />
                  </button>
                ))}
              </section>
              <section className="panel">
                <h2>Batch directory & topic release</h2>
                {a.batches.map((b) => (
                  <div className="result-row" key={b.id}>
                    <div onClick={() => edit("batches", b)}>
                      <h3>{b.name}</h3>
                      <p>
                        {a.courses.find((c) => c.id === b.course_id)?.title} ·{" "}
                        <b>Topic {b.covered} covered</b>
                      </p>
                    </div>
                    <div className="row gap">
                      <button
                        className="text-btn"
                        title="Advance covered topic"
                        onClick={() =>
                          act(
                            () =>
                              api("admin/save", {
                                entity: "batches",
                                values: { ...b, covered: b.covered + 1 },
                              }),
                            `Advanced ${b.name} to Topic ${b.covered + 1}.`,
                          )
                        }
                      >
                        +1 Topic
                      </button>
                      <Badge tone={b.status === "active" ? "green" : ""}>
                        {b.status}
                      </Badge>
                    </div>
                  </div>
                ))}
              </section>
            </div>
          </>
        ) : adminTab === "retries" ? (
          (() => {
            const batchScopedAttempts = (a.attempts || []).filter(
              (at) =>
                Boolean(at.interruption) &&
                (assessmentBatchFilter === "all" ||
                  assessmentBatchFilter === "course_wide" ||
                  at.batch_id === assessmentBatchFilter),
            );
            const filteredRetries = batchScopedAttempts.filter((at) => {
              if (retryRequestFilter === "pending") {
                return !at.submitted && at.retry_status === "pending";
              }
              if (retryRequestFilter === "interrupted") {
                return !at.submitted;
              }
              if (retryRequestFilter === "denied") {
                return at.retry_status === "denied";
              }
              return true;
            });
            return (
              <section className="panel">
                <div className="row between wrap gap">
                  <div>
                    <h2>Full-Screen Disruption &amp; Retry Review Center</h2>
                    <p>
                      When a student’s full-screen session loses focus or exits,
                      the attempt closes immediately.{" "}
                      <b>Approve</b> unlocks the exact same assessment for a
                      clean re-attempt; <b>Reject</b> finalizes the attempt at{" "}
                      <b>0 / 100 pts</b>.
                    </p>
                  </div>
                  <label className="row gap">
                    <span>Request Filter</span>
                    <select
                      aria-label="Filter retry requests"
                      value={retryRequestFilter}
                      onChange={(e) => setRetryRequestFilter(e.target.value)}
                    >
                      <option value="pending">
                        Pending Justification Review
                      </option>
                      <option value="interrupted">
                        All Active Interrupted Sessions
                      </option>
                      <option value="denied">
                        Declined (Finalized 0 / 100 pts)
                      </option>
                    </select>
                  </label>
                </div>

                {filteredRetries.length ? (
                  <div className="table-wrap spaced">
                    <table>
                      <thead>
                        <tr>
                          <th>Student</th>
                          <th>Batch</th>
                          <th>Assessment</th>
                          <th>Disruption Reason &amp; Time</th>
                          <th>Student Justification</th>
                          <th>Decision Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredRetries.map((attempt) => {
                          const studentObj = a.users.find(
                            (u) => u.id === attempt.user_id,
                          );
                          const testObj = a.tests.find(
                            (t) => t.id === attempt.test_id,
                          );
                          return (
                            <tr key={attempt.id}>
                              <td>
                                <b>{studentObj?.name || attempt.user_id}</b>
                                {studentObj?.email && (
                                  <>
                                    <br />
                                    <small className="muted">
                                      {studentObj.email}
                                    </small>
                                  </>
                                )}
                              </td>
                              <td>{batchName(attempt.batch_id)}</td>
                              <td>
                                <b>{testObj?.title || attempt.test_id}</b>
                                {testObj?.kind && (
                                  <div style={{ marginTop: "4px" }}>
                                    <Badge
                                      tone={
                                        testObj.kind === "daily"
                                          ? "green"
                                          : "blue"
                                      }
                                    >
                                      {testObj.kind}
                                    </Badge>
                                  </div>
                                )}
                              </td>
                              <td>
                                <span>{attempt.interruption}</span>
                                <br />
                                <small className="muted">
                                  {date(attempt.exam_seen || attempt.started)}
                                </small>
                              </td>
                              <td style={{ maxWidth: "340px" }}>
                                {attempt.retry_explanation ? (
                                  <p className="prewrap" style={{ margin: 0 }}>
                                    {attempt.retry_explanation}
                                  </p>
                                ) : (
                                  <small className="muted">
                                    Awaiting student justification
                                  </small>
                                )}
                              </td>
                              <td>
                                {!attempt.submitted ? (
                                  <div className="row gap wrap">
                                    <Button
                                      disabled={busy}
                                      onClick={() =>
                                        act(
                                          () =>
                                            api("admin/attempt-action", {
                                              attempt_id: attempt.id,
                                              mode: "approve-retry",
                                            }),
                                          "Retry approved. The student can now re-attempt this assessment.",
                                        )
                                      }
                                    >
                                      Approve &amp; Unlock Re-Attempt
                                    </Button>
                                    <Button
                                      secondary
                                      disabled={busy}
                                      onClick={() =>
                                        act(
                                          () =>
                                            api("admin/attempt-action", {
                                              attempt_id: attempt.id,
                                              mode: "deny-retry",
                                            }),
                                          "Retry declined. Attempt finalized at 0 / 100 pts.",
                                        )
                                      }
                                    >
                                      Reject &amp; Finalize 0 / 100 pts
                                    </Button>
                                  </div>
                                ) : (
                                  <Badge tone="amber">
                                    Declined · {attempt.score ?? 0} /{" "}
                                    {attempt.total || 100} pts
                                  </Badge>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <Empty
                    title="No matching retry requests"
                    body={
                      retryRequestFilter === "pending"
                        ? "No student retry justifications are awaiting review right now."
                        : "No interrupted assessment sessions match the selected filters."
                    }
                  />
                )}
              </section>
            );
          })()
        ) : adminTab === "reports" ? (
          (() => {
            const batchScopedTests = a.tests.filter(assessmentInBatch);
            const batchScopedEnrollments = (a.enrollments || []).filter(
              (e) => {
                const u = a.users.find((usr) => usr.id === e.user_id);
                if (u && u.role !== "student") return false;
                if (
                  assessmentBatchFilter !== "all" &&
                  assessmentBatchFilter !== "course_wide" &&
                  e.batch_id !== assessmentBatchFilter
                )
                  return false;
                return true;
              },
            );
            const selectableStudentsMap = new Map();
            for (const enr of batchScopedEnrollments) {
              const u = a.users.find((usr) => usr.id === enr.user_id);
              if (u && !selectableStudentsMap.has(u.id)) {
                selectableStudentsMap.set(u.id, u);
              }
            }
            const selectableStudents = [...selectableStudentsMap.values()];

            const submittedAttempts = a.attempts.filter(
              (t) =>
                t.submitted &&
                (assessmentBatchFilter === "all" ||
                  assessmentBatchFilter === "course_wide" ||
                  t.batch_id === assessmentBatchFilter) &&
                (reportStudentId === "all" || t.user_id === reportStudentId) &&
                (reportTestId === "all" || t.test_id === reportTestId),
            );
            const gradedAttempts = submittedAttempts.filter((attempt) => !attempt.grading_status || attempt.grading_status === "complete");
            const avgScore = gradedAttempts.length
              ? Math.round(
                  (gradedAttempts.reduce(
                    (s, x) =>
                      s + ((Number(x.score) || 0) / (Number(x.total) || 100)) * 100,
                    0,
                  ) /
                    gradedAttempts.length) *
                    10,
                ) / 10
              : 0;
            const highestScore = gradedAttempts.length
              ? Math.round(
                  Math.max(
                    ...gradedAttempts.map((x) => Number(x.score) || 0),
                  ) * 100,
                ) / 100
              : 0;
            const pendingGradingCount = submittedAttempts.filter(
              (x) => x.grading_status && x.grading_status !== "complete",
            ).length;
            const selectedTest = a.tests.find((x) => x.id === reportTestId);
            const attempterIds = new Set(
              a.attempts
                .filter(
                  (x) =>
                    x.submitted &&
                    (reportTestId === "all" || x.test_id === reportTestId),
                )
                .map((x) => x.user_id),
            );
            const nonAttempters = selectedTest
              ? batchScopedEnrollments
                  .filter(
                    (e) =>
                      (!selectedTest.batch_id ||
                        e.batch_id === selectedTest.batch_id) &&
                      !attempterIds.has(e.user_id),
                  )
                  .map((e) => a.users.find((u) => u.id === e.user_id))
                  .filter(Boolean)
              : [];

            const filteredSummaryEnrollments = batchScopedEnrollments.filter(
              (e) => reportStudentId === "all" || e.user_id === reportStudentId,
            );
            const perStudentRows = filteredSummaryEnrollments.map((enr) => {
              const studentUser = a.users.find((u) => u.id === enr.user_id) || {
                id: enr.user_id,
                name: enr.user_id,
                email: "",
              };
              const bObj = a.batches.find((b) => b.id === enr.batch_id);
              const batchContent = a.content.filter(
                (c) =>
                  c.published &&
                  c.course_id === bObj?.course_id &&
                  (!c.batch_id || c.batch_id === enr.batch_id) &&
                  [
                    "notes",
                    "slides",
                    "guide",
                    "recording",
                    "lab",
                    "image",
                  ].includes(c.kind),
              );
              const learningItems = batchContent.filter(
                (c) => c.kind !== "lab",
              );
              const labItems = batchContent.filter((c) => c.kind === "lab");
              const learningIds = new Set(learningItems.map((c) => c.id));
              const labIds = new Set(labItems.map((c) => c.id));
              const doneMaterials = a.completions.filter(
                (c) =>
                  c.user_id === enr.user_id &&
                  c.batch_id === enr.batch_id &&
                  learningIds.has(c.content_id),
              ).length;
              const acceptedLabs = new Set(
                a.submissions
                  .filter(
                    (s) =>
                      s.user_id === enr.user_id &&
                      s.batch_id === enr.batch_id &&
                      s.status === "accepted" &&
                      labIds.has(s.content_id),
                  )
                  .map((s) => s.content_id),
              ).size;
              const stAttempts = a.attempts.filter(
                (at) =>
                  at.submitted &&
                  at.user_id === enr.user_id &&
                  at.batch_id === enr.batch_id &&
                  (reportTestId === "all" || at.test_id === reportTestId),
              );
              const totalEarned =
                Math.round(
                  stAttempts.reduce((s, x) => s + (Number(x.score) || 0), 0) *
                    100,
                ) / 100;
              const totalPossible =
                Math.round(
                  stAttempts.reduce(
                    (s, x) => s + (Number(x.total) || 100),
                    0,
                  ) * 100,
                ) / 100;
              const avgPts = stAttempts.length
                ? Math.round(
                    (stAttempts.reduce(
                      (s, x) =>
                        s +
                        ((Number(x.score) || 0) / (Number(x.total) || 100)) *
                          100,
                      0,
                    ) /
                      stAttempts.length) *
                      10,
                  ) / 10
                : null;
              const weightedParts = [];
              if (avgPts !== null) weightedParts.push([avgPts, 60]);
              if (learningItems.length > 0)
                weightedParts.push([
                  Math.round((doneMaterials / learningItems.length) * 100),
                  25,
                ]);
              if (labItems.length > 0)
                weightedParts.push([
                  Math.round((acceptedLabs / labItems.length) * 100),
                  15,
                ]);
              const wSum = weightedParts.reduce((s, [, w]) => s + w, 0);
              const readiness = wSum
                ? Math.round(
                    weightedParts.reduce((s, [val, w]) => s + val * w, 0) /
                      wSum,
                  )
                : null;
              return {
                key: enr.id,
                studentUser,
                batchId: enr.batch_id,
                testsTaken: stAttempts.length,
                totalEarned,
                totalPossible,
                avgPts,
                acceptedLabs,
                totalLabs: labItems.length,
                doneMaterials,
                totalMaterials: learningItems.length,
                readiness,
              };
            });

            const pendingRetriesInScope = (a.attempts || []).filter(
              (at) =>
                at.interruption &&
                !at.submitted &&
                at.retry_status === "pending" &&
                (assessmentBatchFilter === "all" ||
                  assessmentBatchFilter === "course_wide" ||
                  at.batch_id === assessmentBatchFilter),
            );

            return (
              <>
                <section className="panel">
                  <div className="row between wrap gap">
                    <div>
                      <h2>Assessment Analytics, Diagnostics &amp; Grading</h2>
                      <p>
                        Comprehensive points-only batch &amp; per-student
                        performance across Daily and Weekly assessments, backed
                        by DeepSeek coaching diagnostics.
                      </p>
                    </div>
                    <div className="row gap wrap">
                      <label>
                        Filter by Student
                        <select
                          aria-label="Filter results by student"
                          value={reportStudentId}
                          onChange={(e) => setReportStudentId(e.target.value)}
                        >
                          <option value="all">All students</option>
                          {selectableStudents.map((stu) => (
                            <option key={stu.id} value={stu.id}>
                              {stu.name} ({stu.email})
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        Filter by Assessment
                        <select
                          aria-label="Filter results by assessment"
                          value={reportTestId}
                          onChange={(e) => setReportTestId(e.target.value)}
                        >
                          <option value="all">All assessments</option>
                          {batchScopedTests.map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.title} ({t.kind})
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                  </div>
                  <div className="stats admin-stats">
                    <div className="stat">
                      <span>Submitted attempts</span>
                      <b>{submittedAttempts.length}</b>
                    </div>
                    <div className="stat">
                      <span>Batch average points</span>
                      <b>
                        {gradedAttempts.length
                          ? `${avgScore} / 100 pts`
                          : "—"}
                      </b>
                    </div>
                    <div className="stat">
                      <span>Highest points</span>
                      <b>
                        {gradedAttempts.length
                          ? `${highestScore} / 100 pts`
                          : "—"}
                      </b>
                    </div>
                    <div className="stat">
                      <span>Pending grading / Unattempted</span>
                      <b>
                        {pendingGradingCount} grading
                        {selectedTest
                          ? ` · ${nonAttempters.length} unattempted`
                          : ""}
                      </b>
                    </div>
                  </div>
                  {pendingRetriesInScope.length > 0 && (
                    <div className="info-strip row between wrap gap">
                      <span>
                        <b>
                          {pendingRetriesInScope.length} pending full-screen
                          retry request
                          {pendingRetriesInScope.length > 1 ? "s" : ""}
                        </b>{" "}
                        awaiting trainer decision in this scope.
                      </span>
                      <Button
                        secondary
                        onClick={() => navigateAdmin("retries")}
                      >
                        Open Retry Requests →
                      </Button>
                    </div>
                  )}
                  {selectedTest && nonAttempters.length > 0 && (
                    <div className="info-strip">
                      <span>
                        <b>Not yet attempted ({nonAttempters.length}):</b>{" "}
                        {nonAttempters
                          .map((u) => `${u.name} (${u.email})`)
                          .join(", ")}
                      </span>
                    </div>
                  )}

                  <h3 className="spaced">
                    Per-Student Overall Performance Summary
                  </h3>
                  {perStudentRows.length ? (
                    <div className="table-wrap" style={{ marginBottom: "22px" }}>
                      <table>
                        <thead>
                          <tr>
                            <th>Student</th>
                            <th>Batch</th>
                            <th>Tests Taken</th>
                            <th>Total Points</th>
                            <th>Average Points</th>
                            <th>Labs Accepted</th>
                            <th>Materials Completed</th>
                            <th>360° Readiness</th>
                            <th>Actions</th>
                          </tr>
                        </thead>
                        <tbody>
                          {perStudentRows.map((row) => (
                            <tr key={row.key}>
                              <td>
                                <b>{row.studentUser.name}</b>
                                {row.studentUser.email && (
                                  <>
                                    <br />
                                    <small className="muted">
                                      {row.studentUser.email}
                                    </small>
                                  </>
                                )}
                              </td>
                              <td>{batchName(row.batchId)}</td>
                              <td>{row.testsTaken}</td>
                              <td>
                                <b>
                                  {row.testsTaken
                                    ? `${row.totalEarned} / ${row.totalPossible} pts`
                                    : "0 pts"}
                                </b>
                              </td>
                              <td>
                                {row.avgPts !== null
                                  ? `${row.avgPts} / 100 pts`
                                  : "—"}
                              </td>
                              <td>
                                {row.acceptedLabs} / {row.totalLabs}
                              </td>
                              <td>
                                {row.doneMaterials} / {row.totalMaterials}
                              </td>
                              <td>
                                {row.readiness !== null ? (
                                  <Badge tone="blue">
                                    {row.readiness} / 100 pts
                                  </Badge>
                                ) : (
                                  "—"
                                )}
                              </td>
                              <td>
                                <button
                                  className="text-btn"
                                  onClick={() =>
                                    setModal({
                                      type: "student360",
                                      item: row.studentUser,
                                      batchId: row.batchId,
                                    })
                                  }
                                >
                                  Multi-Test 360° Diagnostics ↗
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <p className="muted">
                      No enrolled students match the current filter.
                    </p>
                  )}

                  <h3>Individual Assessment Attempts &amp; DeepSeek Diagnostics</h3>
                  {submittedAttempts.length ? (
                    <div className="table-wrap">
                      <table>
                        <thead>
                          <tr>
                            <th>Student</th>
                            <th>Assessment</th>
                            <th>Batch</th>
                            <th>Points &amp; Grading</th>
                            <th>Submitted</th>
                            <th>Actions</th>
                          </tr>
                        </thead>
                        <tbody>
                          {submittedAttempts.map((t) => {
                            const testMeta = a.tests.find(
                              (x) => x.id === t.test_id,
                            );
                            return (
                              <tr key={t.id}>
                                <td>
                                  <b>{name(t.user_id)}</b>
                                </td>
                                <td>
                                  <b>{testMeta?.title || t.test_id}</b>
                                  {testMeta?.kind && (
                                    <>
                                      {" "}
                                      <Badge
                                        tone={
                                          testMeta.kind === "daily"
                                            ? "green"
                                            : "blue"
                                        }
                                      >
                                        {testMeta.kind}
                                      </Badge>
                                    </>
                                  )}
                                </td>
                                <td>{batchName(t.batch_id)}</td>
                                <td>
                                  <button
                                    className="text-btn"
                                    onClick={() => viewResult(t.id)}
                                  >
                                    <b>
                                      {t.score} / {t.total || 100} pts
                                    </b>{" "}
                                    ({t.grading_status || "complete"}
                                    {t.retry_status === "denied"
                                      ? " · retry declined"
                                      : ""}
                                    ) ↗
                                  </button>
                                </td>
                                <td>{date(t.submitted)}</td>
                                <td>
                                  <div className="row gap wrap">
                                    <button
                                      className="text-btn"
                                      onClick={() => viewResult(t.id)}
                                    >
                                      DeepSeek Diagnostic
                                    </button>
                                    <button
                                      className="text-btn"
                                      onClick={() =>
                                        viewResult(t.id, "performance")
                                      }
                                    >
                                      360° Performance
                                    </button>
                                    <a
                                      className="text-btn"
                                      href={campusUrl("/api/result-pdf/" + t.id)}
                                    >
                                      PDF
                                    </a>
                                    <button
                                      className="text-btn"
                                      onClick={() =>
                                        setModal({
                                          type: "grade_override",
                                          item: t,
                                        })
                                      }
                                    >
                                      Override Points
                                    </button>
                                    <button
                                      className="text-btn"
                                      onClick={() =>
                                        act(
                                          () =>
                                            api("admin/attempt-action", {
                                              attempt_id: t.id,
                                              mode: "reset",
                                            }),
                                          "Re-attempt granted. The student can now start a fresh attempt.",
                                        )
                                      }
                                    >
                                      Grant Re-attempt
                                    </button>
                                  </div>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <p className="muted">
                      No submitted assessment attempts match these filters yet.
                    </p>
                  )}
                </section>
              </>
            );
          })()
        ) : (
          <section className="panel table-panel">
            {adminTab === "payments" && (
              <div style={{ padding: "12px 16px" }}>
                <div className="row between wrap gap"><h3>Student Fee Ledger</h3>
                  <label>Batch <select aria-label="Filter fee payments by batch" value={paymentBatch} onChange={(e) => {
                    setPaymentBatch(e.target.value);
                    setLocatedPayment(null);
                  }}>
                    <option value="all">All batches</option>
                    {a.batches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                  </select></label>
                </div>
                <p className="help-note">
                  Every enrollment automatically inherits the tagged Course’s
                  immutable fee. Record payments against any student enrollment
                  below.
                </p>
                {locatedPayment && (
                  <div className="info-strip" role="status">
                    <strong>{locatedPayment.message}</strong>{" "}
                    {locatedPayment.student_name} · {locatedPayment.batch_name} ·{" "}
                    {money(locatedPayment.payment.amount, locatedPayment.currency)} ·{" "}
                    {date(locatedPayment.payment.paid_at)} · Reference {locatedPayment.payment.reference}
                  </div>
                )}
                {(() => {
                  const studentEnrollments = (a.enrollments || []).filter(
                    (enr) => {
                      const u = (a.users || []).find(
                        (usr) => usr.id === enr.user_id,
                      );
                      return (!u || u.role === "student") && (paymentBatch === "all" || enr.batch_id === paymentBatch);
                    },
                  );
                  return studentEnrollments.length ? (
                    <div className="table-wrap" style={{ marginBottom: "18px" }}>
                      <table>
                        <thead>
                          <tr>
                            <th>Student</th>
                            <th>Batch / Group</th>
                            <th>Course</th>
                            <th>Immutable Course Fee</th>
                            <th>Amount Paid</th>
                            <th>Remaining Balance</th>
                            <th>Action</th>
                          </tr>
                        </thead>
                        <tbody>
                          {studentEnrollments.map((enr) => {
                            const bRow = a.batches.find(
                              (b) => b.id === enr.batch_id,
                            );
                            const cRow = a.courses.find(
                              (c) => c.id === bRow?.course_id,
                            );
                            const courseFee =
                              cRow &&
                              cRow.id !== "unassigned" &&
                              Number(cRow.fee) > 0
                                ? Number(cRow.fee)
                                : Number(enr.fee) || 0;
                            const paidAmt = paidForEnrollment(a, enr.id);
                            const remAmt = Math.max(0, courseFee - paidAmt);
                            const cur = cRow?.currency || "INR";
                            return (
                              <tr key={enr.id}>
                                <td>
                                  <b>{name(enr.user_id)}</b>
                                </td>
                                <td>{bRow?.name || enr.batch_id}</td>
                                <td>{cRow?.title || "Unassigned"}</td>
                                <td>
                                  <Badge tone="green">
                                    {money(courseFee, cur)} · Locked
                                  </Badge>
                                </td>
                                <td>{money(paidAmt, cur)}</td>
                                <td>
                                  <Badge tone={remAmt > 0 ? "amber" : "green"}>
                                    {money(remAmt, cur)}
                                  </Badge>
                                </td>
                                <td>
                                  {isHeadAdmin && remAmt > 0 && (
                                    <button
                                      type="button"
                                      className="text-btn"
                                      onClick={() =>
                                        setModal({
                                          type: "payment",
                                          enrollment_id: enr.id,
                                        })
                                      }
                                    >
                                      Quick Record Payment
                                    </button>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <p className="help-note">No student enrollments in this selection.</p>
                  );
                })()}
                <h3>Recorded Payments History</h3>
              </div>
            )}
            {adminTab === "students" && (
              <div
                className="row between wrap gap"
                style={{ padding: "12px 16px 8px" }}
              >
                <div className="row gap wrap">
                  <input
                    type="search"
                    aria-label="Search students"
                    placeholder="Search students by name or email…"
                    value={studentSearch}
                    onChange={(e) => setStudentSearch(e.target.value)}
                  />
                  <label className="row gap">
                    <span>Status</span>
                    <select
                      aria-label="Filter students by status"
                      value={studentStatusFilter}
                      onChange={(e) => setStudentStatusFilter(e.target.value)}
                    >
                      <option value="active">Active Students</option>
                      <option value="archived">Archived Students</option>
                      <option value="all">All Students</option>
                    </select>
                  </label>
                  <label className="row gap">
                    <span>Batch</span>
                    <select
                      value={userBatchFilter}
                      onChange={(e) => setUserBatchFilter(e.target.value)}
                    >
                      <option value="all">All Batches</option>
                      <option value="unassigned">Unassigned (No Batch)</option>
                      {a.batches.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <small className="muted">
                  Create students here, then add them to a cohort in{" "}
                  <button
                    type="button"
                    className="text-btn"
                    onClick={() => navigateAdmin("batches")}
                  >
                    Batches / Groups
                  </button>
                  .
                </small>
              </div>
            )}
            {resourceTab && (
              <div
                className="row between wrap gap"
                style={{ padding: "12px 16px 8px" }}
              >
                <div className="row gap wrap">
                  <label className="row gap">
                    <span>Batch</span>
                    <select
                      aria-label="Filter library by batch"
                      value={contentBatchFilter}
                      onChange={(e) => {
                        setContentBatchFilter(e.target.value);
                        setContentDayFilter("all");
                        setResourceSelection([]);
                      }}
                    >
                      <option value="all">All batches</option>
                      <option value="course_wide">
                        Course-wide (All batches)
                      </option>
                      {a.batches.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <ClassroomDayFilter items={a.content.filter((item) =>
                    (!projectTab || item.kind === "project") &&
                    (contentBatchFilter === "all" || (contentBatchFilter === "course_wide" ? !item.batch_id : item.batch_id === contentBatchFilter))
                  )} value={contentDayFilter} onChange={(value) => {
                    setContentDayFilter(value);
                    setResourceSelection([]);
                  }} />
                  <label className="row gap">
                    <span>Format / Type</span>
                    <select
                      aria-label="Filter library by format"
                      value={contentFormatFilter}
                      onChange={(e) => {
                        setContentFormatFilter(e.target.value);
                        setResourceSelection([]);
                      }}
                    >
                      <option value="all">All formats &amp; types</option>
                      <option value="pdf">PDF</option>
                      <option value="zip">ZIP archive</option>
                      <option value="project">Real-world project</option>
                      <option value="docx">DOCX / Google Doc</option>
                      <option value="pptx">PPTX / Google Slides</option>
                      <option value="form">Google Form</option>
                      <option value="sheet">XLSX / CSV / Sheet</option>
                      <option value="image">Image (PNG / JPG / SVG)</option>
                      <option value="script">YAML / Shell / Python / JSON</option>
                      <option value="text">Markdown / TXT</option>
                      <option value="recording">All recordings</option>
                      <option value="audio">Audio recordings</option>
                      <option value="video">Video recordings</option>
                      <option value="lab">Practice Lab</option>
                      <option value="guide">Guide / SOP</option>
                      <option value="live">Live Session</option>
                    </select>
                  </label>
                  <label className="row gap">
                    <span>Visibility</span>
                    <select
                      aria-label="Filter library by visibility"
                      value={contentStatusFilter}
                      onChange={(e) => {
                        setContentStatusFilter(e.target.value);
                        setResourceSelection([]);
                      }}
                    >
                      <option value="all">All statuses</option>
                      <option value="published">Published</option>
                      <option value="draft">Draft</option>
                    </select>
                  </label>
                </div>
                <small className="muted">
                  Filter published &amp; draft resources by cohort and exact file
                  format
                </small>
              </div>
            )}
            {adminTab === "tests" && (
              <>
              {assessmentBatchFilter !== "course_wide" && (
                <AssessmentGenerationStatus
                  batchId={assessmentBatchFilter === "all" ? "" : assessmentBatchFilter}
                  onDraftReady={async (ids) => {
                    if (ids.some((id) => !a.tests.some((test) => test.id === id))) {
                      setAdminData(await api("admin/data"));
                    }
                  }}
                />
              )}
              <div
                className="row between wrap gap"
                style={{ padding: "12px 16px 8px" }}
              >
                <div className="row gap wrap">
                  <label className="row gap">
                    <span>Status</span>
                    <select
                      aria-label="Filter assessments by status"
                      value={testStatusFilter}
                      onChange={(e) => setTestStatusFilter(e.target.value)}
                    >
                      <option value="all">All statuses</option>
                      <option value="draft">Drafts (Awaiting review)</option>
                      <option value="published">Published to students</option>
                    </select>
                  </label>
                  <label className="row gap">
                    <span>Type</span>
                    <select
                      aria-label="Filter assessments by kind"
                      value={testKindFilter}
                      onChange={(e) => setTestKindFilter(e.target.value)}
                    >
                      <option value="all">All assessment types</option>
                      <option value="daily">Daily Assessment</option>
                      <option value="weekly">Weekly Assessment</option>
                    </select>
                  </label>
                </div>
                <small className="muted">
                  All assessments total 100 points · Preview questions &amp; marks
                  before publishing to students
                </small>
              </div>
              </>
            )}
            {adminTab === "submissions" && (
              <div
                className="row between wrap gap"
                style={{ padding: "12px 16px 8px" }}
              >
                <div className="row gap wrap">
                  <label className="row gap">
                    <span>Student</span>
                    <select
                      aria-label="Filter lab submissions by student"
                      value={submissionStudentFilter}
                      onChange={(e) =>
                        setSubmissionStudentFilter(e.target.value)
                      }
                    >
                      <option value="all">All students</option>
                      {[
                        ...new Map(
                          (a.users || [])
                            .filter(
                              (u) =>
                                u.role === "student" &&
                                (assessmentBatchFilter === "all" ||
                                  assessmentBatchFilter === "course_wide" ||
                                  a.enrollments.some(
                                    (enr) =>
                                      enr.user_id === u.id &&
                                      enr.batch_id === assessmentBatchFilter,
                                  ) ||
                                  a.submissions.some(
                                    (s) =>
                                      s.user_id === u.id &&
                                      s.batch_id === assessmentBatchFilter,
                                  )),
                            )
                            .map((u) => [u.id, u]),
                        ).values(),
                      ].map((stu) => (
                        <option key={stu.id} value={stu.id}>
                          {stu.name} ({stu.email})
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="row gap">
                    <span>Status</span>
                    <select
                      aria-label="Filter lab submissions by status"
                      value={submissionStatusFilter}
                      onChange={(e) =>
                        setSubmissionStatusFilter(e.target.value)
                      }
                    >
                      <option value="all">All statuses</option>
                      <option value="submitted">Pending Review</option>
                      <option value="accepted">Accepted</option>
                      <option value="revision_requested">
                        Revision Requested
                      </option>
                    </select>
                  </label>
                </div>
                <small className="muted">
                  Standardized naming &amp; Drive folder:{" "}
                  <code>lab/lab_answers/&lt;Full student_name&gt;/</code>
                </small>
              </div>
            )}
            {(() => {
              const tableRows =
                adminTab === "students"
                  ? (a.users || []).filter((u) => {
                      if (u.role !== "student") return false;
                      if (studentStatusFilter === "active" && !u.active)
                        return false;
                      if (studentStatusFilter === "archived" && u.active)
                        return false;
                      const q = studentSearch.trim().toLowerCase();
                      if (
                        q &&
                        !String(u.name || "")
                          .toLowerCase()
                          .includes(q) &&
                        !String(u.email || "")
                          .toLowerCase()
                          .includes(q) &&
                        !String(u.phone || "")
                          .toLowerCase()
                          .includes(q)
                      )
                        return false;
                      if (userBatchFilter === "all") return true;
                      const userEmail = String(u.email || "").toLowerCase();
                      const userGroupBatchIds = (a.group_members || [])
                        .filter(
                          (m) => String(m.email || "").toLowerCase() === userEmail,
                        )
                        .map(
                          (m) =>
                            (a.access_groups || []).find(
                              (g) => g.id === m.group_id,
                            )?.batch_id,
                        )
                        .filter(Boolean);
                      if (userBatchFilter === "unassigned") {
                        return (
                          !a.enrollments.some((e) => e.user_id === u.id) &&
                          userGroupBatchIds.length === 0
                        );
                      }
                      return (
                        a.enrollments.some(
                          (e) =>
                            e.user_id === u.id &&
                            e.batch_id === userBatchFilter,
                        ) ||
                        a.invitations.some(
                          (inv) =>
                            inv.email.toLowerCase() === userEmail &&
                            inv.batch_id === userBatchFilter,
                        ) ||
                        userGroupBatchIds.includes(userBatchFilter)
                      );
                    })
                  : adminTab === "courses"
                    ? (a.courses || []).filter((c) => c.id !== "unassigned")
                    : adminTab === "staff"
                      ? (a.users || []).filter(
                          (u) => u.role === "trainer" || u.role === "admin",
                        )
                      : adminTab === "payments" && paymentBatch !== "all"
                        ? a.payments.filter((p) => a.enrollments.some((e) => e.id === p.enrollment_id && e.batch_id === paymentBatch))
                        : resourceTab
                          ? (a.content || []).filter((item) => {
                              if (projectTab && item.kind !== "project") return false;
                              if (contentDayFilter !== "all" && String(item.topic_order) !== contentDayFilter) return false;
                              if (
                                contentBatchFilter === "course_wide" &&
                                item.batch_id
                              )
                                return false;
                              if (
                                contentBatchFilter !== "all" &&
                                contentBatchFilter !== "course_wide" &&
                                item.batch_id !== contentBatchFilter
                              )
                                return false;
                              if (
                                contentStatusFilter === "published" &&
                                !item.published
                              )
                                return false;
                              if (
                                contentStatusFilter === "draft" &&
                                item.published
                              )
                                return false;
                              if (contentFormatFilter !== "all") {
                                const fmt = detectResourceFormat(item);
                                if (contentFormatFilter === "project") {
                                  if (item.kind !== "project") return false;
                                } else if (contentFormatFilter === "guide") {
                                  if (
                                    item.kind !== "guide" &&
                                    item.kind !== "sop"
                                  )
                                    return false;
                                } else if (contentFormatFilter === "lab") {
                                  if (
                                    item.kind !== "lab" &&
                                    fmt.group !== "lab"
                                  )
                                    return false;
                                } else if (contentFormatFilter === "live") {
                                  if (
                                    item.kind !== "live" &&
                                    fmt.group !== "live"
                                  )
                                    return false;
                                } else if (fmt.group !== contentFormatFilter && fmt.id !== contentFormatFilter) {
                                  return false;
                                }
                              }
                              return true;
                            })
                          : adminTab === "tests"
                            ? (a.tests || []).filter((t) => {
                                if (!assessmentInBatch(t)) return false;
                                if (
                                  testStatusFilter === "draft" &&
                                  t.published
                                )
                                  return false;
                                if (
                                  testStatusFilter === "published" &&
                                  !t.published
                                )
                                  return false;
                                if (
                                  testKindFilter !== "all" &&
                                  t.kind !== testKindFilter
                                )
                                  return false;
                                return true;
                              })
                            : adminTab === "submissions"
                              ? (a.submissions || []).filter((s) => {
                                  if (
                                    assessmentBatchFilter !== "all" &&
                                    assessmentBatchFilter !== "course_wide" &&
                                    s.batch_id !== assessmentBatchFilter
                                  )
                                    return false;
                                  if (
                                    submissionStudentFilter !== "all" &&
                                    s.user_id !== submissionStudentFilter
                                  )
                                    return false;
                                  if (
                                    submissionStatusFilter !== "all" &&
                                    s.status !== submissionStatusFilter
                                  )
                                    return false;
                                  return true;
                                })
                              : a[adminTab] || [];
              return tableRows.length ? (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        {(adminTab === "batches"
                          ? [
                              "Batch",
                              "Course",
                              "Dates",
                              "Topics covered",
                              "Status",
                              "",
                            ]
                          : adminTab === "courses"
                            ? [
                                "Course Title",
                                "Immutable Course Fee",
                                "Currency",
                                "Topics",
                                "Tagged Batches",
                                "",
                              ]
                            : adminTab === "invitations"
                              ? ["Email", "Batch", "Role", "Agreed fee", ""]
                              : resourceTab
                                ? [
                                    "Resource",
                                    "Type & Format",
                                    "Topic",
                                    "Scope",
                                    "Status",
                                    "Actions",
                                  ]
                                : adminTab === "tests"
                                  ? [
                                      "Assessment",
                                      "Heading / Type",
                                      "Batch",
                                      "Questions & Marks",
                                      "Unlock Topic",
                                      "Duration",
                                      "Status",
                                      "Actions",
                                    ]
                                  : adminTab === "students"
                                    ? [
                                        "Name",
                                        "Email",
                                        "Phone",
                                        "Enrolled Batches",
                                        "Status",
                                        "Joined",
                                        "",
                                      ]
                                    : adminTab === "staff"
                                      ? [
                                          "Name",
                                          "Email",
                                          "Role",
                                          "Assigned Batches / Groups",
                                          "Status",
                                          "Joined",
                                          "",
                                        ]
                                      : adminTab === "submissions"
                                        ? [
                                            "Student",
                                            "Lab",
                                            "Batch",
                                            "Standardized File & Drive Path",
                                            "Status",
                                            "Submitted",
                                            "Actions",
                                          ]
                                        : adminTab === "tickets"
                                          ? [
                                              "Student",
                                              "Subject",
                                              "Category",
                                              "Status",
                                              "Created",
                                              "",
                                            ]
                                          : adminTab === "payments"
                                            ? [
                                                "Student",
                                                "Batch / Group",
                                                "Amount",
                                                "Reference",
                                                "Date",
                                                "",
                                              ]
                                            : ["Actor", "Action", "Record", "Date"]
                        ).map((h, i) => (
                          <th key={i}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {tableRows.map((v) => (
                        <tr key={v.id}>
                          {adminTab === "batches" ? (
                            <>
                              <td>
                                <b>{v.name}</b>
                              </td>
                              <td>
                                {
                                  a.courses.find((c) => c.id === v.course_id)
                                    ?.title
                                }
                              </td>
                              <td>
                                {date(v.start_date)}
                                <br />
                                <small>to {date(v.end_date)}</small>
                              </td>
                              <td>{v.covered}</td>
                              <td>
                                <Badge tone="green">{v.status}</Badge>
                              </td>
                              <td>
                                <div className="row gap wrap">
                                  <button
                                    className="text-btn"
                                    onClick={() => edit("batches", v)}
                                  >
                                    Edit
                                  </button>
                                  <button
                                    className="text-btn"
                                    onClick={() =>
                                      removeEntity("batches", v.id, v.name)
                                    }
                                  >
                                    Delete
                                  </button>
                                </div>
                              </td>
                            </>
                        ) : adminTab === "courses" ? (
                          (() => {
                            let topicCount = 0;
                            try {
                              topicCount = JSON.parse(v.syllabus || "[]").length;
                            } catch {}
                            const taggedBatches = (a.batches || []).filter(
                              (b) => b.course_id === v.id,
                            );
                            return (
                              <>
                                <td>
                                  <b>{v.title}</b>
                                </td>
                                <td>
                                  <Badge tone="green">
                                    {money(v.fee, v.currency)} · Locked
                                  </Badge>
                                </td>
                                <td>{v.currency}</td>
                                <td>{topicCount} topics</td>
                                <td>
                                  {taggedBatches.length ? (
                                    <div className="row gap wrap">
                                      {taggedBatches.map((tb) => (
                                        <Badge key={tb.id} tone="blue">
                                          {tb.name}
                                        </Badge>
                                      ))}
                                    </div>
                                  ) : (
                                    <small className="muted">None</small>
                                  )}
                                </td>
                                <td>
                                  <div className="row gap wrap">
                                    <button
                                      className="text-btn"
                                      onClick={() => edit("courses", v)}
                                    >
                                      Upload SOP / Edit Syllabus
                                    </button>
                                    {isHeadAdmin && (
                                      <button
                                        className="text-btn"
                                        onClick={() => cloneCourse(v)}
                                      >
                                        Clone Course
                                      </button>
                                    )}
                                    {isHeadAdmin &&
                                      taggedBatches.length === 0 && (
                                        <button
                                          className="text-btn"
                                          onClick={() =>
                                            removeEntity(
                                              "courses",
                                              v.id,
                                              v.title,
                                            )
                                          }
                                        >
                                          Delete
                                        </button>
                                      )}
                                  </div>
                                </td>
                              </>
                            );
                          })()
                        ) : adminTab === "invitations" ? (
                          <>
                            <td>{v.email}</td>
                            <td>{batchName(v.batch_id)}</td>
                            <td>{v.role}</td>
                            <td>
                              {money(
                                v.fee,
                                a.courses.find(
                                  (c) =>
                                    c.id ===
                                    a.batches.find((b) => b.id === v.batch_id)
                                      ?.course_id,
                                )?.currency,
                              )}
                            </td>
                            <td>
                              <div className="row gap">
                                <button
                                  className="text-btn"
                                  onClick={() => edit("invitations", v)}
                                >
                                  Edit
                                </button>
                                <button
                                  className="text-btn"
                                  onClick={() =>
                                    removeEntity("invitations", v.id, v.email)
                                  }
                                >
                                  Delete
                                </button>
                              </div>
                            </td>
                          </>
                        ) : resourceTab ? (
                          (() => {
                            const fmt = detectResourceFormat(v);
                            return (
                              <>
                                <td>
                                  {Boolean(
                                    v.published && (isHeadAdmin || v.batch_id),
                                  ) && (
                                    <input
                                      type="checkbox"
                                      aria-label={
                                        "Select " + v.title + " to unpublish"
                                      }
                                      checked={resourceSelection.includes(v.id)}
                                      onChange={(e) =>
                                        setResourceSelection((current) =>
                                          e.target.checked
                                            ? [...current, v.id]
                                            : current.filter(
                                                (id) => id !== v.id,
                                              ),
                                        )
                                      }
                                    />
                                  )}{" "}
                                  <b>{v.title}</b><br /><ResourceTime item={v} />
                                </td>
                                <td>
                                  <div className="row gap wrap">
                                    <span>{kindName[v.kind] || v.kind}</span>
                                    <Badge tone={fmt.tone}>{fmt.label}</Badge>
                                  </div>
                                </td>
                                <td>
                                  Day {v.topic_order} · {v.topic}
                                </td>
                                <td>
                                  {v.batch_id
                                    ? batchName(v.batch_id)
                                    : "All course batches"}
                                </td>
                                <td>
                                  <Badge tone={v.published ? "green" : "amber"}>
                                    {v.published ? "Published" : "Draft"}
                                  </Badge>
                                </td>
                                <td>
                                  <div className="row gap wrap">
                                    <button
                                      className="text-btn"
                                      onClick={() => edit("content", v)}
                                    >
                                      Edit
                                    </button>
                                    {Boolean(
                                      v.published &&
                                        (isHeadAdmin || v.batch_id),
                                    ) && (
                                      <button
                                        className="text-btn"
                                        disabled={busy}
                                        onClick={() =>
                                          act(
                                            () =>
                                              api("admin/unpublish-content", {
                                                ids: [v.id],
                                              }),
                                            "Resource reverted to draft.",
                                          )
                                        }
                                      >
                                        Revert to Draft
                                      </button>
                                    )}
                                    {Boolean(
                                      !v.published &&
                                        (isHeadAdmin || v.batch_id),
                                    ) && (
                                      <button
                                        className="text-btn"
                                        disabled={busy}
                                        onClick={() =>
                                          act(
                                            () =>
                                              api("admin/save", {
                                                entity: "content",
                                                values: { ...v, published: 1 },
                                              }),
                                            "Resource published.",
                                          )
                                        }
                                      >
                                        Publish
                                      </button>
                                    )}
                                    <button
                                      className="text-btn"
                                      onClick={() =>
                                        removeEntity("content", v.id, v.title)
                                      }
                                    >
                                      Delete
                                    </button>
                                  </div>
                                </td>
                              </>
                            );
                          })()
                        ) : adminTab === "tests" ? (
                          (() => {
                            let qs = [];
                            try {
                              qs = JSON.parse(v.questions || "[]");
                            } catch {}
                            const totalMarks =
                              Math.round(
                                qs.reduce(
                                  (s, q) => s + (Number(q.marks) || 0),
                                  0,
                                ) * 100,
                              ) / 100 || 100;
                            const headingLabel =
                              v.kind === "weekly"
                                ? "Weekly Assessment"
                                : v.kind === "daily"
                                  ? "Daily Assessment"
                                  : "Assessment";
                            return (
                              <>
                                <td>
                                  <b>{v.title}</b>
                                  {v.generated_at && <div><small>Generated {timestamp(v.generated_at)}</small></div>}
                                  {v.saved_at && <div><small>Saved {timestamp(v.saved_at)}</small></div>}
                                  {v.published_at && <div><small>Last published {timestamp(v.published_at)}</small></div>}
                                </td>
                                <td>
                                  <div className="row gap wrap">
                                    <Badge
                                      tone={
                                        v.kind === "daily"
                                          ? "green"
                                          : v.kind === "weekly"
                                            ? "blue"
                                            : "purple"
                                      }
                                    >
                                      {headingLabel}
                                    </Badge>
                                    {Boolean(v.ai_generated) && (
                                      <Badge tone="blue">DeepSeek AI</Badge>
                                    )}
                                  </div>
                                </td>
                                <td>
                                  {v.batch_id
                                    ? batchName(v.batch_id)
                                    : "All course batches"}
                                </td>
                                <td>
                                  <b>
                                    {qs.length} Qs · {totalMarks} pts
                                  </b>
                                </td>
                                <td>Topic {v.topic_order}</td>
                                <td>{v.duration} min</td>
                                <td>
                                  <Badge tone={v.published ? "green" : "amber"}>
                                    {v.published ? "Published" : "Draft"}
                                  </Badge>
                                </td>
                                <td>
                                  <div className="row gap wrap">
                                    <button
                                      className={
                                        v.published ? "text-btn" : "button"
                                      }
                                      style={
                                        !v.published
                                          ? {
                                              padding: "6px 12px",
                                              minHeight: "30px",
                                              fontSize: "10px",
                                            }
                                          : undefined
                                      }
                                      onClick={() =>
                                        setModal({
                                          type: "test_preview",
                                          item: v,
                                        })
                                      }
                                    >
                                      {v.published
                                        ? "Preview"
                                        : "Preview & Publish"}
                                    </button>
                                    <button
                                      className="text-btn"
                                      onClick={() => edit("tests", v)}
                                    >
                                      Edit
                                    </button>
                                    {Boolean(
                                      v.published &&
                                        (isHeadAdmin || v.batch_id),
                                    ) && (
                                      <button
                                        className="text-btn"
                                        disabled={busy}
                                        onClick={() =>
                                          act(
                                            () =>
                                              api("admin/publish-test", {
                                                test_id: v.id,
                                                published: false,
                                              }),
                                            "Assessment reverted to draft.",
                                          )
                                        }
                                      >
                                        Revert to Draft
                                      </button>
                                    )}
                                    <button
                                      className="text-btn"
                                      onClick={() =>
                                        removeEntity("tests", v.id, v.title)
                                      }
                                    >
                                      Delete
                                    </button>
                                  </div>
                                </td>
                              </>
                            );
                          })()
                        ) : adminTab === "students" ? (
                          (() => {
                            const userBatches = a.enrollments
                              .filter((e) => e.user_id === v.id)
                              .map((e) => batchName(e.batch_id));
                            return (
                              <>
                                <td>
                                  <button
                                    className="text-btn"
                                    onClick={() =>
                                      setModal({ type: "student360", item: v })
                                    }
                                  >
                                    <b>{v.name}</b> ↗
                                  </button>
                                </td>
                                <td>{v.email}</td>
                                <td>{v.phone || "—"}</td>
                                <td>
                                  <div className="row gap wrap">
                                    {userBatches.map((bn, idx) => (
                                      <Badge key={"b-" + idx} tone="green">
                                        {bn}
                                      </Badge>
                                    ))}
                                    {!userBatches.length && (
                                      <small className="muted">
                                        Not assigned
                                      </small>
                                    )}
                                  </div>
                                </td>
                                <td>
                                  <Badge tone={v.active ? "green" : "amber"}>
                                    {v.active ? "Active" : "Archived"}
                                  </Badge>
                                </td>
                                <td>{date(v.created)}</td>
                                <td>
                                  <div className="row gap wrap">
                                    <button
                                      className="text-btn"
                                      onClick={() =>
                                        setModal({ type: "student360", item: v })
                                      }
                                    >
                                      360° Profile
                                    </button>
                                    {isHeadAdmin && (
                                      <>
                                        <button
                                          className="text-btn"
                                          onClick={() =>
                                            act(
                                              () =>
                                                api("admin/access", {
                                                  user_id: v.id,
                                                  active: !v.active,
                                                }),
                                              v.active
                                                ? `Archived ${v.name}.`
                                                : `Restored ${v.name}.`,
                                            )
                                          }
                                        >
                                          {v.active ? "Archive" : "Restore"}
                                        </button>
                                        <button
                                          className="text-btn"
                                          onClick={() => {
                                            if (
                                              typeof window !== "undefined" &&
                                              window.confirm &&
                                              !window.confirm(
                                                "Permanently delete this student and all their records?",
                                              )
                                            )
                                              return;
                                            removeEntity(
                                              "users",
                                              v.id,
                                              v.name,
                                            );
                                          }}
                                        >
                                          Delete Permanently
                                        </button>
                                      </>
                                    )}
                                  </div>
                                </td>
                              </>
                            );
                          })()
                        ) : adminTab === "staff" ? (
                          (() => {
                            const assignedBatches = (a.batches || []).filter(
                              (b) => {
                                try {
                                  const cfg = JSON.parse(b.config || "{}");
                                  return (
                                    cfg.trainer_id === v.id ||
                                    (Array.isArray(cfg.trainer_ids) &&
                                      cfg.trainer_ids.includes(v.id))
                                  );
                                } catch {
                                  return false;
                                }
                              },
                            );
                            return (
                              <>
                                <td>
                                  <b>{v.name}</b>
                                </td>
                                <td>
                                  {v.email}
                                  {v.phone ? (
                                    <>
                                      <br />
                                      <small className="muted">{v.phone}</small>
                                    </>
                                  ) : null}
                                </td>
                                <td>
                                  <Badge
                                    tone={
                                      v.role === "admin" ? "blue" : "purple"
                                    }
                                  >
                                    {v.role === "admin"
                                      ? "Head / Admin"
                                      : "Trainer / Instructor"}
                                  </Badge>
                                </td>
                                <td>
                                  {v.role === "admin" ? (
                                    <Badge tone="blue">All Batches</Badge>
                                  ) : assignedBatches.length ? (
                                    <div className="row gap wrap">
                                      {assignedBatches.map((ab) => (
                                        <Badge key={ab.id} tone="purple">
                                          {ab.name}
                                        </Badge>
                                      ))}
                                    </div>
                                  ) : (
                                    <small className="muted">
                                      No batch assigned
                                    </small>
                                  )}
                                </td>
                                <td>
                                  <Badge tone={v.active ? "green" : "amber"}>
                                    {v.active ? "Active" : "Archived"}
                                  </Badge>
                                </td>
                                <td>{date(v.created)}</td>
                                <td>
                                  {isHeadAdmin && (
                                    <div className="row gap wrap">
                                      {v.id !== boot.user.id && (
                                        <button
                                          className="text-btn"
                                          onClick={() =>
                                            setModal({ type: "role", item: v })
                                          }
                                        >
                                          Change Role
                                        </button>
                                      )}
                                      <button
                                        className="text-btn"
                                        onClick={() =>
                                          setModal({
                                            type: "reset_password",
                                            item: v,
                                          })
                                        }
                                      >
                                        Reset Password
                                      </button>
                                      {v.id !== boot.user.id && (
                                        <button
                                          className="text-btn"
                                          onClick={() =>
                                            act(
                                              () =>
                                                api("admin/access", {
                                                  user_id: v.id,
                                                  active: !v.active,
                                                }),
                                              v.active
                                                ? `Archived ${v.name}.`
                                                : `Enabled ${v.name}.`,
                                            )
                                          }
                                        >
                                          {v.active ? "Archive" : "Enable"}
                                        </button>
                                      )}
                                    </div>
                                  )}
                                </td>
                              </>
                            );
                          })()
                        ) : adminTab === "submissions" ? (
                          (() => {
                            const studentLabel = name(v.user_id);
                            const logicalFolder = logicalLabAnswerPath(
                              studentLabel,
                              "",
                            );
                            return (
                              <>
                                <td>
                                  <b>{studentLabel}</b>
                                </td>
                                <td>
                                  <b>{title(v.content_id)}</b>
                                </td>
                                <td>{batchName(v.batch_id)}</td>
                                <td>
                                  {v.file_id ? (
                                    <div>
                                      <code>
                                        {v.file_name || "Attached solution"}
                                      </code>
                                      <small
                                        className="muted"
                                        style={{ display: "block" }}
                                      >
                                        {logicalFolder}/
                                      </small>
                                      {v.drive_url ? (
                                        <a
                                          href={v.drive_url}
                                          target="_blank"
                                          rel="noreferrer"
                                          className="badge green"
                                          style={{ marginTop: "4px" }}
                                        >
                                          Drive synced ↗
                                        </a>
                                      ) : v.drive_status &&
                                        v.drive_status !== "not_requested" ? (
                                        <Badge
                                          tone={
                                            v.drive_status === "pending"
                                              ? "amber"
                                              : ""
                                          }
                                        >
                                          Drive: {v.drive_status}
                                        </Badge>
                                      ) : null}
                                    </div>
                                  ) : (
                                    <small className="muted">
                                      Text solution
                                    </small>
                                  )}
                                </td>
                                <td>
                                  <Badge
                                    tone={
                                      v.status === "accepted"
                                        ? "green"
                                        : "amber"
                                    }
                                  >
                                    {v.status.replaceAll("_", " ")}
                                  </Badge>
                                </td>
                                <td>{date(v.created)}</td>
                                <td>
                                  <button
                                    className="text-btn"
                                    onClick={() =>
                                      setModal({ type: "review", item: v })
                                    }
                                  >
                                    Review
                                  </button>
                                </td>
                              </>
                            );
                          })()
                        ) : adminTab === "tickets" ? (
                          <>
                            <td>{name(v.user_id)}</td>
                            <td>
                              <b>{v.subject}</b>
                            </td>
                            <td>
                              <Badge tone="blue">
                                {v.category || "academic"}
                              </Badge>
                            </td>
                            <td>
                              <Badge
                                tone={
                                  v.status === "resolved" ? "green" : "amber"
                                }
                              >
                                {v.status}
                              </Badge>
                            </td>
                            <td>{date(v.created)}</td>
                            <td>
                              <button
                                className="text-btn"
                                onClick={() =>
                                  setModal({ type: "reply", item: v })
                                }
                              >
                                Reply
                              </button>
                            </td>
                          </>
                        ) : adminTab === "payments" ? (
                          (() => {
                            const e = a.enrollments.find(
                              (e) => e.id === v.enrollment_id,
                            );
                            return (
                              <>
                                <td>{name(e?.user_id)}</td>
                                <td>{batchName(e?.batch_id)}</td>
                                <td>
                                  {money(
                                    v.amount,
                                    a.courses.find(
                                      (c) =>
                                        c.id ===
                                        a.batches.find(
                                          (b) => b.id === e?.batch_id,
                                        )?.course_id,
                                    )?.currency,
                                  )}
                                </td>
                                <td>{v.reference}</td>
                                <td>{date(v.paid_at)}</td>
                                <td>
                                  {isHeadAdmin && (
                                    <button
                                      className="text-btn"
                                      onClick={() =>
                                        removeEntity(
                                          "payments",
                                          v.id,
                                          v.reference,
                                        )
                                      }
                                    >
                                      Void
                                    </button>
                                  )}
                                </td>
                              </>
                            );
                          })()
                        ) : (
                          <>
                            <td>{name(v.actor)}</td>
                            <td>{v.action}</td>
                            <td>
                              <code>{v.entity.slice(0, 16)}</code>
                            </td>
                            <td>{date(v.created)}</td>
                          </>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <Empty
                title={
                  adminTab === "submissions"
                    ? "All caught up"
                    : adminTab === "tickets"
                      ? "No open conversations"
                      : adminTab === "students"
                        ? "No students found"
                        : adminTab === "staff"
                          ? "No trainers or admins yet"
                          : "A fresh start"
                }
                body={
                  adminTab === "submissions"
                    ? "Student lab submissions will appear here for review."
                    : adminTab === "students"
                      ? "Click + Create Student above to add a student account, then assign them to a Batch Group."
                      : adminTab === "staff"
                        ? "Head Administrators can add Trainer or Admin accounts from this tab."
                        : adminTab === "invitations"
                          ? "Enroll students using the email they will use to sign in. This records their enrollment; it does not send email."
                          : "New records will appear here as your campus grows."
                }
              />
            );
            })()}
          </section>
        )}
      </>
    );
  }

  return (
    <div className="app-shell">
      {!onboarding && (
        <Tour
          key={boot.user.id + adminMode}
          user={boot.user}
          blocked={!!modal}
          adminMode={adminMode}
          onNavigate={(p) => {
            if (adminMode) {
              navigateAdmin(p === "dashboard" ? "overview" : p);
            } else navigate(p);
          }}
        />
      )}
      <div
        className={"mobile-shade " + (mobile ? "visible" : "")}
        onClick={() => setMobile(false)}
      />
      <aside className={"sidebar " + (mobile ? "open" : "")} inert={modal?.type === "quiz" && Boolean(modal.test.session)}>
        <a
          className="brand"
          href="#"
          onClick={(e) => {
            e.preventDefault();
            navigate("dashboard");
          }}
        >
          <div className="logo-window">
            <img src="/brand.png" alt="ARKS global asia" />
          </div>
          <span>
            INSTITUTES <i /> LEARNING CAMPUS
          </span>
        </a>
        <div className="workspace-label">
          {adminMode
            ? boot.user.role === "trainer"
              ? "TRAINER WORKSPACE"
              : "ADMIN WORKSPACE"
            : "STUDENT WORKSPACE"}
        </div>
        <nav id="campus-navigation">
          {adminMode
            ? ADMIN_WORKSPACES.map((w) => {
                const Icon = icons[w.id] || Settings;
                const active = activeWorkspace.id === w.id;
                return (
                  <button
                    key={w.id}
                    className={active ? "active" : ""}
                    onClick={() => {
                      navigateAdmin(w.defaultTab, w.id);
                    }}
                  >
                    <Icon size={19} />
                    <span>{w.label}</span>
                  </button>
                );
              })
            : nav.map(([id, label]) => {
                const Icon = icons[id];
                return (
                  <button
                    key={id}
                    className={page === id ? "active" : ""}
                    onClick={() => navigate(id)}
                  >
                    <Icon size={19} />
                    <span>{label}</span>
                    {id === "tests" &&
                      tests.filter((t) => !t.locked).length > 0 && (
                        <span className="nav-count">
                          {tests.filter((t) => !t.locked).length}
                        </span>
                      )}
                  </button>
                );
              })}
        </nav>
        <div className="sidebar-bottom">
          <div className="help-card">
            <span className="help-dot" />
            <h3>Big goals. Small steps.</h3>
            <p>
              We’re here for every part
              <br />
              of your learning journey.
            </p>
            <button
              className="text-btn"
              onClick={() => {
                navigate("tickets");
              }}
            >
              Let’s talk <ArrowUpRight size={14} />
            </button>
          </div>
          {isStaffRole(boot.user.role) && (
            <button
              className="mode-switch"
              onClick={() => {
                if (adminMode) navigate("dashboard");
                else navigateAdmin("overview");
              }}
            >
              <Settings size={18} />
              {adminMode ? "Switch to student view" : boot.user.role === "trainer" ? "Trainer portal" : "Admin portal"}
              <ArrowUpRight size={15} />
            </button>
          )}
          <button
            className="user-card"
            onClick={() => setModal({ type: "profile" })}
          >
            <div className="avatar">
              {boot.user.name
                .split(" ")
                .map((s) => s[0])
                .slice(0, 2)
                .join("")
                .toUpperCase()}
            </div>
            <div>
              <strong>{boot.user.name}</strong>
              <span>
                {adminMode
                  ? boot.user.role === "trainer"
                    ? "Trainer / Instructor"
                    : "Head / Administrator"
                  : "My learning profile"}
              </span>
            </div>
            <ChevronRight size={16} />
          </button>
        </div>
      </aside>
      <div className="main-shell" inert={modal?.type === "quiz" && Boolean(modal.test.session)}>
        <header className="topbar">
          <div className="row gap">
            <button
              className="icon-btn mobile-menu"
              aria-label="Open navigation"
              aria-controls="campus-navigation"
              aria-expanded={mobile}
              onClick={() => setMobile(true)}
            >
              <Menu size={21} />
            </button>
            {navDepth > 0 && <button className="text-btn campus-back" onClick={() => window.history.back()}>← Back</button>}
            <span className="breadcrumb">
              <button
                className="text-btn"
                onClick={() => {
                  if (adminMode) navigateAdmin("overview");
                  else navigate("dashboard");
                }}
              >
                Campus
              </button>{" "}
              <ChevronRight size={13} />{" "}
              <b>
                {adminMode
                  ? activeWorkspace.label
                  : nav.find((n) => n[0] === page)?.[1] || "Overview"}
              </b>
            </span>
          </div>
          <div className="header-right">
            {!adminMode && (
              <label className="search">
                <Search size={17} />
                <input
                  aria-label="Search your resources"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search your campus…"
                />
                <kbd>⌕</kbd>
              </label>
            )}
            {!appInstalled && (
              <button type="button" className="button secondary campus-install-header" aria-label="Install campus app" onClick={installCampus}>
                <Download size={16} aria-hidden="true" /> Install app
              </button>
            )}
            {(() => {
              const hasUnreadNotifications = activeNotifications.some(
                (n) => !seenNotifAt || String(n.created) > String(seenNotifAt),
              );
              return (
                <button
                  className="icon-btn notification"
                  aria-label="View campus updates"
                  onClick={() => {
                    setModal({ type: "updates" });
                    if (adminMode) refresh().catch((e) => toast(e.message));
                  }}
                >
                  <Bell size={19} />
                  {(hasUnreadNotifications ||
                    (!adminMode && upcoming.length > 0)) && <i />}
                </button>
              );
            })()}
            <span className="header-divider" />
            <button
              className="avatar small"
              aria-label="Open profile"
              onClick={() => setModal({ type: "profile" })}
            >
              {boot.user.name[0].toUpperCase()}
            </button>
          </div>
        </header>
        <main>
          <div className="context-bar">
            <div className="row gap">
              <span className="small-dot" />
              <span>
                {adminMode
                  ? "A little care. A better learning experience."
                  : "Let’s make today a step forward."}
              </span>
            </div>
            {!adminMode && boot.batches.length > 0 && (
              <label className="batch-select">
                <Layers size={15} />
                <select
                  aria-label="Select batch"
                  value={batchId}
                  onChange={(e) => {
                    setBatchId(e.target.value);
                    setSearch("");
                  }}
                >
                  {boot.batches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
                <ChevronDown size={14} />
              </label>
            )}
          </div>
          {(error || workspaceError) && (
            <div className="error-banner" role="alert">
              {error || workspaceError}{" "}
              <button onClick={retryWorkspace}>
                Retry
              </button>
            </div>
          )}
          {(adminMode ? adminData : data)?.assessment_schema_ready === false && (
            <div className="info-strip" role="status">New assessment attempts and retry requests are paused while the campus database is being updated.</div>
          )}
          {examNotice && <div className="error-banner" role="alert">Attempt closed. {examNotice}<button onClick={() => { setExamNotice(""); refresh().catch((e) => toast(e.message)); }}>Dismiss and refresh</button></div>}
          {boot.user.role === "student" && !onboarding && !modal && !pushPromptDismissed && (
            <PushPreferences request={api} onInstall={installCampus} onDismiss={() => {
              setPushPromptDismissed(true);
              try { window.sessionStorage.setItem("arks-push-dismissed-" + boot.user.id, "1"); } catch {}
            }} />
          )}
          {Content()}
          <footer>
            <span>
              © {new Date().getFullYear()} Arks Global Asia Institutes
            </span>
            <div>
              <button onClick={logout}>
                Sign out
              </button>
              <button onClick={() => setModal({ type: "policies" })}>Campus policies</button>
            </div>
          </footer>
        </main>
      </div>
      {notice && (
        <div className="toast" role="status">
          <CheckCircle2 size={18} />
          {notice}
          <button
            aria-label="Dismiss notification"
            onClick={() => setNotice("")}
          >
            <X size={15} />
          </button>
        </div>
      )}
      {(modal || onboarding) && (
        <Modal
          key={modal?.type}
          exam={Boolean(modal?.type === "quiz" && modal.test.session)}
          backLabel={modal?.type === "resource" ? modal.previous ? "Back to performance" : page === "resources" ? "Back to library" : "Back" : ""}
          title={
            onboarding
              ? "Your next chapter starts here"
              : modal?.type === "resource"
                ? modal.item.title
                : modal?.type === "editor"
                  ? (modal.item?.id ? "Edit " : "Create ") +
                    {
                      invitations: "enrollment",
                      content: "resource",
                      tests: "assessment",
                      batches: "batch",
                      courses: "course",
                    }[modal.entity]
                  : modal?.type === "quiz"
                    ? modal.test.title
                    : modal?.type === "student360"
                      ? `Student 360° Profile — ${modal.item.name}`
                      : modal?.type === "grade_override"
                        ? "Manual Grade & Feedback Override"
                        : modal?.type === "test_preview"
                          ? "Assessment Preview & Publish"
                          : {
                            ticket: "How can we help?",
                            profile: "Your campus profile",
                            result: "A little feedback goes a long way",
                            payment: "Record a payment",
                            project_upload: "Add real-world project",
                            payment_lookup: "Find recorded payment",
                            install_app: "Install the campus app",
                            review: "Review lab submission",
                            reply: "Reply to a query",
                            role: "Change account role",
                            create_student: "Create Student",
                            create_staff: "Create Trainer / Admin",
                            reset_password: "Reset Staff Password",
                            updates: "Your campus updates",
                            staff_alert: "Send a campus alert",
                            policies: "Campus policies",
                            "assessment-start": "Before you start",
                            "request-retry": "Request an assessment retry",
                            performance: "360° learning performance",
                          }[modal?.type] || "Campus"
          }
          close={() => {
            if (onboarding) setOnboarding(false);
            else if (examRunning.current) interruptAssessment("navigation");
            else if (modal?.type === "assessment-start") {
              if (examStarting.current) return;
              leaveAssessmentFullscreen();
              setModal(null);
            }
            else setModal(modal?.previous || null);
          }}
        >
          {onboarding || modal?.type === "profile" ? (
            <ProfileForm
              user={boot.user}
              onboarding={onboarding}
              onLogout={() => logout().catch((e) => toast(e.message))}
              save={async (values) => {
                if (
                  await act(
                    () => api("profile", values),
                    "Profile saved. You’re ready to learn.",
                  )
                ) {
                  setOnboarding(false);
                  setModal(null);
                  await init();
                }
              }}
            />
          ) : modal.type === "policies" ? (
            <CampusPolicies />
          ) : modal.type === "resource" ? (
            <ResourceDetail
              item={modal.item}
              user={boot.user}
              complete={done.has(modal.item.id)}
              submissions={(data?.submissions || []).filter(
                (s) => s.content_id === modal.item.id,
              )}
              busy={busy}
              mark={() =>
                act(
                  () =>
                    api("complete", {
                      content_id: modal.item.id,
                      batch_id: batchId,
                      complete: !done.has(modal.item.id),
                    }),
                  "Progress updated",
                )
              }
              submit={async (values) => {
                if (
                  await act(
                    () =>
                      api("submissions", {
                        ...values,
                        content_id: modal.item.id,
                        batch_id: batchId,
                      }),
                    "Lab submitted for review.",
                  )
                )
                  setModal(null);
              }}
            />
          ) : modal.type === "ticket" ? (
            <SimpleForm
              initial={{ category: "academic" }}
              fields={[
                [
                  "category",
                  "Category",
                  "select",
                  ["academic", "lab", "assessment", "fees", "technical"],
                ],
                ["subject", "Subject", "text"],
                ["body", "Tell us a little more", "textarea"],
              ]}
              save={async (values) => {
                if (
                  await act(
                    () => api("tickets", { ...values, batch_id: batchId }),
                    "Your query has been sent to the team.",
                  )
                )
                  setModal(null);
              }}
              label="Send query"
            />
          ) : modal.type === "assessment-start" ? (
            <div className="prose">
              <div className="info-strip">
                <span>
                  <b>Supervised assessment (100 points).</b> Check fullscreen
                  before starting the timer. Once the test starts, leaving the
                  assessment can end the attempt.
                </span>
              </div>
              <p>
                If an unexpected disruption closes your test, you can submit a
                written justification for your batch trainer to review in{" "}
                <b>Retry Requests</b> (approving unlocks a fresh re-attempt;
                declining finalizes the attempt at 0 / 100 points).
              </p>
              <p>
                DeepSeek assists with rubric grading and diagnostic coaching
                feedback. Contact your trainer before starting if you need an
                accommodation.
              </p>
              {modal.setup?.issue && <p className="form-error" role="alert">{modal.setup.issue}</p>}
              {modal.setup?.ready ? (
                <>
                  <p role="status">{modal.setup.fullscreen ? "Fullscreen is ready." : "This browser uses a supervised browser window."}</p>
                  <Button disabled={busy} onClick={() => startAssessment(modal.item, modal.setup)}>Start timed assessment</Button>
                </>
              ) : (
                <Button disabled={busy} onClick={prepareAssessment}>Check fullscreen</Button>
              )}
            </div>
          ) : modal.type === "request-retry" ? (
            <>
              <div className="info-strip">
                <span>
                  <b>Assessment session ended:</b>{" "}
                  {modal.item.interruption ||
                    "Full-screen or window focus was lost."}
                </span>
              </div>
              {modal.item.title && (
                <p>
                  <b>Assessment:</b> {modal.item.title}
                </p>
              )}
              <p>
                Submit a clear explanation (30–3,000 characters) for your batch
                trainer. If approved, this assessment will unlock for a fresh
                attempt; if declined, the attempt is finalized with{" "}
                <b>0 / 100 points</b>.
              </p>
              <SimpleForm
                fields={[
                  [
                    "explanation",
                    "Describe what happened and why you are requesting a retry (minimum 30 characters)",
                    "textarea",
                  ],
                ]}
                initial={{ explanation: "" }}
                label="Submit justification to trainer"
                save={async ({ explanation }) => {
                  if (
                    await act(
                      () =>
                        api("tests/retry", {
                          attempt_id: modal.item.id,
                          explanation,
                        }),
                      "Retry justification sent to your trainer.",
                    )
                  )
                    setModal(null);
                }}
              />
            </>
          ) : modal.type === "quiz" ? (
            <Quiz
              test={modal.test}
              key={modal.test.id + (modal.test.session || "")}
              finish={async (answers) => {
                setBusy(true);
                try {
                  const r = await api("tests/submit", {
                    attempt_id: modal.test.id,
                    session: modal.test.session,
                    answers,
                  });
                  endAssessment();
                  setModal({ type: "result", result: r });
                  await refresh();
                } catch (e) {
                  toast(e.message);
                } finally {
                  setBusy(false);
                }
              }}
              busy={busy}
            />
          ) : modal.type === "result" ? (
            <Result
              result={modal.result}
              onRefresh={() => viewResult(modal.result.id)}
              onPerformance={() => viewResult(modal.result.id, "performance")}
            />
          ) : modal.type === "performance" ? (
            <Performance result={modal.result} back={() => viewResult(modal.result.id)} open={(resource) => setModal({ type: "resource", item: resource, previous: modal })} />
          ) : modal.type === "project_upload" ? (
            <ProjectUpload
              batches={adminData.batches.filter((entry) => entry.course_id !== "unassigned")}
              selectedBatch={contentBatchFilter !== "all" && contentBatchFilter !== "course_wide" ? contentBatchFilter : batch?.id}
              selectedDay={contentDayFilter}
              busy={busy}
              save={async (values) => {
                if (await act(() => api("admin/create-project", values), values.published ? "Project published." : "Project saved as draft.")) {
                  setContentBatchFilter(values.batch_id);
                  setContentDayFilter(String(values.topic_order));
                  setContentFormatFilter("all");
                  setContentStatusFilter("all");
                  setModal(null);
                }
              }}
            />
          ) : modal.type === "editor" ? (
            <Editor
              entity={modal.entity}
              item={modal.item}
              data={adminData}
              user={boot.user}
              save={async (values) => {
                if (
                  await act(
                    () => api("admin/save", { entity: modal.entity, values }),
                    "Changes saved.",
                  )
                ) {
                  setModal(null);
                  await init();
                }
              }}
            />
          ) : modal.type === "install_app" ? (
            <InstallInstructions />
          ) : modal.type === "payment_lookup" ? (
            <SimpleForm
              fields={[["reference", "Bank or payment provider reference", "text"]]}
              label="Find payment"
              save={async ({ reference }) => {
                const record = await api("admin/payment-lookup", { reference });
                showRecordedPayment(record, "Recorded payment found.");
              }}
            />
          ) : modal.type === "payment" ? (
            <PaymentForm
              data={adminData}
              initialEnrollmentId={modal.enrollment_id}
              batchId={paymentBatch}
              save={async (values) => {
                try {
                  const record = await api("admin/payment", values);
                  showRecordedPayment(record, record.already_recorded ? "Payment already recorded." : "Payment recorded.", Boolean(record.already_recorded));
                } catch (error) {
                  if (!error.recordedPayment?.payment) throw error;
                  showRecordedPayment(error.recordedPayment, "This reference is already used for the payment shown below.");
                }
              }}
            />
          ) : modal.type === "review" ? (
            <>
              <p className="prewrap">{modal.item.body}</p>
              {modal.item.file_id && (
                <div className="row gap wrap">
                  <a
                    className="button secondary"
                    href={campusUrl("/api/files/" + modal.item.file_id + "?inline=1")}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Preview submission ↗
                  </a>
                  <a
                    className="button secondary"
                    href={campusUrl("/api/files/" + modal.item.file_id)}
                  >
                    <Download size={15} /> Download submission
                  </a>
                </div>
              )}
              <SimpleForm
                initial={modal.item}
                fields={[
                  [
                    "status",
                    "Review status",
                    "select",
                    ["submitted", "accepted", "revision_requested"],
                  ],
                  ["feedback", "Feedback for the student", "textarea"],
                ]}
                save={async (values) => {
                  if (
                    await act(
                      () =>
                        api("admin/review", { ...values, id: modal.item.id }),
                      "Review saved.",
                    )
                  )
                    setModal(null);
                }}
                label="Save review"
              />
            </>
          ) : modal.type === "reply" ? (
            <>
              <div className="row gap">
                <Badge tone="blue">{modal.item.category || "academic"}</Badge>
                <Badge tone={modal.item.status === "resolved" ? "green" : "amber"}>
                  {modal.item.status}
                </Badge>
              </div>
              <h3>{modal.item.subject}</h3>
              {(() => {
                let thread = [];
                try {
                  thread = JSON.parse(modal.item.messages || "[]");
                } catch {}
                return thread.length ? (
                  <div className="ticket-thread">
                    {thread.map((m) => (
                      <div
                        key={m.id || m.created}
                        className={
                          isStaffRole(m.role) ? "reply" : "ticket-message"
                        }
                      >
                        <b>
                          {m.author_name || m.role} ({m.role}) ·{" "}
                          <small>{date(m.created)}</small>
                        </b>
                        <p className="prewrap">{m.body}</p>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="prewrap">{modal.item.body}</p>
                );
              })()}
              <SimpleForm
                initial={{ reply: "", status: modal.item.status }}
                fields={[
                  ["reply", "Your reply", "textarea"],
                  ["status", "Status", "select", ["open", "resolved"]],
                ]}
                save={async (values) => {
                  if (
                    await act(
                      () =>
                        api("admin/reply", { ...values, id: modal.item.id }),
                      "Reply saved.",
                    )
                  )
                    setModal(null);
                }}
                label="Send reply"
              />
            </>
          ) : modal.type === "create_student" ? (
            <>
              <p>
                Create a student account without assigning a batch yet. You can
                assign students to cohorts anytime in <b>Groups &amp; Members</b>.
              </p>
              <SimpleForm
                fields={[
                  ["name", "Full name", "text"],
                  ["email", "Email address", "email"],
                  ["phone", "Phone number (optional)", "tel"],
                ]}
                save={async (values) => {
                  if (
                    await act(
                      () =>
                        api("admin/users", {
                          name: values.name,
                          email: values.email,
                          phone: values.phone || "",
                          role: "student",
                        }),
                      "Student created.",
                    )
                  )
                    setModal(null);
                }}
                label="Create Student"
              />
            </>
          ) : modal.type === "create_staff" ? (
            <>
              <p>
                Add a <b>Trainer / Instructor</b> or <b>Head / Administrator</b>{" "}
                account. Provide a password (14+ chars) to enable immediate
                email &amp; password sign-in, or leave it blank for Google
                OAuth.
              </p>
              <SimpleForm
                initial={{ role: "trainer" }}
                fields={[
                  ["name", "Full name", "text"],
                  ["email", "Email address", "email"],
                  ["phone", "Phone number (optional)", "tel"],
                  [
                    "role",
                    "Account role",
                    "select",
                    [
                      { value: "trainer", label: "Trainer / Instructor" },
                      { value: "admin", label: "Head / Administrator" },
                    ],
                  ],
                  [
                    "optional_password",
                    "Password (optional, 14+ chars for password sign-in)",
                    "password",
                  ],
                ]}
                save={async (values) => {
                  if (
                    await act(
                      () =>
                        api("admin/users", {
                          name: values.name,
                          email: values.email,
                          phone: values.phone || "",
                          role: values.role,
                          password: values.optional_password || undefined,
                        }),
                      "Staff account created.",
                    )
                  )
                    setModal(null);
                }}
                label="Create Trainer / Admin"
              />
            </>
          ) : modal.type === "reset_password" ? (
            <>
              <p>
                Set or reset the staff sign-in password for{" "}
                <b>{modal.item.name}</b> ({modal.item.email}). Passwords must be
                at least 14 characters.
              </p>
              <SimpleForm
                fields={[
                  [
                    "password",
                    "New password (at least 14 characters)",
                    "password",
                  ],
                ]}
                save={async (values) => {
                  if (
                    await act(
                      () =>
                        api("admin/password", {
                          email: modal.item.email,
                          name: modal.item.name,
                          role: modal.item.role,
                          password: values.password,
                        }),
                      "Staff password updated.",
                    )
                  )
                    setModal(null);
                }}
                label="Save password"
              />
            </>
          ) : modal.type === "role" ? (
            <>
              <p>
                Update permissions for <b>{modal.item.name}</b>.{" "}
                <b>Head / Admin</b> manages everything including courses, team
                roles, and fees; <b>Trainer / Instructor</b> manages batches,
                Drive Sync Up, content approvals, live sessions, assessments,
                labs, and queries.
              </p>
              <SimpleForm
                initial={modal.item}
                fields={[
                  [
                    "role",
                    "Account role",
                    "select",
                    ["student", "trainer", "admin"],
                  ],
                ]}
                save={async (values) => {
                  if (
                    await act(
                      () =>
                        api("admin/role", {
                          id: modal.item.id,
                          role: values.role,
                        }),
                      "Role updated.",
                    )
                  )
                    setModal(null);
                }}
                label="Update role"
              />
            </>
          ) : modal.type === "grade_override" ? (
            <SimpleForm
              initial={{ score: modal.item.score ?? 0 }}
              fields={[["score", "Override score (0 to 100)", "number"]]}
              save={async (values) => {
                if (
                  await act(
                    () =>
                      api("admin/attempt-action", {
                        attempt_id: modal.item.id,
                        mode: "grade",
                        score: Number(values.score),
                      }),
                    "Assessment score updated.",
                  )
                )
                  setModal(null);
              }}
              label="Save overridden score"
            />
          ) : modal.type === "student360" ? (
            <Student360
              student={modal.item}
              initialBatchId={modal.batchId}
              data={adminData}
              isHeadAdmin={boot.user.role === "admin"}
              onInspectResult={(attemptId) => viewResult(attemptId)}
              onOpenResource={(resource) =>
                setModal({
                  type: "resource",
                  item: resource,
                  previous: modal,
                })
              }
              onGrantRetake={(attemptId) =>
                act(
                  () =>
                    api("admin/attempt-action", {
                      attempt_id: attemptId,
                      mode: "reset",
                    }),
                  "Re-attempt granted.",
                )
              }
            />
          ) : modal.type === "test_preview" ? (
            <AssessmentPreviewModal
              item={modal.item}
              data={adminData}
              busy={busy}
              onEdit={() =>
                setModal({
                  type: "editor",
                  entity: "tests",
                  item: modal.item,
                })
              }
              onPublishToggle={async (nextPublished) => {
                if (
                  await act(
                    () =>
                      api("admin/publish-test", {
                        test_id: modal.item.id,
                        published: nextPublished,
                      }),
                    nextPublished
                      ? "Assessment published and students notified."
                      : "Assessment reverted to draft.",
                  )
                ) {
                  setModal(null);
                }
              }}
            />
          ) : modal.type === "staff_alert" && adminMode && adminData ? (
            <StaffAlertForm request={api} data={adminData} role={boot.user.role}
              onCancel={() => setModal({ type: "updates" })}
              onSent={(count) => {
                setModal({ type: "updates" });
                toast(`Alert sent to ${count} ${count === 1 ? "student" : "students"}.`);
              }} />
          ) : modal.type === "updates" ? (
            <>
              <PushPreferences request={api} />
              {(() => {
                return (
                  <div className="spaced">
                    <div className="row between wrap gap">
                      <h3>Recent notifications</h3>
                      {adminMode && adminData && <Button secondary onClick={() => setModal({ type: "staff_alert" })}>Send an alert</Button>}
                    </div>
                    {activeNotifications.length ? (
                      activeNotifications.map((n) => {
                        const priority = alertPriority(n);
                        const draftMatch =
                          adminMode &&
                          n.kind === "draft_test_ready" &&
                          n.entity_id
                            ? adminData?.tests?.find(
                                (t) => t.id === n.entity_id,
                              )
                            : null;
                        return (
                          <div className="result-row" key={n.id}>
                            <div>
                              <div className="row gap wrap">
                                <Badge
                                  tone={
                                    priority === "urgent" ? "red"
                                      : priority === "important" || n.kind === "draft_test_ready"
                                      ? "amber"
                                      : n.kind === "test_published"
                                        ? "green"
                                        : "blue"
                                  }
                                >
                                  {priority ? `${ALERT_PRIORITIES[priority]} alert` : String(n.kind || "update").replaceAll(
                                    "_",
                                    " ",
                                  )}
                                </Badge>
                                <small>{date(n.created)}</small>
                              </div>
                              <h3>{n.title}</h3>
                              {n.body && <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{n.body}</p>}
                            </div>
                            <div className="row gap wrap">
                              {draftMatch && (
                                <button
                                  className="button"
                                  style={{
                                    padding: "6px 12px",
                                    minHeight: "30px",
                                    fontSize: "10px",
                                  }}
                                  onClick={() =>
                                    setModal({
                                      type: "test_preview",
                                      item: draftMatch,
                                    })
                                  }
                                >
                                  Preview &amp; Publish
                                </button>
                              )}
                              {n.link_tab && (
                                <button
                                  className="text-btn"
                                  onClick={() => {
                                    setModal(null);
                                    if (adminMode) {
                                      if (n.batch_id && ["tests", "reports", "retries", "submissions"].includes(n.link_tab)) {
                                        setAssessmentBatchFilter(n.batch_id);
                                        setReportTestId("all");
                                        setReportStudentId("all");
                                        setSubmissionStudentFilter("all");
                                      }
                                      if (n.kind === "draft_test_ready") setTestStatusFilter("draft");
                                      navigateAdmin(n.link_tab);
                                    } else {
                                      if (n.batch_id && boot.batches.some((entry) => entry.id === n.batch_id)) setBatchId(n.batch_id);
                                      if (n.link_tab === "tests") setStudentTestTab(["test_evaluated", "retry_denied"].includes(n.kind) ? "results" : "active");
                                      navigate(n.link_tab);
                                    }
                                  }}
                                >
                                  Open →
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })
                    ) : (
                      <p className="muted">No new notifications right now.</p>
                    )}
                  </div>
                );
              })()}
              <h3 className="spaced">Upcoming classes</h3>
              {upcoming.length ? (
                upcoming.slice(0, 5).map((s) => (
                  <div className="result-row" key={s.id}>
                    <div>
                      <h3>{s.title}</h3>
                      <p>{date(s.starts_at)}</p>
                    </div>
                    <Video size={18} />
                  </div>
                ))
              ) : (
                <p>No upcoming sessions have been scheduled.</p>
              )}
              {!adminMode && data && <div className="panel">
                <h3>Assessments and resources</h3>
                {data.attempts.slice(0, 5).map((a) => <div className="row between gap" key={a.id}>
                  <span>{tests.find((t) => t.id === a.test_id)?.title || "Assessment"}</span>
                  <small>{a.submitted ? "Submitted" : "Started"} {timestamp(a.submitted || a.started)}</small>
                  {a.submitted ? <button className="text-btn" onClick={() => viewResult(a.id)}>View result</button> : a.retry_status && <Badge>Retry {a.retry_status}</Badge>}
                </div>)}
                {[...data.content].filter((c) => ["notes", "slides", "guide", "image"].includes(c.kind)).sort((a, b) => String(b.created).localeCompare(String(a.created))).slice(0, 4).map((c) => <div key={c.id}><button className="text-btn" onClick={() => openResource(c)}>{c.title}</button> <ResourceTime item={c} /></div>)}
              </div>}
              {adminMode && <button className="text-btn" onClick={() => { setModal(null); navigateAdmin("reports"); }}>Review results and retry requests</button>}
              {data?.submissions
                .filter((s) => s.feedback)
                .map((s) => (
                  <div className="reply" key={s.id}>
                    <b>Lab feedback</b>
                    <p>{s.feedback}</p>
                  </div>
                ))}
            </>
          ) : null}
        </Modal>
      )}
    </div>
  );
}

function InstallInstructions() {
  return (
    <>
      <p>Open this portal in your device’s browser and follow the steps below to add Arks Campus to your home screen or app launcher.</p>
      <ul className="campus-install-steps">
        <li><strong>Android · Chrome</strong><span>Menu (⋮) → Install and create shortcut or Add to Home screen → Install.</span></li>
        <li><strong>iPhone or iPad · Safari</strong><span>Share → Add to Home Screen → Open as Web App (if shown) → Add.</span></li>
        <li><strong>Computer · Chrome</strong><span>Menu (⋮) → Cast, save, and share → Install page as app.</span></li>
        <li><strong>Computer · Microsoft Edge</strong><span>Menu (…) → More tools → Apps → Install this site as an app.</span></li>
      </ul>
    </>
  );
}

function AssessmentPreviewModal({
  item,
  data,
  busy,
  onEdit,
  onPublishToggle,
}) {
  let qs = [];
  try {
    const parsed = JSON.parse(item.questions || "[]");
    qs = Array.isArray(parsed) && parsed.length ? normalizeQuestions(parsed) : [];
  } catch {
    qs = [];
  }
  const totalMarks =
    Math.round(qs.reduce((s, q) => s + (Number(q.marks) || 0), 0) * 100) /
      100 || 100;
  const heading =
    item.kind === "weekly"
      ? "Weekly Assessment"
      : item.kind === "daily"
        ? "Daily Assessment"
        : "Assessment";
  const batchLabel = item.batch_id
    ? data?.batches?.find((b) => b.id === item.batch_id)?.name || item.batch_id
    : "All course batches";

  return (
    <div className="assessment-preview">
      <div className="panel" style={{ marginBottom: "18px" }}>
        <div className="row between wrap gap">
          <div className="row gap wrap">
            <Badge
              tone={
                item.kind === "daily"
                  ? "green"
                  : item.kind === "weekly"
                    ? "blue"
                    : "purple"
              }
            >
              {heading}
            </Badge>
            <Badge tone={item.published ? "green" : "amber"}>
              {item.published ? "Published to Students" : "Draft — Hidden from Students"}
            </Badge>
            {Boolean(item.ai_generated) && (
              <Badge tone="blue">DeepSeek Generated</Badge>
            )}
          </div>
          <b>{totalMarks} pts total</b>
        </div>
        <h3 style={{ fontSize: "18px", marginTop: "12px" }}>{item.title}</h3>
        <ResourceTime item={item} />
        <p style={{ marginBottom: "14px" }}>
          <b>Batch:</b> {batchLabel} · <b>Unlocks after:</b> Topic{" "}
          {item.topic_order} · <b>Duration:</b> {item.duration} min ·{" "}
          <b>Questions:</b> {qs.length} · <b>Total Marks:</b> {totalMarks} pts
        </p>
        <div className="row gap wrap">
          {!item.published ? (
            <Button disabled={busy} onClick={() => onPublishToggle(true)}>
              Publish Assessment &amp; Notify Students
            </Button>
          ) : (
            <Button
              secondary
              disabled={busy}
              onClick={() => onPublishToggle(false)}
            >
              Revert to Draft
            </Button>
          )}
          <Button secondary disabled={busy} onClick={onEdit}>
            Edit Questions &amp; Marks
          </Button>
        </div>
      </div>

      {qs.map((q, i) => {
        const typeLabel = QUESTION_TYPES[q.type || "mcq"] || q.type;
        const isMultiChoice = ["mcq", "true_false", "multi_select"].includes(
          q.type || "mcq",
        );
        const correctIndices = Array.isArray(q.answer)
          ? new Set(q.answer)
          : Number.isInteger(q.answer)
            ? new Set([q.answer])
            : new Set();
        return (
          <div className="answer-review" key={i}>
            <div className="row between wrap gap">
              <div className="row gap wrap">
                <b>Question {i + 1}</b>
                <Badge tone="blue">{typeLabel}</Badge>
              </div>
              <Badge tone="green">{q.marks} pts</Badge>
            </div>
            <h3 className="prewrap">{q.prompt}</h3>
            {isMultiChoice && Array.isArray(q.options) ? (
              <ul style={{ paddingLeft: "18px", fontSize: "12px", lineHeight: 1.8 }}>
                {q.options.map((opt, optIdx) => {
                  const isCorrect = correctIndices.has(optIdx);
                  return (
                    <li
                      key={optIdx}
                      className={isCorrect ? "green" : ""}
                      style={{ fontWeight: isCorrect ? 600 : 400 }}
                    >
                      {opt} {isCorrect ? "✓ (Answer Key)" : ""}
                    </li>
                  );
                })}
              </ul>
            ) : written(q) ? (
              <>
                <p className="green prewrap">
                  <b>Model Answer:</b> {q.answer}
                </p>
                <p className="prewrap">
                  <b>Grading Rubric:</b> {q.rubric}
                </p>
              </>
            ) : (
              <p className="green prewrap">
                <b>Answer Key:</b> {answerText(q, q.answer, true)}
                {q.type === "numeric" && q.tolerance
                  ? ` (±${q.tolerance})`
                  : ""}
              </p>
            )}
            {q.explanation && (
              <p className="muted prewrap">Explanation: {q.explanation}</p>
            )}
            {q.source_quote && (
              <p className="muted prewrap"><b>Class material excerpt</b><br />{q.source_quote}</p>
            )}
          </div>
        );
      })}

      {qs.length > 3 && (
        <div className="row between wrap gap spaced">
          <Button secondary disabled={busy} onClick={onEdit}>
            Edit Questions &amp; Marks
          </Button>
          {!item.published && (
            <Button disabled={busy} onClick={() => onPublishToggle(true)}>
              Publish Assessment &amp; Notify Students
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function Student360({
  student,
  initialBatchId,
  data,
  isHeadAdmin,
  onInspectResult,
  onOpenResource,
  onGrantRetake,
}) {
  const enrollments = data.enrollments.filter((e) => e.user_id === student.id);
  const [selectedBatchId, setSelectedBatchId] = useState(
    () =>
      (initialBatchId &&
        enrollments.some((e) => e.batch_id === initialBatchId) &&
        initialBatchId) ||
      enrollments[0]?.batch_id ||
      "",
  );
  const [multiPerf, setMultiPerf] = useState(null);
  const [perfLoading, setPerfLoading] = useState(false);

  useEffect(() => {
    if (!selectedBatchId) {
      setMultiPerf(null);
      return;
    }
    let active = true;
    setPerfLoading(true);
    api(
      `student/performance?batch=${encodeURIComponent(selectedBatchId)}&user_id=${encodeURIComponent(student.id)}`,
    )
      .then((res) => {
        if (active) setMultiPerf(res);
      })
      .catch(() => {
        if (active) setMultiPerf(null);
      })
      .finally(() => {
        if (active) setPerfLoading(false);
      });
    return () => {
      active = false;
    };
  }, [selectedBatchId, student.id]);

  const attempts = data.attempts.filter(
    (a) =>
      a.user_id === student.id &&
      a.submitted &&
      (!selectedBatchId || a.batch_id === selectedBatchId),
  );
  const submissions = data.submissions.filter(
    (s) =>
      s.user_id === student.id &&
      (!selectedBatchId || s.batch_id === selectedBatchId),
  );
  const tickets = data.tickets.filter(
    (t) =>
      t.user_id === student.id &&
      (!selectedBatchId || t.batch_id === selectedBatchId),
  );
  return (
    <div className="student-360">
      <div className="row between wrap gap">
        <div>
          <h3>{student.name}</h3>
          <p>
            {student.email} · {student.phone || "No phone"} · Joined{" "}
            {date(student.created)}
          </p>
        </div>
        <div className="row gap wrap">
          {enrollments.length > 1 && (
            <select
              aria-label="Select student batch for 360 diagnostics"
              value={selectedBatchId}
              onChange={(e) => setSelectedBatchId(e.target.value)}
            >
              {enrollments.map((enr) => {
                const b = data.batches.find((x) => x.id === enr.batch_id);
                return (
                  <option key={enr.batch_id} value={enr.batch_id}>
                    {b?.name || enr.batch_id}
                  </option>
                );
              })}
            </select>
          )}
          <Badge tone="blue">{student.role}</Badge>
        </div>
      </div>
      {student.goal && (
        <div className="info-strip">
          <span>
            <b>Learning goal:</b> {student.goal}
          </span>
        </div>
      )}

      {perfLoading && <p className="muted">Loading multi-test diagnostics…</p>}
      {multiPerf && (
        <>
          <div className="stats admin-stats spaced">
            <div className="stat">
              <span>Total points earned</span>
              <b>
                {multiPerf.total_points_earned} /{" "}
                {multiPerf.total_points_possible} pts
              </b>
              <small>{multiPerf.tests_taken} assessments</small>
            </div>
            <div className="stat">
              <span>Average points</span>
              <b>
                {multiPerf.average_points !== null
                  ? `${multiPerf.average_points} / 100 pts`
                  : "—"}
              </b>
            </div>
            <div className="stat">
              <span>360° Readiness</span>
              <b>
                {multiPerf.overall_readiness !== null
                  ? `${multiPerf.overall_readiness} / 100 pts`
                  : "—"}
              </b>
            </div>
            <div className="stat">
              <span>Labs &amp; Materials</span>
              <b>
                {multiPerf.labs_accepted}/{multiPerf.labs_total} labs ·{" "}
                {multiPerf.materials_completed}/{multiPerf.materials_total} docs
              </b>
            </div>
          </div>

          {(multiPerf.strengths?.length > 0 ||
            multiPerf.improvements?.length > 0) && (
            <div className="two-col spaced">
              <section className="panel">
                <Badge tone="green">MULTI-TEST STRENGTHS</Badge>
                {multiPerf.strengths?.length ? (
                  <ul className="diagnostic-list">
                    {multiPerf.strengths.map((s, idx) => (
                      <li key={idx}>{s}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="muted">No strengths synthesized yet.</p>
                )}
              </section>
              <section className="panel">
                <Badge tone="amber">AREAS FOR IMPROVEMENT</Badge>
                {multiPerf.improvements?.length ? (
                  <ul className="diagnostic-list">
                    {multiPerf.improvements.map((s, idx) => (
                      <li key={idx}>{s}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="muted">No weak areas flagged yet.</p>
                )}
              </section>
            </div>
          )}

          {(multiPerf.internal?.length > 0 ||
            multiPerf.external?.length > 0) && (
            <section className="panel spaced">
              <Badge tone="blue">RECOMMENDED LEARNING LINKS</Badge>
              {multiPerf.internal?.length > 0 && (
                <div style={{ marginTop: "8px" }}>
                  <small className="muted">Batch Class Materials</small>
                  {multiPerf.internal.slice(0, 5).map((item) => (
                    <div className="row between wrap gap" key={item.id}>
                      <span>
                        Topic {item.topic_order}: <b>{item.title}</b>{" "}
                        {item.format?.label && (
                          <Badge tone={item.format.tone}>
                            {item.format.label}
                          </Badge>
                        )}
                      </span>
                      {onOpenResource && (
                        <button
                          type="button"
                          className="text-btn"
                          onClick={() => onOpenResource(item)}
                        >
                          Open ↗
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
              {multiPerf.external?.length > 0 && (
                <div style={{ marginTop: "10px" }}>
                  <small className="muted">Official Docs &amp; Videos</small>
                  {multiPerf.external.slice(0, 5).map((ref) => (
                    <div className="row between wrap gap" key={ref.url}>
                      <a href={ref.url} target="_blank" rel="noreferrer">
                        {ref.title} ↗
                      </a>
                      <Badge>
                        {ref.category === "video" ? "Video" : "Official Docs"}
                      </Badge>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}
        </>
      )}

      <h4>Enrolled Batches ({enrollments.length})</h4>
      {enrollments.map((e) => {
        const b = data.batches.find((x) => x.id === e.batch_id);
        const paid = paidForEnrollment(data, e.id);
        const doneCount = data.completions.filter(
          (c) => c.user_id === student.id && c.batch_id === e.batch_id,
        ).length;
        return (
          <div className="result-row" key={e.id}>
            <div>
              <b>{b?.name || e.batch_id}</b>
              <p>
                {doneCount} resources completed
                {isHeadAdmin
                  ? ` · Fee: ${money(paid)} paid of ${money(e.fee)}`
                  : ""}
              </p>
            </div>
            <Badge tone="green">{b?.status || "enrolled"}</Badge>
          </div>
        );
      })}
      <h4>Assessment Attempts ({attempts.length})</h4>
      {attempts.length ? (
        attempts.map((a) => (
          <div className="result-row" key={a.id}>
            <div>
              <b>
                {data.tests.find((t) => t.id === a.test_id)?.title || a.test_id}
              </b>
              <p>
                Points: {a.score} / {a.total || 100} pts · {date(a.submitted)}
              </p>
            </div>
            <div className="row gap">
              <button
                className="text-btn"
                onClick={() => onInspectResult(a.id)}
              >
                DeepSeek Diagnostic ↗
              </button>
              <button className="text-btn" onClick={() => onGrantRetake(a.id)}>
                Grant re-attempt
              </button>
            </div>
          </div>
        ))
      ) : (
        <p className="muted">No submitted assessments yet.</p>
      )}
      <h4>Lab Submissions ({submissions.length})</h4>
      {submissions.length ? (
        submissions.map((s) => (
          <div className="result-row" key={s.id}>
            <div>
              <b>
                {data.content.find((c) => c.id === s.content_id)?.title ||
                  "Lab"}
              </b>
              <p>{date(s.created)}</p>
            </div>
            <Badge tone={s.status === "accepted" ? "green" : "amber"}>
              {s.status}
            </Badge>
          </div>
        ))
      ) : (
        <p className="muted">No lab submissions yet.</p>
      )}
      <h4>Support Queries ({tickets.length})</h4>
      {tickets.length ? (
        tickets.map((t) => (
          <div className="result-row" key={t.id}>
            <div>
              <b>{t.subject}</b>
              <p>{t.category || "academic"}</p>
            </div>
            <Badge tone={t.status === "resolved" ? "green" : "amber"}>
              {t.status}
            </Badge>
          </div>
        ))
      ) : (
        <p className="muted">No queries submitted.</p>
      )}
    </div>
  );
}

function Modal({ title, close, exam, backLabel, children }) {
  const ref = useRef();
  useEffect(() => {
    const prev = document.activeElement;
    ref.current?.focus();
    document.body.style.overflow = "hidden";
    function key(e) {
      if (e.key === "Escape" && !exam) close();
      if (e.key === "Tab") {
        const els = ref.current?.querySelectorAll(
          'button:not(:disabled),a[href],input,select,textarea,[tabindex="0"]',
        );
        if (!els?.length) return;
        const first = els[0],
          last = els[els.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    }
    document.addEventListener("keydown", key);
    return () => {
      document.body.style.overflow = "";
      document.removeEventListener("keydown", key);
      prev?.focus();
    };
  }, []);
  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (!exam && e.target === e.currentTarget) close();
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="modal-title"
        className={"modal" + (exam ? " assessment-modal" : "")}
        ref={ref}
        tabIndex={-1}
      >
        <div className="modal-header">
          <div>
            <div className="eyebrow">ARKS GLOBAL ASIA INSTITUTES</div>
            <h2 id="modal-title">{title}</h2>
          </div>
          <button
            className="icon-btn"
            aria-label={exam ? "End assessment" : "Close dialog"}
            onClick={close}
          >
            {exam ? "End attempt" : <X size={22} />}
          </button>
        </div>
        <div className="modal-body">{backLabel && <button className="text-btn reader-back" onClick={close}>← {backLabel}</button>}{children}</div>
      </section>
    </div>
  );
}

function SimpleForm({
  fields,
  initial = {},
  save,
  label = "Save changes",
  children,
  noValidate = false,
}) {
  const [values, setValues] = useState(initial),
    [saving, setSaving] = useState(false),
    [error, setError] = useState("");
  async function submit(e) {
    e.preventDefault();
    setSaving(true);
    setError("");
    try {
      await save(values);
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  }
  return (
    <form className="form" onSubmit={submit} noValidate={noValidate}>
      {children}
      {fields.map(([key, label, type, opts, help]) => (
        <label key={key}>
          {label}
          {type === "textarea" ? (
            <textarea
              required={!["feedback", "goal"].includes(key)}
              rows={5}
              value={values[key] ?? ""}
              onChange={(e) => setValues({ ...values, [key]: e.target.value })}
            />
          ) : type === "select" ? (
            <select
              required
              value={values[key] ?? ""}
              onChange={(e) => setValues({ ...values, [key]: e.target.value })}
            >
              <option value="" disabled>
                Select {label.toLowerCase()}
              </option>
              {opts.map((o) => (
                <option
                  key={typeof o === "string" ? o : o.value}
                  value={typeof o === "string" ? o : o.value}
                >
                  {typeof o === "string" ? o.replaceAll("_", " ") : o.label}
                </option>
              ))}
            </select>
          ) : (
            <input
              required={!["phone", "optional_password"].includes(key)}
              minLength={
                key === "password" || key === "optional_password"
                  ? 14
                  : undefined
              }
              step={key === "amount" ? "0.01" : undefined}
              min={key === "amount" ? "0.01" : undefined}
              inputMode={key === "amount" ? "decimal" : undefined}
              type={type || "text"}
              value={values[key] ?? ""}
              onChange={(e) => setValues({ ...values, [key]: e.target.value })}
            />
          )}{" "}
          {help && <small>{help}</small>}
        </label>
      ))}
      {error && (
        <div className="form-error" role="alert">
          {error}
        </div>
      )}
      <Button type="submit" disabled={saving}>
        {saving ? <LoaderCircle size={16} className="spin" /> : null}
        {saving ? "Saving…" : label}
      </Button>
    </form>
  );
}

function ProfileForm({ user, save, onboarding, onLogout }) {
  return (
    <>
      <p>
        {onboarding
          ? "Welcome to your campus. Tell us a little about yourself, then make it your own."
          : "Your profile follows you across all your batches."}
      </p>
      <SimpleForm
        initial={user}
        fields={[
          ["name", "Your full name", "text"],
          ["phone", "Phone number", "tel"],
          ["goal", "What would you like to achieve?", "textarea"],
        ]}
        save={save}
        label={onboarding ? "Let’s get started" : "Save profile"}
      />
      <button type="button" className="signout text-btn" onClick={onLogout}>
        <LogOut size={15} /> Sign out
      </button>
    </>
  );
}

function ProjectUpload({ batches, selectedBatch, selectedDay, busy, save }) {
  const [requestId] = useState(() => crypto.randomUUID());
  const [sourceId, setSourceId] = useState(null);
  const [guideId, setGuideId] = useState(null);
  if (!batches.length) return <p>Add a teaching batch before uploading a project.</p>;

  return (
    <form className="form" onSubmit={(event) => {
      event.preventDefault();
      if (!sourceId || !guideId || busy) return;
      const fields = new FormData(event.currentTarget);
      save({
        request_id: requestId,
        batch_id: fields.get("batch_id"),
        title: fields.get("title"),
        topic_order: fields.get("topic_order"),
        source_file_id: sourceId,
        guide_file_id: guideId,
        published: fields.get("visibility") === "publish",
      });
    }}>
      <label>Project title<input name="title" required maxLength={160} /></label>
      <div className="form-grid">
        <label>Batch
          <select name="batch_id" defaultValue={batches.some((entry) => entry.id === selectedBatch) ? selectedBatch : ""} required>
            <option value="" disabled>Select a batch</option>
            {batches.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
          </select>
        </label>
        <label>Class day
          <input name="topic_order" type="number" min="1" max="100"
            defaultValue={selectedDay === "all" ? "" : selectedDay} required />
        </label>
      </div>
      <div className="form-grid">
        <FileUpload label="Source code ZIP" accept=".zip,application/zip" onUploaded={setSourceId} />
        <FileUpload label="Setup guide or challenge PDF" accept=".pdf,application/pdf" onUploaded={setGuideId} />
      </div>
      <label>Visibility
        <select name="visibility" defaultValue="draft">
          <option value="draft">Save as draft</option>
          <option value="publish">Publish to this batch</option>
        </select>
      </label>
      <small>Publishing uses the day in the project title or filename, falling back to the selected class day. It unlocks published tests through that day.</small>
      <Button disabled={busy || !sourceId || !guideId}>Save project</Button>
    </form>
  );
}

function FileUpload({ accept, label, onUploaded, onUploadedMeta }) {
  const [name, setName] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  return (
    <div>
      <label className="upload-zone">
        <Upload size={22} />
        <strong>{busy ? "Uploading…" : name || label || "Add a file"}</strong>
        <span>{label ? "Up to 20 MB" : "PDF, images, YAML/scripts, text, ZIP, Office · Up to 20 MB"}</span>
        <input
          aria-label={label || "Upload file"}
          disabled={busy}
          type="file"
          accept={
            accept ||
            ".pdf,.png,.jpg,.jpeg,.webp,.svg,.txt,.md,.yaml,.yml,.sh,.py,.json,.zip,.docx,.pptx,.xlsx,.csv"
          }
          onChange={async (e) => {
            const f = e.target.files[0];
            if (!f) return;
            if (label && onUploaded) onUploaded(null);
            setBusy(true);
            setError("");
            try {
              if (f.size > 20 * 1024 * 1024)
                throw new Error("File must be 20 MB or smaller.");
              const form = new FormData();
              form.set("file", f);
              const r = await api("upload", form);
              setName(r.name);
              if (onUploaded) onUploaded(r.id);
              if (onUploadedMeta) onUploadedMeta(r.id, r.name);
            } catch (e) {
              setError(e.message);
            } finally {
              setBusy(false);
            }
          }}
        />
      </label>
      {error && <p className="form-error">{error}</p>}
    </div>
  );
}

function ResourceDetail({
  item: c,
  user,
  complete,
  mark,
  submissions,
  submit,
  busy,
}) {
  const [body, setBody] = useState(""),
    [file, setFile] = useState(null),
    [uploadedFileName, setUploadedFileName] = useState(""),
    [autoRename, setAutoRename] = useState(false),
    [copiedName, setCopiedName] = useState(false),
    [labError, setLabError] = useState(""),
    [saving, setSaving] = useState(false);

  const isRecording = c.kind === "recording";
  const fileName = String(c.file_name || "").toLowerCase();
  const fileMime = String(c.file_mime || "").toLowerCase();
  const isImageFile =
    !isRecording &&
    !!c.file_id &&
    (c.kind === "image" ||
      fileMime.startsWith("image/") ||
      /\.(png|jpe?g|webp|svg|gif)$/i.test(fileName));
  const isPdfFile =
    !isRecording &&
    !!c.file_id &&
    (fileMime === "application/pdf" || /\.pdf$/i.test(fileName));
  const isTextFile =
    !isRecording &&
    !!c.file_id &&
    (fileMime.startsWith("text/") ||
      /\.(txt|md|ya?ml|sh|py|json|csv)$/i.test(fileName));
  const isPptFile =
    !isRecording &&
    !!c.file_id &&
    (/\.(pptx|ppt)$/i.test(fileName) ||
      fileMime.includes("presentation") ||
      fileMime.includes("powerpoint"));
  const isSlidesPdf = isPdfFile && c.kind === "slides";
  const slidePreview = c.kind === "slides" && c.preview_file_id;
  const inlineHref = c.file_id ? campusUrl("/api/files/" + c.file_id + "?inline=1") : "";
  const downloadHref = c.file_id ? campusUrl("/api/files/" + c.file_id) : "";

  const fmt = detectResourceFormat(c);
  const projectFile = c.kind === "project" && projectAssetKind(c);

  return (
    <>
      <div className="row gap wrap">
        <Badge tone="blue">{kindName[c.kind] || c.kind}</Badge>
        <Badge tone={fmt.tone}>{fmt.label}</Badge>
        <span className="muted">
          {c.kind === "project" ? c.topic : `Day ${c.topic_order} · ${c.topic}`}
        </span>
      </div>
      {isImageFile && (
        <div className="inline-preview-box">
          <img
            className="inline-preview-img"
            src={inlineHref}
            alt={c.title}
          />
        </div>
      )}
      {(slidePreview || isPdfFile || (isPptFile && /\.pptx$/i.test(fileName))) && (
        <ResourcePreview key={slidePreview || c.file_id} href={slidePreview ? campusUrl("/api/files/" + slidePreview + "?inline=1") : inlineHref} title={c.title} presentation={Boolean(slidePreview || isPptFile || isSlidesPdf)} pptx={!slidePreview && isPptFile} />
      )}
      <p className="prewrap resource-text">
        {c.body || "Your instructor has shared this resource with your class."}
      </p>
      <div className="row gap wrap">
        {c.url && (
          <a className="button" href={c.url} target="_blank" rel="noreferrer">
            {c.kind === "live"
              ? "Join live session"
              : isRecording
                ? "Watch recording"
                : projectFile === "zip"
                  ? "Open source code ZIP"
                  : projectFile === "pdf"
                    ? "Open project PDF"
                : isPptFile || c.kind === "slides"
                  ? "Open & Read Presentation Online"
                  : "Open resource"}{" "}
            <ExternalLink size={16} />
          </a>
        )}
        {!isRecording && isImageFile && (
          <>
            <a
              className="button secondary"
              href={inlineHref}
              target="_blank"
              rel="noreferrer"
            >
              Open Full Image ↗
            </a>
            <a className="button secondary" href={downloadHref}>
              <Download size={16} /> Download Image
            </a>
          </>
        )}
        {!isRecording && isPdfFile && (
          <>
            <a
              className="button secondary"
              href={inlineHref}
              target="_blank"
              rel="noreferrer"
            >
              {isSlidesPdf
                ? "Open Slides in New Tab ↗"
                : "Open PDF in New Tab ↗"}
            </a>
            <a className="button secondary" href={downloadHref}>
              <Download size={16} />{" "}
              {isSlidesPdf ? "Download Slides (PDF)" : "Download PDF"}
            </a>
          </>
        )}
        {!isRecording && !isImageFile && !isPdfFile && isTextFile && (
          <>
            <a
              className="button secondary"
              href={inlineHref}
              target="_blank"
              rel="noreferrer"
            >
              Read Inline / Open ↗
            </a>
            <a className="button secondary" href={downloadHref}>
              <Download size={16} /> Download File
            </a>
          </>
        )}
        {!isRecording && !isImageFile && !isPdfFile && !isTextFile && isPptFile && (
          <a className="button secondary" href={downloadHref}>
            <Download size={16} /> Download Presentation (
            {/\.ppt$/i.test(fileName) ? ".ppt" : ".pptx"})
          </a>
        )}
        {!isRecording &&
          c.file_id &&
          !isImageFile &&
          !isPdfFile &&
          !isTextFile &&
          !isPptFile && (
            <a className="button secondary" href={downloadHref}>
              <Download size={16} /> {projectFile === "zip" ? "Download source code ZIP" : "Download attachment"}
            </a>
          )}
        {["notes", "slides", "recording", "guide", "image"].includes(
          c.kind,
        ) && (
          <Button secondary disabled={busy} onClick={mark}>
            {complete ? <CheckCircle2 size={17} /> : <Check size={17} />}{" "}
            {complete ? "Completed · undo" : "Mark as complete"}
          </Button>
        )}
      </div>
      {c.kind === "lab" &&
        (() => {
          const studentName = user?.name || "Student";
          const uploadedExt = /\.docx$/i.test(uploadedFileName)
            ? "docx"
            : "pdf";
          const expectedPdf = expectedLabFileName(
            studentName,
            c.topic_order,
            c.topic || c.title,
            "pdf",
          );
          const expectedForUpload = expectedLabFileName(
            studentName,
            c.topic_order,
            c.topic || c.title,
            uploadedExt,
          );
          const studentFolder = sanitizeStudentFolderName(studentName);
          const expectedFolder = logicalLabAnswerPath(studentName, "");
          const fileMatchesConvention =
            file && uploadedFileName
              ? matchesLabFileName(
                  uploadedFileName,
                  studentName,
                  c.topic_order,
                  c.topic || c.title,
                )
              : false;

          return (
            <>
              <hr />
              <h3>Your solution</h3>
              <p>
                Share your approach, commands and repository link. Your
                instructor will review your submission.
              </p>

              <div
                className="panel"
                style={{
                  marginBottom: "14px",
                  padding: "12px 16px",
                  background: "rgba(37, 99, 235, 0.04)",
                }}
              >
                <div className="row between wrap gap">
                  <div>
                    <Badge tone="purple">
                      Required Lab File Naming Convention
                    </Badge>
                    <p style={{ marginTop: "8px", marginBottom: "4px" }}>
                      Name your PDF or DOCX attachment using this exact format:
                    </p>
                    <code style={{ fontWeight: 600 }}>{expectedPdf}</code>{" "}
                    <small className="muted">(.pdf or .docx accepted)</small>
                  </div>
                  <button
                    type="button"
                    className="button secondary"
                    onClick={() => {
                      navigator.clipboard?.writeText(expectedPdf).catch(() => {});
                      setCopiedName(true);
                      setTimeout(() => setCopiedName(false), 2000);
                    }}
                  >
                    {copiedName ? "✓ Copied!" : "Copy Filename"}
                  </button>
                </div>
                <small
                  className="muted"
                  style={{ display: "block", marginTop: "6px" }}
                >
                  Drive destination: <code>{studentFolder}/</code> or{" "}
                  <code>{expectedFolder}/</code>
                </small>
              </div>

              <form
                className="form"
                onSubmit={async (e) => {
                  e.preventDefault();
                  setLabError("");
                  if (
                    file &&
                    uploadedFileName &&
                    !fileMatchesConvention &&
                    !autoRename
                  ) {
                    setLabError(
                      `Please name your file "${expectedForUpload}" or check Auto-apply standard filename before submitting.`,
                    );
                    return;
                  }
                  setSaving(true);
                  try {
                    await submit({
                      body,
                      file_id: file,
                      auto_rename: autoRename,
                    });
                  } catch (err) {
                    setLabError(err.message || "Could not submit lab.");
                  } finally {
                    setSaving(false);
                  }
                }}
              >
                <label>
                  Answer &amp; explanation
                  <textarea
                    required={!file}
                    rows={7}
                    value={body}
                    onChange={(e) => setBody(e.target.value)}
                    placeholder="Walk us through what you built…"
                  />
                </label>
                <FileUpload
                  onUploaded={setFile}
                  onUploadedMeta={(fid, fname) => {
                    setFile(fid);
                    setUploadedFileName(fname);
                    setLabError("");
                  }}
                  accept=".pdf,.docx"
                />
                {file && uploadedFileName && (
                  <div>
                    {fileMatchesConvention ? (
                      <p className="green" role="status">
                        ✓ File name matches required convention (
                        <code>{uploadedFileName}</code>)
                      </p>
                    ) : (
                      <div
                        className="panel"
                        style={{ padding: "10px 14px", marginTop: "6px" }}
                      >
                        <p className="form-error" style={{ marginBottom: "8px" }}>
                          Uploaded file <code>{uploadedFileName}</code> does not
                          match required name <code>{expectedForUpload}</code>.
                        </p>
                        <label className="row gap">
                          <input
                            type="checkbox"
                            checked={autoRename}
                            onChange={(e) => {
                              setAutoRename(e.target.checked);
                              if (e.target.checked) setLabError("");
                            }}
                          />
                          <span>
                            Auto-apply standard filename (
                            <code>{expectedForUpload}</code>) on submission
                          </span>
                        </label>
                      </div>
                    )}
                  </div>
                )}
                {labError && (
                  <p className="form-error" role="alert">
                    {labError}
                  </p>
                )}
                <Button
                  disabled={
                    saving ||
                    Boolean(
                      file &&
                        uploadedFileName &&
                        !fileMatchesConvention &&
                        !autoRename,
                    )
                  }
                  type="submit"
                >
                  {saving ? "Submitting…" : "Submit lab"}{" "}
                  <ArrowRight size={16} />
                </Button>
              </form>
              {submissions.length > 0 && (
                <>
                  <h3 className="spaced">Your submissions</h3>
                  {submissions.map((s) => (
                    <div className="submission" key={s.id}>
                      <div className="row between">
                        <Badge
                          tone={s.status === "accepted" ? "green" : "amber"}
                        >
                          {s.status.replaceAll("_", " ")}
                        </Badge>
                        <small>{date(s.created)}</small>
                      </div>
                      <p className="prewrap">{s.body}</p>
                      {s.file_id && (
                        <p>
                          <a href={campusUrl("/api/files/" + s.file_id)}>
                            Download your attachment
                            {s.file_name ? ` (${s.file_name})` : ""}
                          </a>
                          <small
                            className="muted"
                            style={{ display: "block", marginTop: "2px" }}
                          >
                            Path: {expectedFolder}/{s.file_name || ""}
                          </small>
                        </p>
                      )}
                      {s.drive_url ? (
                        <p>
                          <a
                            href={s.drive_url}
                            target="_blank"
                            rel="noreferrer"
                          >
                            Open your submission in Drive ↗
                          </a>
                        </p>
                      ) : s.drive_status !== "not_requested" &&
                        s.drive_status ? (
                        <p>Drive transfer: {s.drive_status}</p>
                      ) : null}
                      {s.feedback && (
                        <div className="reply">
                          <b>Instructor feedback</b>
                          <p>{s.feedback}</p>
                        </div>
                      )}
                    </div>
                  ))}
                </>
              )}
            </>
          );
        })()}
    </>
  );
}

function Quiz({ test, finish, busy }) {
  const key = "arks-attempt-" + (test.session || test.id);
  const [answers, setAnswers] = useState(() => {
      try {
        return JSON.parse(sessionStorage.getItem(key)) || test.answers || [];
      } catch {
        return test.answers || [];
      }
    }),
    [index, setIndex] = useState(0),
    [remaining, setRemaining] = useState(
      Math.max(0, Math.ceil((new Date(test.expires_at) - Date.now()) / 1000)),
    );
  const expired = useRef(false),
    answersRef = useRef(answers);
  answersRef.current = answers;
  useEffect(() => {
    const t = setInterval(() => {
      const left = Math.max(
        0,
        Math.ceil((new Date(test.expires_at) - Date.now()) / 1000),
      );
      setRemaining(left);
      if (left === 0 && !expired.current) {
        expired.current = true;
        finish(answersRef.current);
      }
    }, 1000);
    return () => clearInterval(t);
  }, []);
  const [saveStatus, setSaveStatus] = useState("");
  useEffect(() => {
    if (!answers.length || busy) return;
    const timer = setTimeout(() => {
      api("tests/save", { attempt_id: test.id, session: test.session, answers })
        .then(() => setSaveStatus("Saved"))
        .catch(() =>
          setSaveStatus(
            "Saved on this device. Check your connection before submitting.",
          ),
        );
    }, 900);
    return () => clearTimeout(timer);
  }, [answers, busy]);
  const q = test.questions[index];
  const answeredCount = test.questions.filter((_, i) =>
    isAnswered(answers[i]),
  ).length;
  return (
    <div className="quiz">
      <div className="row between">
        <Badge tone="blue">
          Question {index + 1} of {test.questions.length} ({answeredCount}{" "}
          answered)
        </Badge>
        <span className={"timer " + (remaining < 60 ? "danger" : "")}>
          <Clock size={16} />
          {Math.floor(remaining / 60)}:{String(remaining % 60).padStart(2, "0")}
        </span>
      </div>
      <div className="quiz-progress">
        <i
          style={{ width: ((index + 1) / test.questions.length) * 100 + "%" }}
        />
      </div>
      {test.questions.length > 1 && (
        <div
          className="question-palette"
          aria-label="Question navigator palette"
        >
          {test.questions.map((_, i) => (
            <button
              key={i}
              type="button"
              className={
                "palette-pill " +
                (i === index
                  ? "current"
                  : isAnswered(answers[i])
                    ? "answered"
                    : "")
              }
              onClick={() => setIndex(i)}
            >
              {i + 1}
            </button>
          ))}
        </div>
      )}
      <small role="status">{saveStatus}</small>
      <h3>{q.prompt}</h3>
      <p>
        {QUESTION_TYPES[q.type || "mcq"]} · {q.marks} marks
      </p>
      <QuestionInput
        q={q}
        value={answers[index]}
        onChange={(value) => {
          const a = [...answers];
          while (a.length < test.questions.length) a.push(null);
          a[index] = value;
          setAnswers(a);
          sessionStorage.setItem(key, JSON.stringify(a));
        }}
      />
      <div className="row between">
        <Button
          secondary
          disabled={index === 0 || busy}
          onClick={() => setIndex(index - 1)}
        >
          Previous
        </Button>
        {index < test.questions.length - 1 ? (
          <Button onClick={() => setIndex(index + 1)}>
            Next question <ArrowRight size={16} />
          </Button>
        ) : (
          <Button disabled={busy} onClick={() => finish(answers)}>
            {busy ? "Submitting…" : "Submit assessment"}
          </Button>
        )}
      </div>
      <p className="help-note">
        {test.session ? "Leaving this screen closes the attempt." : "Your timer continues if you close this window."} Unanswered questions score zero.
      </p>
    </div>
  );
}

function StudentAssessmentResults({
  batchId,
  attemptsCount,
  onViewResult,
  onOpenResource,
}) {
  const [perf, setPerf] = useState(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");

  useEffect(() => {
    if (!batchId) return;
    let active = true;
    setLoading(true);
    setErr("");
    api("student/performance?batch=" + encodeURIComponent(batchId))
      .then((res) => {
        if (active) setPerf(res);
      })
      .catch((e) => {
        if (active) setErr(e.message || "Could not load assessment results.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [batchId, attemptsCount]);

  if (loading && !perf) {
    return (
      <div className="loading">
        <LoaderCircle className="spin" /> Loading your assessment performance…
      </div>
    );
  }
  if (err && !perf) {
    return (
      <div className="error-banner" role="alert">
        {err}
      </div>
    );
  }
  if (!perf) return null;

  return (
    <div className="student-results-hub">
      <div className="stats spaced">
        <div className="stat">
          <span>Total points earned</span>
          <div>
            <b>
              {perf.total_points_earned}
              <small> / {perf.total_points_possible || 0} pts</small>
            </b>
            <span>{perf.tests_taken} assessments completed</span>
          </div>
        </div>
        <div className="stat">
          <span>Average points</span>
          <div>
            <b>
              {perf.average_points !== null ? perf.average_points : "—"}
              <small>{perf.average_points !== null ? " / 100 pts" : ""}</small>
            </b>
            <span>Across submitted tests</span>
          </div>
        </div>
        <div className="stat">
          <span>360° Readiness</span>
          <div>
            <b>
              {perf.overall_readiness !== null ? perf.overall_readiness : "—"}
              <small>
                {perf.overall_readiness !== null ? " / 100 pts" : ""}
              </small>
            </b>
            <span>Weighted learning index</span>
          </div>
        </div>
        <div className="stat">
          <span>Practice &amp; Library</span>
          <div>
            <b>
              {perf.labs_accepted}
              <small> / {perf.labs_total} labs</small>
            </b>
            <span>
              {perf.materials_completed} of {perf.materials_total} materials
              completed
            </span>
          </div>
        </div>
      </div>

      {(perf.strengths?.length > 0 || perf.improvements?.length > 0) && (
        <div className="two-col spaced">
          <section className="panel">
            <Badge tone="green">KEY STRENGTHS ACROSS TESTS</Badge>
            {perf.strengths?.length ? (
              <ul className="diagnostic-list">
                {perf.strengths.map((s, idx) => (
                  <li key={idx}>{s}</li>
                ))}
              </ul>
            ) : (
              <p className="muted">
                Complete an assessment to view your technical strengths.
              </p>
            )}
          </section>
          <section className="panel">
            <Badge tone="amber">WEAKNESSES &amp; AREAS TO IMPROVE</Badge>
            {perf.improvements?.length ? (
              <ul className="diagnostic-list">
                {perf.improvements.map((s, idx) => (
                  <li key={idx}>{s}</li>
                ))}
              </ul>
            ) : (
              <p className="muted">No areas for improvement flagged yet.</p>
            )}
          </section>
        </div>
      )}

      <section className="panel spaced">
        <div className="row between wrap gap">
          <div>
            <Badge tone="blue">RECOMMENDED LEARNING MATERIAL LINKS</Badge>
            <h3 style={{ marginTop: "8px" }}>
              Focused Revision from Your Batch Library &amp; Official Docs
            </h3>
          </div>
        </div>

        {perf.internal?.length > 0 ? (
          <div style={{ marginTop: "12px" }}>
            <h4>Batch Class Materials (Prioritized)</h4>
            {perf.internal.map((item) => {
              const fmt = item.format || detectResourceFormat(item);
              return (
                <div className="result-row" key={item.id}>
                  <div>
                    <div className="row gap wrap">
                      <Badge tone="blue">Topic {item.topic_order}</Badge>
                      <Badge tone={fmt.tone}>{fmt.label}</Badge>
                      {item.completed && <Badge tone="green">Completed</Badge>}
                    </div>
                    <h4 style={{ marginTop: "6px" }}>{item.title}</h4>
                    <small className="muted">{item.topic}</small>
                  </div>
                  <Button secondary onClick={() => onOpenResource(item)}>
                    Open Material <ArrowUpRight size={14} />
                  </Button>
                </div>
              );
            })}
          </div>
        ) : (
          <p className="muted" style={{ marginTop: "10px" }}>
            Published batch revision materials will appear here as your cohort
            progresses.
          </p>
        )}

        {perf.external?.length > 0 && (
          <div style={{ marginTop: "18px" }}>
            <h4>Verified Official Documentation &amp; Video References</h4>
            <div className="recommendations-grid">
              {perf.external.map((ref) => (
                <div className="recommendation-card" key={ref.url}>
                  <div className="row between wrap gap">
                    <b>{ref.title}</b>
                    <Badge>
                      {ref.category === "video"
                        ? "Video / Replay"
                        : "Official Docs"}
                    </Badge>
                  </div>
                  {ref.description && <p>{ref.description}</p>}
                  <a
                    href={ref.url}
                    target="_blank"
                    rel="noreferrer"
                    className="text-btn"
                  >
                    Open official reference ↗
                  </a>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      <section className="panel spaced">
        <h3>Individual Test Results History</h3>
        {perf.attempts?.length ? (
          perf.attempts.map((a) => (
            <div className="result-row" key={a.id}>
              <div>
                <div className="row gap wrap">
                  <Badge tone={a.kind === "daily" ? "green" : "blue"}>
                    {a.kind} test
                  </Badge>
                  {a.grading_status !== "complete" && (
                    <Badge tone="amber">Grading pending</Badge>
                  )}
                  {a.retry_status === "denied" && (
                    <Badge tone="amber">Retry declined</Badge>
                  )}
                </div>
                <h4 style={{ marginTop: "6px" }}>{a.title}</h4>
                <small className="muted">Submitted {date(a.submitted)}</small>
              </div>
              <div className="row gap wrap">
                <b>
                  {a.score} / {a.total || 100} pts
                </b>
                <Button secondary onClick={() => onViewResult(a.id)}>
                  DeepSeek Analysis &amp; Breakdown
                </Button>
                <a
                  className="button secondary"
                  href={campusUrl("/api/result-pdf/" + a.id)}
                >
                  <Download size={14} /> Download PDF
                </a>
              </div>
            </div>
          ))
        ) : (
          <Empty
            title="No completed assessments yet"
            body="Take a Daily or Weekly assessment in Active Assessments to unlock your DeepSeek coaching diagnostics and points breakdown."
          />
        )}
      </section>
    </div>
  );
}

function Performance({ result, back, open }) {
  return (
    <div className="prose">
      <button className="text-btn" onClick={back}>← Back to result</button>
      <h3>{result.title}</h3>
      <p>Assessment points <b>{result.score} / {result.total || 100} pts</b>{result.grading_status !== "complete" ? " · Grading in progress or awaiting review" : ""}</p>
      <p>360° Batch readiness <b>{result.overall === null ? "Awaiting activity" : `${result.overall} / 100 pts`}</b></p>
      <dl>
        {result.metrics.map((metric) => <React.Fragment key={metric.title}>
          <dt>{metric.title} · {metric.weight}% weight</dt>
          <dd>{metric.value === null ? "No data yet" : `${metric.value} / 100 pts`}</dd>
        </React.Fragment>)}
      </dl>
      <p>Weights are adjusted proportionally when a category has no data.</p>
      {result.strengths.length > 0 && <><h3>Strengths</h3><ul>{result.strengths.map((item, index) => <li key={index}>{item}</li>)}</ul></>}
      {result.improvements.length > 0 && <><h3>Areas to improve</h3><ul>{result.improvements.map((item, index) => <li key={index}>{item}</li>)}</ul></>}
      <h3>Campus learning materials</h3>
      {result.internal.length ? <ul>{result.internal.map((item) => <li key={item.id}><button className="text-btn" onClick={() => open(item)}>{item.title}</button></li>)}</ul> : <p>No matching campus materials are published yet.</p>}
      <h3>Verified external references</h3>
      {result.external.length ? <ul>{result.external.map((item) => <li key={item.url}><a href={item.url} target="_blank" rel="noreferrer">{item.title}</a></li>)}</ul> : <p>No matching external references could be verified.</p>}
    </div>
  );
}

function Result({ result: r, onRefresh, onPerformance }) {
  const summary = r.summary || {};
  return (
    <div className="result">
      <div className="result-summary">
        <div className="result-score">
          {r.grading_status &&
          r.grading_status !== "complete" &&
          r.questions.some(written)
            ? "…"
            : r.score}
          <small> / {r.total || 100} pts</small>
        </div>
        <h3>Diagnostic Coaching &amp; Points Breakdown</h3>
        {r.started && <div><small>Started {timestamp(r.started)}</small></div>}
        {r.submitted && <div><small>Submitted {timestamp(r.submitted)}</small></div>}
        <p>
          {r.score} / {r.total} marks ({r.score} / {r.total || 100} pts){" "}
          {r.grading_status !== "complete" && r.questions.some(written)
            ? "(provisional; written answers awaiting grading)"
            : ""}{" "}
          · Review your diagnostic coaching report and answers below.
        </p>
        {r.id && (
          <a className="button secondary" href={campusUrl("/api/result-pdf/" + r.id)}>
            Download branded result PDF
          </a>
        )}
        {r.id && <Button secondary onClick={onPerformance}>Performance</Button>}
        {r.grading_status !== "complete" && r.grading_status && (
          <p>
            AI feedback: {r.grading_status.replaceAll("_", " ")}{" "}
            <button className="text-btn" onClick={onRefresh}>
              Refresh result
            </button>
          </p>
        )}
        {r.expired && (
          <p className="form-error">
            The submission arrived after the time limit. This attempt scored
            zero.
          </p>
        )}
      </div>

      {(summary.strengths?.length > 0 ||
        summary.improvements?.length > 0 ||
        summary.recommendations?.length > 0) && (
        <div className="diagnostic-coach">
          <div className="two-col">
            {summary.strengths?.length > 0 && (
              <section className="panel">
                <Badge tone="green">KEY STRENGTHS</Badge>
                <ul className="diagnostic-list">
                  {summary.strengths.map((s, idx) => (
                    <li key={idx}>{s}</li>
                  ))}
                </ul>
              </section>
            )}
            {summary.improvements?.length > 0 && (
              <section className="panel">
                <Badge tone="amber">AREAS FOR IMPROVEMENT</Badge>
                <ul className="diagnostic-list">
                  {summary.improvements.map((s, idx) => (
                    <li key={idx}>{s}</li>
                  ))}
                </ul>
              </section>
            )}
          </div>
          {summary.recommendations?.length > 0 && (
            <section className="panel">
              <Badge tone="blue">
                RECOMMENDED OFFICIAL DOCS, NOTES & VIDEO REFERENCES
              </Badge>
              <div className="recommendations-grid">
                {summary.recommendations.map((rec, idx) => (
                  <div className="recommendation-card" key={idx}>
                    <div className="row between">
                      <b>{rec.title}</b>
                      <Badge>
                        {rec.category === "official_doc"
                          ? "Official Docs"
                          : rec.category === "video"
                            ? "Video / Replay"
                            : "Class Notes"}
                      </Badge>
                    </div>
                    {rec.description && <p>{rec.description}</p>}
                    {rec.url && String(rec.url).startsWith("https://") && (
                      <a
                        href={rec.url}
                        target="_blank"
                        rel="noreferrer"
                        className="text-btn"
                      >
                        Open reference ↗
                      </a>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      )}

      {r.questions.map((q, i) => (
        <div className="answer-review" key={i}>
          <div className="row gap">
            <Badge tone={objectiveCorrect(q, r.answers[i]) ? "green" : "amber"}>
              {written(q)
                ? r.grading_status === "complete"
                  ? "Graded"
                  : "Awaiting grading"
                : objectiveCorrect(q, r.answers[i])
                  ? "Correct"
                  : "Review"}
            </Badge>
            <b>
              Question {i + 1} ·{" "}
              {r.feedback?.[i]?.marks ??
                (written(q)
                  ? "Pending"
                  : objectiveCorrect(q, r.answers[i])
                    ? q.marks
                    : 0)}{" "}
              / {q.marks} marks
            </b>
          </div>
          <h3>{q.prompt}</h3>
          <p className="prewrap">Your answer: {answerText(q, r.answers[i])}</p>
          <p className="green prewrap">
            Model / correct answer: {answerText(q, q.answer, true)}
          </p>
          <p>
            {feedbackText(r.feedback?.[i]) ||
              q.explanation ||
              "Review the class materials for more context."}
          </p>
        </div>
      ))}
    </div>
  );
}

function Editor({ entity, item, data, user, save }) {
  const isHeadAdmin = !user || user.role === "admin";
  const teachingBatch = data.batches.find((b) => data.courses.some((c) => c.id === b.course_id && c.id !== "unassigned"));
  const defaults = {
    courses: {
      title: "",
      description: "",
      fee: 0,
      currency: "INR",
      syllabus: JSON.stringify(
        [{ title: "Getting started", detail: "Course introduction" }],
        null,
        2,
      ),
    },
    batches: {
      course_id: data.courses[0]?.id,
      name: "",
      start_date: "",
      end_date: "",
      timezone: "Asia/Kolkata",
      covered: 0,
      status: "upcoming",
    },
    invitations: {
      email: "",
      batch_id: data.batches[0]?.id,
      role: "student",
      fee: 0,
    },
    content: {
      course_id: teachingBatch?.course_id || data.courses[0]?.id,
      batch_id: isHeadAdmin ? "" : teachingBatch?.id || "",
      kind: "notes",
      title: "",
      topic: "",
      topic_order: 1,
      body: "",
      url: "",
      starts_at: "",
      duration: 60,
      file_id: null,
      published: 1,
    },
    tests: {
      course_id: teachingBatch?.course_id || data.courses[0]?.id,
      batch_id: isHeadAdmin ? "" : teachingBatch?.id || "",
      title: "",
      kind: "daily",
      topic_order: 1,
      duration: 30,
      published: 1,
      questions: JSON.stringify(
        [
          {
            prompt: "Your question here",
            options: ["First option", "Second option", "Third option"],
            answer: 0,
            explanation: "Explain why this answer is correct.",
          },
        ],
        null,
        2,
      ),
    },
  };
  const [v, setV] = useState(() => {
      const val = { ...defaults[entity], ...item };
      if (entity === "batches")
        val.drive_folder =
          data.automation_sources?.find((s) => s.batch_id === item?.id)
            ?.folder_input || "";
      if (val.fee !== undefined) val.fee = val.fee / 100;
      if (val.starts_at) val.starts_at = val.starts_at.slice(0, 16);
      if (val.questions)
        val.questions = JSON.stringify(JSON.parse(val.questions), null, 2);
      if (val.syllabus)
        val.syllabus = JSON.stringify(JSON.parse(val.syllabus), null, 2);
      return val;
    }),
    [saving, setSaving] = useState(false);
  const courseOpts = [
      ["unassigned", "Unassigned (Tag course later)"],
      ...data.courses
        .filter((c) => c.id !== "unassigned")
        .map((c) => [c.id, c.title]),
    ],
    batchOpts = data.batches
      .filter((b) => !v.course_id || b.course_id === v.course_id)
      .map((b) => [b.id, b.name]);
  const namedDay = entity === "content" && v.batch_id && Number(v.published) && advancesCoverage(v.kind)
    ? namedClassDay(v.title, v.file_id && v.file_name) : null;
  const publicationDay = namedDay ?? Number(v.topic_order);
  const isEditingExistingCourse = entity === "courses" && Boolean(item?.id);
  const field = (
    key,
    label,
    type = "text",
    options = null,
    help = null,
    optional = false,
    disabled = false,
  ) => (
    <label key={key}>
      {label}
      {options ? (
        <select
          required={!optional}
          disabled={disabled}
          value={v[key] ?? ""}
          onChange={(e) =>
            setV({
              ...v,
              [key]: e.target.value,
              ...(key === "course_id" ? { batch_id: "" } : {}),
            })
          }
        >
          {options.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      ) : type === "textarea" ? (
        <textarea
          required={!optional}
          disabled={disabled}
          rows={key === "questions" || key === "syllabus" ? 12 : 5}
          className={
            key === "questions" || key === "syllabus" ? "code-editor" : ""
          }
          value={v[key] ?? ""}
          onChange={(e) => setV({ ...v, [key]: e.target.value })}
        />
      ) : (
        <input
          required={!optional}
          disabled={disabled}
          type={type}
          min={type === "number" ? 0 : undefined}
          step={key === "fee" ? "0.01" : undefined}
          value={v[key] ?? ""}
          onChange={(e) => setV({ ...v, [key]: e.target.value })}
        />
      )}{" "}
      {help && <small>{help}</small>}
    </label>
  );
  return (
    <form
      className="form"
      onSubmit={async (e) => {
        e.preventDefault();
        setSaving(true);
        try {
          await save({
            ...v,
            ...(v.starts_at ? { starts_at: v.starts_at + "Z" } : {}),
            ...(v.fee !== undefined
              ? { fee: Math.round(Number(v.fee) * 100) }
              : {}),
          });
        } finally {
          setSaving(false);
        }
      }}
    >
      {entity === "courses" ? (
        <>
          {field("title", "Course title")}
          {field("description", "Description", "textarea")}
          {field(
            "fee",
            isEditingExistingCourse
              ? "Immutable course fee (Locked)"
              : "Course fee (major currency units — locked forever after creation)",
            "number",
            null,
            isEditingExistingCourse
              ? "Course fee is immutable after creation. Use Clone Course to create a course with a new fee."
              : "Once saved, this course fee cannot be modified.",
            false,
            isEditingExistingCourse,
          )}
          {field(
            "currency",
            "Currency code",
            "text",
            null,
            "Use a three-letter code, such as INR or USD.",
            false,
            isEditingExistingCourse,
          )}
          <SyllabusBuilder
            value={v.syllabus}
            onChange={(syllabus) => setV({ ...v, syllabus })}
          />
        </>
      ) : entity === "batches" ? (
        <>
          {field("name", "Batch name")}
          {field(
            "drive_folder",
            "Drive folder name or link",
            "text",
            null,
            "Optional: connect this batch’s generated materials. Imports always require trainer/admin approval.",
            true,
          )}
          {field("course_id", "Course", "select", courseOpts)}
          <div className="form-grid">
            {field("start_date", "Start date", "date")}
            {field(
              "end_date",
              "Target end date (optional / flexible)",
              "date",
              null,
              "Batches can deviate from planned dates anytime without disrupting weekly & daily goals.",
              true,
            )}
          </div>
          {field(
            "timezone",
            "Timezone",
            "text",
            null,
            "IANA timezone, for example Asia/Kolkata.",
          )}
          {field(
            "covered",
            "Topics covered in class",
            "number",
            null,
            "Assessments up to this topic number become available.",
          )}
          {field("status", "Status", "select", [
            ["upcoming", "Upcoming"],
            ["active", "Active"],
            ["extended", "Extended / Flexible Schedule"],
            ["archived", "Archived"],
          ])}
        </>
      ) : entity === "invitations" ? (
        <>
          <div className="info-strip">
            Enrollment is matched to the student’s sign-in email. No email is
            sent automatically.
          </div>
          {field("email", "Sign-in email", "email")}
          {field("batch_id", "Batch", "select", batchOpts)}
          {field(
            "role",
            "Role",
            "select",
            isHeadAdmin
              ? [
                  ["student", "Student"],
                  ["trainer", "Trainer / Instructor"],
                  ["admin", "Head / Administrator"],
                ]
              : [["student", "Student"]],
          )}
          {field(
            "fee",
            "Agreed course fee (major currency units)",
            "number",
            null,
            "Set the actual fee before the student signs in. Existing enrollment fees remain unchanged.",
          )}
        </>
      ) : entity === "content" ? (
        <>
          {field("title", "Resource title")}
          <div className="form-grid">
            {field("kind", "Resource type", "select", Object.entries(kindName))}
            {field("published", "Visibility", "select", [
              [1, "Published"],
              [0, "Draft"],
            ])}
          </div>
          {field("course_id", "Course", "select", courseOpts)}
          {field(
            "batch_id",
            "Batch scope",
            "select",
            isHeadAdmin ? [["", "All batches in this course"], ...batchOpts] : [["", "Select a batch"], ...batchOpts],
            null,
            isHeadAdmin,
          )}
          <div className="form-grid">
            {field("topic", "Topic name")}
            {namedDay ? (
              <label>Class day / topic number
                <input type="number" value={namedDay} readOnly />
                <small>From the resource title or filename. The title takes priority.</small>
              </label>
            ) : field("topic_order", "Class day / topic number", "number")}
          </div>
          {Number(v.published) && v.batch_id && advancesCoverage(v.kind) &&
            (!Number(item?.published) || Number(item.topic_order) !== publicationDay || item.kind !== v.kind) &&
            publicationDay > data.batches.find(b => b.id === v.batch_id)?.covered ? (
              <p className="info-strip">Publishing marks this batch as taught through Day {publicationDay} and unlocks published tests through that day.</p>
            ) : null}
          {field(
            "body",
            "Instructions / content",
            "textarea",
            null,
            null,
            true,
          )}
          {field(
            "url",
            "Resource or meeting URL",
            "url",
            null,
            "Use an HTTPS link for video recordings or meetings.",
            true,
          )}
          {v.kind === "live" && (
            <div className="form-grid">
              {field(
                "starts_at",
                "Starts at (UTC)",
                "datetime-local",
                null,
                null,
                true,
              )}
              {field("duration", "Duration (minutes)", "number")}
            </div>
          )}
          {v.kind === "project" && (
            <small>Upload the source ZIP and guide or challenge PDF as separate resources with the same class day.</small>
          )}
          <FileUpload
            accept={v.kind === "project" ? ".zip,.pdf,application/zip,application/pdf" : undefined}
            onUploadedMeta={(id, name) => setV((current) => ({ ...current, file_id: id, file_name: name }))}
          />
          {v.kind === "slides" && <div className="panel">
            <h4>PDF slide preview</h4>
            <p className="help-note">Attach a PDF export to show the full slide layout in the campus. Students can still download the PowerPoint file.</p>
            <FileUpload accept=".pdf,application/pdf" onUploaded={(id) => setV((current) => ({ ...current, preview_file_id: id }))} />
            {v.preview_file_id && <button type="button" className="text-btn" onClick={() => setV({ ...v, preview_file_id: "" })}>Remove PDF preview</button>}
          </div>}
          {v.file_id && (
            <p className="green">
              Attachment ready ·{" "}
              <a href={campusUrl("/api/files/" + v.file_id)}>Download</a>{" "}
              <button
                type="button"
                className="text-btn"
                onClick={() => setV({ ...v, file_id: null })}
              >
                Remove attachment
              </button>
            </p>
          )}
        </>
      ) : (
        <>
          {field("title", "Assessment title")}
          {field("course_id", "Course", "select", courseOpts)}
          {field("batch_id", "Batch scope", "select", isHeadAdmin ? [["", "All batches in this course"], ...batchOpts] : [["", "Select a batch"], ...batchOpts], null, isHeadAdmin)}
          {field("kind", "Assessment type", "select", [
            ["daily", "Daily"],
            ["weekly", "Weekly"],
            ["monthly", "Monthly"],
          ])}
          <div className="form-grid">
            {field("topic_order", "Unlock after topic", "number")}
            {field("duration", "Duration (minutes)", "number")}
          </div>
          {field("published", "Visibility", "select", [
            [1, "Published"],
            [0, "Draft"],
          ])}
          <MixedQuestionBuilder
            value={v.questions}
            onChange={(questions) => setV({ ...v, questions })}
          />
        </>
      )}
      <Button type="submit" disabled={saving}>
        {saving
          ? "Saving…"
          : "Save " +
            {
              invitations: "enrollment",
              content: "resource",
              tests: "assessment",
              batches: "batch",
              courses: "course",
            }[entity]}
        <Check size={16} />
      </Button>
    </form>
  );
}

function PaymentForm({ data, initialEnrollmentId, batchId, save }) {
  const studentEnrollments = (data.enrollments || []).filter((e) => {
    const u = (data.users || []).find((usr) => usr.id === e.user_id);
    return (!u || u.role === "student") && (batchId === "all" || e.batch_id === batchId);
  });
  const options = studentEnrollments.map((e) => {
    const bRow = data.batches.find((b) => b.id === e.batch_id);
    const cRow = data.courses.find((c) => c.id === bRow?.course_id);
    const courseFee =
      cRow && cRow.id !== "unassigned" && Number(cRow.fee) > 0
        ? Number(cRow.fee)
        : Number(e.fee) || 0;
    const paid = paidForEnrollment(data, e.id);
    return {
      value: e.id,
      label: `${data.users.find((u) => u.id === e.user_id)?.name} · ${bRow?.name} · ${money(Math.max(0, courseFee - paid), cRow?.currency || "INR")} outstanding`,
    };
  });
  if (!options.length) return <p>No student enrollments in this batch.</p>;
  return (
    <>
      <p>
        Record a payment received outside the app. Use the bank or payment
        provider reference to prevent duplicates.
      </p>
      <SimpleForm
        noValidate
        initial={{
          enrollment_id: options.some((option) => option.value === initialEnrollmentId) ? initialEnrollmentId : options[0].value,
          paid_at: new Date().toISOString().slice(0, 10),
        }}
        fields={[
          ["enrollment_id", "Student enrollment", "select", options],
          ["amount", "Amount in the course currency (e.g. 1,500.00)", "text"],
          ["reference", "Unique payment reference", "text", undefined, "Enter the transaction ID or receipt reference. For UPI, use the transaction’s unique ID from the receipt."],
          ["paid_at", "Payment date", "date"],
        ]}
        save={(v) => {
          if (!options.some((option) => option.value === v.enrollment_id)) throw new Error("Choose a student enrollment.");
          const input = String(v.amount || "").trim();
          const amount = Math.round(Number(input.replaceAll(",", "")) * 100);
          if (!/^(?:\d+|\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})+,\d{3})(?:\.\d{1,2})?$/.test(input) || !Number.isSafeInteger(amount) || amount < 1) {
            throw new Error("Enter a positive payment amount, such as 1,500.00.");
          }
          const reference = String(v.reference || "").trim();
          if (!reference) throw new Error("Enter the bank or payment provider reference.");
          if (!v.paid_at) throw new Error("Choose the payment date.");
          return save({ ...v, amount, reference });
        }}
        label="Record payment"
      />
    </>
  );
}

createRoot(document.getElementById("root")).render(<App />);

function SyllabusBuilder({ value, onChange }) {
  const items = JSON.parse(value);
  const [sopText, setSopText] = useState("");
  const [parsing, setParsing] = useState(false);
  const [sopNotice, setSopNotice] = useState("");

  const update = (i, key, val) =>
    onChange(
      JSON.stringify(
        items.map((s, n) => {
          if (n !== i) return s;
          const next = { ...s, [key]: val };
          if (key === "week" || key === "daily_goal") {
            const w = (key === "week" ? val : next.week || "").trim();
            const dg = (
              key === "daily_goal" ? val : next.daily_goal || next.detail || ""
            ).trim();
            if (w && dg) {
              next.detail = `Weekly Goal: ${w} | Daily Goal: ${dg}`;
            } else if (dg) {
              next.detail = dg;
            }
          }
          return next;
        }),
      ),
    );

  async function handleSopFileUpload(file) {
    if (!file) return;
    setParsing(true);
    setSopNotice("");
    try {
      const fd = new FormData();
      fd.set("file", file);
      const r = await api("admin/parse-course-sop", fd);
      if (Array.isArray(r.syllabus) && r.syllabus.length > 0) {
        onChange(JSON.stringify(r.syllabus));
        setSopNotice(
          `Extracted ${r.syllabus.length} Weekly & Daily Goals from "${file.name}".`,
        );
      }
    } catch (e) {
      setSopNotice(e.message || "Could not parse SOP file.");
    } finally {
      setParsing(false);
    }
  }

  async function handleSopTextExtract() {
    if (!sopText.trim()) return;
    setParsing(true);
    setSopNotice("");
    try {
      const r = await api("admin/parse-course-sop", { text: sopText.trim() });
      if (Array.isArray(r.syllabus) && r.syllabus.length > 0) {
        onChange(JSON.stringify(r.syllabus));
        setSopText("");
        setSopNotice(
          `Extracted ${r.syllabus.length} Weekly & Daily Goals from SOP text.`,
        );
      }
    } catch (e) {
      setSopNotice(e.message || "Could not extract goals from SOP text.");
    } finally {
      setParsing(false);
    }
  }

  return (
    <div className="builder">
      <div className="row between wrap gap">
        <div>
          <h3>Course SOP &amp; Weekly / Daily Goals Roadmap</h3>
          <p className="help-note">
            Topics follow flexible <b>Weekly Goals &amp; Daily Goals</b> rather
            than rigid calendar dates — if a batch deviates from its planned
            start or end dates, the curriculum and daily/weekly assessments
            adapt automatically.
          </p>
        </div>
      </div>

      <div
        className="panel"
        style={{
          marginBottom: "14px",
          padding: "12px 14px",
          background: "rgba(37, 99, 235, 0.04)",
        }}
      >
        <h4>Upload Course SOP (PDF / DOCX / MD / TXT) to Auto-Extract Weekly &amp; Daily Goals</h4>
        <p className="help-note">
          Upload your Course SOP document or paste your SOP outline below to
          automatically populate the Weekly Goals and Daily Goals roadmap.
        </p>
        <div className="row gap wrap" style={{ marginTop: "8px" }}>
          <label className="button secondary" style={{ cursor: "pointer" }}>
            <Upload size={15} />{" "}
            {parsing ? "Extracting SOP Goals…" : "Upload SOP File (.pdf, .docx, .md, .txt)"}
            <input
              type="file"
              aria-label="Upload Course SOP File"
              accept=".pdf,.docx,.md,.txt,.csv"
              disabled={parsing}
              style={{ display: "none" }}
              onChange={(e) => handleSopFileUpload(e.target.files?.[0])}
            />
          </label>
        </div>
        <label style={{ marginTop: "10px", display: "block" }}>
          Or Paste SOP Curriculum Outline (Weeks &amp; Days)
          <textarea
            rows={4}
            value={sopText}
            onChange={(e) => setSopText(e.target.value)}
            placeholder={
              "Week 1: DevOps & Linux Foundations\nDay 1: SDLC & Git Workflow — Understand branching, PRs, and merge conflict resolution\nDay 2: Linux Shell & Permissions — Master bash scripting, systemd, and SSH security"
            }
          />
        </label>
        {sopText.trim() && (
          <Button
            secondary
            type="button"
            disabled={parsing}
            onClick={handleSopTextExtract}
          >
            {parsing ? "Extracting…" : "Extract Weekly & Daily Goals from Text"}
          </Button>
        )}
        {sopNotice && (
          <p role="status" className="info-strip" style={{ marginTop: "8px" }}>
            {sopNotice}
          </p>
        )}
      </div>

      {items.map((s, i) => (
        <div className="builder-item" key={i}>
          <div className="row between">
            <div className="row gap wrap">
              <Badge tone="blue">Topic {i + 1}</Badge>
              {s.week && <Badge tone="green">{s.week}</Badge>}
            </div>
            <button
              type="button"
              className="text-btn"
              disabled={items.length === 1}
              onClick={() =>
                onChange(JSON.stringify(items.filter((_, n) => n !== i)))
              }
            >
              Remove
            </button>
          </div>
          <div className="form-grid">
            <label>
              Week / Weekly Goal (optional)
              <input
                value={s.week || ""}
                placeholder={`e.g., Week ${Math.floor(i / 5) + 1} — Weekly Milestone`}
                onChange={(e) => update(i, "week", e.target.value)}
              />
            </label>
            <label>
              Daily Topic / Session Title
              <input
                required
                value={s.title}
                placeholder={`e.g., Day ${i + 1} — Topic Title`}
                onChange={(e) => update(i, "title", e.target.value)}
              />
            </label>
          </div>
          <label>
            Daily Goal &amp; What Students Will Learn
            <textarea
              required
              rows={2}
              value={s.detail}
              onChange={(e) => update(i, "detail", e.target.value)}
            />
          </label>
        </div>
      ))}
      <Button
        secondary
        type="button"
        onClick={() =>
          onChange(
            JSON.stringify([
              ...items,
              {
                week: `Week ${Math.floor(items.length / 5) + 1}`,
                title: `Day ${items.length + 1} — `,
                detail: "",
              },
            ]),
          )
        }
      >
        <Plus size={15} /> Add topic
      </Button>
    </div>
  );
}
