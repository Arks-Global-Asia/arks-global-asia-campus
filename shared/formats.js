const AUDIO_EXTENSIONS = new Set(["mp3", "m4a", "aac", "wav", "flac", "ogg", "oga", "opus", "wma", "aif", "aiff"]);
const VIDEO_EXTENSIONS = new Set(["mp4", "webm", "mkv", "mov", "avi", "m4v", "ogv", "wmv", "mpeg", "mpg", "3gp"]);
const MEDIA_FORMATS = {
  "audio/mpeg": "MP3", "audio/mp4": "M4A", "audio/x-m4a": "M4A",
  "audio/wav": "WAV", "audio/x-wav": "WAV", "audio/wave": "WAV",
  "audio/aac": "AAC", "audio/flac": "FLAC", "audio/ogg": "OGG",
  "audio/opus": "OPUS", "audio/webm": "WEBM",
  "video/mp4": "MP4", "video/webm": "WEBM", "video/quicktime": "MOV",
  "video/x-matroska": "MKV", "video/x-msvideo": "AVI",
  "video/mpeg": "MPEG", "video/ogg": "OGV", "video/3gpp": "3GP",
};
const KNOWN_EXTENSIONS = new Set([
  "pdf",
  "docx",
  "doc",
  "pptx",
  "ppt",
  "xlsx",
  "xls",
  "csv",
  "png",
  "jpg",
  "jpeg",
  "svg",
  "webp",
  "gif",
  ...AUDIO_EXTENSIONS,
  ...VIDEO_EXTENSIONS,
  "yml",
  "yaml",
  "sh",
  "py",
  "json",
  "md",
  "txt",
  "zip",
]);

function extractExtension(candidates) {
  for (const raw of candidates) {
    if (!raw) continue;
    const withoutQuery = String(raw).split(/[?#]/)[0].trim();
    const match = withoutQuery.match(/\.([A-Za-z0-9]{1,8})$/);
    if (match) {
      const ext = match[1].toLowerCase();
      if (KNOWN_EXTENSIONS.has(ext)) return ext;
    }
  }
  for (const raw of candidates) {
    if (!raw) continue;
    const match = String(raw).match(/\.([A-Za-z0-9]{1,8})(?:$|[?#\s])/);
    if (match) {
      const ext = match[1].toLowerCase();
      if (KNOWN_EXTENSIONS.has(ext)) return ext;
    }
  }
  return "";
}

export function detectResourceFormat(item) {
  if (!item || typeof item !== "object") {
    return { id: "other", label: "Resource", group: "other", tone: "" };
  }
  const kind = String(item.kind || "").trim().toLowerCase();
  const mime = String(item.file_mime || item.source_mime || item.mime || "")
    .split(";", 1)[0].trim().toLowerCase();
  const url = String(item.url || item.source_url || "").trim();
  const ext = extractExtension([
    item.file_name,
    item.name,
    String(item.source_path || "").startsWith("/") ? item.source_path : "",
    item.title,
    url,
  ]);

  if (
    kind === "test_link" ||
    mime === "application/vnd.google-apps.form" ||
    /(?:^|\/\/)(?:forms\.gle|docs\.google\.com\/forms)\b/i.test(url)
  ) {
    return {
      id: "google_form",
      label: "Google Form",
      group: "form",
      tone: "purple",
    };
  }

  if (
    mime === "application/vnd.google-apps.document" ||
    /docs\.google\.com\/document\b/i.test(url)
  ) {
    return {
      id: "google_doc",
      label: "Google Doc",
      group: "docx",
      tone: "blue",
    };
  }

  if (
    mime === "application/vnd.google-apps.presentation" ||
    /docs\.google\.com\/presentation\b/i.test(url)
  ) {
    return {
      id: "google_slides",
      label: "Google Slides",
      group: "pptx",
      tone: "amber",
    };
  }

  if (
    mime === "application/vnd.google-apps.spreadsheet" ||
    /docs\.google\.com\/spreadsheets\b/i.test(url)
  ) {
    return {
      id: "google_sheet",
      label: "Google Sheet",
      group: "sheet",
      tone: "green",
    };
  }

  if (mime === "application/pdf" || ext === "pdf") {
    return { id: "pdf", label: "PDF", group: "pdf", tone: "amber" };
  }

  if (
    mime.includes("wordprocessingml") ||
    mime === "application/msword" ||
    ext === "docx" ||
    ext === "doc"
  ) {
    return {
      id: "docx",
      label: ext === "doc" || mime === "application/msword" ? "DOC" : "DOCX",
      group: "docx",
      tone: "blue",
    };
  }

  if (
    mime.includes("presentationml") ||
    mime.includes("powerpoint") ||
    ext === "pptx" ||
    ext === "ppt"
  ) {
    return {
      id: "pptx",
      label: ext === "ppt" ? "PPT" : "PPTX",
      group: "pptx",
      tone: "amber",
    };
  }

  if (
    mime.includes("spreadsheetml") ||
    mime === "application/vnd.ms-excel" ||
    mime === "text/csv" ||
    ext === "xlsx" ||
    ext === "xls" ||
    ext === "csv"
  ) {
    return {
      id: "sheet",
      label: ext === "csv" || mime === "text/csv" ? "CSV" : "XLSX",
      group: "sheet",
      tone: "green",
    };
  }

  if (
    mime.startsWith("image/") ||
    ["png", "jpg", "jpeg", "svg", "webp", "gif"].includes(ext) ||
    (kind === "image" && !ext)
  ) {
    let imgLabel = "Image";
    if (ext === "png" || mime === "image/png") imgLabel = "PNG";
    else if (ext === "jpg" || ext === "jpeg" || mime === "image/jpeg")
      imgLabel = "JPG";
    else if (ext === "svg" || mime === "image/svg+xml") imgLabel = "SVG";
    else if (ext === "webp" || mime === "image/webp") imgLabel = "WEBP";
    else if (ext === "gif" || mime === "image/gif") imgLabel = "GIF";
    return { id: "image", label: imgLabel, group: "image", tone: "purple" };
  }

  const media = mime.startsWith("audio/") ? "audio" : mime.startsWith("video/") ? "video"
    : AUDIO_EXTENSIONS.has(ext) ? "audio" : VIDEO_EXTENSIONS.has(ext) ? "video" : "";
  if (media) {
    const name = media === "audio" ? "Audio" : "Video";
    const mediaExtension = AUDIO_EXTENSIONS.has(ext) || VIDEO_EXTENSIONS.has(ext) ? ext.toUpperCase() : "";
    const format = mediaExtension || MEDIA_FORMATS[mime];
    return { id: media, label: format ? `${name} · ${format}` : name, group: "recording", tone: media === "audio" ? "purple" : "green" };
  }
  if (kind === "recording") return { id: "recording", label: "Recording · Format unknown", group: "recording", tone: "" };

  if (
    ["yml", "yaml", "sh", "py", "json"].includes(ext) ||
    mime === "application/json" ||
    mime.includes("yaml") ||
    mime === "text/x-python" ||
    mime === "text/x-shellscript"
  ) {
    const scriptMap = {
      yml: "YAML",
      yaml: "YAML",
      sh: "Shell",
      py: "Python",
      json: "JSON",
    };
    const label =
      scriptMap[ext] ||
      (mime === "application/json"
        ? "JSON"
        : mime.includes("yaml")
          ? "YAML"
          : "Script");
    return { id: "script", label, group: "script", tone: "blue" };
  }

  if (
    ["md", "txt"].includes(ext) ||
    mime === "text/markdown" ||
    mime === "text/plain"
  ) {
    return {
      id: "text",
      label: ext === "md" || mime === "text/markdown" ? "Markdown" : "TXT",
      group: "text",
      tone: "blue",
    };
  }

  if (mime.includes("zip") || ext === "zip") {
    return { id: "zip", label: "ZIP Archive", group: "zip", tone: "" };
  }

  if (kind === "live") {
    return { id: "live", label: "Live Session", group: "live", tone: "green" };
  }

  if (kind === "lab") {
    return { id: "lab", label: "Practice Lab", group: "lab", tone: "purple" };
  }

  if (url) {
    return { id: "link", label: "Web Link", group: "link", tone: "" };
  }

  return { id: "other", label: "Resource", group: "other", tone: "" };
}

export function sanitizeLabToken(raw, fallback = "Item", maxLen = 60) {
  const cleaned = String(raw || "").normalize("NFC")
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, maxLen)
    .replace(/_+$/g, "");
  return cleaned || fallback;
}

export function cleanTopicForLabName(rawTopicOrTitle) {
  let cleaned = String(rawTopicOrTitle || "")
    .trim()
    .replace(/\.(pdf|docx?|pptx?|txt|md)$/i, "")
    .trim();
  while (
    /^(?:day|topic|lesson|session|class|module|lab)\s*0*\d+\s*(?:[|:\-–—.]+\s*|\s+)/i.test(
      cleaned,
    )
  ) {
    cleaned = cleaned
      .replace(
        /^(?:day|topic|lesson|session|class|module|lab)\s*0*\d+\s*(?:[|:\-–—.]+\s*|\s+)/i,
        "",
      )
      .trim();
  }
  return sanitizeLabToken(cleaned, "Lab", 70);
}

export function expectedLabFileName(
  studentName,
  topicOrder,
  topicOrTitle,
  ext = "pdf",
) {
  const cleanExt =
    String(ext || "pdf")
      .replace(/^\.+/, "")
      .toLowerCase() === "docx"
      ? "docx"
      : "pdf";
  const studentToken = sanitizeLabToken(studentName, "Student", 50);
  const dayNum = Math.max(1, Math.floor(Number(topicOrder) || 1));
  const dayPad = String(dayNum).padStart(2, "0");
  const topicToken = cleanTopicForLabName(topicOrTitle);
  return `${studentToken}_Arks_Global_Asia_Day${dayPad}_${topicToken}.${cleanExt}`;
}

export function matchesLabFileName(
  fileName,
  studentName,
  topicOrder,
  topicOrTitle,
) {
  const raw = String(fileName || "").trim();
  const extMatch = raw.match(/\.(pdf|docx)$/i);
  if (!extMatch) return false;
  const base = raw.slice(0, -extMatch[0].length);
  const normalizedBase = sanitizeLabToken(base, "", 220).toLowerCase();
  if (!normalizedBase) return false;

  const studentNorm = sanitizeLabToken(studentName, "Student", 50).toLowerCase();
  const topicNorm = cleanTopicForLabName(topicOrTitle).toLowerCase();
  const dayNum = Math.max(1, Math.floor(Number(topicOrder) || 1));
  const dayPad = String(dayNum).padStart(2, "0");

  return (
    normalizedBase ===
      `${studentNorm}_arks_global_asia_day${dayPad}_${topicNorm}` ||
    normalizedBase === `${studentNorm}_arks_global_asia_day${dayNum}_${topicNorm}`
  );
}

export function sanitizeStudentFolderName(studentName) {
  const cleaned = String(studentName || "").normalize("NFC")
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{M}\p{N} _-]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80)
    .trim();
  return cleaned || "Student";
}

export function logicalLabAnswerPath(studentName, standardizedFileName = "") {
  const folder = sanitizeStudentFolderName(studentName);
  const file = String(standardizedFileName || "").trim();
  return file ? `lab/lab_answers/${folder}/${file}` : `lab/lab_answers/${folder}`;
}
