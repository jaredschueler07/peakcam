import assert from "node:assert/strict";
import { test } from "node:test";
import type { StoredRun } from "@/lib/forecast/store";
import { serializeForecast, serializeForecastSummary } from "./forecast";
import { ForecastSchema } from "./schema";

const chinaPeak = { name: "China Peak", slug: "china-peak", state: "CA", country: "US", lng: -119.1 };
const smuggs = { name: "Smugglers’ Notch", slug: "smugglers-notch", state: "VT", country: "US", lng: -72.8 };
const dec30 = "2026-12-30";
const dec31 = "2026-12-31";
const jan1 = "2027-01-01";
const run = (dates: string[], snow: number[], overrides: Partial<StoredRun> = {}): StoredRun => ({
  point: "summit", model: "gfs_seamless", id: "summit-gfs", issuedAt: "2026-12-30T15:00:00.000Z",
  horizonDays: dates.length, daily: dates.map((date, i) => ({
    date, snowfallCm: snow[i], tempMinC: null, tempMaxC: null, precipProb: null, weatherCode: null, windGustKmh: null,
  })), ...overrides,
});

test("a missed forecast issue rolls forward at the mountain's midnight without changing the provider run", () => {
  const source = run([dec30, dec31, jan1], [77, 42.8, 17.5]);
  const stored = { runs: [source] };
  const snapshot = structuredClone(stored);
  const now = new Date("2026-12-31T05:00:00.000Z");
  const east = serializeForecast(smuggs, stored, { now });
  const west = serializeForecast(chinaPeak, stored, { now });
  assert.deepEqual(east.daily.map(d => d.date), [dec31, jan1]);
  assert.equal(east.summary?.next48hCm, 60.3);
  assert.equal(east.summary?.total7dCm, 60.3);
  assert.equal(east.summary?.total14dCm, 60.3);
  assert.equal(east.summary?.peak?.date, dec31);
  assert.equal(east.summary?.issuedAt, source.issuedAt);
  assert.equal(east.byModel[0].horizonDays, 3);
  assert.deepEqual(east.byModel[0].days.map(d => d.date), [dec30, dec31, jan1]);
  assert.deepEqual(east.summary, serializeForecastSummary(stored, dec31));
  assert.deepEqual(west.daily.map(d => d.date), [dec30, dec31, jan1]);
  assert.equal(west.summary?.next48hCm, 119.8);
  assert.deepEqual(stored, snapshot);
  ForecastSchema.parse(east);
});

test("the blend aligns mixed issues by date and drops spent models before the 14-day cap", () => {
  const dates = Array.from({ length: 14 }, (_, i) => new Date(Date.UTC(2026, 11, 31 + i)).toISOString().slice(0, 10));
  const fresh = run(dates, dates.map(() => 10), { issuedAt: "2026-12-31T07:00:00.000Z" });
  const old = run([dec30, dec31, jan1], [100, 2, 4], { id: "older", model: "icon_seamless" });
  const spent = run([dec30], [123], { id: "ended", model: "gfs_hrrr" });
  const doc = serializeForecast(smuggs, { runs: [old, fresh, spent] }, { now: new Date("2026-12-31T07:30:00Z") });
  assert.deepEqual(doc.daily.map(d => d.date), dates);
  assert.equal(doc.summary?.next48hCm, 13);
  assert.equal(doc.summary?.total7dCm, 63);
  assert.equal(doc.summary?.total14dCm, 133);
  assert.equal(doc.summary?.modelCount, 2);
  assert.equal(doc.summary?.issuedAt, fresh.issuedAt);
  assert.deepEqual(doc.byModel.map(r => r.id), ["older", "summit-gfs"]);
});

test("point fallback is evaluated after expired runs are removed, and future-only days cannot stand in for today", () => {
  const expired = run([dec30], [80]);
  const future = run([jan1], [40], { id: "future" });
  const base = run([dec30, dec31], [9, 3], { point: "base", id: "base" });
  const now = new Date("2026-12-31T08:00:00.000Z");
  const doc = serializeForecast(chinaPeak, { runs: [expired, base] }, { now });
  assert.deepEqual(doc.points, ["base"]);
  assert.equal(doc.point, "base");
  assert.equal(doc.summary?.total14dCm, 3);
  assert.match(doc.note ?? "", /showing base/);
  const empty = serializeForecast(chinaPeak, { runs: [expired, future] }, { now });
  assert.equal(empty.available, false);
  assert.equal(empty.summary, null);
  assert.deepEqual(empty.points, []);
  assert.deepEqual(empty.byModel, []);
});

test("a gap in a model run cannot pull a later storm into the two-day window", () => {
  const withGap = run([dec30, jan1], [0, 82]);
  const doc = serializeForecast(chinaPeak, { runs: [withGap] }, { now: new Date("2026-12-31T07:59:59Z") });
  assert.deepEqual(doc.daily.map(d => d.date), [dec30]);
  assert.equal(doc.summary?.next48hCm, 0);
  assert.equal(doc.summary?.peak, null);
  assert.equal(doc.byModel[0].days.length, 2);
});
