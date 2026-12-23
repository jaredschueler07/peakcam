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

test("exports Loon and Snoqualmie reportpal sources plus Big Sky snow stake source", () => {
  assert.deepEqual(
    boyneSources.map((s) => [s.slug, s.url, s.feedUrl]),
    [
      ["loon", "https://www.loonmtn.com/mountain-report", "https://www.loonmtn.com/api/reportpal?resortName=lm&useReportPal=true"],
      ["snoqualmie", "https://www.summitatsnoqualmie.com/mountain-report", "https://www.summitatsnoqualmie.com/api/reportpal?resortName=ss&useReportPal=true"],
      ["big-sky", "https://www.bigskyresort.com/current-conditions", "https://app-int-eus-bsr-snowdepth-dev.azurewebsites.net/"],
    ],
  );
});

test("parses Loon range, Snoqualmie Summit West, and Big Sky snow stakes without generic fallback", () => {
  const loon = bySlug.get("loon")!.parse(feed("Loon Mountain", [loc("Mountain", "12 - 24", "12", "24"), loc("Nordic", "0", "0", "0")]));
  assert.deepEqual(loon && [loon.minIn, loon.maxIn, loon.observedAt], [12, 24, "2026-12-23T18:00:00Z"]);
  assert.equal(loon!.label, "Mountain");
  const sq = bySlug.get("snoqualmie")!.parse(feed("Snoqualmie", [loc("Alpental", "37", "37", "37"), loc("Summit West", "38", "38", "38"), loc("Nordic", "0", "0", "0")]));
  assert.deepEqual(sq && [sq.minIn, sq.maxIn, sq.observedAt], [38, 38, "2026-12-23T18:00:00Z"]);
  assert.equal(sq!.label, "Summit West");
  const bs = bySlug.get("big-sky")!.parse(bigSkyHtml([
    stake("andesite", "Andesite", 24, "2026-12-23T11:00:00"),
    stake("bavaria", "Bavaria", 42, "2026-12-23T12:00:00"),
  ]));
  assert.deepEqual(bs, { minIn: 24, maxIn: 42, observedAt: "2026-12-23T18:00:00.000Z", label: "2 resort snow stakes" });
  assert.doesNotMatch(bs!.label, /\b(base|lower|mid|summit|peak|upper|ft|feet|elev|elevation)\b/i);
  assert.equal(bySlug.get("big-sky")!.parse(feed("Big Sky", [loc("Big Sky Resort", "35", "35", "35")])), null);
});

test("every Boyne parsed sample passes freshOfficialDepth at report time", () => {
  const samples: Array<[string, string]> = [
    ["loon", feed("Loon Mountain", [loc("Mountain", "12 - 24", "12", "24")])],
    ["snoqualmie", feed("Snoqualmie", [loc("Summit West", "38", "38", "38")])],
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
  const loon = bySlug.get("loon")!, sq = bySlug.get("snoqualmie")!;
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
  ];
  for (const [src, body] of bad) assert.equal(src.parse(body), null, body.slice(0, 120));
});
