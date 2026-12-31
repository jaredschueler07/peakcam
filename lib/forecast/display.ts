import type { ForecastSummaryPublic } from "@/lib/public-api/schema";

// Open-Meteo dates are already local to the mountain. A date range remains
// accurate for an open tab or an ISR snapshot that straddles local midnight.
type DatedDays = readonly { date: string }[];
const monthDay = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

export function forecastDate(date: string): string {
  const day = new Date(date + "T00:00:00Z");
  return Number.isFinite(day.getTime()) ? monthDay.format(day) : date;
}

export function forecastRange(days: DatedDays): string {
  if (!days.length) return "";
  const first = days[0].date;
  const last = days[days.length - 1].date;
  if (first === last) return forecastDate(first);
  if (first.slice(0, 7) === last.slice(0, 7)) return forecastDate(first) + "–" + Number(last.slice(8));
  return forecastDate(first) + " – " + forecastDate(last);
}

/** Only give each available window one label, even for a one-day model. */
export function forecastTotals(days: DatedDays, summary: ForecastSummaryPublic) {
  const totals = [];
  if (days.length > 2) totals.push({ span: forecastRange(days.slice(0, 2)), inches: summary.next48hIn, count: 2 });
  if (days.length > 7) totals.push({ span: forecastRange(days.slice(0, 7)), inches: summary.total7dIn, count: 7 });
  if (days.length) totals.push({ span: forecastRange(days), inches: summary.total14dIn, count: days.length });
  return totals;
}
