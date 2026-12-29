import assert from "node:assert/strict";
import test from "node:test";
import { rockyReportSources } from "./rocky-reports";

const bySlug = (slug: string) => {
  const src = rockyReportSources.find((item) => item.slug === slug);
  assert.ok(src, `missing source ${slug}`);
  return src;
};

const powerJson = (over: Record<string, unknown> = {}) => JSON.stringify({
  conditions_table_updated: "December 29, 2026 5:45 am",
  date: "bad",
  time: 0,
  weather: null,
  conditions_table: {
    conditions_table_live: true,
    table: [
      { field_type: "Summit", label: "Summit Depth", value: '60"' },
      { field_type: "Base", label: "Base Depth", value: '38"' },
    ],
  },
  ...over,
});

const aspenJson = (over: Record<string, unknown> = {}) => JSON.stringify({
  status: "Open",
  lastUpdated: "03:59 AM Dec 29, 2026",
  snowBase: { inches: "38", centimeters: "97" },
  liftStatus: "Closed",
  ...over,
});

const EXPECTED: [string, string, string][] = [
  ["sipapu", "https://www.sipapu.ski/snow-report/", "https://www.sipapu.ski/wp-content/uploads/sites/6/m-json/weather.json"],
  ["arizona-snowbowl", "https://www.snowbowl.ski/the-mountain/weather-conditions-webcams/", "https://www.snowbowl.ski/wp-content/uploads/sites/9/m-json/weather.json"],
  ["brian-head", "https://www.brianhead.com/weather-conditions-webcams/", "https://www.brianhead.com/wp-content/uploads/sites/7/m-json/weather.json"],
  ["purgatory", "https://www.purgatory.ski/mountain/weather-conditions-webcams/snow-weather/", "https://www.purgatory.ski/wp-content/uploads/sites/2/m-json/weather.json"],
  ["nordic-valley", "https://www.nordicvalley.ski/nordic-valley-weather-conditions-webcams/", "https://www.nordicvalley.ski/wp-content/uploads/sites/10/m-json/weather.json"],
  ["pajarito", "https://www.pajarito.ski/weather-conditions-webcams/", "https://www.pajarito.ski/wp-content/uploads/sites/8/m-json/weather.json"],
  ["aspen-mountain", "https://www.aspensnowmass.com/four-mountains/snow-report", "https://www.aspensnowmass.com/AspenSnowmass/SnowReport/Feed?mountain=AspenMountain"],
  ["aspen-highlands", "https://www.aspensnowmass.com/four-mountains/snow-report", "https://www.aspensnowmass.com/AspenSnowmass/SnowReport/Feed?mountain=AspenHighlands"],
  ["buttermilk", "https://www.aspensnowmass.com/four-mountains/snow-report", "https://www.aspensnowmass.com/AspenSnowmass/SnowReport/Feed?mountain=Buttermilk"],
  ["aspen-snowmass", "https://www.aspensnowmass.com/four-mountains/snow-report", "https://www.aspensnowmass.com/AspenSnowmass/SnowReport/Feed?mountain=Snowmass"],
];

test("exports only the 10 scoped HTTPS sources", () => {
  assert.deepEqual(rockyReportSources.map((s) => [s.slug, s.url, s.feedUrl]), EXPECTED);
});

test("power sources parse valid payloads and respect Phoenix vs Denver DST", () => {
  for (const [slug] of EXPECTED.slice(0, 6)) {
    assert.deepEqual(bySlug(slug).parse(powerJson()), { minIn: 38, maxIn: 38, observedAt: "2026-12-29T12:45:00.000Z", label: "Base" });
  }
  for (const mark of ['"', "\u201d", "\u2033"]) {
    const body = powerJson({ conditions_table: { conditions_table_live: true, table: [{ field_type: "Base", label: "Base Depth", value: `27${mark}` }] } });
    assert.equal(bySlug("sipapu").parse(body)?.minIn, 27);
  }
  const summer = powerJson({ conditions_table_updated: "June 15, 2026 5:45 am" });
  assert.equal(bySlug("arizona-snowbowl").parse(summer)?.observedAt, "2026-06-15T12:45:00.000Z");
  assert.equal(bySlug("purgatory").parse(summer)?.observedAt, "2026-06-15T11:45:00.000Z");
  assert.equal(bySlug("arizona-snowbowl").parse(powerJson({ conditions_table_updated: "March 8, 2026 2:30 am" }))?.observedAt, "2026-03-08T09:30:00.000Z");
});

test("power sources fail closed on malformed, duplicate, wrong case, unit, zero, and date", () => {
  const row = (field_type: unknown, label: unknown, value: unknown) => ({ field_type, label, value });
  const bad = [
    "", "{bad", "[]", "null", " ".repeat(1_000_001),
    powerJson({ conditions_table_updated: undefined }),
    powerJson({ conditions_table_updated: 123 }),
    powerJson({ conditions_table_updated: "December 29, 2026 5:45 AM" }),
    powerJson({ conditions_table_updated: "december 29, 2026 5:45 am" }),
    powerJson({ conditions_table_updated: "Dec 29, 2026 5:45 am" }),
    powerJson({ conditions_table_updated: "Updated: December 29, 2026 5:45 am" }),
    powerJson({ conditions_table_updated: "December 29, 2026 5:45 am MST" }),
    powerJson({ conditions_table_updated: "December  29, 2026 5:45 am" }),
    powerJson({ conditions_table_updated: "December 29, 2026 5:45 am " }),
    powerJson({ conditions_table_updated: "February 29, 2026 5:45 am" }),
    powerJson({ conditions_table_updated: "March 8, 2026 2:30 am" }),
    powerJson({ conditions_table_updated: "November 1, 2026 1:30 am" }),
    powerJson({ conditions_table: null }),
    powerJson({ conditions_table: { conditions_table_live: false, table: [row("Base", "Base Depth", '38"')] } }),
    powerJson({ conditions_table: { conditions_table_live: "true", table: [row("Base", "Base Depth", '38"')] } }),
    powerJson({ conditions_table: { conditions_table_live: true, table: "bad" } }),
    powerJson({ conditions_table: { conditions_table_live: true, table: [null, row("Base", "Base Depth", '38"')] } }),
    powerJson({ conditions_table: { conditions_table_live: true, table: [] } }),
    powerJson({ conditions_table: { conditions_table_live: true, table: [row("Base", "Base Depth", '38"'), row("Base", "Base Depth", '38"')] } }),
    powerJson({ conditions_table: { conditions_table_live: true, table: [row("Base", "Base Depth", '38"'), row("Base", "Base Depth", '40"')] } }),
    powerJson({ conditions_table: { conditions_table_live: true, table: [row("base", "Base Depth", '38"')] } }),
    powerJson({ conditions_table: { conditions_table_live: true, table: [row("Base", "Base depth", '38"')] } }),
    ...['0"', '-5"', '05"', '38.5"', '38 in', '38 "', ' 38"', '38" ', "38'", "38\u2032", "38\u201c", '38" base', 38, null].map(
      (v) => powerJson({ conditions_table: { conditions_table_live: true, table: [row("Base", "Base Depth", v)] } }),
    ),
  ];
  for (const body of bad) assert.equal(bySlug("purgatory").parse(body), null, body.slice(0, 120));
});

test("aspen sources parse valid payloads and modern inch/cm pairs", () => {
  for (const [slug] of EXPECTED.slice(6)) {
    assert.deepEqual(bySlug(slug).parse(aspenJson()), { minIn: 38, maxIn: 38, observedAt: "2026-12-29T10:59:00.000Z", label: "Base" });
  }
  for (const [inches, centimeters] of [["38", "97"], ["27", "69"], ["22", "56"], ["31", "79"]] as const) {
    assert.equal(bySlug("aspen-mountain").parse(aspenJson({ snowBase: { inches, centimeters } }))?.minIn, Number(inches));
  }
  assert.equal(bySlug("buttermilk").parse(aspenJson({ lastUpdated: "03:59 AM Jun 15, 2026" }))?.observedAt, "2026-06-15T09:59:00.000Z");
  assert.equal(bySlug("buttermilk").parse(aspenJson({ lastUpdated: "12:00 AM Dec 29, 2026" }))?.observedAt, "2026-12-29T07:00:00.000Z");
  assert.equal(bySlug("buttermilk").parse(aspenJson({ lastUpdated: "12:00 PM Dec 29, 2026" }))?.observedAt, "2026-12-29T19:00:00.000Z");
});

test("aspen sources fail closed on malformed, status, unit, zero, mismatch, and date", () => {
  const bad = [
    "", "{bad", "[]", "null", " ".repeat(1_000_001),
    aspenJson({ status: undefined }),
    aspenJson({ status: "open" }),
    aspenJson({ status: "Closed" }),
    aspenJson({ lastUpdated: undefined }),
    aspenJson({ lastUpdated: "03:59 am Dec 29, 2026" }),
    aspenJson({ lastUpdated: "03:59 AM dec 29, 2026" }),
    aspenJson({ lastUpdated: "03:59 AM December 29, 2026" }),
    aspenJson({ lastUpdated: "3:59 AM Dec 29, 2026" }),
    aspenJson({ lastUpdated: "Updated: 03:59 AM Dec 29, 2026" }),
    aspenJson({ lastUpdated: "03:59 AM Dec 29, 2026 MST" }),
    aspenJson({ lastUpdated: "03:59 AM Dec  29, 2026" }),
    aspenJson({ lastUpdated: "03:59 AM Dec 29, 2026 " }),
    aspenJson({ lastUpdated: "03:59 AM Feb 29, 2026" }),
    aspenJson({ lastUpdated: "02:30 AM Mar 8, 2026" }),
    aspenJson({ lastUpdated: "01:30 AM Nov 1, 2026" }),
    aspenJson({ snowBase: null }),
    aspenJson({ snowBase: [] }),
    aspenJson({ snowBase: { inches: "38" } }),
    aspenJson({ snowBase: { centimeters: "97" } }),
    aspenJson({ snowBase: { inches: 38, centimeters: 97 } }),
    aspenJson({ snowBase: { inches: "0", centimeters: "0" } }),
    aspenJson({ snowBase: { inches: "038", centimeters: "97" } }),
    aspenJson({ snowBase: { inches: "38", centimeters: "097" } }),
    aspenJson({ snowBase: { inches: '38"', centimeters: "97" } }),
    aspenJson({ snowBase: { inches: "38", centimeters: "97 cm" } }),
    aspenJson({ snowBase: { inches: "38.0", centimeters: "97" } }),
    aspenJson({ snowBase: { inches: " 38", centimeters: "97" } }),
    aspenJson({ snowBase: { inches: "-10", centimeters: "-25" } }),
    aspenJson({ snowBase: { inches: "38", centimeters: "96" } }),
    aspenJson({ snowBase: { inches: "38", centimeters: "98" } }),
    aspenJson({ snowBase: { inches: "25", centimeters: "63" } }),
  ];
  for (const body of bad) assert.equal(bySlug("aspen-snowmass").parse(body), null, body.slice(0, 120));
});
