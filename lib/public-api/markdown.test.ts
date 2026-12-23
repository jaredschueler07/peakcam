import { test } from "node:test";
import assert from "node:assert/strict";
import type { CamPublic, Measurement, ResortPublic } from "./schema";
import {
  camLine,
  formatInches,
  formatInstant,
  formatMeasurement,
  formatStation,
  resortMarkdown,
  seasonSummary,
  snowSection,
  sourceLabel,
} from "./markdown";

const m = (value: number | null, unit: Measurement["unit"] = "in"): Measurement => ({
  value,
  unit,
  source: "snotel",
  measuredAt: "2026-12-20T12:00:00.000Z",
  station: { id: "842:CO:SNTL", name: "Copper Mountain", elevationFt: 10550 },
});

const cam: CamPublic = {
  id: "c1",
  name: "Summit",
  elevation: "11,000 ft",
  live: true,
  lastCheckedAt: "2026-12-20T11:00:00.000Z",
  stillUrl: "https://cams.example.com/summit.jpg",
  capturedAt: null,
  embedType: "image",
  pageUrl: "https://www.peakcam.io/resorts/vail",
  sourceUrl: "https://cams.example.com/summit.jpg",
  kind: null,
  credit: null,
  sourceTermsUrl: null,
};

const EMPTY_PROFILE: ResortPublic["profile"] = {
  runsTotal: null,
  liftsTotal: null,
  skiableAcres: null,
  verticalFt: null,
  annualSnowfallIn: null,
  longestRunMi: null,
  description: null,
  descriptionSource: null,
  trailMapUrl: null,
  wikidataId: null,
  aliases: [],
  passes: [],
};


const resort: ResortPublic = {
  slug: "vail",
  name: "Vail Mountain",
  canonicalUrl: "https://www.peakcam.io/resorts/vail",
  apiUrl: "https://www.peakcam.io/api/v1/resorts/vail",
  location: { state: "CO", region: "Colorado Rockies", country: "US", lat: 39.6, lon: -106.4, baseElevationFt: 8120, summitElevationFt: 11570 },
  profile: EMPTY_PROFILE,
  snow: {
    baseDepth: m(42),
    newSnow24h: m(6),
    newSnow48h: m(11),
    swe: m(9.5),
    pctOfNormal: m(118, "percent"),
    trend7d: { value: "rising", source: "snotel", measuredAt: "2026-12-20T12:00:00.000Z" },
    outlook: "more_snow",
    rating: "great",
    tags: ["powder", "fresh"],
    narrative: "Expect clear skies today.",
    reportedAt: "2026-12-20T12:00:00.000Z",
    source: "snotel",
  },
  season: {
    status: "open",
    openDate: "2026-11-13",
    openDateKind: "confirmed",
    closingDate: null,
    seasonLabel: "2026-27",
    hemisphere: "north",
    asOf: "2026-12-20",
    source: "resort_openings",
    sourceUrl: null,
  },
  cams: [cam, { ...cam, id: "c2", name: "Base", live: false, stillUrl: null, sourceUrl: null, embedType: "youtube" }],
  websiteUrl: "https://www.vail.com",
  attribution: "PeakCam (https://www.peakcam.io) - SNOTEL data: USDA NRCS",
  license: "https://www.peakcam.io/about#terms",
  updatedAt: "2026-12-20T12:00:00.000Z",
};

test("formatters are deterministic and null-safe", () => {
  assert.equal(formatInstant("2026-12-20 12:00:00+00"), "2026-12-20 12:00 UTC");
  assert.equal(formatInstant(null), "unknown");
  assert.equal(formatInstant("garbage"), "unknown");
  assert.equal(formatMeasurement(m(6)), "6 in");
  assert.equal(formatMeasurement(m(9.5)), "9.5 in");
  assert.equal(formatMeasurement(m(118, "percent")), "118 %");
  assert.equal(formatMeasurement(m(null)), "n/a");
  assert.equal(formatMeasurement(null), "n/a");
  assert.equal(formatInches(0), "0 in");
  assert.equal(formatInches(null), "n/a");
  assert.equal(formatStation(m(1).station), "Copper Mountain at 10,550 ft");
  assert.equal(formatStation(null), null);
  assert.equal(sourceLabel("snotel"), "SNOTEL-measured (USDA NRCS)");
  assert.equal(sourceLabel("open_meteo", true), "model");
  assert.equal(sourceLabel(null), "source unknown");
});

test("seasonSummary covers confirmed, projected, closing and empty rows", () => {
  assert.equal(seasonSummary(resort.season), "open (confirmed opening 2026-11-13; as of 2026-12-20)");
  assert.equal(
    seasonSummary({ ...resort.season, status: "unknown", openDateKind: "projected", openDate: "2026-11-20" }),
    "unknown (projected opening 2026-11-20; as of 2026-12-20)",
  );
  assert.equal(
    seasonSummary({ ...resort.season, status: "closed", openDate: null, openDateKind: null, closingDate: "2026-10-05" }),
    "closed (closing 2026-10-05; as of 2026-12-20)",
  );
  assert.equal(seasonSummary({ ...resort.season, status: "unknown", openDate: null, openDateKind: null }), "unknown (no date on file; as of 2026-12-20)");
});

// audit #10: the season line says what an open status rests on when it is not a date.
test("seasonSummary names the lift feed behind an open status, a closed day inside the season and a projection that has passed", () => {
  const projected = { ...resort.season, openDateKind: "projected" as const, openDate: "2026-11-26" };
  assert.equal(
    seasonSummary({ ...projected, status: "open", operatingStatus: "OPEN", statusBasis: "feed_open", openedOn: "2026-11-26", projectionPassed: false }),
    "open (lift feed first showed lifts running 2026-11-26; projected opening 2026-11-26; as of 2026-12-20)",
  );
  assert.equal(
    seasonSummary({ ...resort.season, status: "open", openDate: null, openDateKind: null, operatingStatus: "OPEN", statusBasis: "operator_feed", openedOn: null, projectionPassed: false }),
    "open (per the operator lift feed; no date on file; as of 2026-12-20)",
  );
  assert.equal(
    seasonSummary({ ...projected, status: "unknown", operatingStatus: "UNKNOWN", statusBasis: "projected_date", openedOn: null, projectionPassed: true }),
    "unknown (projected opening 2026-11-26 has passed without confirmation; as of 2026-12-20)",
  );
  assert.equal(
    seasonSummary({ ...resort.season, operatingStatus: "CLOSED_TODAY", statusBasis: "confirmed_date", openedOn: "2026-11-13", projectionPassed: false }),
    "open (confirmed opening 2026-11-13; closed today per the operator lift feed; as of 2026-12-20)",
  );
  // A status the dates explain reads as it always did, and so does a document served before the fields existed.
  assert.equal(
    seasonSummary({ ...resort.season, operatingStatus: "OPEN", statusBasis: "confirmed_date", openedOn: "2026-11-13", projectionPassed: false }),
    seasonSummary(resort.season),
  );
  assert.equal(
    seasonSummary({ ...projected, status: "unknown", operatingStatus: "PRE_SEASON", statusBasis: "projected_date", openedOn: null, projectionPassed: false }),
    "unknown (projected opening 2026-11-26; as of 2026-12-20)",
  );
});

test("snowSection and camLine carry provenance", () => {
  const lines = snowSection(resort.snow);
  assert.equal(lines[0], "Latest report: SNOTEL-measured (USDA NRCS), station Copper Mountain at 10,550 ft, 2026-12-20 12:00 UTC.");
  assert.ok(lines.includes("| New snow 24 h | 6 in |"));
  assert.ok(lines.includes("| SWE % of normal | 118 % |"));
  assert.ok(lines.includes("| Outlook | more snow |"));
  // The row names its system: the Snow Score has a rating in the same four words.
  assert.ok(lines.includes("| Conditions rating | great |"));
  assert.ok(lines.includes("Tags: powder, fresh"));
  assert.deepEqual(snowSection(null), ["No snow report on file for this resort."]);
  assert.equal(
    camLine(cam),
    "- **Summit** (11,000 ft) · live as of 2026-12-20 11:00 UTC · image · still: https://cams.example.com/summit.jpg · source: https://cams.example.com/summit.jpg",
  );
  assert.equal(camLine(resort.cams[1]), "- **Base** (11,000 ft) · down as of 2026-12-20 11:00 UTC · youtube");
});

test("camLine reads the raw elevation column as feet and drops what is not a number (audit #15)", () => {
  // Production holds bare digit strings; the line used to print "(11068)".
  assert.ok(camLine({ ...cam, elevation: "11068" }).startsWith("- **Summit** (11,068 ft) · live"));
  for (const elevation of [null, "", "summit"]) {
    assert.ok(camLine({ ...cam, elevation }).startsWith("- **Summit** · live"), JSON.stringify(elevation));
  }
});

test("snowSection says why a percent of normal is missing (audit #6b)", () => {
  const without = (status: NonNullable<ResortPublic["snow"]>["pctOfNormalStatus"]) =>
    snowSection({ ...resort.snow!, pctOfNormal: m(null, "percent"), pctOfNormalStatus: status });
  assert.ok(without("no_station").includes("| SWE % of normal | n/a (no station) |"));
  assert.ok(without("no_swe").includes("| SWE % of normal | n/a (no SWE reading) |"));
  assert.ok(without("no_normal").includes("| SWE % of normal | n/a (no normal for this date) |"));
  assert.ok(without("withheld_low_swe").includes("| SWE % of normal | n/a (under 2 in. of SWE) |"));
  assert.ok(without("withheld_out_of_band").includes("| SWE % of normal | n/a (outside 10–300%) |"));
  // No status on the document (one serialized before the field existed): the bare n/a, as before.
  assert.ok(without(undefined).includes("| SWE % of normal | n/a |"));
  assert.ok(snowSection({ ...resort.snow!, pctOfNormalStatus: "published" }).includes("| SWE % of normal | 118 % |"));
});

test("resortMarkdown renders the full document and the count-only variant", () => {
  const md = resortMarkdown(resort);
  assert.match(md, /^# Vail Mountain snow report\n\nColorado Rockies, CO, US · base 8,120 ft\nSeason: open \(confirmed opening 2026-11-13; as of 2026-12-20\)\nPeakCam page \(cite this\): https:\/\/www\.peakcam\.io\/resorts\/vail\nJSON: https:\/\/www\.peakcam\.io\/api\/v1\/resorts\/vail\n\n## Snow\n/);
  assert.match(md, /## Cams \(2, 1 live\)\n\n- \*\*Summit\*\*/);
  assert.match(md, /Data: PeakCam \(https:\/\/www\.peakcam\.io\) - SNOTEL data: USDA NRCS\. Terms: https:\/\/www\.peakcam\.io\/about#terms\. Updated 2026-12-20 12:00 UTC\.\n$/);

  const capped = resortMarkdown(resort, { maxCams: 1 });
  assert.match(capped, /- …and 1 more at https:\/\/www\.peakcam\.io\/resorts\/vail/);

  const counted = resortMarkdown(resort, { cams: "count" });
  assert.match(counted, /## Cams \(2, 1 live\)\n\nCam list and players: https:\/\/www\.peakcam\.io\/resorts\/vail/);
  assert.doesNotMatch(counted, /\*\*Summit\*\*/);

  const noSnow = resortMarkdown({ ...resort, snow: null, cams: [] });
  assert.match(noSnow, /No snow report on file for this resort\./);
  assert.match(noSnow, /## Cams \(0, 0 live\)\n\nNo cams on file\./);
});

test("snowSection renders officialDepth separately with inches range, label, timestamp and source link while keeping suppressed telemetry n/a", () => {
  const lines = snowSection({
    ...resort.snow!,
    source: "open_meteo",
    baseDepth: { value: null, unit: "in", source: "open_meteo", measuredAt: "2026-12-20T12:00:00.000Z" },
    officialDepth: {
      minIn: 12,
      maxIn: 24,
      observedAt: "2026-12-20T15:30:00.000Z",
      label: "Resort | Official\nReport",
      url: "https://example.com/report?a=1|2",
    },
  });
  assert.ok(lines.includes("| Base depth | n/a |"));
  const officialLine = lines.find((l) => l.startsWith("| Official base report |"));
  assert.ok(officialLine, "Official base report row is rendered");
  assert.equal(officialLine, "| Official base report | 12–24″ (Resort \\| Official Report, 2026-12-20 15:30 UTC) — https://example.com/report?a=1\\|2 |");
  assert.ok(!snowSection(resort.snow).some((l) => l.includes("Official base report")));
});
