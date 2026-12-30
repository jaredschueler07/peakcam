import assert from "node:assert/strict";
import test from "node:test";
import { boyneSources } from "./boyne";
import { freshOfficialDepth } from "./public";

const bySlug = new Map(boyneSources.map((s) => [s.slug, s]));
const loc = (name: string, base: string, min: string, max: string, extra: object = {}) => ({
  name, baseLabel: "Base Depth", baseMinLabel: "Base Depth", baseMaxLabel: "Base Depth",
  base: { inches: base }, baseMin: { inches: min }, baseMax: { inches: max }, ...extra,
});
const feed = (name: string, locations: object[], extra: object = {}) =>
  JSON.stringify({
    name, units: "USC", updated: "2026-12-23T18:00:00Z", operations: { resortStatus: "Open" },
    currentConditions: { resortLocations: { location: locations } }, ...extra,
  });

const bigSkyHtml = (stations: object[]) =>
  `<script>self.__next_f.push(${JSON.stringify([1, `4:${JSON.stringify(["$", "$Lf", null, { stations }])}\n`])})</script>`;
const stake = (Name: string, DisplayName: string, snowDepth: number, updateDate: string) => ({
  Name, DisplayName, CurrentData: { updateDate, snowDepth },
});

test("exports reviewed ReportPal sources and Big Sky snow stakes", () => {
  assert.deepEqual(
    boyneSources.map((s) => [s.slug, s.url, s.feedUrl]),
    [
      ["cypress-mountain", "https://www.cypressmountain.com/mountain-report", "https://www.cypressmountain.com/api/reportpal?resortName=cy&useReportPal=true"],
      ["loon", "https://www.loonmtn.com/mountain-report", "https://www.loonmtn.com/api/reportpal?resortName=lm&useReportPal=true"],
      ["snoqualmie", "https://www.summitatsnoqualmie.com/mountain-report", "https://www.summitatsnoqualmie.com/api/reportpal?resortName=ss&useReportPal=true"],
      ["sugarloaf", "https://www.sugarloaf.com/mountain-report", "https://www.sugarloaf.com/api/reportpal?resortName=sl&useReportPal=true"],
      ["brighton", "https://www.brightonresort.com/conditions", "https://www.brightonresort.com/api/reportpal?resortName=br&useReportPal=true"],
      ["big-sky", "https://www.bigskyresort.com/current-conditions", "https://app-int-eus-bsr-snowdepth-dev.azurewebsites.net/"],
    ],
  );
});

test("Cypress uses only the mid-mountain base and verifies metric and imperial readings agree", () => {
  const src = bySlug.get("cypress-mountain")!;
  const reading = { inches: "76", centimeters: "193" };
  const mid = loc("Mid Mountain", "76", "76", "76", {base: reading, baseMin: reading, baseMax: reading});
  const parse = (...rows: object[]) => src.parse(feed("Cypress Mountain", [
    loc("Cypress Base", "0", "0", "0"), loc("Nordic", "44", "44", "44"), ...rows,
  ], { units: "Metric" }));
  assert.deepEqual(parse(mid), {minIn: 76, maxIn: 76, observedAt: "2026-12-23T18:00:00Z", label: "Mid-mountain"});
  assert.equal(parse(), null);
  assert.equal(parse(mid, mid), null);
  assert.equal(parse({ ...mid, base: { ...reading, centimeters: "76" } }), null);
  assert.equal(parse({ ...mid, baseMin: { inches: "76" } }), null);
  const swapped = { inches: "193", centimeters: "76" };
  assert.equal(parse({ ...mid, base: swapped, baseMin: swapped, baseMax: swapped }), null);
  assert.equal(src.parse(feed("Cypress Mountain", [mid])), null);
});

test("parses ReportPal ranges and Big Sky snow stakes without generic fallback", () => {
  const loon = bySlug.get("loon")!.parse(feed("Loon Mountain", [loc("Mountain", "12 - 24", "12", "24"), loc("Nordic", "0", "0", "0")]));
  assert.deepEqual(loon && [loon.minIn, loon.maxIn, loon.observedAt], [12, 24, "2026-12-23T18:00:00Z"]);
  assert.equal(loon!.label, "Mountain");
  const sq = bySlug.get("snoqualmie")!.parse(feed("Snoqualmie", [loc("Alpental", "37", "37", "37"), loc("Summit West", "38", "38", "38"), loc("Nordic", "0", "0", "0")]));
  assert.deepEqual(sq && [sq.minIn, sq.maxIn, sq.observedAt], [38, 38, "2026-12-23T18:00:00Z"]);
  assert.equal(sq!.label, "Summit West");
  const sl = bySlug.get("sugarloaf")!.parse(feed("Sugarloaf", [loc("Sugarloaf", "24", "24", "24")]));
  assert.deepEqual(sl && [sl.minIn, sl.maxIn, sl.observedAt], [24, 24, "2026-12-23T18:00:00Z"]);
  assert.equal(sl!.label, "Base");
  const brighton = bySlug.get("brighton")!;
  assert.equal(brighton.parse(feed("Brighton", [loc("Brighton", "45", "45", "45")]))?.minIn, 45);
  assert.equal(brighton.parse(feed("Mt. Brighton", [loc("Brighton", "45", "45", "45")])), null);
  const bs = bySlug.get("big-sky")!.parse(bigSkyHtml([
    stake("andesite", "Andesite", 24, "2026-12-23T11:00:00"),
    stake("bavaria", "Bavaria", 42, "2026-12-23T12:00:00"),
  ]));
  assert.deepEqual(bs, { minIn: 24, maxIn: 42, observedAt: "2026-12-23T18:00:00.000Z", label: "2 resort snow stakes" });
  assert.doesNotMatch(bs!.label, /\b(base|lower|mid|summit|peak|upper|ft|feet|elev|elevation)\b/i);
  assert.equal(bySlug.get("big-sky")!.parse(feed("Big Sky", [loc("Big Sky Resort", "35", "35", "35")])), null);
});

test("Brighton's blank status can accompany a dated, consistent base with open ski trails", () => {
  const src = bySlug.get("brighton")!;
  const updated = "2026-12-30T14:00:00Z";
  const resortwide = { numTrailsOpen: 70, numTrailsTotal: 76, numLiftsOpen: 0 };
  const base = loc("Brighton", "44", "44", "44");
  const report = (resortStatus: unknown, counts: unknown = resortwide, locations = [base], time = updated) =>
    feed("Brighton", [], {
      updated: time, operations: { resortStatus },
      currentConditions: { resortwide: counts, resortLocations: { location: locations } },
    });
  const expected = { minIn: 44, maxIn: 44, observedAt: updated, label: "Base" };
  for (const blank of ["", "  "]) assert.deepEqual(src.parse(report(blank)), expected);
  assert.deepEqual(src.parse(feed("Brighton", [base], { operations: {}, updated })), expected);
  const official_depth = { ...src.parse(report(""))!, url: src.url };
  assert.equal(freshOfficialDepth({ official_depth }, new Date("2027-01-01T02:00:01Z")), null);
  assert.equal(freshOfficialDepth({ official_depth }, new Date("2026-12-30T13:44:59Z")), null);

  for (const status of [" CLOSED ", "Not Open", "On Hold", "Unknown", 0, false, {}]) {
    assert.equal(src.parse(report(status)), null, String(status));
  }
  for (const counts of [null, {}, { numTrailsOpen: 1 }, ...[0, -1, 77, "70", 1.5].map(numTrailsOpen => ({ ...resortwide, numTrailsOpen }))]) {
    assert.equal(src.parse(report("", counts)), null, JSON.stringify(counts));
  }
  for (const rows of [
    [base, base], [loc("Brighton", "44", "40", "44")], [loc("Brighton", "44", "44", "")],
    [loc("Brighton", "44", "44", "44", { baseLabel: "Season Total" })],
    [loc("Brighton", "44", "44", "44", { snowUpdated: "2026-12-28T12:00:00Z" })],
  ]) assert.equal(src.parse(report("", resortwide, rows)), null);
  assert.equal(src.parse(report("", resortwide, [base], "2026-12-30T14:00:00")), null);
  assert.equal(bySlug.get("loon")!.parse(feed("Loon Mountain", [], {
    operations: { resortStatus: "" },
    currentConditions: { resortwide, resortLocations: { location: [loc("Mountain", "44", "44", "44")] } },
  })), null);
});

test("every Boyne parsed sample passes freshOfficialDepth at report time", () => {
  const samples: Array<[string, string]> = [
    ["loon", feed("Loon Mountain", [loc("Mountain", "12 - 24", "12", "24")])],
    ["snoqualmie", feed("Snoqualmie", [loc("Summit West", "38", "38", "38")])],
    ["sugarloaf", feed("Sugarloaf", [loc("Sugarloaf", "24", "24", "24")])],
    ["brighton", feed("Brighton", [loc("Brighton", "45", "45", "45")])],
    ["big-sky", bigSkyHtml([
      stake("andesite", "Andesite", 24, "2026-12-23T11:00:00"),
      stake("bavaria", "Bavaria", 42, "2026-12-23T12:00:00"),
    ])],
  ];
  for (const [slug, body] of samples) {
    const src = bySlug.get(slug)!;
    const parsed = src.parse(body);
    assert.ok(parsed, `${slug} failed to parse`);
    const fresh = freshOfficialDepth(
      { official_depth: { ...parsed, url: src.url } },
      new Date(parsed.observedAt),
    );
    assert.deepEqual(fresh, { ...parsed, url: src.url }, `${slug} failed freshOfficialDepth`);
  }
});

test("rejects wrong resort, units, station, labels, mismatches, placeholders, and bad times", () => {
  const loon = bySlug.get("loon")!, sq = bySlug.get("snoqualmie")!, sl = bySlug.get("sugarloaf")!;
  const bad: [typeof loon, string][] = [
    [loon, ""], [loon, "{bad"], [loon, " ".repeat(1_000_001)],
    [loon, feed("Big Sky", [loc("Mountain", "12 - 24", "12", "24")])],
    [loon, feed("Loon Mountain", [loc("Mountain", "12 - 24", "12", "24")], { units: "MET" })],
    [loon, feed("Loon Mountain", [loc("Mountain", "12 - 24", "12", "24")], { updated: "2026-12-23T18:00:00-05:00" })],
    [loon, feed("Loon Mountain", [loc("Mountain", "12 - 24", "12", "24")], { updated: "2026-02-30T18:00:00Z" })],
    [loon, feed("Loon Mountain", [loc("Mountain", "12 - 24", "12", "24")], { updated: null })],
    [loon, feed("Loon Mountain", [loc("Mountain", "12 - 24", "12", "24")], { operations: { resortStatus: "Closed" } })],
    [loon, feed("Loon Mountain", [loc("Mountain", "12 - 24", "12", "24")], { operations: { resortStatus: "Not Open" } })],
    [loon, feed("Loon Mountain", [loc("Mountain", "12 - 24", "12", "24"), loc("Mountain", "12 - 24", "12", "24")])],
    [loon, feed("Loon Mountain", [loc("Mountain", "12 - 24", "12", "24", { updated: "2026-12-23T17:00:00Z" })])],
    [loon, feed("Loon Mountain", [loc("Mountain", "12 - 24", "12", "24", { snowUpdated: "2026-12-23T17:00:00Z" })])],
    [loon, feed("Loon Mountain", [loc("Mountain", "12 - 24", "12", "24", { baseLabel: "Season Total" })])],
    [loon, feed("Loon Mountain", [loc("Mountain", "12 - 24", "12", "24", { baseMaxLabel: "Peak" })])],
    [loon, feed("Loon Mountain", [loc("Mountain", "24 - 12", "12", "24")])],
    [loon, feed("Loon Mountain", [loc("Mountain", "12", "12", "24")])],
    [loon, feed("Loon Mountain", [loc("Mountain", "12 - 20", "12", "24")])],
    [loon, feed("Loon Mountain", [loc("Mountain", "12 - 24", "24", "12")])],
    [loon, feed("Loon Mountain", [loc("Mountain", "12 - 24 - 30", "12", "30")])],
    [loon, feed("Loon Mountain", [loc("Mountain", "0", "0", "0")])],
    [loon, feed("Loon Mountain", [loc("Mountain", "--", "--", "--")])],
    [loon, feed("Loon Mountain", [loc("Mountain", "12", "12", "12", { base: { inches: 12 } })])],
    [loon, JSON.stringify([])],
    [loon, feed("Loon Mountain", [loc("Mountain", "12 - 24", "12", "24")], { currentConditions: { resortLocations: { location: {} } } })],
    [sq, feed("Snoqualmie", [loc("Alpental", "37", "37", "37")])],
    [sl, feed("Loon Mountain", [loc("Sugarloaf", "24", "24", "24")])],
    [sl, feed("Sugarloaf", [loc("Sugarloaf", "24", "24", "24")], { operations: { resortStatus: "Closed" } })],
    [sl, feed("Sugarloaf", [loc("Sugarloaf", "24", "24", "24")], { operations: { resortStatus: "Not Open" } })],
    [sl, feed("Sugarloaf", [loc("Other", "24", "24", "24")])],
    [sl, feed("Sugarloaf", [loc("Sugarloaf", "0", "0", "0")])],
  ];
  for (const [src, body] of bad) assert.equal(src.parse(body), null, body.slice(0, 120));
});
