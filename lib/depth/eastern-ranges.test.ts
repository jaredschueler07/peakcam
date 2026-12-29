import assert from "node:assert/strict";
import test from "node:test";
import { easternRangeSources } from "./eastern-ranges";
import type { DepthSource } from "./types";

const SAMPLES = {
  bromley: `<html><head><title>Snow Report - Bromley Mountain Ski Resort</title></head><body><script id="__NEXT_DATA__" type="application/json">{"page": "/[page]", "props": {"pageProps": {"report": {"title": "Snow Report", "url": "https://bromley.com/snow-report", "dateUpdated": "2026-12-29T17:19:29-05:00", "baseDepth": [{"min": 16, "max": 24}]}, "data": {"entry": {"title": "Snow Report", "url": "https://bromley.com/snow-report", "dateUpdated": "2026-12-29T17:19:29-05:00", "baseDepth": [{"min": 16, "max": 24}]}}}}}</script></body></html>`,
  cannon: `<html><head><title>Mountain Report - Cannon Mountain</title></head><body><script id="__NEXT_DATA__" type="application/json">{"page": "/print-mountain-report", "props": {"pageProps": {"data": {"mountainReportEntries": [{"uri": "mountain-report", "dateUpdated": "2026-12-29T15:56:02-05:00", "title": "Mountain Reports", "baseDepth": [{"min": 8, "max": 18}]}]}}}}</script></body></html>`,
  bolton: `<html><head><title>Bolton Valley - Snow Report</title></head><body><dl class="date-info">\n      <dt>Updated</dt>\n      <dd>12/29/2026 02:26pm</dd>\n    </dl><dl class="SnowReport-measure"><dd>8 - 12 ”</dd><dt>Base Depth</dt></dl></body></html>`,
  tenney: `<html><head><title>Tenney Mountain - Snow Report</title></head><body><dl class="update-info">\n                    <dd>Updated:</dd><dd> 08:48am, December 29, 2026</dd>\n                </dl><dl class="SnowReport-measure"><dt>Base Depth</dt><dd>8 - 12 &quot;</dd></dl></body></html>`,
  waterville: `<html><head><title>Waterville Valley Resort - Snow Report</title></head><body><dl class="date-info">\n          <dd>Updated: </dd>\n          <dd> 10:42am, December 29, 2026</dd>\n        </dl><dl class="SnowReport-measure"><dt>Base Depth</dt><dd>10 - 20 in.</dd></dl></body></html>`,
};

function source(slug: string): DepthSource {
  const found = easternRangeSources.find((s) => s.slug === slug);
  assert.ok(found, `missing source ${slug}`);
  return found;
}

const makeCannon = (data: unknown, title = "Mountain Report - Cannon Mountain") =>
  `<html><head><title>${title}</title></head><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script></body></html>`;

const makeBromley = (data: unknown, title = "Snow Report - Bromley Mountain Ski Resort") =>
  `<html><head><title>${title}</title></head><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script></body></html>`;

test("exposes exact source metadata", () => {
  assert.deepEqual(
    easternRangeSources.map(({ slug, url, feedUrl }) => ({ slug, url, feedUrl })),
    [
      { slug: "bolton-valley", url: "https://snow.boltonvalley.com/snow-report/", feedUrl: undefined },
      { slug: "tenney-mountain", url: "https://skitenney.com/snow-report/", feedUrl: "https://skitenney.propapps.io/snow-report/" },
      { slug: "waterville-valley", url: "https://www.waterville.com/snow-report-maps", feedUrl: "https://features.waterville.com/propsnow/" },
      { slug: "cannon", url: "https://www.cannonmt.com/print-mountain-report", feedUrl: undefined },
      { slug: "bromley", url: "https://bromley.com/snow-report", feedUrl: undefined },
    ],
  );
});

test("parses all 5 sanitized real fragments", () => {
  assert.deepEqual(source("bolton-valley").parse(SAMPLES.bolton), {
    minIn: 8, maxIn: 12, observedAt: "2026-12-29T19:26:00.000Z", label: "Base",
  });
  assert.deepEqual(source("tenney-mountain").parse(SAMPLES.tenney), {
    minIn: 8, maxIn: 12, observedAt: "2026-12-29T13:48:00.000Z", label: "Base",
  });
  assert.deepEqual(source("waterville-valley").parse(SAMPLES.waterville), {
    minIn: 10, maxIn: 20, observedAt: "2026-12-29T15:42:00.000Z", label: "Base",
  });
  assert.deepEqual(source("cannon").parse(SAMPLES.cannon), {
    minIn: 8, maxIn: 18, observedAt: "2026-12-29T20:56:02.000Z", label: "Average base",
  });
  assert.deepEqual(source("bromley").parse(SAMPLES.bromley), {
    minIn: 16, maxIn: 24, observedAt: "2026-12-29T22:19:29.000Z", label: "Base",
  });
});

test("handles Eastern DST, midnight/noon, entities, and benign siblings/comments", () => {
  const bolton = source("bolton-valley");
  assert.equal(bolton.parse(SAMPLES.bolton.replace("12/29/2026 02:26pm", "07/15/2026 02:26pm"))?.observedAt, "2026-07-15T18:26:00.000Z");
  assert.equal(bolton.parse(SAMPLES.bolton.replace("12/29/2026 02:26pm", "12/29/2026 12:00am"))?.observedAt, "2026-12-29T05:00:00.000Z");
  assert.equal(bolton.parse(SAMPLES.bolton.replace("12/29/2026 02:26pm", "12/29/2026 12:00pm"))?.observedAt, "2026-12-29T17:00:00.000Z");
  assert.equal(bolton.parse(SAMPLES.bolton.replace("8 - 12 ”", "8 - 12 &#8221;"))?.maxIn, 12);
  assert.deepEqual(
    bolton.parse(`<!-- <title>Wrong</title><dl class="SnowReport-measure"><dt>Base Depth</dt><dd>99 - 99 ”</dd></dl> -->` +
      SAMPLES.bolton.replace("</body>", `<dl class="SnowReport-measure"><dt>New Snow</dt><dd>2 ”</dd></dl></body>`).replace("</dl>", "<!-- ok --></dl>")),
    { minIn: 8, maxIn: 12, observedAt: "2026-12-29T19:26:00.000Z", label: "Base" },
  );
  assert.equal(bolton.parse(SAMPLES.bolton.replace('class="SnowReport-measure"', 'class="SnowReport-measure is-primary"'))?.maxIn, 12);

  const tenney = source("tenney-mountain");
  assert.equal(tenney.parse(SAMPLES.tenney.replace("08:48am, December 29, 2026", "8:05pm, January 4, 2026"))?.observedAt, "2026-01-05T01:05:00.000Z");
  assert.equal(tenney.parse(SAMPLES.tenney.replace("08:48am, December 29, 2026", "12:30pm, July 15, 2026"))?.observedAt, "2026-07-15T16:30:00.000Z");
  assert.equal(tenney.parse(SAMPLES.tenney.replace("8 - 12 &quot;", "8 - 12 ″"))?.minIn, 8);
  assert.equal(source("waterville-valley").parse(SAMPLES.waterville.replace("10 - 20 in.", "10 - 20 inches"))?.maxIn, 20);
  assert.equal(source("waterville-valley").parse(SAMPLES.waterville.replace("10 - 20 in.", "12 - 12 in."))?.minIn, 12);
});

test("fails closed on HTML identity, timestamp, duplicates, and range errors", () => {
  const bolton = source("bolton-valley");
  const tenney = source("tenney-mountain");
  const waterville = source("waterville-valley");

  // Title / marker identity & duplicates
  assert.equal(bolton.parse(SAMPLES.bolton.replace("Bolton Valley - Snow Report", "Other Resort")), null);
  assert.equal(bolton.parse(SAMPLES.bolton.replace("<title>Bolton Valley - Snow Report</title>", "")), null);
  assert.equal(bolton.parse(SAMPLES.bolton.replace("</head>", "<title>Bolton Valley - Snow Report</title></head>")), null);
  assert.equal(tenney.parse(SAMPLES.tenney.replace('class="update-info"', 'class="date-info"')), null);
  assert.equal(waterville.parse(SAMPLES.waterville.replace('class="date-info"', 'class="update-info"')), null);
  assert.equal(waterville.parse(SAMPLES.waterville.replace("</body>", '<dl class="date-info"><dd>Open: </dd><dd>8:00am-3:30pm</dd></dl></body>'))?.minIn, 10);
  assert.equal(tenney.parse(SAMPLES.tenney.replace("</body>", "<svg><title>Lifts</title></svg></body>"))?.maxIn, 12);
  assert.equal(tenney.parse(SAMPLES.tenney.replace("</body>", '<dl class="SnowReport-measure trails-lifts"><dd>4 of 53</dd><svg><title>Trails</title></svg></dl></body>'))?.minIn, 8);
  assert.equal(bolton.parse(SAMPLES.bolton.replace("</body>", '<dl class="date-info"><dt>Updated</dt><dd>12/29/2026 02:26pm</dd></dl></body>')), null);
  assert.equal(bolton.parse(SAMPLES.bolton.replace("</body>", '<dl class="SnowReport-measure"><dd>8 - 12 ”</dd><dt>Base Depth</dt></dl></body>')), null);
  assert.equal(waterville.parse(SAMPLES.waterville.replace("</body>", '<dl class="SnowReport-measure"><dt>Base Depth</dt><dd>10 - 20 in.</dd></dl></body>')), null);
  assert.equal(waterville.parse(SAMPLES.waterville.replace("<dt>Base Depth</dt>", "<dt>Summit Depth</dt>")), null);
  assert.equal(tenney.parse(SAMPLES.tenney.replace("</dl>", "<dd>extra</dd></dl>")), null);
  assert.equal(bolton.parse(SAMPLES.bolton.replace("<dd>12/29/2026 02:26pm</dd>", "<dd>12/29/2026 02:26pm</dd><dd>12/29/2026 03:00pm</dd>")), null);
  assert.equal(bolton.parse(SAMPLES.bolton.replace("<dt>Updated</dt>", "<dt>Posted</dt>")), null);
  assert.equal(bolton.parse(SAMPLES.bolton.replace('class="SnowReport-measure"', 'class="SnowReport-measure-extra"')), null);
  assert.equal(bolton.parse(SAMPLES.bolton.replace("<dt>Base Depth</dt>", "<dl><dt>Nested</dt></dl><dt>Base Depth</dt>")), null);

  // Timestamps (missing, wrong format, invalid calendar, DST gap/fold)
  for (const bad of ["", "02/29/2026 02:26pm", "13/01/2026 02:26pm", "12/29/2026 00:30am", "12/29/2026 13:30pm", "12/29/2026 02:26", "12/29/2026 02:26:10pm", "03/08/2026 02:30am", "11/01/2026 01:30am", "02:26pm, December 29, 2026"]) {
    assert.equal(bolton.parse(SAMPLES.bolton.replace("12/29/2026 02:26pm", bad)), null, `bolton time ${bad}`);
  }
  for (const bad of ["", "12/29/2026 08:48am", "December 29, 2026 08:48am", "Updated: 08:48am, December 29, 2026", "08:48am, December 29, 2026 PST", "02:30am, March 8, 2026", "01:30am, November 1, 2026"]) {
    assert.equal(tenney.parse(SAMPLES.tenney.replace("08:48am, December 29, 2026", bad)), null, `tenney time ${bad}`);
  }

  // Inch markers & positive integer min-max
  for (const bad of ["8 - 12", "8 - 12 cm", "8 - 12 ft", "8 - 12 '", "8 - 12 ′", "8 - 12 “", '8" - 12 in.', '8 ” - 12 "', "0 - 12 ”", "12 - 8 ”", "8.5 - 12 ”", "12 ”"]) {
    assert.equal(bolton.parse(SAMPLES.bolton.replace("8 - 12 ”", bad)), null, `range ${bad}`);
  }
});

test("fails closed on cannon __NEXT_DATA__, identity, duplicates, depth, and timestamps", () => {
  const cannon = source("cannon");
  const entry = { uri: "mountain-report", dateUpdated: "2026-12-29T15:56:02-05:00", title: "Mountain Reports", baseDepth: [{ min: 8, max: 18 }] };
  const payload = (entries: unknown[], page = "/print-mountain-report") => ({ page, props: { pageProps: { data: { mountainReportEntries: entries } } } });

  // Ignores unrelated entries and commented-out decoy scripts, accepts Z and fractional seconds
  assert.deepEqual(
    cannon.parse(`<!-- <script id="__NEXT_DATA__" type="application/json">{}</script> -->` +
      makeCannon(payload([{ uri: "summer-report", dateUpdated: "2026-07-01T10:00:00-04:00", baseDepth: [{ min: 1, max: 2 }] }, { ...entry, dateUpdated: "2026-12-29T20:56:02.25Z" }]))),
    { minIn: 8, maxIn: 18, observedAt: "2026-12-29T20:56:02.250Z", label: "Average base" },
  );

  assert.equal(cannon.parse(makeCannon(payload([entry]), "Wrong Title")), null);
  assert.equal(cannon.parse(makeCannon(payload([entry], "/other"))), null);
  assert.equal(cannon.parse(makeCannon(payload([entry, entry]))), null);
  assert.equal(cannon.parse(makeCannon(payload([{ ...entry, uri: "mountain-report-2" }]))), null);
  assert.equal(cannon.parse(SAMPLES.cannon.replace("</body>", '<script id="__NEXT_DATA__" type="application/json">{}</script></body>')), null);
  assert.equal(cannon.parse(SAMPLES.cannon.replace('type="application/json"', 'type="text/javascript"')), null);
  assert.equal(cannon.parse(SAMPLES.cannon.replace('type="application/json"', 'type="application/json" src="https://evil.example/x.json"')), null);
  assert.equal(cannon.parse("<html><head><title>Mountain Report - Cannon Mountain</title></head><body></body></html>"), null);
  assert.equal(cannon.parse(SAMPLES.cannon.replace('{"page":', "{bad")), null);

  for (const badDepth of [[], [{ min: 8, max: 18 }, { min: 8, max: 18 }], { min: 8, max: 18 }, [{ min: 0, max: 18 }], [{ min: 18, max: 8 }], [{ min: 8.5, max: 18 }], [{ min: "8", max: "18" }]]) {
    assert.equal(cannon.parse(makeCannon(payload([{ ...entry, baseDepth: badDepth }]))), null);
  }
  for (const badTime of [undefined, "", "2026-12-29T15:56:02", "2026-12-29T15:56:02-00:00", "2026-12-29T15:56:02+14:01", "2026-02-30T15:56:02-05:00"]) {
    assert.equal(cannon.parse(makeCannon(payload([{ ...entry, dateUpdated: badTime }]))), null, `cannon time ${String(badTime)}`);
  }
});

test("fails closed on bromley mismatch, identity, duplicates, depth, and timestamps", () => {
  const bromley = source("bromley");
  const ok = { title: "Snow Report", url: "https://bromley.com/snow-report", dateUpdated: "2026-12-29T17:19:29-05:00", baseDepth: [{ min: 16, max: 24 }] };
  const payload = (report: unknown, entry: unknown, page = "/[page]") => ({ page, props: { pageProps: { report, data: { entry } } } });

  // Equivalent instant expressed in Z matches -05:00
  assert.deepEqual(
    bromley.parse(makeBromley(payload(ok, { ...ok, dateUpdated: "2026-12-29T22:19:29Z" }))),
    { minIn: 16, maxIn: 24, observedAt: "2026-12-29T22:19:29.000Z", label: "Base" },
  );

  assert.equal(bromley.parse(makeBromley(payload(ok, { ...ok, baseDepth: [{ min: 16, max: 25 }] }))), null);
  assert.equal(bromley.parse(makeBromley(payload(ok, { ...ok, dateUpdated: "2026-12-29T17:20:29-05:00" }))), null);
  assert.equal(bromley.parse(makeBromley(payload({ ...ok, title: "Other" }, ok))), null);
  assert.equal(bromley.parse(makeBromley(payload(ok, { ...ok, url: "https://bromley.com/other" }))), null);
  assert.equal(bromley.parse(makeBromley(payload(ok, ok), "Wrong Title")), null);
  assert.equal(bromley.parse(makeBromley(payload(ok, ok, "/snow-report"))), null);
  assert.equal(bromley.parse(makeBromley(payload({ ...ok, dateUpdated: "2026-12-29T17:19:29" }, { ...ok, dateUpdated: "2026-12-29T17:19:29" }))), null);
  assert.equal(bromley.parse(SAMPLES.bromley.replace("</body>", '<script id="__NEXT_DATA__" type="application/json">{}</script></body>')), null);
});

test("rejects oversized bodies above MAX_BODY for all sources", () => {
  const pad = " ".repeat(1_000_001);
  assert.equal(source("bolton-valley").parse(SAMPLES.bolton + pad), null);
  assert.equal(source("tenney-mountain").parse(SAMPLES.tenney + pad), null);
  assert.equal(source("waterville-valley").parse(SAMPLES.waterville + pad), null);
  assert.equal(source("cannon").parse(SAMPLES.cannon + pad), null);
  assert.equal(source("bromley").parse(SAMPLES.bromley + pad), null);
});
