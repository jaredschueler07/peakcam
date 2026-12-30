import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  currentSnowReadings,
  resortDepthDisplay,
  staleSnowObservation,
} from "./depth-display";
import type { OfficialDepth } from "./depth/public";
import type { SnowReport } from "./types";

const NOW = new Date("2026-12-30T01:00:00Z"); // 2026-12-29 17:00 PST (America/Los_Angeles)

function makeMuckamuck(overrides: Partial<SnowReport> = {}): SnowReport {
  return Object.freeze({
    id: "sr-muckamuck-2026-12-29",
    resort_id: "resort-muckamuck",
    base_depth: 15,
    new_snow_24h: 5,
    new_snow_48h: 8,
    trails_open: 12,
    trails_total: 30,
    lifts_open: 2,
    lifts_total: 4,
    conditions: "Powder Day",
    source: "snotel",
    updated_at: "2026-12-30T00:15:00Z", // re-fetched Dec 29 16:15 PST
    swe_in: 4.2,
    pct_of_normal: 68,
    trend_7d: "rising",
    outlook: "more_snow",
    auto_cond_rating: "good",
    snowing_now: true,
    observed_date: "2026-12-26",
    observed_time_zone: "America/Los_Angeles",
    ...overrides,
  });
}

function makeFreshOfficial(overrides: Partial<OfficialDepth> = {}): OfficialDepth {
  return Object.freeze({
    minIn: 24,
    maxIn: 36,
    observedAt: "2026-12-29T16:00:00Z",
    label: "Resort snow report",
    url: "https://example.com/snow-report",
    ...overrides,
  });
}

describe("currentSnowReadings & staleSnowObservation", () => {
  it("masks stale Muckamuck station readings even when re-fetched minutes ago", () => {
    const report = makeMuckamuck();
    assert.equal(staleSnowObservation(report, NOW), true);

    const masked = currentSnowReadings(report, NOW);
    assert.ok(masked);
    assert.notEqual(masked, report);

    assert.equal(masked.base_depth, null);
    assert.equal(masked.new_snow_24h, null);
    assert.equal(masked.new_snow_48h, null);
    assert.equal(masked.swe_in, null);
    assert.equal(masked.pct_of_normal, null);
    assert.equal(masked.trend_7d, null);
    assert.equal(masked.conditions, null);
    assert.equal(masked.outlook, null);
    assert.equal(masked.auto_cond_rating, null);

    assert.equal(masked.id, report.id);
    assert.equal(masked.resort_id, report.resort_id);
    assert.equal(masked.lifts_open, 2);
    assert.equal(masked.lifts_total, 4);
    assert.equal(masked.trails_open, 12);
    assert.equal(masked.trails_total, 30);
    assert.equal(masked.snowing_now, true);
    assert.equal(masked.source, "snotel");
    assert.equal(masked.updated_at, "2026-12-30T00:15:00Z");
    assert.equal(masked.observed_date, "2026-12-26");
    assert.equal(masked.observed_time_zone, "America/Los_Angeles");

    // Frozen original remains untouched.
    assert.equal(report.base_depth, 15);
    assert.equal(report.new_snow_24h, 5);

    // Card display stays Stale for both raw and already-masked reports.
    const expected = {
      value: null,
      formatted: "—",
      label: "Stale",
      title: "Outdated station reading from 2026-12-26",
      srNote: " (Outdated station reading from 2026-12-26)",
      isEstimated: false,
      isStation: false,
    };
    assert.deepEqual(resortDepthDisplay(report, NOW), expected);
    assert.deepEqual(resortDepthDisplay(masked, NOW), expected);
  });

  it("handles null, missing dates, and unknown/manual sources without copying", () => {
    assert.equal(staleSnowObservation(null, NOW), false);
    assert.equal(staleSnowObservation(undefined, NOW), false);
    assert.equal(currentSnowReadings(null, NOW), null);

    const noDate = makeMuckamuck({ observed_date: undefined });
    assert.equal(staleSnowObservation(noDate, NOW), false);
    assert.equal(currentSnowReadings(noDate, NOW), noDate);

    const nullDate = makeMuckamuck({ observed_date: null });
    assert.equal(staleSnowObservation(nullDate, NOW), false);
    assert.equal(currentSnowReadings(nullDate, NOW), nullDate);

    const emptyDate = makeMuckamuck({ observed_date: "" });
    assert.equal(staleSnowObservation(emptyDate, NOW), false);
    assert.equal(currentSnowReadings(emptyDate, NOW), emptyDate);

    for (const source of ["manual", "resort", "pipeline"] as const) {
      const nonStation = makeMuckamuck({
        source,
        observed_date: "2026-12-01",
        model_valid_at: "2026-12-01T00:00:00Z",
      });
      assert.equal(staleSnowObservation(nonStation, NOW), false);
      assert.equal(currentSnowReadings(nonStation, NOW), nonStation);
    }

    const noModelDate = makeMuckamuck({ source: "open_meteo", model_valid_at: undefined });
    assert.equal(staleSnowObservation(noModelDate, NOW), false);
    assert.equal(currentSnowReadings(noModelDate, NOW), noModelDate);

    const emptyModelDate = makeMuckamuck({ source: "open_meteo", model_valid_at: "" });
    assert.equal(staleSnowObservation(emptyModelDate, NOW), false);
    assert.equal(currentSnowReadings(emptyModelDate, NOW), emptyModelDate);
  });

  it("checks staleness independently of base_depth presence", () => {
    const stationNoDepth = makeMuckamuck({ base_depth: null });
    assert.equal(staleSnowObservation(stationNoDepth, NOW), true);
    const maskedStation = currentSnowReadings(stationNoDepth, NOW);
    assert.notEqual(maskedStation, stationNoDepth);
    assert.equal(maskedStation?.new_snow_24h, null);

    const modelNoDepth = makeMuckamuck({
      source: "open_meteo",
      base_depth: null,
      observed_date: null,
      model_valid_at: "2026-12-28T12:59:59.999Z",
    });
    assert.equal(staleSnowObservation(modelNoDepth, NOW), true);
    const maskedModel = currentSnowReadings(modelNoDepth, NOW);
    assert.notEqual(maskedModel, modelNoDepth);
    assert.equal(maskedModel?.new_snow_24h, null);
    assert.equal(resortDepthDisplay(modelNoDepth, NOW).label, "Stale");
  });

  it("respects local timezone today/yesterday, year rollover, and UTC fallback", () => {
    const todayPst = makeMuckamuck({ observed_date: "2026-12-29" });
    assert.equal(staleSnowObservation(todayPst, NOW), false);
    assert.equal(currentSnowReadings(todayPst, NOW), todayPst);

    const yesterdayPst = makeMuckamuck({ observed_date: "2026-12-28" });
    assert.equal(staleSnowObservation(yesterdayPst, NOW), false);
    assert.equal(currentSnowReadings(yesterdayPst, NOW), yesterdayPst);

    const twoDaysOldPst = makeMuckamuck({ observed_date: "2026-12-27" });
    assert.equal(staleSnowObservation(twoDaysOldPst, NOW), true);

    const futurePst = makeMuckamuck({ observed_date: "2026-12-30" });
    assert.equal(staleSnowObservation(futurePst, NOW), true);

    // Without observed_time_zone, comparison uses UTC (2026-12-30 at NOW).
    const dec28Utc = makeMuckamuck({ observed_date: "2026-12-28", observed_time_zone: undefined });
    assert.equal(staleSnowObservation(dec28Utc, NOW), true);
    const dec29Utc = makeMuckamuck({ observed_date: "2026-12-29", observed_time_zone: undefined });
    assert.equal(staleSnowObservation(dec29Utc, NOW), false);

    // Year rollover at midnight PST (2027-01-01T08:00:00Z).
    const beforeNewYear = new Date("2027-01-01T07:59:59Z");
    const atNewYear = new Date("2027-01-01T08:00:00Z");
    assert.equal(staleSnowObservation(makeMuckamuck({ observed_date: "2026-12-30" }), beforeNewYear), false);
    assert.equal(staleSnowObservation(makeMuckamuck({ observed_date: "2026-12-29" }), beforeNewYear), true);
    assert.equal(staleSnowObservation(makeMuckamuck({ observed_date: "2026-12-31" }), atNewYear), false);
    assert.equal(staleSnowObservation(makeMuckamuck({ observed_date: "2026-12-30" }), atNewYear), true);
  });

  it("preserves fresh measured station zero and masks stale station zero", () => {
    const freshZero = makeMuckamuck({ base_depth: 0, observed_date: "2026-12-29" });
    assert.equal(staleSnowObservation(freshZero, NOW), false);
    assert.equal(currentSnowReadings(freshZero, NOW), freshZero);
    const freshDisplay = resortDepthDisplay(freshZero, NOW);
    assert.equal(freshDisplay.value, 0);
    assert.equal(freshDisplay.formatted, "0″");
    assert.equal(freshDisplay.label, "Station");
    assert.equal(freshDisplay.isStation, true);

    const staleZero = makeMuckamuck({ base_depth: 0, observed_date: "2026-12-26" });
    assert.equal(staleSnowObservation(staleZero, NOW), true);
    const maskedZero = currentSnowReadings(staleZero, NOW);
    assert.equal(maskedZero?.base_depth, null);
    assert.equal(resortDepthDisplay(staleZero, NOW).label, "Stale");
    assert.equal(resortDepthDisplay(maskedZero, NOW).label, "Stale");
  });

  it("enforces Open-Meteo 36h age and 15m future boundaries", () => {
    const model = (model_valid_at: string, base_depth: number | null = 18) =>
      makeMuckamuck({
        source: "open_meteo",
        base_depth,
        observed_date: null,
        model_valid_at,
      });

    const atMaxAge = model("2026-12-28T13:00:00Z");
    assert.equal(staleSnowObservation(atMaxAge, NOW), false);
    assert.equal(currentSnowReadings(atMaxAge, NOW), atMaxAge);

    const atMaxAgeOffset = model("2026-12-28T05:00:00-08:00");
    assert.equal(staleSnowObservation(atMaxAgeOffset, NOW), false);

    const pastMaxAge = model("2026-12-28T12:59:59.999Z");
    assert.equal(staleSnowObservation(pastMaxAge, NOW), true);
    const maskedModel = currentSnowReadings(pastMaxAge, NOW);
    assert.notEqual(maskedModel, pastMaxAge);
    assert.equal(maskedModel?.base_depth, null);
    assert.equal(maskedModel?.new_snow_24h, null);
    assert.equal(maskedModel?.model_valid_at, "2026-12-28T12:59:59.999Z");
    assert.equal(maskedModel?.snowing_now, true);
    assert.equal(resortDepthDisplay(pastMaxAge, NOW).label, "Stale");
    assert.equal(
      resortDepthDisplay(maskedModel, NOW).title,
      "Outdated model estimate from 2026-12-28T12:59:59.999Z",
    );

    const pastMaxAgeOffset = model("2026-12-28T04:59:59-08:00");
    assert.equal(staleSnowObservation(pastMaxAgeOffset, NOW), true);

    const atMaxFuture = model("2026-12-30T01:15:00Z");
    assert.equal(staleSnowObservation(atMaxFuture, NOW), false);

    const pastMaxFuture = model("2026-12-30T01:15:00.001Z");
    assert.equal(staleSnowObservation(pastMaxFuture, NOW), true);

    // Suppressed model zero keeps unavailable display when fresh, Stale when expired.
    assert.equal(resortDepthDisplay(model("2026-12-29T23:00:00Z", 0), NOW).label, "Base");
    assert.equal(resortDepthDisplay(model("2026-12-28T12:00:00Z", 0), NOW).label, "Stale");
  });

  it("fails closed on explicit malformed dates, zones, and invalid clocks", () => {
    for (const badDay of ["not-a-date", "2026-02-30", "2026-12-26T00:00:00Z", "   "]) {
      assert.equal(
        staleSnowObservation(makeMuckamuck({ observed_date: badDay }), NOW),
        true,
        `expected stale for observed_date=${JSON.stringify(badDay)}`,
      );
    }

    assert.equal(
      staleSnowObservation(makeMuckamuck({ observed_time_zone: "Not/A_Zone" }), NOW),
      true,
    );

    for (const badTs of [
      "not-a-timestamp",
      "2026-02-30T12:00:00Z",
      "2026-12-29T12:00:00",
      "2026-12-29",
    ]) {
      assert.equal(
        staleSnowObservation(
          makeMuckamuck({ source: "open_meteo", observed_date: null, model_valid_at: badTs }),
          NOW,
        ),
        true,
        `expected stale for model_valid_at=${JSON.stringify(badTs)}`,
      );
    }

    const invalidNow = new Date(NaN);
    assert.equal(staleSnowObservation(makeMuckamuck(), invalidNow), true);
    assert.equal(
      staleSnowObservation(
        makeMuckamuck({
          source: "open_meteo",
          observed_date: null,
          model_valid_at: "2026-12-30T00:00:00Z",
        }),
        invalidNow,
      ),
      true,
    );
  });

  it("retains independent fresh official_depth while masking expired station readings", () => {
    const official = makeFreshOfficial();
    const staleWithOfficial = makeMuckamuck({ official_depth: official });

    assert.equal(staleSnowObservation(staleWithOfficial, NOW), true);
    const masked = currentSnowReadings(staleWithOfficial, NOW);
    assert.ok(masked);
    assert.notEqual(masked, staleWithOfficial);
    assert.equal(masked.base_depth, null);
    assert.equal(masked.new_snow_24h, null);
    assert.deepEqual(masked.official_depth, official);
    assert.equal(masked.lifts_open, 2);
    assert.equal(masked.trails_open, 12);
    assert.equal(masked.snowing_now, true);

    const expectedCard = {
      value: 24,
      formatted: "24–36″",
      label: "Resort",
      title: "Resort-reported base depth (Resort snow report)",
      srNote: " (resort-reported base depth, Resort snow report)",
      isEstimated: false,
      isStation: false,
    };
    assert.deepEqual(resortDepthDisplay(staleWithOfficial, NOW), expectedCard);
    assert.deepEqual(resortDepthDisplay(masked, NOW), expectedCard);

    // Fresh station continues to append its reading to the official depth tooltip.
    const freshWithOfficial = makeMuckamuck({
      observed_date: "2026-12-29",
      official_depth: official,
    });
    assert.equal(
      resortDepthDisplay(freshWithOfficial, NOW).title,
      "Resort-reported base depth (Resort snow report) · Station 15″",
    );

    // Expired official depth falls back to Stale when the station reading is also stale.
    const expiredOfficial = makeMuckamuck({
      official_depth: makeFreshOfficial({ observedAt: "2026-12-28T12:59:59Z" }),
    });
    assert.equal(resortDepthDisplay(expiredOfficial, NOW).label, "Stale");
  });
});
