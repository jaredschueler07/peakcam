import assert from "node:assert/strict";
import test from "node:test";
import { powderSources } from "./powder";

const src = (slug: string) => {
  const found = powderSources.find((s) => s.slug === slug);
  assert.ok(found, `missing ${slug}`);
  return found;
};

const feed = (overrides: Record<string, unknown> = {}, snow: Record<string, unknown> = {}, base: Record<string, unknown> = {}) =>
  JSON.stringify({
    Name: "Mammoth Mountain",
    OperatingStatus: "Open",
    LastUpdate: "2026-12-23T12:00:00-0800",
    ...overrides,
    SnowReport: { LastUpdate: "2026-12-23T10:17:11-0800", SnowBaseRangeIn: "30 - 44", ...snow, BaseArea: { Name: "Main Lodge", BaseIn: "30", ...base } },
  });

test("exports the reviewed MtnPowder sources", () => {
  assert.deepEqual(
    powderSources.map(({ slug, url, feedUrl }) => ({ slug, url, feedUrl })),
    [
      { slug: "crystal-mountain", url: "https://www.crystalmountainresort.com/the-mountain/mountain-report-and-webcams", feedUrl: "https://www.mtnpowder.com/feed?resortId=80" },
      { slug: "palisades-tahoe", url: "https://www.palisadestahoe.com/mountain-information/mountain-report", feedUrl: "https://www.mtnpowder.com/feed?resortId=61" },
      { slug: "snow-summit", url: "https://www.bigbearmountainresort.com/mountain-information", feedUrl: "https://www.mtnpowder.com/feed?resortId=58" },
      { slug: "mammoth", url: "https://www.mammothmountain.com/on-the-mountain/mountain-report", feedUrl: "https://www.mtnpowder.com/feed?resortId=60" },
      { slug: "steamboat", url: "https://www.steamboat.com/the-mountain/mountain-report", feedUrl: "https://www.mtnpowder.com/feed?resortId=6" },
      { slug: "bear-mountain", url: "https://www.bigbearmountainresort.com/mountain-information", feedUrl: "https://www.mtnpowder.com/feed?resortId=57" },
      { slug: "mont-tremblant", url: "https://www.tremblant.ca/mountain-village/mountain-report", feedUrl: "https://www.mtnpowder.com/feed?resortId=4" },
      { slug: "snow-valley", url: "https://www.bigbearmountainresort.com/mountain-information", feedUrl: "https://www.mtnpowder.com/feed?resortId=173" },
      { slug: "sugarbush", url: "https://www.sugarbush.com/mountain/conditions", feedUrl: "https://www.mtnpowder.com/feed?resortId=70" },
      { slug: "snowshoe", url: "https://www.snowshoemtn.com/mountain-info/mountain-report", feedUrl: "https://www.mtnpowder.com/feed?resortId=2" },
      { slug: "june-mountain", url: "https://www.junemountain.com/mountain-information/mountain-report", feedUrl: "https://www.mtnpowder.com/feed?resortId=59" },
      { slug: "stratton", url: "https://www.stratton.com/the-mountain/mountain-report", feedUrl: "https://www.mtnpowder.com/feed?resortId=1" },
      { slug: "winter-park", url: "https://www.winterparkresort.com/the-mountain/mountain-report", feedUrl: "https://www.mtnpowder.com/feed?resortId=5" },
      { slug: "deer-valley", url: "https://www.deervalley.com/explore-the-mountain/mountain-report", feedUrl: "https://www.mtnpowder.com/feed?resortId=49" },
      { slug: "solitude", url: "https://www.solitudemountain.com/mountain-and-village/conditions-and-maps", feedUrl: "https://www.mtnpowder.com/feed?resortId=65" },
      { slug: "arapahoe-basin", url: "https://www.arapahoebasin.com/snow-report/", feedUrl: "https://www.mtnpowder.com/feed?resortId=93" },
    ],
  );
});

test("parses active resorts, preserves labels, fractional depths, Big Bear ranges, and normalizes offsets", () => {
  const cases: Array<[string, string, { minIn: number; maxIn: number; observedAt: string; label: string }]> = [
    ["crystal-mountain", feed({ Name: "Crystal Mountain", OperatingStatus: "Closed" }, { LastUpdate: "2026-12-23T09:42:43-0800", SnowBaseRangeIn: "46 - 76" }, { Name: "Base", BaseIn: "46" }), { minIn: 46, maxIn: 46, observedAt: "2026-12-23T17:42:43.000Z", label: "Base" }],
    ["palisades-tahoe", feed({ Name: "Palisades Tahoe" }, { LastUpdate: "2026-12-23T07:12:12-0800", SnowBaseRangeIn: "32 - 40" }, { Name: "Palisades Base, el. 6200'", BaseIn: "32" }), { minIn: 32, maxIn: 32, observedAt: "2026-12-23T15:12:12.000Z", label: "Palisades Base, el. 6200'" }],
    ["snow-summit", feed({ Name: "Snow Summit" }, { LastUpdate: "2026-12-23T09:35:47-0800", SnowBaseRangeIn: "12 - 18" }, { Name: "Snow Summit", BaseIn: "12" }), { minIn: 12, maxIn: 18, observedAt: "2026-12-23T17:35:47.000Z", label: "Snow depth" }],
    ["mammoth", feed(), { minIn: 30, maxIn: 30, observedAt: "2026-12-23T18:17:11.000Z", label: "Main Lodge" }],
    ["steamboat", feed({ Name: "Steamboat" }, { LastUpdate: "2026-12-23T05:35:38-0700", SnowBaseRangeIn: "22 - 36" }, { Name: "Base", BaseIn: "22" }), { minIn: 22, maxIn: 22, observedAt: "2026-12-23T12:35:38.000Z", label: "Mid-mountain" }],
    ["bear-mountain", feed({ Name: "Bear Mountain" }, { LastUpdate: "2026-12-23T09:38:26-0800", SnowBaseRangeIn: "12 - 18" }, { Name: "Bear Mountain ", BaseIn: "12" }), { minIn: 12, maxIn: 18, observedAt: "2026-12-23T17:38:26.000Z", label: "Snow depth" }],
    ["mont-tremblant", feed({ Name: "Tremblant" }, { LastUpdate: "2026-12-23T13:46:01-0500", SnowBaseRangeIn: "18 - 24" }, { Name: "Village", BaseIn: "18" }), { minIn: 18, maxIn: 18, observedAt: "2026-12-23T18:46:01.000Z", label: "Village" }],
    ["snow-valley", feed({ Name: "Snow Valley" }, { LastUpdate: "2026-12-23T09:40:00-0800", SnowBaseRangeIn: "12 - 18" }, { Name: "Snow Valley", BaseIn: "12" }), { minIn: 12, maxIn: 18, observedAt: "2026-12-23T17:40:00.000Z", label: "Snow depth" }],
    ["sugarbush", feed({ Name: "Sugarbush" }, { LastUpdate: "2026-12-23T08:00:00-0500", SnowBaseRangeIn: "8-20", MidMountainArea: { BaseIn: "14" }, SummitArea: { BaseIn: "20" } }, { Name: "Sugarbush", BaseIn: "8" }), { minIn: 8, maxIn: 20, observedAt: "2026-12-23T13:00:00.000Z", label: "Snow depth" }],
    ["snowshoe", feed({ Name: "Snowshoe" }, { LastUpdate: "2026-12-23T08:30:00-0500", SnowBaseRangeIn: "50", MidMountainArea: { BaseIn: "50" }, SummitArea: { BaseIn: "50" } }, { Name: "Snowshoe", BaseIn: "50" }), { minIn: 50, maxIn: 50, observedAt: "2026-12-23T13:30:00.000Z", label: "Base" }],
    ["june-mountain", feed({ Name: "June Mountain" }, { SnowBaseRangeIn: "35" }, { Name: "The Chalet", BaseIn: "35" }), { minIn: 35, maxIn: 35, observedAt: "2026-12-23T18:17:11.000Z", label: "The Chalet" }],
    ["stratton", feed({ Name: "Stratton" }, { SnowBaseRangeIn: "12" }, { Name: "Base", BaseIn: "12" }), { minIn: 12, maxIn: 12, observedAt: "2026-12-23T18:17:11.000Z", label: "Base" }],
    ["winter-park", feed({ Name: "Winter Park" }, { SnowBaseRangeIn: "24 - 27" }, { Name: "Village", BaseIn: "24" }), { minIn: 24, maxIn: 27, observedAt: "2026-12-23T18:17:11.000Z", label: "Snow depth" }],
    ["deer-valley", feed({ Name: "Deer Valley" }, { SnowBaseRangeIn: "26" }, { Name: "Base", BaseIn: "26" }), { minIn: 26, maxIn: 26, observedAt: "2026-12-23T18:17:11.000Z", label: "Base" }],
    ["solitude", feed({ Name: "Solitude" }, { SnowBaseRangeIn: "39", MidMountainArea: { Name: "Mid-Mountain", BaseIn: "39" } }, { Name: "--", BaseIn: "--" }), { minIn: 39, maxIn: 39, observedAt: "2026-12-23T18:17:11.000Z", label: "Mid-mountain" }],
    ["arapahoe-basin", feed({ Name: "Arapahoe Basin" }, { SnowBaseRangeIn: "24", MidMountainArea: { Name: "Mid-Mountain", BaseIn: "24" } }, { Name: "--", BaseIn: "--" }), { minIn: 24, maxIn: 24, observedAt: "2026-12-23T18:17:11.000Z", label: "Mid-mountain" }],
    ["snow-valley", feed({ Name: "  snow   valley ", OperatingStatus: "Closed" }, { LastUpdate: "2026-12-23T09:40:00-0800", SnowBaseRangeIn: " 12 – 18 " }, { Name: "Snow Valley", BaseIn: "18" }), { minIn: 12, maxIn: 18, observedAt: "2026-12-23T17:40:00.000Z", label: "Snow depth" }],
    ["snow-summit", feed({ Name: "Snow Summit" }, { LastUpdate: "2026-12-23T09:35:47-0800", SnowBaseRangeIn: "12 - 18" }, { Name: "Summit Base", BaseIn: "15" }), { minIn: 12, maxIn: 18, observedAt: "2026-12-23T17:35:47.000Z", label: "Snow depth" }],
    ["snow-summit", feed({ Name: "Snow Summit" }, { LastUpdate: "2026-12-23T09:35:47-0800", SnowBaseRangeIn: "12 - 12" }, { Name: "Snow Summit", BaseIn: "12" }), { minIn: 12, maxIn: 12, observedAt: "2026-12-23T17:35:47.000Z", label: "Snow depth" }],
    ["snow-summit", feed({ Name: "Snow Summit" }, { LastUpdate: "2026-12-23T09:35:47-0800", SnowBaseRangeIn: "12" }, { Name: "Snow Summit", BaseIn: "12" }), { minIn: 12, maxIn: 12, observedAt: "2026-12-23T17:35:47.000Z", label: "Snow depth" }],
    ["snow-summit", feed({ Name: "Snow Summit" }, { LastUpdate: "2026-12-23T09:35:47-0800", SnowBaseRangeIn: 12 }, { Name: "Snow Summit", BaseIn: 12 }), { minIn: 12, maxIn: 12, observedAt: "2026-12-23T17:35:47.000Z", label: "Snow depth" }],
    ["snow-summit", feed({ Name: "Snow Summit" }, { LastUpdate: "2026-12-23T09:35:47-0800", SnowBaseRangeIn: "12.5 - 18.5" }, { Name: "Snow Summit", BaseIn: "12.5" }), { minIn: 12.5, maxIn: 18.5, observedAt: "2026-12-23T17:35:47.000Z", label: "Snow depth" }],
    ["snow-summit", feed({ Name: "Snow Summit" }, { LastUpdate: "2026-12-23T09:35:47-0800", SnowBaseRangeIn: "12 - 18" }, { Name: "Snow Summit", BaseIn: "12.5" }), { minIn: 12, maxIn: 18, observedAt: "2026-12-23T17:35:47.000Z", label: "Snow depth" }],
    ["snow-summit", feed({ Name: "Snow Summit" }, { LastUpdate: "2026-12-23T09:35:47-0800", SnowBaseRangeIn: "1 - 600" }, { Name: "Snow Summit", BaseIn: "1" }), { minIn: 1, maxIn: 600, observedAt: "2026-12-23T17:35:47.000Z", label: "Snow depth" }],
    ["snow-summit", feed({ Name: "Snow Summit" }, { LastUpdate: "2026-12-23T09:35:47-0800", SnowBaseRangeIn: "600 - 600" }, { Name: "Snow Summit", BaseIn: "600" }), { minIn: 600, maxIn: 600, observedAt: "2026-12-23T17:35:47.000Z", label: "Snow depth" }],
    ["snow-summit", feed({ Name: "Snow Summit" }, { LastUpdate: "2026-12-23T09:35:47-0800", SnowBaseRangeIn: undefined }, { Name: "Snow Summit", BaseIn: "12" }), { minIn: 12, maxIn: 12, observedAt: "2026-12-23T17:35:47.000Z", label: "Base" }],
    ["bear-mountain", feed({ Name: "Bear Mountain" }, { LastUpdate: "2026-12-23T09:38:26-0800", SnowBaseRangeIn: undefined }, { Name: "Bear Mountain", BaseIn: "12.5" }), { minIn: 12.5, maxIn: 12.5, observedAt: "2026-12-23T17:38:26.000Z", label: "Base" }],
    ["snow-valley", feed({ Name: "Snow Valley" }, { LastUpdate: "2026-12-23T09:40:00-0800", SnowBaseRangeIn: undefined }, { Name: "Snow Valley", BaseIn: "12" }), { minIn: 12, maxIn: 12, observedAt: "2026-12-23T17:40:00.000Z", label: "Base" }],
    ["mammoth", feed({ Name: "  mammoth   mountain " }, { LastUpdate: "2026-12-23T10:17:11.5-08:00", SnowBaseRangeIn: undefined }, { BaseIn: "12.5" }), { minIn: 12.5, maxIn: 12.5, observedAt: "2026-12-23T18:17:11.500Z", label: "Main Lodge" }],
    ["mammoth", feed({}, { LastUpdate: "2026-12-23T18:17:11Z" }, { BaseIn: 12.75 }), { minIn: 12.75, maxIn: 12.75, observedAt: "2026-12-23T18:17:11.000Z", label: "Main Lodge" }],
  ];
  for (const [slug, body, expected] of cases) assert.deepEqual(src(slug).parse(body), expected, slug);
});

test("rejects mismatched names, placeholders, season closed, bad timestamps, bad depths, bad Big Bear ranges, and malformed payloads", () => {
  const badTs = [undefined, null, "", "--", "2026-12-23T10:17:11", "2026-12-23 10:17:11-0800", "2026-02-30T10:17:11-0800", "2026-12-23T25:00:00-0800", "2026-12-23T10:17:11+15:00", "2026-12-23T10:17:11-15:00", "2026-12-23T10:17:11-08:60", "2026-12-23T10:17:11-8:00", "1970-01-01T00:00:00Z", "0001-01-01T00:00:00Z"];
  const badDepths = [undefined, null, "", "--", "-", "N/A", "0", "0.0", 0, "-5", -5, "30 - 44", '30"', "30 in", "1e2", "NaN", "Infinity"];
  const badRanges = ["--", "-", "", "0", "0 - 0", "-5", "-5 - 10", "N/A", null];
  const badBigBearRanges: unknown[] = [
    ...badRanges,
    " ",
    "—",
    "none",
    "tbd",
    "0 - 18",
    "0.0 - 18",
    "18 - 12",
    "12.5 - 12.4",
    "12 - 601",
    "12 - 600.1",
    "600.1 - 601",
    "601 - 700",
    "601",
    601,
    0,
    -5,
    `${"9".repeat(400)} - ${"9".repeat(400)}`,
    `${"0".repeat(65)} - 18`,
    "12 - ",
    " - 18",
    "12 - 18 - 24",
    "12--18",
    "12 - -18",
    "12 to 18",
    '12" - 18"',
    "12 - 18 in",
    "12 - abc",
    "abc",
    "1e2 - 2e2",
    "12.5.1 - 18",
    true,
    false,
    [],
    {},
  ];
  const cases: Array<[string, string, string]> = [
    ["snow-summit", feed({ Name: "Bear Mountain" }, { SnowBaseRangeIn: "12 - 18" }, { BaseIn: "12" }), "wrong resort snow-summit"],
    ["snow-summit", feed({ Name: "Snow Valley" }, { SnowBaseRangeIn: "12 - 18" }, { BaseIn: "12" }), "snow-summit got snow-valley"],
    ["bear-mountain", feed({ Name: "Snow Valley" }, { SnowBaseRangeIn: "12 - 18" }, { BaseIn: "12" }), "bear-mountain got snow-valley"],
    ["snow-valley", feed({ Name: "Snow Summit" }, { SnowBaseRangeIn: "12 - 18" }, { BaseIn: "12" }), "snow-valley got snow-summit"],
    ["snow-valley", feed({ Name: "Bear Mountain" }, { SnowBaseRangeIn: "12 - 18" }, { BaseIn: "12" }), "snow-valley got bear-mountain"],
    ["sugarbush", feed({ Name: "Sugarbush Resort" }, { LastUpdate: "2026-12-23T08:00:00-0500", SnowBaseRangeIn: "8-20" }, { Name: "Sugarbush", BaseIn: "8" }), "wrong resort sugarbush"],
    ["sugarbush", feed({ Name: "Snowshoe" }, { LastUpdate: "2026-12-23T08:00:00-0500", SnowBaseRangeIn: "8-20" }, { Name: "Snowshoe", BaseIn: "8" }), "sugarbush got snowshoe"],
    ["sugarbush", feed({ Name: "Sugarbush", OperatingStatus: "Closed for the season" }, { LastUpdate: "2026-12-23T08:00:00-0500", SnowBaseRangeIn: "8-20" }, { Name: "Sugarbush", BaseIn: "8" }), "sugarbush closed for season"],
    ["sugarbush", feed({ Name: "Sugarbush" }, { LastUpdate: "2026-12-23T08:00:00-0500", SnowBaseRangeIn: "8-20" }, { Name: "Sugarbush", BaseIn: "7" }), "sugarbush base below range"],
    ["sugarbush", feed({ Name: "Sugarbush" }, { LastUpdate: "2026-12-23T08:00:00-0500", SnowBaseRangeIn: "8-20" }, { Name: "Sugarbush", BaseIn: "21" }), "sugarbush base above range"],
    ["snowshoe", feed({ Name: "Snowshoe Mountain" }, { LastUpdate: "2026-12-23T08:30:00-0500", SnowBaseRangeIn: "50" }, { Name: "Snowshoe", BaseIn: "50" }), "wrong resort snowshoe"],
    ["snowshoe", feed({ Name: "Sugarbush" }, { LastUpdate: "2026-12-23T08:30:00-0500", SnowBaseRangeIn: "50" }, { Name: "Sugarbush", BaseIn: "50" }), "snowshoe got sugarbush"],
    ["snowshoe", feed({ Name: "Snowshoe", OperatingStatus: "Closed for the season" }, { LastUpdate: "2026-12-23T08:30:00-0500", SnowBaseRangeIn: "50" }, { Name: "Snowshoe", BaseIn: "50" }), "snowshoe closed for season"],
    ["snowshoe", feed({ Name: "Snowshoe" }, { LastUpdate: "2026-12-23T08:30:00-0500", SnowBaseRangeIn: "--" }, { Name: "Snowshoe", BaseIn: "50" }), "snowshoe bad range"],
    ["snow-valley", feed({ Name: "Snow Valley", OperatingStatus: "Closed for the season" }, { SnowBaseRangeIn: "12 - 18" }, { BaseIn: "12" }), "snow-valley closed for season"],
    ["snow-valley", feed({ Name: "Snow Valley" }, { LastUpdate: "2026-12-23T10:17:11", SnowBaseRangeIn: "12 - 18" }, { BaseIn: "12" }), "snow-valley bad timestamp"],
    ["snow-summit", feed({ Name: "Snow Summit" }, { SnowBaseRangeIn: "12 - 18" }, { BaseIn: "11" }), "base below range"],
    ["snow-summit", feed({ Name: "Snow Summit" }, { SnowBaseRangeIn: "12 - 18" }, { BaseIn: "11.9" }), "base just below range"],
    ["bear-mountain", feed({ Name: "Bear Mountain" }, { SnowBaseRangeIn: "12 - 18" }, { BaseIn: "19" }), "base above range"],
    ["snow-valley", feed({ Name: "Snow Valley" }, { SnowBaseRangeIn: "12 - 18" }, { BaseIn: "18.1" }), "base just above range"],
    ["snow-summit", feed({ Name: "Snow Summit" }, { SnowBaseRangeIn: "12.5 - 18.5" }, { BaseIn: "12" }), "base below fractional range"],
    ["snow-summit", feed({ Name: "Snow Summit" }, { SnowBaseRangeIn: "12.5 - 18.5" }, { BaseIn: "18.6" }), "base above fractional range"],
    ["snow-summit", feed({ Name: "Snow Summit" }, { SnowBaseRangeIn: "12" }, { BaseIn: "15" }), "base outside single-value range"],
    ["snow-summit", feed({ Name: "Snow Summit" }, { SnowBaseRangeIn: "12 - 18" }, { BaseIn: undefined }), "range missing base"],
    ["snow-summit", feed({ Name: "Snow Summit" }, { SnowBaseRangeIn: "12 - 18" }, { BaseIn: "0" }), "range zero base"],
    ["crystal-mountain", feed({ Name: "Crystal Mountain Michigan" }), "partial name"],
    ["mammoth", feed({ Name: "" }), "empty name"],
    ["mammoth", feed({ Name: undefined }), "missing name"],
    ["mont-tremblant", feed({ Name: "Tremblant" }, { SnowBaseRangeIn: "--" }, { Name: "Village", BaseIn: "0" }), "tremblant -- and 0"],
    ["mont-tremblant", feed({ Name: "Tremblant" }, { SnowBaseRangeIn: "--" }, { Name: "Village", BaseIn: "12" }), "tremblant -- with positive base"],
    ["mammoth", feed({ OperatingStatus: "Closed for the season" }), "closed for season"],
    ["mammoth", feed({ OperatingStatus: "Season closed" }), "season closed"],
    ["mammoth", feed({ OperatingStatus: "Off-season" }), "off-season"],
    ...badTs.map((LastUpdate): [string, string, string] => ["mammoth", feed({}, { LastUpdate }), `ts=${String(LastUpdate)}`]),
    ...badDepths.map((BaseIn): [string, string, string] => ["mammoth", feed({}, {}, { BaseIn }), `depth=${String(BaseIn)}`]),
    ...badRanges.map((SnowBaseRangeIn): [string, string, string] => ["mammoth", feed({}, { SnowBaseRangeIn }), `range=${String(SnowBaseRangeIn)}`]),
    ...badBigBearRanges.map((SnowBaseRangeIn): [string, string, string] => ["snow-summit", feed({ Name: "Snow Summit" }, { SnowBaseRangeIn }, { Name: "Snow Summit", BaseIn: "12" }), `bigbear-range=${String(SnowBaseRangeIn)}`]),
    ...["", "{", "[]", "null", '"x"', JSON.stringify({ Name: "Mammoth Mountain", SnowReport: null }), JSON.stringify({ Name: "Mammoth Mountain", SnowReport: { LastUpdate: "2026-12-23T10:17:11-0800", BaseArea: [] } }), JSON.stringify({ Name: "Mammoth Mountain", SnowReport: { LastUpdate: "2026-12-23T10:17:11" + "0".repeat(100_000), BaseArea: { BaseIn: "30" } } })].map(
      (body, i): [string, string, string] => ["mammoth", body, `malformed#${i}`],
    ),
    ...([null, undefined, 42, {}] as unknown[]).map((body, i): [string, string, string] => ["mammoth", body as string, `nonstring#${i}`]),
  ];
  for (const [slug, body, label] of cases) assert.equal(src(slug).parse(body), null, label);
});

test("a mid-mountain reading is never silently substituted at other mountains", () => {
  const mid = { Name: "Mid-Mountain", BaseIn: "39" };
  assert.equal(src("deer-valley").parse(feed({Name:"Deer Valley"}, {MidMountainArea:mid}, {BaseIn:"--"})), null);
  assert.equal(src("solitude").parse(feed({Name:"Solitude"}, {MidMountainArea:{...mid, Name:"Summit"}})), null);
  assert.equal(src("arapahoe-basin").parse(feed({Name:"Arapahoe Basin"})), null);
});
