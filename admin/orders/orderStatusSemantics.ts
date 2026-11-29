/** One presentation meaning across order lists, customer history and reports. */
export function orderStatusTone(status: string) {
  if (status === "completed") return "success";
  if (["pickup_overdue", "return_inspection", "settling", "no_show"].includes(status)) return "warning";
  if (status === "renting") return "active";
  if (["reserved", "ready_for_pickup"].includes(status)) return "info";
  return "neutral";
}
export function orderStatusTagColor(status: string) {
  const tone = orderStatusTone(status);
  return tone === "active" || tone === "info" ? "processing" : tone === "neutral" ? "default" : tone;
}

/** Restrained 4-family chart palette (Brand Accent steps, Calm Emerald, Muted Amber, Neutral Slate). */
export function orderStatusChartColor(status: string) {
  if (status === "completed") return "var(--rental-status-success-ink)";
  if (status === "renting") return "var(--accent)";
  if (status === "ready_for_pickup") return "color-mix(in oklab, var(--accent) 68%, var(--surface))";
  if (status === "reserved") return "color-mix(in oklab, var(--accent) 40%, var(--surface))";
  if (status === "pickup_overdue" || status === "no_show") return "var(--rental-status-warning-ink)";
  if (status === "return_inspection" || status === "settling") return "color-mix(in oklab, var(--rental-status-warning-ink) 62%, var(--surface))";
  return "var(--rental-status-neutral-ink)";
}
