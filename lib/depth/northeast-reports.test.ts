import assert from "node:assert/strict";
import test from "node:test";
import { northeastReportSources } from "./northeast-reports";
import { MAX_BODY } from "./report-body";

const bySlug = (slug: string) => {
  const source = northeastReportSources.find((s) => s.slug === slug);
  assert.ok(source, `missing source ${slug}`);
  return source;
};
const page = (url: string, title: string, body: string, og = url) =>
  `<!doctype html><html><head><title>${title}</title><link rel="canonical" href="${url}"><meta property="og:url" content="${og}"></head><body>${body}</body></html>`;
const WINDHAM_URL = "https://www.windhammountainclub.com/mountain-report/";
const WINDHAM_TITLE = "Snow Report &ndash; Windham Mountain Club";
const windhamHtml = (t1 = "Updated December 29, 2026 - 6:02 PM EST", val = "46&quot;", t2 = t1, extra = "", title = WINDHAM_TITLE, og = WINDHAM_URL) =>
  page(WINDHAM_URL, title, `<section class="snow-dashboard"><p class="snow-dashboard__updated">${t1}</p><p class="snow-dashboard__card-title">Today</p><p class="snow-dashboard__card-label">Summit Depth</p><p class="snow-dashboard__card-value">52&quot;</p><p class="snow-dashboard__card-label">Base Depth</p><p class="snow-dashboard__card-value">${val}</p><p class="snow-dashboard__updated">${t2}</p>${extra}</section>`, og);
const BRETTON_URL = "https://www.brettonwoods.com/snow-trail-report/";
const BRETTON_TITLE = "Bretton Woods Snow &amp; Trail Report | Bretton Woods";
const brettonHtml = (upd = "Updated: 12/29 at 2pm", val = '6-18"', extra = "", heading = "Alpine Conditions", title = BRETTON_TITLE, og = BRETTON_URL) =>
  page(BRETTON_URL, title, `<h2 class="trail-reports__tab-heading">${heading}</h2><p class="trail-reports__updated body-small">${upd}</p><div>${"a".repeat(3100)}</div><div class="trail-reports__info-item-heading">Base Depth:</div><div class="trail-reports__info-item-value">${val}</div>${extra}<h2 class="trail-reports__tab-heading">Nordic Conditions</h2><p class="trail-reports__updated body-small">${upd}</p><div class="trail-reports__info-item-heading">Base Depth:</div><div class="trail-reports__info-item-value">2-4"</div>`, og);
const saddlebackJson = (patch: { id?: string; name?: string; sid?: string; level?: string; value?: unknown; unit?: string; ts?: string } = {}) =>
  JSON.stringify({ extra: true, data: { weather: { temp: 22 }, lifts: { rangeley: { id: "10350", name: "Rangeley" }, cupsuptic: { id: patch.id ?? "10349", name: patch.name ?? "Cupsuptic", status: "OPEN" } }, snow: { id: patch.sid ?? "887", altitudeLevel: patch.level ?? "LOW", snowLast24Hours: 2, snowTotalDepth: { value: patch.value ?? 15, unit: patch.unit ?? "INCH" }, lastModified: patch.ts ?? "2026-12-29T11:40:00.000-05:00" } } });
const jiminyJson = (patch: { lifts?: unknown[]; status?: string; min?: unknown; max?: unknown; ts?: string } = {}) =>
  JSON.stringify({ Extra: 1, Lifts: patch.lifts ?? [{ Name: "Berkshire Express", Status: "Open" }, { Name: "Cricket Triple" }, { Name: "Carpet" }], Report: { ResortStatus: patch.status ?? "Open", DepthMin: patch.min ?? 6, DepthMax: patch.max ?? 15, UpdatedOn: patch.ts ?? "2026-12-29T06:30:34.4647869", Unrelated: "x" } });
const overMax = " ".repeat(MAX_BODY + 1);

test("northeastReportSources exports unique identities", () => {
  assert.deepEqual(northeastReportSources.map((s) => s.slug), ["windham", "bretton-woods", "saddleback", "jiminy-peak"]);
  assert.equal(new Set(northeastReportSources.map((s) => s.slug)).size, northeastReportSources.length);
  assert.ok(northeastReportSources.every((s) => s.url.startsWith("https://")));
  assert.ok(bySlug("saddleback").feedUrl && bySlug("jiminy-peak").feedUrl);
});

test("windham accepts EST/EDT and rejects bad markup, duplicates, units, or timestamps", () => {
  const src = bySlug("windham");
  const baseCard = '<p class="snow-dashboard__card-label">Base Depth</p><p class="snow-dashboard__card-value">46&quot;</p>';
  assert.deepEqual(src.parse(windhamHtml()), { minIn: 46, maxIn: 46, observedAt: "2026-12-29T23:02:00.000Z", label: "Base" });
  assert.deepEqual(src.parse(windhamHtml("Updated April 15, 2026 - 6:02 PM EDT", "46 inches")), { minIn: 46, maxIn: 46, observedAt: "2026-04-15T22:02:00.000Z", label: "Base" });
  for (const bad of [
    windhamHtml(undefined, undefined, "Updated December 29, 2026 - 6:03 PM EST"),
    windhamHtml(undefined, undefined, undefined, '<p class="snow-dashboard__updated">Updated December 29, 2026 - 6:02 PM EST</p>'),
    windhamHtml(undefined, undefined, undefined, baseCard),
    page(WINDHAM_URL, WINDHAM_TITLE, `${baseCard}<p class="snow-dashboard__updated">Updated December 29, 2026 - 6:02 PM EST</p><p class="snow-dashboard__updated">Updated December 29, 2026 - 6:02 PM EST</p>`),
    windhamHtml("Updated December 29, 2026 - 6:02 PM EDT"),
    windhamHtml("Updated December 29, 2026 - 6:02 PM PST"),
    windhamHtml(undefined, "46 cm"), windhamHtml(undefined, "46"),
    windhamHtml(undefined, undefined, undefined, "", "Wrong"),
    windhamHtml(undefined, undefined, undefined, "", WINDHAM_TITLE, "https://example.com/"), overMax,
  ]) assert.equal(src.parse(bad), null);
});

test("bretton-woods scopes Alpine section, matches local ET date, and rejects mixed units", () => {
  const src = bySlug("bretton-woods"), dec29Et = new Date("2026-12-30T01:00:00Z");
  assert.deepEqual(src.parse(brettonHtml(), dec29Et), { minIn: 6, maxIn: 18, observedAt: "2026-12-29T19:00:00.000Z", label: "Base" });
  assert.deepEqual(src.parse(brettonHtml("Updated: 12/29 at 2:30pm"), dec29Et), { minIn: 6, maxIn: 18, observedAt: "2026-12-29T19:30:00.000Z", label: "Base" });
  assert.deepEqual(src.parse(brettonHtml("Updated: 4/15 at 2:30pm"), new Date("2026-04-15T20:00:00Z")), { minIn: 6, maxIn: 18, observedAt: "2026-04-15T18:30:00.000Z", label: "Base" });
  assert.equal(src.parse(brettonHtml()), null);
  assert.equal(src.parse(brettonHtml(), new Date("2026-12-30T05:30:00Z")), null);
  assert.equal(src.parse(brettonHtml("Updated: 11/1 at 1:30am"), new Date("2026-11-01T12:00:00Z")), null);
  for (const bad of [
    brettonHtml("Updated: 12/29 at 13pm"), brettonHtml(undefined, '6"-18in'), brettonHtml(undefined, '6in-18"'),
    brettonHtml(undefined, "6-18 cm"), brettonHtml(undefined, "6-18"), brettonHtml(undefined, '18-6"'),
    brettonHtml(undefined, undefined, undefined, "Nordic Conditions"),
    brettonHtml(undefined, undefined, '<h2 class="trail-reports__tab-heading">Alpine Conditions</h2>'),
    brettonHtml(undefined, undefined, '<div class="trail-reports__info-item-heading">Base Depth:</div><div class="trail-reports__info-item-value">6-18"</div>'),
    brettonHtml(undefined, undefined, undefined, undefined, "Wrong"),
    brettonHtml(undefined, undefined, undefined, undefined, BRETTON_TITLE, "https://example.com/"), overMax,
  ]) assert.equal(src.parse(bad, dec29Et), null);
});

test("saddleback and jiminy-peak validate markers, units, timestamps, and limits", () => {
  const sb = bySlug("saddleback"), jp = bySlug("jiminy-peak");
  assert.deepEqual(sb.parse(saddlebackJson()), { minIn: 15, maxIn: 15, observedAt: "2026-12-29T16:40:00.000Z", label: "Lower mountain" });
  assert.deepEqual(sb.parse(saddlebackJson({ ts: "2026-07-04T11:40:00.000-04:00" })), { minIn: 15, maxIn: 15, observedAt: "2026-07-04T15:40:00.000Z", label: "Lower mountain" });
  for (const bad of [{ id: "999" }, { name: "Other" }, { sid: "888" }, { level: "HIGH" }, { unit: "CM" }, { value: 0 }, { value: 15.5 }, { ts: "2026-12-29T11:40:00.000-04:00" }, { ts: "2026-07-04T11:40:00.000-05:00" }, { ts: "2026-12-29T16:40:00.000Z" }, { ts: "2026-02-29T11:40:00.000-05:00" }]) {
    assert.equal(sb.parse(saddlebackJson(bad)), null);
  }
  assert.equal(sb.parse("{"), null); assert.equal(sb.parse(overMax), null);
  assert.deepEqual(jp.parse(jiminyJson()), { minIn: 6, maxIn: 15, observedAt: "2026-12-29T05:00:00.000Z", label: "Base (date only)" });
  assert.deepEqual(jp.parse(jiminyJson({ ts: "2026-06-15T06:30:34.0" })), { minIn: 6, maxIn: 15, observedAt: "2026-06-15T04:00:00.000Z", label: "Base (date only)" });
  for (const bad of [{ lifts: [{ Name: "Berkshire Express" }] }, { lifts: [{ Name: "Berkshire Express" }, { Name: "Berkshire Express" }, { Name: "Cricket Triple" }] }, { status: "Closed" }, { min: 15, max: 6 }, { min: 0 }, { min: 6.5 }, { ts: "2026-12-29T06:30:34Z" }, { ts: "2026-12-29T06:30:34-05:00" }, { ts: "2026-12-29T06:30" }, { ts: "2026-12-29" }, { ts: "2026-02-29T06:30:00" }, { ts: "2026-12-29T25:00:00" }, { ts: "2026-12-29T06:60:00" }, { ts: "2026-12-29T06:30:60" }]) {
    assert.equal(jp.parse(jiminyJson(bad)), null);
  }
  assert.equal(jp.parse("{"), null); assert.equal(jp.parse(overMax), null);
});
