import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { westSources } from "./west";

const src = (slug: string) => { const f = westSources.find((s) => s.slug === slug); assert.ok(f, slug); return f; };
const PRIMARY = "d23b232c-529b-4408-9a10-602ab79c548a", NORDIC = "b834f870-b754-4c97-8518-46ca350d9ae7";
const bachRow = (o: Record<string, unknown> = {}) => ({
  id: "1", name: "Snow Report 2026-12-23 07:00:00", date: "2026-12-23 07:00:00", location: { uuid: PRIMARY, name: "Primary" },
  report: "<p>Food at Pine Marten Lodge and the Nordic Center.</p>", base_depth: 38, unit_of_measurement: "in",
  author: { name: "Marshall", image: "https://cms.mtbachelor.com/img/a.jpg" }, created: Date.parse("2026-12-23T14:42:57Z") / 1000, updated: Date.parse("2026-12-23T14:42:57Z") / 1000, ...o,
});
const nordic = (o: Record<string, unknown> = {}) => bachRow({ id: "2", name: "Snow Report 2026-12-23 07:30:00", date: "2026-12-23 07:30:00", location: { uuid: NORDIC, name: "Nordic" }, base_depth: 52, ...o });
const page = (title: string, canon: string | null, body: string) => `<html><head>${title ? `<title>${title}</title>` : ""}${canon ? `<link rel="canonical" href="${canon}" />` : ""}</head><body>${body}</body></html>`;
const baker = (o: { title?: string; canon?: string | null; date?: string; up?: string; hm?: string; met?: string; sec?: string; tail?: string } = {}) =>
  page(o.title ?? "Snow Report - Mt. Baker Ski Area", o.canon === null ? null : (o.canon ?? "https://www.mtbaker.us/snow-report/"), `<h1>Snow Report</h1><p>${o.date ?? "December 23, 2026"}</p><p>Last Updated ${o.up ?? "7:52 AM"}</p>${o.sec ?? "SNOWBASE"} ${o.hm ?? 'HEATHER MEADOWS 60<span class="units">&Prime;</span>'} ${o.met ?? '152<span class="units">cm</span>'} 85<span class="units">&Prime;</span> 216<span class="units">cm</span> PAN DOME ${o.tail ?? ""}`);
const wolf = (o: { title?: string; canon?: string | null; up?: string; row?: string; pre?: string; post?: string } = {}) =>
  page(o.title ?? "Wolf Creek Snow Report - Wolf Creek Ski Area - Colorado", o.canon === null ? null : (o.canon ?? "https://wolfcreekski.com/wcs-snow-report/"), `${o.pre ?? '<svg><title>angle-down</title></svg><div>48" midway depth</div>'}<h4>Updated:&nbsp;${o.up ?? "Dec 23, 2026 - 07:12"}</h4><div>Summit&nbsp;Snow Depth 56"</div>${o.row ?? '<div>Midway Snow Depth <span>48</span>"</div>'}<div>Latest Storm 10"</div>${o.post ?? ""}`);
const rose = (o: { title?: string; canon?: string | null; up?: string; base?: string; body?: string; post?: string } = {}) =>
  page(o.title ?? "Mt. Rose Ski Tahoe - Snow Report &amp; Mountain Conditions", o.canon === null ? null : (o.canon ?? "https://skirose.com/snow-report/"), `<div>34-46&quot; Base Depth Updated: December 23, 2026 7:10 am</div>${o.body ?? `<div><strong>Last Update:</strong> ${o.up ?? "December 23, 2026 7:10 am"}</div><div>Conditions – New Snow 14-17&quot; Storm Total ${o.base ?? "34-46&quot; Base Depth"} 90-112&quot; Season Total</div>${o.post ?? "<div>Grooming Report</div>"}`}`);

describe("westSources metadata", () => {
  it("exports the official HTTPS sources", () => {
    assert.deepEqual(westSources.map((s) => s.slug), ["mt-bachelor", "boreal", "snowbird", "copper-mountain", "eldora", "mt-baker", "wolf-creek", "mt-rose"]);
    assert.equal(src("mt-bachelor").url, "https://www.mtbachelor.com/the-mountain/mountain-report/");
    assert.equal(src("mt-bachelor").feedUrl, "https://api.mtbachelor.com/api/v1/dor/drupal/snow-reports?sort=date&direction=desc");
    assert.equal(src("mt-baker").url, "https://www.mtbaker.us/snow-report/");
    assert.equal(src("wolf-creek").url, "https://wolfcreekski.com/wcs-snow-report/");
    assert.equal(src("mt-rose").url, "https://skirose.com/snow-report/");
  });
});
describe("mt-bachelor", () => {
  const s = src("mt-bachelor");
  it("picks latest Primary Alpine row, ignores Nordic and edit time, allows Nordic Center in prose", () => {
    const old = bachRow({ date: "2026-12-19 07:00:00", name: "Snow Report 2026-12-19 07:00:00", base_depth: 29, created: Date.parse("2026-12-19T14:43:00Z") / 1000, updated: Date.parse("2026-12-24T15:00:00Z") / 1000 });
    assert.deepEqual(s.parse(JSON.stringify([nordic(), old, bachRow()])), { minIn: 38, maxIn: 38, observedAt: "2026-12-23T15:00:00.000Z", label: "Base (Alpine)" });
    assert.equal(s.parse(JSON.stringify([bachRow({ date: "2026-04-15 07:00:00", name: "Snow Report 2026-04-15 07:00:00", created: Date.parse("2026-04-15T13:50:00Z") / 1000 })]))?.observedAt, "2026-04-15T14:00:00.000Z");
    assert.equal(s.parse(JSON.stringify([bachRow({ created: undefined }), bachRow({ id: "9", created: undefined })]))?.minIn, 38);
  });
  it("fails closed on Nordic/Summit, bad unit, drift, DST, invalid depth, ties, and corrupt rows", () => {
    const bad = [
      [nordic()], [bachRow({ location: { uuid: PRIMARY, name: "Nordic" } })], [bachRow({ location: { uuid: PRIMARY, name: "Summit" } })],
      [bachRow({ location: { uuid: "11111111-1111-4111-8111-111111111111", name: "Primary" } })],
      [bachRow({ name: "Nordic Snow Report 2026-12-23 07:00:00" })], [bachRow({ name: "Summit Snow Report 2026-12-23 07:00:00" })],
      [bachRow({ name: "Snow Report 2026-12-22 07:00:00" })], [bachRow({ unit_of_measurement: "cm" })],
      [bachRow({ author: { name: "Patrol", image: "https://evil.example/a.jpg" } })], [bachRow({ created: Date.parse("2025-12-23T14:43:00Z") / 1000 })],
      [bachRow({ date: "2026-03-08 02:30:00", name: "Snow Report 2026-03-08 02:30:00", created: undefined })],
      [bachRow({ date: "2026-11-01 01:30:00", name: "Snow Report 2026-11-01 01:30:00", created: undefined })],
      [bachRow({ date: "2026-02-29 07:00:00", name: "Snow Report 2026-02-29 07:00:00" }), bachRow({ date: "2026-12-22 07:00:00", name: "Snow Report 2026-12-22 07:00:00" })],
      [bachRow({ base_depth: 0 }), bachRow({ date: "2026-12-22 07:00:00", name: "Snow Report 2026-12-22 07:00:00", created: Date.parse("2026-12-22T14:50:00Z") / 1000 })],
      [bachRow({ base_depth: "38" })], [bachRow({ base_depth: 38 }), bachRow({ id: "9", base_depth: 40 })], [bachRow({ created: "bad" })],
    ];
    for (const rows of bad) assert.equal(s.parse(JSON.stringify(rows)), null);
    for (const raw of ["{", "{}", "[]", "", " ".repeat(2_000_001)]) assert.equal(s.parse(raw), null);
  });
});
describe("mt-baker", () => {
  const s = src("mt-baker");
  it("parses Heather Meadows with DST and optional canonical/metric", () => {
    assert.deepEqual(s.parse(baker({ tail: "<div>Area Closed</div>" })), { minIn: 60, maxIn: 60, observedAt: "2026-12-23T15:52:00.000Z", label: "Heather Meadows" });
    assert.equal(s.parse(baker({ canon: null, met: "" }))?.minIn, 60);
    assert.equal(s.parse(baker({ date: "July 4, 2026", up: "7:52 AM" }))?.observedAt, "2026-07-04T14:52:00.000Z");
    assert.equal(s.parse(baker({ date: "November 1, 2026", up: "1:30 AM PDT" }))?.observedAt, "2026-11-01T08:30:00.000Z");
    assert.equal(s.parse(baker({ date: "November 1, 2026", up: "1:30 AM PST" }))?.observedAt, "2026-11-01T09:30:00.000Z");
  });
  it("fails closed on mismatch, units, zeroes, spoofs, duplicates, and bad dates", () => {
    const spoof = `<html><head><title>Snow Report - Mt. Baker Ski Area</title></head><body><script>${baker({ canon: null })}</script><!-- ${baker({ canon: null })} --></body></html>`;
    const cases = [
      baker({ met: '216<span class="units">cm</span>' }), baker({ met: '0<span class="units">cm</span>' }),
      baker({ hm: 'HEATHER MEADOWS 60<span class="units">&prime;</span>', met: "" }), baker({ hm: 'HEATHER MEADOWS 152<span class="units">cm</span>', met: "" }),
      baker({ hm: 'HEATHER MEADOWS 0<span class="units">&Prime;</span>', met: '0<span class="units">cm</span>' }), baker({ hm: "HEATHER MEADOWS Closed", met: "" }),
      baker({ hm: '60<span class="units">&Prime;</span>' }), baker({ canon: "https://evil.example/snow-report/" }),
      baker({ title: "", canon: null }), baker({ date: "December 23" }), baker({ date: "February 29, 2026" }),
      baker({ up: "7:52 AM PDT" }), baker({ date: "November 1, 2026", up: "1:30 AM" }),
      baker({ tail: "<p>SNOWBASE</p>" }), baker({ title: "", canon: null, tail: "<svg><title>Mt. Baker</title></svg>" }), spoof, "x".repeat(2_000_001),
    ];
    for (const html of cases) assert.equal(s.parse(html), null);
  });
});
describe("wolf-creek", () => {
  const s = src("wolf-creek");
  it("normalizes 24h and 12h Mountain Time stamps and extracts Midway", () => {
    assert.deepEqual(s.parse(wolf()), { minIn: 48, maxIn: 48, observedAt: "2026-12-23T14:12:00.000Z", label: "Midway" });
    assert.equal(s.parse(wolf({ up: "Dec 23, 2026 - 14:30" }))?.observedAt, "2026-12-23T21:30:00.000Z");
    assert.equal(s.parse(wolf({ up: "Dec 23, 2026 - 00:15" }))?.observedAt, "2026-12-23T07:15:00.000Z");
    assert.equal(s.parse(wolf({ up: "Dec 23, 2026 - 12:15" }))?.observedAt, "2026-12-23T19:15:00.000Z");
    assert.equal(s.parse(wolf({ up: "Dec 23, 2026 - 7:12 AM MST" }))?.observedAt, "2026-12-23T14:12:00.000Z");
    assert.equal(s.parse(wolf({ up: "June 15, 2026 - 07:12" }))?.observedAt, "2026-06-15T13:12:00.000Z");
  });
  it("fails closed on ticker-only, bad units, zeroes, DST, wrong resort, and duplicates", () => {
    const cases = [
      page("Wolf Creek Snow Report", "https://wolfcreekski.com/wcs-snow-report/", '<div>48" midway depth</div>'),
      wolf({ row: "" }), wolf({ row: '<div>Base Snow Depth 48"</div>' }), wolf({ row: '<div>Midway Snow Depth 0"</div>' }),
      wolf({ row: "<div>Midway Snow Depth 48</div>" }), wolf({ row: "<div>Midway Snow Depth 48′</div>" }), wolf({ row: "<div>Midway Snow Depth 122 cm</div>" }),
      wolf({ up: "Dec 23, 2026 - 07:12 MDT" }), wolf({ up: "Dec 23, 2026 - 24:00" }), wolf({ up: "Dec 23 - 07:12" }), wolf({ up: "Mar 8, 2026 - 02:30" }),
      wolf({ up: "Nov 1, 2026 - 01:30" }), wolf({ canon: "https://evil.example/wcs-snow-report/" }),
      wolf({ post: '<h4>Updated: Dec 23, 2026 - 07:12</h4><div>Midway Snow Depth 48"</div>' }), "x".repeat(2_000_001),
    ];
    for (const html of cases) assert.equal(s.parse(html), null);
  });
});
describe("mt-rose", () => {
  const s = src("mt-rose");
  it("parses Base Depth range/single from Conditions and checks Pacific DST", () => {
    assert.deepEqual(s.parse(rose()), { minIn: 34, maxIn: 46, observedAt: "2026-12-23T15:10:00.000Z", label: "Base" });
    assert.deepEqual(s.parse(rose({ base: '42&quot; Base Depth' })), { minIn: 42, maxIn: 42, observedAt: "2026-12-23T15:10:00.000Z", label: "Base" });
    assert.equal(s.parse(rose({ base: "34&#8211;46&quot; Base Depth" }))?.maxIn, 46);
    assert.equal(s.parse(rose({ base: "34 to 46 in Base Depth" }))?.minIn, 34);
    assert.equal(s.parse(rose({ up: "July 1, 2026 7:10 am" }))?.observedAt, "2026-07-01T14:10:00.000Z");
  });
  it("fails closed on bad ranges, nav-only, missing card, wrong resort, bad dates, and duplicates", () => {
    const cases = [
      rose({ base: "46-34&quot; Base Depth" }), rose({ base: "0&quot; Base Depth" }), rose({ base: "0-12&quot; Base Depth" }),
      rose({ base: "&#8211; Base Depth" }), rose({ base: "34-46 Base Depth" }), rose({ base: "34-46 cm Base Depth" }),
      rose({ base: "3-4&prime; Base Depth" }), rose({ base: "" }), rose({ body: "" }),
      rose({ up: "December 23, 2026 7:10 am PDT" }), rose({ up: "December 23 7:10 am" }), rose({ up: "December 23, 2026 13:10 am" }),
      rose({ canon: "https://evil.example/snow-report/" }), rose({ post: "<div>34-46&quot; Base Depth</div>" }),
      rose({ post: "<div>Conditions Storm Total 34-46&quot; Base Depth</div>" }), "x".repeat(2_000_001),
    ];
    for (const html of cases) assert.equal(s.parse(html), null);
  });
});

describe("DOR primary measuring locations", () => {
  for (const [slug, domain, uuid, hour] of [
    ["boreal", "rideboreal.com", "c39dce9e-f885-46fd-b905-48afe0c34308", "15"],
    ["snowbird", "snowbird.com", "6aecc5ce-a27a-4ff6-9780-8a2f6d9dc9d0", "14"],
    ["copper-mountain", "coppercolorado.com", "790d9d98-8f25-4ed7-a231-408e4a0eeeff", "14"],
    ["eldora", "eldora.com", "4e83fa50-f14e-4235-b3a4-9684034f43be", "14"],
  ]) it(slug + " uses its own site, local time and primary location", () => {
    const source = src(slug);
    assert.equal(new URL(source.url).hostname, "www." + domain);
    assert.equal(new URL(source.feedUrl!).hostname, "api." + domain);
    const row = bachRow({ location: { uuid, name: "Primary" }, author: { image: "https://cms." + domain + "/a.png" } });
    const read = (input: unknown) => source.parse(JSON.stringify([input]));
    assert.equal(read(row)?.observedAt, "2026-12-23T" + hour + ":00:00.000Z");
    assert.equal(read({ ...row, location: { name: "Primary" } }), null);
    assert.equal(read({ ...row, location: { uuid: PRIMARY, name: "Primary" } }), null);
    assert.equal(read({ ...row, author: { image: "https://" + domain + ".invalid/image" } }), null);
    assert.equal(read({ ...row, unit_of_measurement: "cm" }), null);
  });
});
