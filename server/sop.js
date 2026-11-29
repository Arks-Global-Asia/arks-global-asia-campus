import { unzipSync, strFromU8 } from "fflate";

function decodeXml(text) {
  return text.replace(
    /&(?:#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi,
    (entity) => {
      if (entity.startsWith("&#")) {
        const hex = entity[2].toLowerCase() === "x";
        const point = parseInt(entity.slice(hex ? 3 : 2, -1), hex ? 16 : 10);
        return point <= 0x10ffff ? String.fromCodePoint(point) : "\uFFFD";
      }
      return (
        {
          "&amp;": "&",
          "&lt;": "<",
          "&gt;": ">",
          "&quot;": '"',
          "&apos;": "'",
        }[entity] || entity
      );
    },
  );
}

export function wordBodyText(bytes) {
  const entry = unzipSync(bytes, {
    filter: (file) =>
      file.name === "word/document.xml" && file.originalSize <= 8_000_000,
  })["word/document.xml"];
  if (!entry) return "";
  const xml = strFromU8(entry);
  let text = "";
  for (const token of xml.matchAll(
    /<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<\/(?:w:p|w:tc|w:tr)\s*>|<w:(?:br|cr|tab)(?:\s[^>]*)?\s*\/>/g,
  )) {
    text +=
      token[1] !== undefined
        ? decodeXml(token[1])
        : token[0].startsWith("<w:tab")
          ? "\t"
          : "\n";
  }
  return text.trim();
}

export function checklistRoadmap(text) {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const items = [];
  let week = "",
    weeklyGoal = "",
    day = null,
    section = null;
  for (const line of lines) {
    const heading = line.match(/^week\s+(\d+)\s*[|:–—-]\s*(.+)$/i);
    if (heading) {
      week = line;
      weeklyGoal = "";
      day = null;
      section = null;
      continue;
    }
    const goal = line.match(/^weekly\s+goal\s*[:–—-]?\s+(.+)$/i);
    if (goal && week) {
      weeklyGoal = goal[1];
      continue;
    }
    const topic = line.match(/^day\s+(\d+)\s*[|:–—-]\s*(.+)$/i);
    if (topic && week) {
      day = {
        day: Number(topic[1]),
        week,
        weekly_goal: weeklyGoal,
        title: line,
        checklist: [],
        practice: "",
      };
      items.push(day);
      continue;
    }
    if (
      /^(?:final[- ]week arrangement|(?:trainer|project guidance) notes\s*\/)/i.test(
        line,
      )
    ) {
      section = items.length ? (items.at(-1).week_notes ||= []) : null;
      section?.push(line);
      day = null;
      continue;
    }
    if (section) {
      section.push(line);
      continue;
    }
    if (!day) continue;
    if (/^[☐☑☒□]/u.test(line)) day.checklist.push(line);
    if (/^practice\s*\/\s*output\s*:/i.test(line)) day.practice = line;
  }
  if (
    !items.length ||
    !items.some((item) => item.checklist.length || item.practice)
  )
    return [];
  return items.map((item) => ({
    ...item,
    daily_goal: item.practice.replace(/^practice\s*\/\s*output\s*:\s*/i, ""),
    detail:
      [...item.checklist, item.practice].filter(Boolean).join("\n") ||
      item.title,
  }));
}
