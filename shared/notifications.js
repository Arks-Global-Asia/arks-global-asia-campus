export const ALERT_PRIORITIES = {
  normal: "Normal",
  important: "Important",
  urgent: "Urgent",
};

export function alertPriority(notification) {
  const match = /^staff_alert_(normal|important|urgent)$/.exec(notification.kind);
  return match?.[1];
}
