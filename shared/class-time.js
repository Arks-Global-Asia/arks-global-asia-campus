// Class dates are calendar days in India, independent of the device timezone.
const offset = 330 * 60000;

export function classDay(timestamp) {
  const ms = Date.parse(timestamp);
  return Number.isFinite(ms) ? new Date(ms + offset).toISOString().slice(0, 10) : "";
}

export function materialDate(resource) {
  return resource.class_date || classDay(resource.published_at || resource.created);
}

export function eligibleDates(materials) {
  return [...new Set(materials.map(materialDate).filter(Boolean))].sort().reverse();
}

export function classWindow(start, end = start) {
  return [
    new Date(Date.parse(start + "T00:00:00Z") - offset).toISOString(),
    new Date(Date.parse(end + "T00:00:00Z") - offset + 86400000).toISOString(),
  ];
}

const formatter = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric",
  hour: "numeric", minute: "2-digit", hour12: true,
});

export function timestamp(value) {
  if (!value || !Number.isFinite(Date.parse(value))) return "";
  return formatter.format(new Date(value)) + " IST";
}
