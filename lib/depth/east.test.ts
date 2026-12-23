import assert from "node:assert/strict";
import { test } from "node:test";
import { eastSources } from "./east";

const get = (slug: string) => {
  const source = eastSources.find((s) => s.slug === slug);
  assert.ok(source, `missing ${slug}`);
  return source;
};

const propMaps = (o: { title?: string; wrap?: string; upd?: string[]; sec?: string; base?: string; extra?: string; cond?: boolean } = {}) =>
  `<html><head><title>${o.title ?? "Camelback Mountain - Snow Report"}</title></head><body><div class="${o.wrap ?? "SnowReport"}">` +
  `${(o.upd ?? ['<dl class="update-info"><dd>Updated: </dd><dd> 07:04am, December 23, 2026</dd></dl>']).join("")}` +
  `${o.cond === false ? "" : `<section class="SnowReport-section SnowReport-section--conditions"><h2 class="SnowReport-section-title"><span>${o.sec ?? "Conditions"}</span></h2><dl class="SnowReport-measure"><dt>Base Depth</dt><dd>${o.base ?? "12 - 24 in."}</dd></dl><dl class="SnowReport-measure"><dt>Open Lifts</dt><dd>0 Lifts</dd></dl></section>`}` +
  `${o.extra ?? ""}</div></body></html>`;

const sugarPage = (o: { title?: string; label?: string; val?: string; upd?: string; hasUpd?: boolean; hasRow?: boolean; extraRow?: string; extraTbl?: string; pre?: string } = {}) =>
  `<html><head><title>${o.title ?? "Sugar Mountain Resort &#8211; North Carolina"}</title></head><body>${o.pre ?? ""}` +
  `<table class='smrwxtable'><tr><td>12/23/26 11:19am</td></tr></table><table class='smrcctable'>` +
  `${o.hasRow === false ? "" : `<tr><td class='smrcctd'>${o.label ?? "AVERAGE<br />DEPTH"}</td><td class='smrcctd'>${o.val ?? "28&#8243; &#8211; 58&#8243;"}</td></tr>`}` +
  `${o.extraRow ?? ""}${o.hasUpd === false ? "" : `<tr><tr><td class='smrcctdupdated' colspan='2'>${o.upd ?? "Wednesday, December 23, 2026 7:05am"}</td></tr><tr>`}</table>${o.extraTbl ?? ""}</body></html>`;

const belle = (o: { title?: string; body?: string } = {}) =>
  `<html><head><title>${o.title ?? "Snow Report | Belleayre Mountain | Catskill Park, New York"}</title></head><body>` +
  `${o.body ?? "<div>Ski day 14 | 1:11 PM , December 23, 2026</div><div>6-24 in Base Depth</div><div>Base Depth:6-24 in</div>"}</body></html>`;

test("eastSources exposes exact official HTTPS URLs without Loon", () => {
  assert.deepEqual(eastSources.map((s) => [s.slug, s.url]), [
    ["camelback", "https://conditions.camelbackresort.com/conditions/"],
    ["sugar-mountain", "https://skisugar.com/"],
    ["jay-peak", "https://digital.jaypeakresort.com/conditions/snow-report/printable-report/"],
    ["belleayre", "https://www.belleayre.com/mountain/conditions/"],
  ]);
});

test("camelback parses base range and DST timestamps, rejects invalid/ambiguous inputs", () => {
  const cb = get("camelback");
  assert.deepEqual(cb.parse(propMaps()), { minIn: 12, maxIn: 24, observedAt: "2026-12-23T12:04:00.000Z", label: "Base" });
  assert.equal(cb.parse(propMaps({ upd: ['<dl class="update-info"><dd>Updated: 07:04am, July 4, 2026</dd></dl>'] }))?.observedAt, "2026-07-04T11:04:00.000Z");
  assert.equal(cb.parse(propMaps({ upd: ['<dl class="update-info"><dd>01:30am, November 1, 2026 EDT</dd></dl>'] }))?.observedAt, "2026-11-01T05:30:00.000Z");
  assert.equal(cb.parse(propMaps({ upd: ['<dl class="update-info"><dd>01:30am, November 1, 2026 EST</dd></dl>'] }))?.observedAt, "2026-11-01T06:30:00.000Z");
  for (const b of [" in.", "", "Closed", "0 - 0 in.", "0 - 12 in.", "24 - 12 in.", "18 in.", "12 - 24", "12 - 24 cm", "1 - 2 ft"]) assert.equal(cb.parse(propMaps({ base: b })), null, b);
  for (const u of ["", "Updated: ", "07:04am, December 23", "07:04am, February 30, 2026", "02:30am, March 8, 2026", "01:30am, November 1, 2026", "07:04am, December 23, 2026 EDT"]) assert.equal(cb.parse(propMaps({ upd: [`<dl class="update-info"><dd>${u}</dd></dl>`] })), null, u);
  assert.equal(cb.parse(propMaps({ title: "Jay Peak - Snow Report" })), null);
  assert.equal(cb.parse(propMaps({ wrap: "wrapper" })), null);
  assert.equal(cb.parse(propMaps({ cond: false })), null);
  assert.equal(cb.parse(propMaps({ sec: "Snow Fall" })), null);
  assert.equal(cb.parse(propMaps({ upd: ['<dl class="update-info"><dd>07:04am, December 23, 2026</dd></dl>', '<dl class="update-info"><dd>08:04am, December 23, 2026</dd></dl>'] })), null);
  assert.equal(cb.parse(propMaps({ extra: '<section class="SnowReport-section"><dl class="SnowReport-measure"><dt>Base Depth</dt><dd>20 - 30 in.</dd></dl></section>' })), null);
  assert.equal(cb.parse(`<!-- ${propMaps()} --><html><head><title>Other</title></head></html>`), null);
  assert.equal(cb.parse(`<html><head><title>Camelback Mountain - Snow Report</title></head><body><script>${propMaps()}</script></body></html>`), null);
  assert.equal(cb.parse(propMaps() + " ".repeat(1_000_001)), null);
});

test("sugar-mountain parses smrcctable and rejects wrong/ambiguous markup", () => {
  const sm = get("sugar-mountain");
  assert.deepEqual(sm.parse(sugarPage()), { minIn: 28, maxIn: 58, observedAt: "2026-12-23T12:05:00.000Z", label: "Average Depth" });
  assert.equal(sm.parse(sugarPage({ pre: `<!-- <table class='smrcctable'><tr><td>AVERAGE DEPTH</td><td>1&quot; - 2&quot;</td></tr></table> -->` }))?.minIn, 28);
  assert.equal(sm.parse(sugarPage({ title: "Beech Mountain Resort" })), null);
  assert.equal(sm.parse(sugarPage({ hasUpd: false })), null);
  assert.equal(sm.parse(sugarPage({ hasRow: false })), null);
  assert.equal(sm.parse(sugarPage({ upd: "December 23 7:05am" })), null);
  for (const val of ["0&#8243; &#8211; 0&#8243;", "0&#8243; &#8211; 28&#8243;", "28&#8243;", "28 &#8211; 58", "28 - 58", "28 cm - 58 cm", "58&#8243; &#8211; 28&#8243;", "Closed"]) assert.equal(sm.parse(sugarPage({ val })), null, val);
  for (const extraRow of ["<tr><td>AVERAGE<br />DEPTH</td><td>10&#8243; &#8211; 20&#8243;</td></tr>", "<tr><td>BASE DEPTH</td><td>10&#8243; &#8211; 20&#8243;</td></tr>", "<tr><td>AVERAGE DEPTH</td><td>10 - 20 in.</td><td>note</td></tr>", "<tr><td class='smrcctdupdated'>Wednesday, December 23, 2026 8:00am</td></tr>"]) assert.equal(sm.parse(sugarPage({ extraRow })), null, extraRow);
  assert.equal(sm.parse(sugarPage({ extraTbl: "<table class='smrcctable'></table>" })), null);
});

test("jay-peak resolves yearless dates only on matching NY fetch day and not future", () => {
  const [jay, cb] = ["jay-peak", "camelback"].map(get);
  const base = { title: "Jay Peak - Printable Report", wrap: "SnowReport SnowReport--print", base: "12 - 36 &quot;" };
  const sample = propMaps({ ...base, upd: ['<dl class="update-info clearfix"><dd>Wednesday December 23 at 9:03 AM</dd></dl>'] });
  const want = { minIn: 12, maxIn: 36, observedAt: "2026-12-23T14:03:00.000Z", label: "Base" };
  assert.equal(jay.parse(sample), null);
  assert.equal(jay.parse(sample, new Date(NaN)), null);
  for (const iso of ["2026-12-23T14:03:00.000Z", "2026-12-23T15:00:00.000Z", "2026-12-24T04:59:59.000Z"]) assert.deepEqual(jay.parse(sample, new Date(iso)), want, iso);
  for (const iso of ["2026-12-23T14:02:59.000Z", "2026-12-24T05:00:00.000Z", "2025-12-23T15:00:00.000Z", "2027-12-23T15:00:00.000Z"]) assert.equal(jay.parse(sample, new Date(iso)), null, iso);
  const nye = propMaps({ ...base, upd: ['<dl class="update-info clearfix"><dd>Thursday December 31 at 9:03 AM</dd></dl>'] });
  assert.deepEqual(jay.parse(nye, new Date("2027-01-01T04:59:59.000Z")), { minIn: 12, maxIn: 36, observedAt: "2026-12-31T14:03:00.000Z", label: "Base" });
  for (const iso of ["2027-01-01T05:00:00.000Z", "2026-01-01T15:00:00.000Z"]) assert.equal(jay.parse(nye, new Date(iso)), null, iso);
  for (const [u, iso] of [["Tuesday December 23 at 9:03 AM", "2026-12-23T15:00:00.000Z"], ["Wed December 23 at 9:03 AM", "2026-12-23T15:00:00.000Z"], ["Wednesday Dec 23 at 9:03 AM", "2026-12-23T15:00:00.000Z"], ["Wednesday, December 23 at 9:03 AM", "2026-12-23T15:00:00.000Z"], ["Sunday November 1 at 1:30 AM", "2026-11-01T12:00:00.000Z"]]) assert.equal(jay.parse(propMaps({ ...base, upd: [`<dl class="update-info clearfix"><dd>${u}</dd></dl>`] }), new Date(iso)), null, u);
  assert.equal(cb.parse(propMaps({ upd: ['<dl class="update-info"><dd>Wednesday December 23 at 9:03 AM</dd></dl>'] }), new Date("2026-12-23T15:00:00.000Z")), null);
  assert.deepEqual(jay.parse(propMaps({ ...base, upd: ['<dl class="update-info clearfix"><dd>Wednesday December 23, 2026 at 9:03 AM</dd></dl>'] })), want);
  assert.equal(jay.parse(propMaps({ ...base, title: "Camelback Mountain - Snow Report", upd: ['<dl class="update-info clearfix"><dd>Wednesday December 23, 2026 at 9:03 AM</dd></dl>'] })), null);
  assert.equal(jay.parse(propMaps({ ...base, base: "12 - 36", upd: ['<dl class="update-info clearfix"><dd>Wednesday December 23, 2026 at 9:03 AM</dd></dl>'] })), null);
});

test("belleayre extracts verified inline report and rejects conflicts, alternatives, and bad dates", () => {
  const bl = get("belleayre");
  const want = { minIn: 6, maxIn: 24, observedAt: "2026-12-23T18:11:00.000Z", label: "Base" };
  const d = "Ski day 14 | 1:11 PM , December 23, 2026";
  assert.deepEqual(bl.parse(belle()), want);
  for (const body of [`${d} 6-24 in Base Depth`, `${d} Base Depth:6-24 inches`, `${d} 6-24 in. Base Depth Base Depth: 6-24 inches`]) assert.deepEqual(bl.parse(belle({ body })), want, body);
  for (const title of ["Snow Report | Hunter Mountain | Catskill Park, New York", "Belleayre Mountain | Lift Tickets"]) assert.equal(bl.parse(belle({ title })), null, title);
  for (const body of [
    `${d} 6-24 in Base Depth Base Depth:8-24 in`, `${d} 6-24 in Base Depth 8-24 in Base Depth`, `${d} 6-24 in Base Depth Base Depth: 6-24 cm`, `${d} 6-24 in Base Depth Base Depth: Closed`,
    `${d} 0-24 in Base Depth`, `${d} 24-6 in Base Depth`, `${d} 6-24 Base Depth`, `${d} 6-24 cm Base Depth`, `${d} 18 in Base Depth`, `${d} Summit Depth: 6-24 in`, `${d} Upper Base Depth: 6-24 in`,
    `${d} ${"x".repeat(65)}16-24 in Base Depth`, `Ski day 14 | 1:11 PM , December 23 6-24 in Base Depth`, `December 23, 2026 6-24 in Base Depth`,
    `Ski day 14 | 1:11 PM , February 30, 2026 6-24 in Base Depth`, `Ski day 14 | 1:11 PM , December 23, 2026 EDT 6-24 in Base Depth`,
    `${d} Ski day 15 | 8:00 AM , December 24, 2026 6-24 in Base Depth`, `<script>${d} 6-24 in Base Depth</script>`, `<!-- ${d} 6-24 in Base Depth -->`,
  ]) assert.equal(bl.parse(belle({ body })), null, body.slice(0, 60));
  assert.equal(bl.parse(`<html><head><title>Snow Report | Belleayre Mountain</title>${d} 6-24 in Base Depth</head><body></body></html>`), null);
  assert.equal(bl.parse(belle() + " ".repeat(1_000_001)), null);
});

test("rejects unrelated pages, non-string junk, and handles pathological HTML quickly", () => {
  const [cb, sm, jay] = ["camelback", "sugar-mountain", "jay-peak"].map(get);
  const loonLike = `<html><head><title>Loon Mountain Snow Report</title></head><body><div class="SnowReport"><dl class="update-info"><dd>December 23, 2026 at 8:00 AM</dd></dl><section class="SnowReport-section"><h2 class="SnowReport-section-title">Conditions</h2><dl class="SnowReport-measure"><dt>Base Depth</dt><dd>18 - 30 in.</dd></dl></section></div></body></html>`;
  for (const s of eastSources) {
    assert.equal(s.parse(loonLike), null, `${s.slug} loon`);
    for (const junk of ["", null, undefined, 42, {}]) assert.equal(s.parse(junk as string), null, `${s.slug} junk`);
  }
  const cases: Array<[string, () => unknown]> = [
    ["cb script attrs", () => cb.parse("<html><head><title>Camelback</title></head><body>" + "<script ".repeat(20_000))],
    ["cb style attrs", () => cb.parse("<html><head><title>Camelback</title></head><body>" + "<style ".repeat(20_000))],
    ["cb unclosed sections", () => cb.parse('<html><head><title>Camelback</title></head><body><div class="SnowReport"><dl class="update-info"><dd>07:04am, December 23, 2026</dd></dl>' + '<section class="SnowReport-section">'.repeat(5_000))],
    ["sugar unclosed tables", () => sm.parse("<html><head><title>Sugar Mountain</title></head><body>" + "<table class='smrcctable'>".repeat(5_000))],
    ["sugar unclosed tds", () => sm.parse("<html><head><title>Sugar Mountain</title></head><body><table class='smrcctable'>" + "<td>".repeat(10_000) + "</table>")],
    ["jay unclosed measures", () => jay.parse('<html><head><title>Jay Peak</title></head><body><div class="SnowReport"><dl class="update-info"><dd>December 23, 2026 9:03 AM</dd></dl>' + '<dl class="SnowReport-measure">'.repeat(5_000))],
    ["belleayre unclosed body", () => get("belleayre").parse("<html><head><title>Snow Report | Belleayre Mountain</title></head>" + "<body>".repeat(5_000))],
  ];
  for (const [name, fn] of cases) {
    const start = performance.now();
    assert.equal(fn(), null, name);
    assert.ok(performance.now() - start < 200, `${name} took too long`);
  }
});
