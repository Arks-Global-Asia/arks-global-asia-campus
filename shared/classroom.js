export function groupByClassDay(items) {
  const groups = new Map();
  for (const item of items) {
    const day = Number(item.topic_order);
    if (!groups.has(day)) groups.set(day, []);
    groups.get(day).push(item);
  }
  return [...groups].sort(([a], [b]) => a - b);
}

export function numberedProject(value) {
  const match = String(value || "").match(/(?:^|[\/ _.(-])real[ _-]*(?:world|time)[ _-]*projects?[ _-]*0*([1-9]\d{0,2})(?=$|[\/ _.()\-])/i);
  return match ? Number(match[1]) : null;
}

export function groupProjectMaterials(items) {
  const projects = new Map();
  for (const item of items) {
    const number = numberedProject(item.title);
    const name = number
      ? `Project ${number}`
      : item.topic && !/^(?:day|topic)\s+\d+$/i.test(item.topic) ? item.topic : item.title;
    if (!projects.has(name)) projects.set(name, []);
    projects.get(name).push(item);
  }
  return [...projects].sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }));
}

export function projectAssetKind(item) {
  const mime = String(item.file_mime || item.source_mime || item.mime || "").split(";", 1)[0].trim().toLowerCase();
  const name = item.file_name || item.name ||
    (item.source_path?.startsWith("/") ? item.source_path : String(item.url || "").split(/[?#]/, 1)[0]);
  if (/\.zip$/i.test(name)) return "zip";
  if (/\.pdf$/i.test(name)) return "pdf";
  if (["application/zip", "application/x-zip-compressed"].includes(mime)) return "zip";
  if (mime === "application/pdf") return "pdf";
  return "";
}

// A scheduled session, syllabus or test link does not establish that a lesson was taught.
export function advancesCoverage(kind) {
  return ["notes", "slides", "image", "recording", "guide", "lab", "project"].includes(kind);
}

// Match the Day token in e.g. ARKS_Global_Asia_Day17_Docker_Notes.pdf.
// An edited resource title takes priority over its attachment name.
export function namedClassDay(...names) {
  for (const name of names) {
    const filename = String(name || "").split(/[\\/]/).pop();
    const match = filename.match(/(?:^|[^a-z0-9])day[ _-]*0*(100|[1-9]\d?)(?![a-z0-9])/i);
    if (match) return Number(match[1]);
  }
  return null;
}
