import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { DepthSource } from "./types";
import { westReportSources } from "./west-reports";

const OVERSIZE_PAD = " ".repeat(2_000_001);

interface AltaPayload {
  seasonal?: Record<string, unknown>;
  conditions?: Record<string, unknown>;
}

const getSource = (slug: string): DepthSource => {
  const source = westReportSources.find((s) => s.slug === slug);
  assert.ok(source, `missing source ${slug}`);
  return source;
};

const altaHtml = (
  payload: AltaPayload = {},
  title = "<title>Weather and Snow Report</title>",
  extra = "",
): string => {
  const doc: AltaPayload = {
    seasonal: payload.seasonal ?? { is_summer: false, is_winter: true },
    conditions: payload.conditions ?? {
      id: 8216, dated_at: "2026-12-29 16:00:00", last12: "0.0", last24: "0.0", base_depth: "58.0",
    },
  };
  return `<html><head>${title}<script>window.Alta = ${JSON.stringify(doc)};</script></head><body>${extra}</body></html>`;
};

const jhJson = (overrides: {
  lastModified?: unknown;
  snowLastModified?: unknown;
  mid?: Record<string, unknown> | null;
} = {}): string => {
  const mid = overrides.mid === null ? undefined : {
    name: "Mid-Mountain",
    altitude: { unit: "FOOT", unitSymbol: "ft", value: "10,000" },
    totalSnowDepth: { unit: "INCH", unitSymbol: '"', value: "38" },
    ...overrides.mid,
  };
  return JSON.stringify({
    lastModified: "lastModified" in overrides ? overrides.lastModified : "2026-12-29T06:00:00.000-07:00",
    snow: {
      lastModified: "snowLastModified" in overrides ? overrides.snowLastModified : "12/29/26, 6:00\u202fAM",
      midMountain: mid,
    },
  });
};

const hoodJson = (overrides: {
  id?: unknown;
  name?: unknown;
  zones?: unknown;
  base?: Record<string, unknown>;
} = {}): string => {
  const base = {
    id: "892",
    name: "Base Area",
    altitudeLevel: "LOW",
    snowTotalDepth: { value: 172.7, unit: "CENTIMETER", countryValue: 68, countryUnit: "INCH" },
    lastModified: "2026-12-29T14:06:00.000-08:00",
    ...overrides.base,
  };
  const mid = {
    id: "893",
    name: "Mid-Mountain",
    altitudeLevel: "INT",
    snowTotalDepth: { value: 254, unit: "CENTIMETER", countryValue: 100, countryUnit: "INCH" },
    lastModified: "2026-12-29T15:00:00.000-08:00",
  };
  return JSON.stringify({
    data: {
      snow: {
        id: "id" in overrides ? overrides.id : "644",
        name: "name" in overrides ? overrides.name : "Mt. Hood Meadows",
        snowZones: "zones" in overrides ? overrides.zones : [base, mid],
      },
    },
  });
};

describe("westReportSources metadata", () => {
  it("exports the three verified official sources", () => {
    assert.deepEqual(
      westReportSources.map(({ slug, url, feedUrl }) => ({ slug, url, feedUrl })),
      [
        { slug: "alta", url: "https://www.alta.com/weather", feedUrl: undefined },
        {
          slug: "jackson-hole",
          url: "https://www.jacksonhole.com/mountain-report",
          feedUrl: "https://www.jacksonhole.com/api/all.json",
        },
        {
          slug: "mt-hood-meadows",
          url: "https://www.skihood.com/mountain-report",
          feedUrl: "https://www.skihood.com/api/weather/report?includeResortInfo=true&includeSnowInfo=true",
        },
      ],
    );
  });
});

describe("alta", () => {
  const alta = getSource("alta");

  it("parses valid winter window.Alta script", () => {
    assert.deepEqual(alta.parse(altaHtml()), {
      minIn: 58, maxIn: 58, observedAt: "2026-12-29T23:00:00.000Z", label: "Base",
    });
    assert.deepEqual(
      alta.parse(altaHtml({ conditions: { dated_at: "2026-07-04 06:00:00", base_depth: "12" } })),
      { minIn: 12, maxIn: 12, observedAt: "2026-07-04T12:00:00.000Z", label: "Base" },
    );
  });

  it("ignores unrelated window.Alta reads, src scripts, and body SVG titles", () => {
    const html = altaHtml(
      {},
      "<title>Weather and Snow Report</title>",
      '<script src="/app.js">window.Alta = {};</script><script>console.log(window.Alta.conditions);</script><svg><title>Map</title></svg>',
    );
    assert.equal(alta.parse(html)?.minIn, 58);
  });

  it("rejects non-winter or missing seasonal flags", () => {
    assert.equal(alta.parse(altaHtml({ seasonal: { is_summer: true, is_winter: false } })), null);
    assert.equal(alta.parse(altaHtml({ seasonal: { is_summer: true, is_winter: true } })), null);
    assert.equal(alta.parse(altaHtml({ seasonal: { is_winter: true } })), null);
    assert.equal(alta.parse(altaHtml({ seasonal: { is_summer: false, is_winter: false } })), null);
  });

  it("requires exact unique head title and unique pure JSON window.Alta script", () => {
    assert.equal(alta.parse(altaHtml({}, "<title>Weather and Snow Report </title>")), null);
    assert.equal(alta.parse(altaHtml({}, "<TITLE>Weather and Snow Report</TITLE>")), null);
    assert.equal(alta.parse(altaHtml({}, "<!-- <title>Weather and Snow Report</title> -->")), null);
    assert.equal(alta.parse(altaHtml({}, "<title>Weather and Snow Report</title><title>Other</title>")), null);
    assert.equal(alta.parse(altaHtml({}, "<title>Weather and Snow Report</title>", "<script>window.Alta = {};</script>")), null);
    assert.equal(alta.parse("<html><head><title>Weather and Snow Report</title><script>window.Alta = {}; console.log(1);</script></head></html>"), null);
    assert.equal(alta.parse("<html><head><title>Weather and Snow Report</title><script>window.Alta = {};;</script></head></html>"), null);
    assert.equal(alta.parse("<html><head><title>Weather and Snow Report</title><script>const x = 1; window.Alta = {};</script></head></html>"), null);
    assert.equal(alta.parse("<html><head><title>Weather and Snow Report</title><script>window.Alta = null;</script></head></html>"), null);
    assert.equal(alta.parse("<html><head><title>Weather and Snow Report</title><!-- unclosed</head></html>"), null);
    assert.equal(alta.parse("<html><head><title>Weather and Snow Report</title><script>window.Alta = {};"), null);
  });

  it("rejects bad timestamps, depths, and oversized bodies", () => {
    for (const dated_at of [
      "2026-02-29 16:00:00",
      "2026-12-29T16:00:00",
      "2026-12-29 16:00",
      "2026-12-29 16:00:00 MST",
      "2026-03-08 02:30:00",
      "2026-11-01 01:30:00",
    ]) {
      assert.equal(alta.parse(altaHtml({ conditions: { dated_at, base_depth: "58.0" } })), null, dated_at);
    }
    for (const base_depth of ["58.5", "0.0", "-5.0", "058.0", "58in", 58, null]) {
      assert.equal(alta.parse(altaHtml({ conditions: { dated_at: "2026-12-29 16:00:00", base_depth } })), null);
    }
    assert.equal(alta.parse(altaHtml() + OVERSIZE_PAD), null);
  });
});

describe("jackson-hole", () => {
  const jh = getSource("jackson-hole");

  it("parses valid report and matches Denver local time to the minute", () => {
    assert.deepEqual(jh.parse(jhJson()), {
      minIn: 38, maxIn: 38, observedAt: "2026-12-29T13:00:00.000Z", label: "Mid-mountain",
    });
    assert.deepEqual(jh.parse(jhJson({ lastModified: "2026-12-29T13:00:45.000Z", snowLastModified: "12/29/26, 6:00 AM" })), {
      minIn: 38, maxIn: 38, observedAt: "2026-12-29T13:00:45.000Z", label: "Mid-mountain",
    });
    assert.deepEqual(jh.parse(jhJson({ lastModified: "2026-12-29T00:00:00.000-07:00", snowLastModified: "12/29/26, 12:00 AM" })), {
      minIn: 38, maxIn: 38, observedAt: "2026-12-29T07:00:00.000Z", label: "Mid-mountain",
    });
    assert.deepEqual(jh.parse(jhJson({ lastModified: "2026-07-04T12:00:00.000-06:00", snowLastModified: "7/4/26, 12:00 PM" })), {
      minIn: 38, maxIn: 38, observedAt: "2026-07-04T18:00:00.000Z", label: "Mid-mountain",
    });
  });

  it("rejects mismatched timestamps, invalid calendar dates, and bad offsets", () => {
    assert.equal(jh.parse(jhJson({ snowLastModified: "12/29/26, 6:01\u202fAM" })), null);
    assert.equal(jh.parse(jhJson({ lastModified: "2026-12-29T06:00:00.000-05:00" })), null);
    assert.equal(jh.parse(jhJson({ lastModified: "2026-02-29T06:00:00.000-07:00", snowLastModified: "2/29/26, 6:00 AM" })), null);
    assert.equal(jh.parse(jhJson({ lastModified: "2026-12-29T06:00:00.000+15:00" })), null);
    assert.equal(jh.parse(jhJson({ lastModified: "2026-12-29T06:00:00.000-13:00" })), null);
    assert.equal(jh.parse(jhJson({ lastModified: "2026-12-29T06:00:00.000-00:00" })), null);
    assert.equal(jh.parse(jhJson({ lastModified: "2026-12-29T06:00:00.000" })), null);
    assert.equal(jh.parse(jhJson({ snowLastModified: "12/29/26, 0:00 AM" })), null);
  });

  it("rejects wrong altitude, name, units, depth, invalid JSON, and oversized bodies", () => {
    assert.equal(jh.parse(jhJson({ mid: { name: "Base" } })), null);
    assert.equal(jh.parse(jhJson({ mid: { altitude: { unit: "FOOT", unitSymbol: "ft", value: "9,500" } } })), null);
    assert.equal(jh.parse(jhJson({ mid: { altitude: { unit: "METER", unitSymbol: "m", value: "10,000" } } })), null);
    assert.equal(jh.parse(jhJson({ mid: { totalSnowDepth: { unit: "CENTIMETER", unitSymbol: '"', value: "38" } } })), null);
    assert.equal(jh.parse(jhJson({ mid: null })), null);
    for (const value of ["38.5", "38.0", "0", "-10", "038", 38]) {
      assert.equal(jh.parse(jhJson({ mid: { totalSnowDepth: { unit: "INCH", unitSymbol: '"', value } } })), null);
    }
    assert.equal(jh.parse("not json"), null);
    assert.equal(jh.parse(jhJson() + OVERSIZE_PAD), null);
  });
});

describe("mt-hood-meadows", () => {
  const hood = getSource("mt-hood-meadows");

  it("parses Base Area id 892 LOW using snowZone.lastModified", () => {
    assert.deepEqual(hood.parse(hoodJson()), {
      minIn: 68, maxIn: 68, observedAt: "2026-12-29T22:06:00.000Z", label: "Base Area",
    });
    assert.deepEqual(
      hood.parse(hoodJson({ base: { snowTotalDepth: { value: 254, unit: "CENTIMETER", countryValue: 100, countryUnit: "INCH" } } })),
      { minIn: 100, maxIn: 100, observedAt: "2026-12-29T22:06:00.000Z", label: "Base Area" },
    );
    assert.deepEqual(
      hood.parse(hoodJson({ base: { snowTotalDepth: { value: 174, unit: "CENTIMETER", countryValue: 69, countryUnit: "INCH" } } })),
      { minIn: 69, maxIn: 69, observedAt: "2026-12-29T22:06:00.000Z", label: "Base Area" },
    );
  });

  it("rejects mismatched snow resort metadata, zones, and duplicate 892 entries", () => {
    assert.equal(hood.parse(hoodJson({ id: "645" })), null);
    assert.equal(hood.parse(hoodJson({ id: 644 })), null);
    assert.equal(hood.parse(hoodJson({ name: "Timberline" })), null);
    assert.equal(hood.parse(hoodJson({ base: { name: "Mid-Mountain" } })), null);
    assert.equal(hood.parse(hoodJson({ base: { altitudeLevel: "INT" } })), null);
    assert.equal(hood.parse(hoodJson({ zones: [] })), null);
    const dup = {
      id: "892", name: "Base Area", altitudeLevel: "LOW",
      snowTotalDepth: { value: 172.7, unit: "CENTIMETER", countryValue: 68, countryUnit: "INCH" },
      lastModified: "2026-12-29T14:06:00.000-08:00",
    };
    assert.equal(hood.parse(hoodJson({ zones: [dup, dup] })), null);
  });

  it("rejects inconsistent cm/in, invalid depths, timestamps, and oversized bodies", () => {
    for (const snowTotalDepth of [
      { value: 172.7, unit: "CENTIMETER", countryValue: 67, countryUnit: "INCH" },
      { value: 172.7, unit: "CENTIMETER", countryValue: 69, countryUnit: "INCH" },
      { value: 254, unit: "CENTIMETER", countryValue: 68, countryUnit: "INCH" },
      { value: 172.7, unit: "CENTIMETER", countryValue: 68.5, countryUnit: "INCH" },
      { value: 0, unit: "CENTIMETER", countryValue: 0, countryUnit: "INCH" },
      { value: -172.7, unit: "CENTIMETER", countryValue: -68, countryUnit: "INCH" },
      { value: 172.7, unit: "METER", countryValue: 68, countryUnit: "INCH" },
      { value: 172.7, unit: "CENTIMETER", countryValue: 68, countryUnit: "FOOT" },
    ]) {
      assert.equal(hood.parse(hoodJson({ base: { snowTotalDepth } })), null);
    }
    assert.equal(hood.parse(hoodJson({ base: { lastModified: "2026-04-31T14:06:00.000-08:00" } })), null);
    assert.equal(hood.parse(hoodJson({ base: { lastModified: "2026-12-29T14:06:00.000+07:60" } })), null);
    assert.equal(hood.parse(hoodJson({ base: { lastModified: "2026-12-29T14:06:00" } })), null);
    assert.equal(hood.parse(hoodJson() + OVERSIZE_PAD), null);
  });
});
