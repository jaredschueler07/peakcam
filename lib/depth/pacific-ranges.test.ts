import assert from "node:assert/strict";
import test from "node:test";
import { MAX_BODY } from "./report-body";
import { pacificRangeSources } from "./pacific-ranges";

const bySlug = (slug: string) => {
  const source = pacificRangeSources.find((s) => s.slug === slug);
  assert.ok(source, `missing source ${slug}`);
  return source;
};

const page = (head: string, body: string) => `<!doctype html><html><head>${head}</head><body>${body}</body></html>`;

const HEAD_49N =
  "<title>Mountain Conditions | 49 North</title><link rel='canonical' href='https://www.ski49n.com/index.php/mountain-info/expanded-conditions' />";
const BODY_49N =
  'Last updated: 12/29/26 at 9:58am Last updated: 12/29/26 at 9:58am Click Here for NOAA Weather New Snow Base 12 Hours 0" 24 Hours 0" 48 Hours 4" 72 Hours 6" Snow Depth 31" Summit 12 Hours 0" 24 Hours 0" 48 Hours 7" 72 Hours 9" Snow Depth 53"';

const HEAD_MT_SPOKANE =
  `<title>Weather &amp; Conditions</title><meta property=\\"og:url\\" content=\\"https://www.mtspokane.com/conditions\\"/>`;
const BODY_MT_SPOKANE =
  `NOAA EXTENDED FORECAST \\n Tuesday, December 29, 2026 | 5am \\n Carving Up Good Vibes \\n Conditions \\n \\n Base Depth \\n 31" \\n \\n Summit Depth \\n 54" \\n \\n New Snow in Last 24 Hours \\n 0"`;

const HEAD_SIERRA =
  '<title>Weather + SNOW Report - Sierra-at-Tahoe</title><link rel="canonical" href="https://sierraattahoe.com/weather-snow-report/" /><meta property="og:url" content="https://sierraattahoe.com/weather-snow-report/" />';
const BODY_SIERRA =
  'Summit Base 12 Hour 9″ 7″ 24 Hour 9″ 7″ 48 Hour 9″ 6″ 7-Day 40″ 28″ Depth 61″ 43″ YTD 119″ 102″ 25° High 28° Low 21° Wind 13 mph Lifts Open 7 /14 Runs Open 43 /50 Runs Groomed 24 /50 Tue Dec 29, 2026 11:58 AM Snow Reporter’s Message Road Report Highway 50 Dec 29, 11:45 AM open';

const HEAD_SUGAR_BOWL =
  '<title>Sugar Bowl Snow Report &amp; Mountain Conditions | Daily Weather, Lifts, Grooming &amp; Uphill Travel</title><meta property="og:url" content="https://www.sugarbowl.com/conditions">';
const BODY_SUGAR_BOWL =
  'Last Updated: Conditions The Mountain Last Updated: 12/29/2026 02:33 PM Important Operations Update Summit 8,383\' 69 " Base Depth 180 " Year to Date Base 6,887\' 57 " Base Depth 128 " Year to Date';

test("exports verified Pacific ranges", () => {
  assert.deepEqual(
    pacificRangeSources.map((s) => s.slug),
    ["49-degrees-north", "mt-spokane", "sierra-at-tahoe", "sugar-bowl"],
  );
});

test("Spokane validates the page identity before reading a JSON fragment", () => {
  const source = bySlug("mt-spokane");
  const fragment = { alias: "conditions", uuid: "872ac009b27b422c88c1a58024684460", page_title: "Weather & Conditions",
    headsection: '<title>Weather &amp; Conditions</title><meta property="og:url" content="https://www.mtspokane.com/conditions"/>',
    content: BODY_MT_SPOKANE };
  assert.equal(source.parse(JSON.stringify(fragment))?.minIn, 31);
  for (const field of ["uuid", "alias", "page_title", "headsection", "content"]) {
    assert.equal(source.parse(JSON.stringify({...fragment,[field]:"unrelated"})), null);
  }
  assert.equal(source.parse("{"), null);
});

test("Sierra permits its exact duplicate page title and rejects conflicts", () => {
  const src = bySlug("sierra-at-tahoe");
  assert.equal(src.parse(page(HEAD_SIERRA + "<title>Weather + SNOW Report - Sierra-at-Tahoe</title>", BODY_SIERRA))?.minIn, 43);
  assert.equal(src.parse(page(HEAD_SIERRA + "<title>Snow for another mountain</title>", BODY_SIERRA)), null);
});

test("49-degrees-north parses sample excerpt and dynamic dates", () => {
  const src = bySlug("49-degrees-north");
  assert.equal(src.url, "https://www.ski49n.com/mountain-info/expanded-conditions");
  assert.deepEqual(src.parse(page(HEAD_49N, BODY_49N)), {
    minIn: 31,
    maxIn: 31,
    observedAt: "2026-12-29T17:58:00.000Z",
    label: "Base",
  });
  assert.deepEqual(
    src.parse(page(HEAD_49N, BODY_49N.replaceAll("12/29/26 at 9:58am", "07/04/27 at 8:05am").replace('Snow Depth 31"', 'Snow Depth 42"'))),
    { minIn: 42, maxIn: 42, observedAt: "2027-07-04T15:05:00.000Z", label: "Base" },
  );
  assert.equal(
    src.parse(page(HEAD_49N, BODY_49N.replaceAll("12/29/26 at 9:58am", "02/29/28 at 9:58am")))?.observedAt,
    "2028-02-29T17:58:00.000Z",
  );
  assert.equal(
    src.parse(page(HEAD_49N, BODY_49N.replaceAll("12/29/26 at 9:58am", "11/01/26 at 1:30am PDT")))?.observedAt,
    "2026-11-01T08:30:00.000Z",
  );
});

test("49-degrees-north rejects identity, unit, range, and time anomalies", () => {
  const src = bySlug("49-degrees-north");
  const bad = [
    page(HEAD_49N.replace("/index.php", ""), BODY_49N),
    page(HEAD_49N + HEAD_49N.slice(HEAD_49N.indexOf("<link")), BODY_49N),
    page(HEAD_49N + '<meta property="og:url" content="https://evil.example/conditions" />', BODY_49N),
    page(HEAD_49N.replace("49 North", "49° North"), BODY_49N),
    page(HEAD_49N, BODY_49N.replace("12/29/26 at 9:58am", "12/29/26 at 10:15am")),
    page(HEAD_49N, BODY_49N.replace("Last updated: 12/29/26 at 9:58am", "Last updated: yesterday")),
    page(HEAD_49N, BODY_49N.replaceAll("12/29/26 at 9:58am", "12/29/26 at 9:58am EST")),
    page(HEAD_49N, BODY_49N.replaceAll("12/29/26 at 9:58am", "12/29/26 at 9:58am - 10:15am")),
    page(HEAD_49N, BODY_49N.replaceAll("12/29/26 at 9:58am", "12/29/26")),
    page(HEAD_49N, BODY_49N.replaceAll("12/29/26 at 9:58am", "02/29/26 at 9:58am")),
    page(HEAD_49N, BODY_49N.replaceAll("12/29/26 at 9:58am", "03/08/26 at 2:30am")),
    page(HEAD_49N, BODY_49N.replaceAll("12/29/26 at 9:58am", "11/01/26 at 1:30am")),
    page(HEAD_49N, BODY_49N.replace('Snow Depth 31"', 'Snow Depth 31"-35"')),
    page(HEAD_49N, BODY_49N.replace('Snow Depth 31"', "Snow Depth 31 cm")),
    page(HEAD_49N, BODY_49N.replace('Snow Depth 31"', 'Snow Depth 31.5"')),
    page(HEAD_49N, BODY_49N.replace("New Snow Base", "New Snow Mid")),
    page(HEAD_49N, `${BODY_49N} ${BODY_49N}`),
    page(HEAD_49N, `${BODY_49N}${" ".repeat(MAX_BODY)}`),
  ];
  for (const html of bad) assert.equal(src.parse(html), null);
});

test("mt-spokane parses escaped og:url, literal newlines, and dynamic dates", () => {
  const src = bySlug("mt-spokane");
  assert.deepEqual(src.parse(page(HEAD_MT_SPOKANE, BODY_MT_SPOKANE)), {
    minIn: 31,
    maxIn: 31,
    observedAt: "2026-12-29T13:00:00.000Z",
    label: "Base",
  });
  assert.deepEqual(
    src.parse(
      page(
        HEAD_MT_SPOKANE,
        BODY_MT_SPOKANE.replace("Tuesday, December 29, 2026 | 5am", "Wednesday, January 6, 2027 | 6:30am").replace('31"', '44"'),
      ),
    ),
    { minIn: 44, maxIn: 44, observedAt: "2027-01-06T14:30:00.000Z", label: "Base" },
  );
  assert.equal(src.parse(page('<title>Weather &amp; Conditions</title><meta property="og:url" content="https://www.mtspokane.com/conditions"/>', BODY_MT_SPOKANE))?.minIn, 31);
});

test("mt-spokane rejects identity, quote, station, unit, and time anomalies", () => {
  const src = bySlug("mt-spokane");
  const bad = [
    page("<title>Weather &amp; Conditions</title>", BODY_MT_SPOKANE),
    page(HEAD_MT_SPOKANE.replace("/conditions", "/conditions/"), BODY_MT_SPOKANE),
    page(HEAD_MT_SPOKANE.replace("property=\\\"og:url\\\"", "property=\\\"og:url\""), BODY_MT_SPOKANE),
    page(HEAD_MT_SPOKANE + '<meta property="og:url" content="https://www.mtspokane.com/conditions"/>', BODY_MT_SPOKANE),
    page(HEAD_MT_SPOKANE + '<link rel="canonical" href="https://evil.example/conditions"/>', BODY_MT_SPOKANE),
    page(HEAD_MT_SPOKANE.replace("Weather &amp; Conditions", "Weather Conditions"), BODY_MT_SPOKANE),
    page(HEAD_MT_SPOKANE, BODY_MT_SPOKANE.replace("Tuesday,", "Monday,")),
    page(HEAD_MT_SPOKANE, BODY_MT_SPOKANE.replace("5am", "5am PDT")),
    page(HEAD_MT_SPOKANE, BODY_MT_SPOKANE.replace("5am", "5am - 6am")),
    page(HEAD_MT_SPOKANE, BODY_MT_SPOKANE.replace("| 5am", "| 5")),
    page(HEAD_MT_SPOKANE, BODY_MT_SPOKANE.replace("Tuesday, December 29, 2026 | 5am", "Tuesday, December 29, 2026 | 5am Wednesday, December 30, 2026 | 5am")),
    page(HEAD_MT_SPOKANE, BODY_MT_SPOKANE.replace('31"', '31"-35"')),
    page(HEAD_MT_SPOKANE, BODY_MT_SPOKANE.replace('31"', "31 ft")),
    page(HEAD_MT_SPOKANE, BODY_MT_SPOKANE.replace("Base Depth", "Mid Depth")),
    page(HEAD_MT_SPOKANE, `${BODY_MT_SPOKANE} ${BODY_MT_SPOKANE}`),
    page(HEAD_MT_SPOKANE, BODY_MT_SPOKANE.replace("Base Depth", "Summit Depth")),
  ];
  for (const html of bad) assert.equal(src.parse(html), null);
});

test("sierra-at-tahoe parses sample excerpt and dynamic dates", () => {
  const src = bySlug("sierra-at-tahoe");
  assert.deepEqual(src.parse(page(HEAD_SIERRA, BODY_SIERRA)), {
    minIn: 43,
    maxIn: 43,
    observedAt: "2026-12-29T19:58:00.000Z",
    label: "Base",
  });
  assert.deepEqual(
    src.parse(page(HEAD_SIERRA, BODY_SIERRA.replace("Depth 61″ 43″", "Depth 75″ 52″").replace("Tue Dec 29, 2026 11:58 AM", "Wed Jan 6, 2027 7:15 AM"))),
    { minIn: 52, maxIn: 52, observedAt: "2027-01-06T15:15:00.000Z", label: "Base" },
  );
});

test("sierra-at-tahoe rejects identity, column, unit, range, and time anomalies", () => {
  const src = bySlug("sierra-at-tahoe");
  const bad = [
    page(HEAD_SIERRA.replace("weather-snow-report/", "weather-snow-report"), BODY_SIERRA),
    page(HEAD_SIERRA.replace('og:url" content="https://sierraattahoe.com/weather-snow-report/"', 'og:url" content="https://evil.example/snow"'), BODY_SIERRA),
    page(HEAD_SIERRA, BODY_SIERRA.replace("Summit Base", "Base Summit")),
    page(HEAD_SIERRA, BODY_SIERRA.replace("Depth 61″ 43″", "Depth 61″ 43″-46″")),
    page(HEAD_SIERRA, BODY_SIERRA.replace("Depth 61″ 43″", "Depth 61″ 43″ 50″")),
    page(HEAD_SIERRA, BODY_SIERRA.replace("Depth 61″ 43″", "Depth 61″ 43 cm")),
    page(HEAD_SIERRA, BODY_SIERRA.replace("Tue Dec 29, 2026 11:58 AM", "Mon Dec 29, 2026 11:58 AM")),
    page(HEAD_SIERRA, BODY_SIERRA.replace("Tue Dec 29, 2026 11:58 AM", "Tue Dec 29, 2026 11:58 AM UTC")),
    page(HEAD_SIERRA, BODY_SIERRA.replace("Tue Dec 29, 2026 11:58 AM", "Tue Dec 29, 2026")),
    page(HEAD_SIERRA, BODY_SIERRA.replace("Tue Dec 29, 2026 11:58 AM", "Tue Dec 29, 2026 11:58 AM Wed Dec 30, 2026 11:58 AM")),
    page(HEAD_SIERRA, BODY_SIERRA.replace("Tue Dec 29, 2026 11:58 AM", "")),
  ];
  for (const html of bad) assert.equal(src.parse(html), null);
});

test("sugar-bowl parses sample excerpt and dynamic dates", () => {
  const src = bySlug("sugar-bowl");
  assert.deepEqual(src.parse(page(HEAD_SUGAR_BOWL, BODY_SUGAR_BOWL)), {
    minIn: 57,
    maxIn: 57,
    observedAt: "2026-12-29T22:33:00.000Z",
    label: "Base (6,887')",
  });
  assert.deepEqual(
    src.parse(page(HEAD_SUGAR_BOWL, BODY_SUGAR_BOWL.replace("12/29/2026 02:33 PM", "01/06/2027 07:45 AM").replace("6,887' 57 \"", "6887′ 64\""))),
    { minIn: 64, maxIn: 64, observedAt: "2027-01-06T15:45:00.000Z", label: "Base (6,887')" },
  );
});

test("sugar-bowl rejects identity, station, unit, range, and time anomalies", () => {
  const src = bySlug("sugar-bowl");
  const bad = [
    page("<title>Sugar Bowl Snow Report &amp; Mountain Conditions | Daily Weather, Lifts, Grooming &amp; Uphill Travel</title>", BODY_SUGAR_BOWL),
    page(HEAD_SUGAR_BOWL.replace("https://", "http://"), BODY_SUGAR_BOWL),
    page(HEAD_SUGAR_BOWL + '<link rel="canonical" href="https://evil.example/conditions">', BODY_SUGAR_BOWL),
    page(HEAD_SUGAR_BOWL + '<link rel="canonical" href="https://www.sugarbowl.com/conditions"><link rel="canonical" href="https://www.sugarbowl.com/conditions">', BODY_SUGAR_BOWL),
    page(HEAD_SUGAR_BOWL, BODY_SUGAR_BOWL.replace("Base 6,887' 57 \" Base Depth", "")),
    page(HEAD_SUGAR_BOWL, BODY_SUGAR_BOWL.replace("6,887'", "6,500'")),
    page(HEAD_SUGAR_BOWL, BODY_SUGAR_BOWL.replace('57 " Base Depth', '57 " - 60 " Base Depth')),
    page(HEAD_SUGAR_BOWL, BODY_SUGAR_BOWL.replace('57 " Base Depth', "57 cm Base Depth")),
    page(HEAD_SUGAR_BOWL, BODY_SUGAR_BOWL.replace('57 " Base Depth', '57 " Year to Date')),
    page(HEAD_SUGAR_BOWL, BODY_SUGAR_BOWL.replace("12/29/2026 02:33 PM", "12/29/2026")),
    page(HEAD_SUGAR_BOWL, BODY_SUGAR_BOWL.replace("12/29/2026 02:33 PM", "12/29/2026 02:33 PM MT")),
    page(HEAD_SUGAR_BOWL, BODY_SUGAR_BOWL.replace("12/29/2026 02:33 PM", "12/29/2026 02:33 PM Last Updated: 12/29/2026 03:00 PM")),
    page(HEAD_SUGAR_BOWL, BODY_SUGAR_BOWL.replace("12/29/2026 02:33 PM", "12/29/2026 02:33 PM Last Updated: 12/29/2026")),
    page(`<script>${HEAD_SUGAR_BOWL}</script>`, BODY_SUGAR_BOWL),
  ];
  for (const html of bad) assert.equal(src.parse(html), null);
});
