import assert from "node:assert/strict";
import test from "node:test";
import { canadianBaseSources } from "./canadian-base";

const apexUrl = "https://apexresort.com/weather/";
const baldyUrl = "https://baldyresort.com/baldy-weather-cams/";
const norquayUrl = "https://banffnorquay.com/conditions/";
const redUrl = "https://www.redresort.com/report/";
const redFeed = "https://www.redresort.com/snow-report/station-data";
const sasquatchUrl = "https://sasquatchmountain.ca/snow-report/";
const sasquatchFeed = "https://sasquatchmountain.ca/wp-json/custom/v1/snow";
const now = new Date("2026-12-29T23:05:00Z");

function source(slug: string) {
  const found = canadianBaseSources.find((s) => s.slug === slug);
  assert.ok(found, slug);
  return found;
}

const apex = `<html><head><title>Mountain Weather Report | Apex Mountain Resort</title>
  <link rel="canonical" href="${apexUrl}"></head><body>
  <h1>Apex Mountain Weather Conditions</h1><span>&deg;C</span><span>&deg;F</span>
  <p>December 29th 2026 8:00 am</p>
  <section><h2>Snow Report</h2>
  <div>2 2 cm cm 12 Hours 4 4 cm cm 24 Hours 4 4 cm cm 48 Hours 10 10 cm cm 7 Days 104 104 cm cm Base 130 130 cm cm Cumulative</div>
  </section></body></html>`;

const baldy = `<html><head><title>Baldy Mountain Weather &amp; Cams | Live Conditions And Forecasts</title>
  <link rel="canonical" href="${baldyUrl}"></head><body>
  <h1>MOUNTAIN REPORT</h1><nav>Weather &amp; Cams Weather Webcams Grooming Report</nav>
  <p>Tuesday, December 29, 2026</p>
  <div>Weather Report</div><div>Snow Report</div>
  <div>4cm 20cm 105cm</div><div>24 Hour 7 Days Base</div></body></html>`;

const norquay = `<html><head><title>Banff Snow Conditions | Mt Norquay Daily Report</title>
  <link rel="canonical" href="${norquayUrl}"></head><body>
  <p>Conditions update for Tuesday, December 29.</p>
  <div>Snow Base - Lower Mountain 35cm Lower Mountain 80cm Year to Date Snowfall</div>
  <div>Snow Base - Upper Mountain 40cm Upper Mountain 92cm Year to Date Snowfall</div></body></html>`;

const red = (changes: Record<string, unknown> = {}, reportChanges: Record<string, unknown> = {}) =>
  JSON.stringify({
    ok: true,
    observed: "2026-12-29T16:00:00-07:00",
    fetched: "2026-12-29T23:00:08+00:00",
    MountainReport: {
      DateTime: "2026-12-29T16:00:00-07:00",
      MetricAlpineSnowDepth: 117,
      SeasonTotal: 251,
      ...reportChanges,
    },
    ...changes,
  });

const sasquatch = (changes: Record<string, unknown> = {}) =>
  JSON.stringify({
    date_updated: "29/12/2026 9:50 am",
    alpine_base: "143",
    past12: "13",
    past24: "13",
    past48: "",
    season_total: "31",
    ...changes,
  });

test("Canadian base sources map only verified HTTPS endpoints and reject identity swaps", () => {
  assert.deepEqual(
    canadianBaseSources.map(({ slug, url, feedUrl }) => [slug, url, feedUrl]),
    [
      ["apex-mountain", apexUrl, undefined],
      ["baldy-mountain", baldyUrl, undefined],
      ["mount-norquay", norquayUrl, undefined],
      ["red-mountain", redUrl, redFeed],
      ["sasquatch-mountain", sasquatchUrl, sasquatchFeed],
    ],
  );
  for (const [slug, html, url] of [
    ["apex-mountain", apex, apexUrl],
    ["baldy-mountain", baldy, baldyUrl],
    ["mount-norquay", norquay, norquayUrl],
  ]) {
    const { parse } = source(slug);
    for (const bad of [
      html.replace(url, "https://example.com/"),
      html.replace("<title>", "<title>Other "),
      html.replace("</head>", '<meta property="og:url" content="https://example.com/"></head>'),
      `<!--${html}-->`,
      `<script>${html}</script>`,
      html + html,
      html + " ".repeat(1_000_000),
    ]) {
      assert.equal(parse(bad, now), null, slug);
    }
  }
});

test("Apex requires matching duplicate metric base values, ordinal date and clock in Vancouver", () => {
  const { parse } = source("apex-mountain");
  assert.deepEqual(parse(apex), {
    minIn: 41,
    maxIn: 41,
    observedAt: "2026-12-29T15:00:00.000Z",
    label: "Base",
  });
  assert.deepEqual(parse(apex.replace("130 130 cm cm Cumulative", "250 250 cm cm Cumulative")), {
    minIn: 41,
    maxIn: 41,
    observedAt: "2026-12-29T15:00:00.000Z",
    label: "Base",
  });
  assert.deepEqual(parse(apex.replace("December 29th", "December 21st")), {
    minIn: 41,
    maxIn: 41,
    observedAt: "2026-12-21T15:00:00.000Z",
    label: "Base",
  });
  for (const bad of [
    apex.replace("104 104 cm cm Base", "104 105 cm cm Base"),
    apex.replace("104 104 cm cm Base", "104 cm Base"),
    apex.replace("104 104 cm cm Base", "104 104 cm Base"),
    apex.replace("104 104 cm cm Base", "104 104 Base"),
    apex.replace("104 104 cm cm Base", "104 104 in in Base"),
    apex.replace("104 104 cm cm Base", "104 104 cm cm Summit"),
    apex.replace("104 104 cm cm Base", "0 0 cm cm Base"),
    apex.replace("104 104 cm cm Base", "1 1 cm cm Base"),
    apex.replace("104 104 cm cm Base", "4000 4000 cm cm Base"),
    apex.replace("29th", "29st"),
    apex.replace("December 29th", "February 30th"),
    apex.replace("8:00 am", "13:00 pm"),
    apex.replace("8:00 am", ""),
    apex.replace("</body>", "<p>90 cm Base</p></body>"),
    apex.replace("</body>", "<p>Apex Mountain Weather Conditions &deg;C &deg;F</p></body>"),
  ]) {
    assert.equal(parse(bad), null);
  }
});

test("Baldy uses local midnight on the report calendar day and keeps Base distinct", () => {
  const { parse } = source("baldy-mountain");
  const expected = {
    minIn: 41,
    maxIn: 41,
    observedAt: "2026-12-29T07:00:00.000Z",
    label: "Base (date only)",
  };
  assert.deepEqual(parse(baldy), expected);
  assert.deepEqual(parse(baldy.replace("105cm", "105 cm")), expected);
  for (const bad of [
    baldy.replace("Tuesday", "Monday"),
    baldy.replace("December 29", "February 30"),
    baldy.replace("105cm", "105"),
    baldy.replace("105cm", "105in"),
    baldy.replace("105cm", "105.5cm"),
    baldy.replace("105cm", "0cm"),
    baldy.replace("105cm", "4000cm"),
    baldy.replace("24 Hour 7 Days Base", "24 Hour 7 Days Summit"),
    baldy.replace("4cm 20cm 105cm", "4cm 20cm"),
    baldy.replace("</body>", "<p>24 Hour 7 Days Base</p></body>"),
    baldy.replace("</body>", "<p>MOUNTAIN REPORT Weather &amp; Cams Weather Webcams Grooming Report</p></body>"),
  ]) {
    assert.equal(parse(bad), null);
  }
});

test("Mount Norquay requires matching resort day in Edmonton and reads lower snow base only", () => {
  const { parse } = source("mount-norquay");
  const expected = {
    minIn: 14,
    maxIn: 14,
    observedAt: "2026-12-29T06:00:00.000Z",
    label: "Lower (date only)",
  };
  assert.deepEqual(parse(norquay, now), expected);
  assert.deepEqual(parse(norquay, new Date("2026-12-29T06:00:00Z")), expected);
  assert.deepEqual(parse(norquay, new Date("2026-12-30T05:59:59Z")), expected);
  assert.deepEqual(parse(norquay.replace("80cm", "200cm").replace("40cm", "300cm"), now), expected);
  assert.deepEqual(parse(norquay.replace("Snow Base - Lower Mountain", "Snow Base – Lower Mountain"), now), expected);
  assert.equal(parse(norquay), null);
  assert.equal(parse(norquay, new Date("invalid")), null);
  assert.equal(parse(norquay, new Date("2026-12-29T05:59:59Z")), null);
  assert.equal(parse(norquay, new Date("2026-12-30T06:00:00Z")), null);
  assert.equal(parse(norquay, new Date("2027-12-29T23:00:00Z")), null);
  for (const bad of [
    norquay.replace("Tuesday", "Monday"),
    norquay.replace("29", "28"),
    norquay.replace("29", "029"),
    norquay.replace("December", "November"),
    norquay.replace("December 29.", "December 29, 2026."),
    norquay.replace("35cm", "35"),
    norquay.replace("35cm", "35 in"),
    norquay.replace("35cm", "35.5cm"),
    norquay.replace("35cm", "0cm"),
    norquay.replace("35cm", "4000cm"),
    norquay.replace("Snow Base - Lower Mountain", "Snow Base - Upper Mountain"),
    norquay.replace("Snow Base - Lower Mountain 35cm Lower Mountain 80cm Year to Date Snowfall", "Lower Mountain 80cm Year to Date Snowfall"),
    norquay.replace("</body>", "<p>Conditions update for Tuesday, December 29.</p></body>"),
    norquay.replace("</body>", "<p>Snow Base - Lower Mountain 50cm</p></body>"),
  ]) {
    assert.equal(parse(bad, now), null);
  }
});

test("RED Mountain exposes Alpine station and rejects ok false, mismatched times and bad shape", () => {
  const { parse } = source("red-mountain");
  const expected = {
    minIn: 46,
    maxIn: 46,
    observedAt: "2026-12-29T23:00:00.000Z",
    label: "Alpine station",
  };
  assert.deepEqual(parse(red()), expected);
  assert.deepEqual(parse(red({ fetched: "2026-12-30T12:00:00+00:00" })), expected);
  assert.deepEqual(parse(red({ fetched: undefined })), expected);
  assert.deepEqual(parse(red({}, { SeasonTotal: 500 })), expected);
  for (const bad of [
    "",
    "{",
    "[]",
    "null",
    " ".repeat(1_000_001),
    red({ ok: false }),
    red({ ok: 1 }),
    red({ ok: "true" }),
    red({ observed: "2026-12-29T23:00:00Z" }),
    red({ observed: "2026-12-29T16:00:00" }, { DateTime: "2026-12-29T16:00:00" }),
    red({ observed: "2026-02-30T16:00:00-07:00" }, { DateTime: "2026-02-30T16:00:00-07:00" }),
    red({ observed: "2026-12-29T24:00:00-07:00" }, { DateTime: "2026-12-29T24:00:00-07:00" }),
    red({ MountainReport: null }),
    red({}, { SeasonTotal: undefined }),
    red({}, { SeasonTotal: "251" }),
    red({}, { MetricAlpineSnowDepth: 0 }),
    red({}, { MetricAlpineSnowDepth: -1 }),
    red({}, { MetricAlpineSnowDepth: 1 }),
    red({}, { MetricAlpineSnowDepth: 117.5 }),
    red({}, { MetricAlpineSnowDepth: "117" }),
    red({}, { MetricAlpineSnowDepth: 4000 }),
    red({}, { MetricAlpineSnowDepth: undefined }),
  ]) {
    assert.equal(parse(bad), null);
  }
});

test("Sasquatch parses DD/MM/YYYY update time and alpine_base cm only with unique shape check", () => {
  const { parse } = source("sasquatch-mountain");
  assert.deepEqual(parse(sasquatch()), {
    minIn: 56,
    maxIn: 56,
    observedAt: "2026-12-29T16:50:00.000Z",
    label: "Alpine base",
  });
  assert.deepEqual(parse(sasquatch({ past12: "0", past24: "", past48: "5", season_total: "200" })), {
    minIn: 56,
    maxIn: 56,
    observedAt: "2026-12-29T16:50:00.000Z",
    label: "Alpine base",
  });
  assert.deepEqual(parse(sasquatch({ date_updated: "29/12/2026 12:00 am" })), {
    minIn: 56,
    maxIn: 56,
    observedAt: "2026-12-29T07:00:00.000Z",
    label: "Alpine base",
  });
  assert.deepEqual(parse(sasquatch({ date_updated: "29/12/2026 12:30 pm" })), {
    minIn: 56,
    maxIn: 56,
    observedAt: "2026-12-29T19:30:00.000Z",
    label: "Alpine base",
  });
  assert.deepEqual(parse(sasquatch({ date_updated: "29/12/2026 1:05 pm" })), {
    minIn: 56,
    maxIn: 56,
    observedAt: "2026-12-29T20:05:00.000Z",
    label: "Alpine base",
  });
  for (const bad of [
    "",
    "{",
    "[]",
    "null",
    " ".repeat(1_000_001),
    sasquatch({ date_updated: "12/29/2026 9:50 am" }),
    sasquatch({ date_updated: "31/02/2026 9:50 am" }),
    sasquatch({ date_updated: "29/02/2026 9:50 am" }),
    sasquatch({ date_updated: "29/12/2026 0:50 am" }),
    sasquatch({ date_updated: "29/12/2026 13:50 pm" }),
    sasquatch({ date_updated: "29/12/2026 9:60 am" }),
    sasquatch({ date_updated: "29/12/2026 09:50" }),
    sasquatch({ date_updated: "2026-12-29 09:50" }),
    sasquatch({ date_updated: "" }),
    sasquatch({ alpine_base: "" }),
    sasquatch({ alpine_base: "0" }),
    sasquatch({ alpine_base: "0143" }),
    sasquatch({ alpine_base: "1" }),
    sasquatch({ alpine_base: "143 cm" }),
    sasquatch({ alpine_base: "143.5" }),
    sasquatch({ alpine_base: "-10" }),
    sasquatch({ alpine_base: "4000" }),
    sasquatch({ alpine_base: 143 }),
    sasquatch({ alpine_base: " 143 " }),
    sasquatch({ past12: undefined }),
    sasquatch({ past24: 13 }),
    sasquatch({ past48: null }),
    sasquatch({ season_total: undefined }),
  ]) {
    assert.equal(parse(bad), null);
  }
});
