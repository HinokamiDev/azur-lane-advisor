/** Short, readable rendering of an ISO-8601 UTC instant. */
export function formatTimestamp(iso: string | null): string {
  if (iso === null) return "never";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.toISOString().slice(0, 10)} ${d.toISOString().slice(11, 16)} UTC`;
}

export function describeChange(label: string, from: number | null, to: number | null): string {
  return `${label}: ${from ?? "—"} → ${to ?? "—"}`;
}
