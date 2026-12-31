import assert from "node:assert/strict";
import test from "node:test";
import { canadianLodgesSources } from "./canadian-lodges";

const CASTLE_URL = "https://www.skicastle.ca/snowreport/";
const PANORAMA_URL = "https://www.panoramaresort.com/panorama-today/daily-snow-report";
const SHAMES_URL = "https://mymountaincoop.ca/shames-mountain/our-mountain/snow-report/";
const POWDER_KING_URL = "https://www.powderking.com/mountain/ski-report";
const MT_WASHINGTON_URL = "https://www.mountwashington.ca/the-mountain/snow-report/";

const page = (url: string, title: string, body: string) =>
  `<html><head><title>${title}</title><link rel="canonical" href="${url}"></head><body>${body}</body></html>`;

function source(slug: string) {
  const found = canadianLodgesSources.find((s) => s.slug === slug);
  assert.ok(found, slug);
  return found;
}

const castleHtml = page(
  CASTLE_URL,
  "Snow Report | Castle Mountain Resort",
  `<section><h2>Mid mountain Snow &amp; Weather</h2><table><tr><th>Snow Fall (cm)</th><th>Mid Mountain - altitude (1915 m)</th></tr>
  <tr><td>Fresh Snow (24 hrs)</td><td>0</td></tr><tr><td>Total Snowfall this season</td><td>351</td></tr>
  <tr><td>Snow Base</td><td>121</td></tr></table><p>Last updated: 2026-12-29 - 07:00 MT</p></section>`,
);

const panoramaHtml = page(
  PANORAMA_URL,
  "Daily Snow Report &amp; Weather | Panorama Today | Panorama Mountain Resort",
  `<section><h1>Daily Snow Report</h1><p>Last published 10:37 AM 29 December, 2026</p>
  <div>Snow Depth <span>43</span> cm Village <span>70</span> cm Summit</div><h2>Snow Information</h2></section>
  <section><h2>Weather</h2><p>Last published 10:37 AM 29 December, 2026</p></section>`,
);

const shamesHtml = page(
  SHAMES_URL,
  "Snow Report &ndash; Shames My Mountain Co-op | Ski and Board in Northern BC",
  `<section><h2>Mountain Conditions</h2><p>Tuesday, December 29, 2026 at 6:00am</p>
  <div>Weather Station &ndash; Bottom T-Bar New Snow Past 24 hrs &ndash; 7 cm Height of Snow: 187cm</div>
  <div>Weather Station &ndash; Lodge Base (Avalanche Canada) Height of Snow: 97cm</div></section>`,
);

const powderKingHtml = page(
  POWDER_KING_URL,
  "SKI REPORT :: Powder King",
  `<section><p>SNOW BASE LAST UPDATED: 5:15am Tuesday Dec 29 2026</p>
  <table><thead><tr><th>24 Hour</th><th>48 Hour</th><th>72 Hour</th><th>Base cm</th><th>Temp &deg;c</th></tr></thead>
  <tbody><tr><td>Day Lodge</td><td>17</td><td>19</td><td>22</td><td>105</td><td>0</td></tr>
  <tr><td>Top Chair</td><td>20</td><td>23</td><td>26</td><td>190</td><td>-3</td></tr>
  <tr><td>Top T-Bar</td><td>21</td><td>25</td><td>28</td><td>230</td><td>-4</td></tr></tbody></table></section>`,
);

const mtWashHtml = page(
  MT_WASHINGTON_URL,
  "Snow Report - Mount Washington",
  `<section><div><strong>295</strong> cm base depth</div><div>9 / 10 lifts open</div><div>73 / 97 runs open</div>
  <p>Updated December 29, 2026 1:06 pm</p><h2>Snow Conditions</h2>
  <div>295 Mid &middot; 1400m</div><div>193 Base &middot; 1100m</div><div>10 Overnight</div></section>`,
);

test("Canadian lodge sources map only verified official HTTPS reports and reject bad identities", () => {
  assert.deepEqual(
    canadianLodgesSources.map(({ slug, url, feedUrl }) => [slug, url, feedUrl]),
    [
      ["castle-mountain", CASTLE_URL, undefined],
      ["panorama", PANORAMA_URL, undefined],
      ["shames-mountain", SHAMES_URL, undefined],
      ["powder-king", POWDER_KING_URL, undefined],
      ["mount-washington-alpine", MT_WASHINGTON_URL, undefined],
    ],
  );
  for (const [slug, html, url] of [
    ["castle-mountain", castleHtml, CASTLE_URL],
    ["panorama", panoramaHtml, PANORAMA_URL],
    ["shames-mountain", shamesHtml, SHAMES_URL],
    ["powder-king", powderKingHtml, POWDER_KING_URL],
    ["mount-washington-alpine", mtWashHtml, MT_WASHINGTON_URL],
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
      assert.equal(parse(bad), null, slug);
    }
  }
});

test("Castle Mountain reads mid-mountain 1915 m base in cm with MT in America/Edmonton", () => {
  const { parse } = source("castle-mountain");
  const expected = { minIn: 48, maxIn: 48, observedAt: "2026-12-29T13:00:00.000Z", label: "Mid-mountain (1915 m)" };
  assert.deepEqual(parse(castleHtml), expected);
  assert.deepEqual(
    parse(
      castleHtml
        .replace("Snow Fall (cm)", "Snow Fall ( cm )")
        .replace("1915 m", "1915m")
        .replace("Last updated: 2026-12-29 - 07:00 MT", "Last updated : 2026-12-29 – 07:00 MT")
        .replace("</body>", "<section>Base Snow Base 80 Last updated: 2026-12-29 - 07:00 MT</section></body>"),
    ),
    expected,
  );
  for (const [old, replacement] of [
    ["(cm)", "(in)"],
    ["(cm)", ""],
    ["1915 m", "1500 m"],
    ["Snow Base", "Summit Base"],
    ["<td>121</td>", "<td>0</td>"],
    ["<td>121</td>", "<td>4000</td>"],
    ["<td>121</td>", "<td>121.5</td>"],
    ["<td>121</td>", "<td>121 in</td>"],
    ["<td>121</td>", "<td>-5</td>"],
    ["<tr><td>Snow Base</td><td>121</td></tr>", ""],
    ["<tr><td>Snow Base</td><td>121</td></tr>", "<tr><td>Snow Base</td><td>90</td></tr><tr><td>Snow Base</td><td>121</td></tr>"],
    ["2026-12-29 - 07:00 MT", "2026-12-29 - 07:00 UTC"],
    ["2026-12-29 - 07:00 MT", "2026-12-29 - 07:00 MST"],
    ["2026-12-29 - 07:00 MT", "2026-12-29 - 07:00"],
    ["2026-12-29", "2026-02-30"],
    ["07:00", "25:00"],
    ["Last updated: 2026-12-29 - 07:00 MT", "Last updated: 2026-12-29 - 07:00 MT Last updated: 2026-12-29 - 08:00 MT"],
    ["Last updated:", "Last updated: 2026-12-29 - 06:00 MT Last updated:"],
  ]) {
    assert.equal(parse(castleHtml.replace(old, replacement)), null, replacement);
  }
  const castleSection = castleHtml.slice(castleHtml.indexOf("<section>"), castleHtml.indexOf("</section>") + 10);
  assert.equal(parse(castleHtml.replace("</body>", `${castleSection}</body>`)), null);
});

test("Panorama reads Village base in America/Edmonton and ignores repeated weather timestamps", () => {
  const { parse } = source("panorama");
  const expected = { minIn: 17, maxIn: 17, observedAt: "2026-12-29T16:37:00.000Z", label: "Village" };
  assert.deepEqual(parse(panoramaHtml), expected);
  assert.deepEqual(
    parse(
      panoramaHtml
        .replace("29 December, 2026", "29 <span>December</span> , <span>2026</span>")
        .replace("<span>43</span> cm", "<span>43</span>cm")
        .replace("10:37 AM 29 December, 2026</p></section>", "11:00 AM 29 December, 2026</p></section>"),
    ),
    expected,
  );
  for (const [old, replacement] of [
    ["43</span> cm Village <span>70</span> cm Summit", "70</span> cm Summit <span>43</span> cm Village"],
    ["Snow Depth", "Snowfall"],
    ["43</span> cm Village", "43</span> in Village"],
    ["43</span> cm Village", "43</span> Village"],
    ["70</span> cm Summit", "70</span> in Summit"],
    ["43", "0"],
    ["43", "4000"],
    ["43", "43.5"],
    ["<h1>Daily Snow Report</h1>", "<h1>Weather Report</h1>"],
    ["<h1>Daily Snow Report</h1>", "<h1>Daily Snow Report</h1><p>Last published 9:00 AM 29 December, 2026</p>"],
    ["29 December, 2026", "31 February, 2026"],
    ["10:37 AM", "13:37 AM"],
    ["Snow Information", "Weather Information"],
  ]) {
    assert.equal(parse(panoramaHtml.replace(old, replacement)), null, replacement);
  }
  const dupBlock = panoramaHtml.slice(panoramaHtml.indexOf("<section>"), panoramaHtml.indexOf("</section>") + 10);
  assert.equal(parse(panoramaHtml.replace("</body>", `${dupBlock}</body>`)), null);
});

test("Shames reads Lodge Base separately from Bottom T-Bar in America/Vancouver", () => {
  const { parse } = source("shames-mountain");
  const expected = { minIn: 38, maxIn: 38, observedAt: "2026-12-29T13:00:00.000Z", label: "Lodge Base" };
  assert.deepEqual(parse(shamesHtml), expected);
  assert.deepEqual(
    parse(
      shamesHtml
        .replace("Tuesday, December 29, 2026 at 6:00am", "Tuesday , December 29 , 2026 at 6:00 am")
        .replace("Lodge Base (Avalanche Canada) Height of Snow: 97cm", "Lodge Base ( Avalanche Canada ) Height of Snow : 97 cm"),
    ),
    expected,
  );
  for (const [old, replacement] of [
    ["Lodge Base", "Bottom T-Bar"],
    ["(Avalanche Canada)", ""],
    ["97cm", "97"],
    ["97cm", "97in"],
    ["97cm", "97cms"],
    ["97cm", "97.5cm"],
    ["97cm", "0cm"],
    ["97cm", "4000cm"],
    ["Tuesday", "Monday"],
    ["December 29", "February 30"],
    ["6:00am", "6:00am UTC"],
    ["Weather Station &ndash; Lodge Base (Avalanche Canada) Height of Snow: 97cm", ""],
    [
      "<h2>Mountain Conditions</h2><p>Tuesday, December 29, 2026 at 6:00am</p>",
      "<h2>Mountain Conditions</h2><p>Tuesday, December 29, 2026 at 6:00am</p><h2>Mountain Conditions</h2><p>Tuesday, December 29, 2026 at 7:00am</p>",
    ],
  ]) {
    assert.equal(parse(shamesHtml.replace(old, replacement)), null, replacement);
  }
  assert.equal(
    parse(
      shamesHtml.replace(
        "<div>Weather Station &ndash; Lodge Base (Avalanche Canada) Height of Snow: 97cm</div>",
        `${"x ".repeat(800)}<div>Weather Station &ndash; Lodge Base (Avalanche Canada) Height of Snow: 97cm</div>`,
      ),
    ),
    null,
  );
  assert.equal(parse(shamesHtml.replace("</body>", "<div>Weather Station &ndash; Lodge Base (Avalanche Canada) Height of Snow: 100cm</div></body>")), null);
  const reordered = page(
    SHAMES_URL,
    "Snow Report &ndash; Shames My Mountain Co-op | Ski and Board in Northern BC",
    `<div>Weather Station &ndash; Lodge Base (Avalanche Canada) Height of Snow: 97cm</div><h2>Mountain Conditions</h2><p>Tuesday, December 29, 2026 at 6:00am</p>`,
  );
  assert.equal(parse(reordered), null);
});

test("Powder King accepts Trace annotations only on numeric storm totals, never on the base", () => {
  const { parse } = source("powder-king");
  const trace = powderKingHtml.replace("<td>17</td>", "<td>1 (Trace)</td>");
  assert.deepEqual(parse(trace), parse(powderKingHtml));
  for (const value of ["Trace", "(Trace)", "1 (Trace) 2", "1 (cm)", ""]) {
    assert.equal(parse(trace.replace("1 (Trace)", value)), null);
  }
  assert.equal(parse(trace.replace("105", "105 (Trace)")), null);
  assert.equal(parse(trace.replace("<td>19</td>", "")), null);
});

test("Powder King reads Day Lodge Base cm after 3 period columns independently of following rows", () => {
  const { parse } = source("powder-king");
  const expected = { minIn: 41, maxIn: 41, observedAt: "2026-12-29T12:15:00.000Z", label: "Day Lodge" };
  assert.deepEqual(parse(powderKingHtml), expected);
  const soloRow = powderKingHtml
    .replace(/<tr><td>Top Chair[\s\S]*?<\/tr>/, "")
    .replace(/<tr><td>Top T-Bar[\s\S]*?<\/tr>/, "");
  assert.deepEqual(parse(soloRow), expected);
  assert.deepEqual(parse(soloRow.replace("<td>17</td>", "<td>2.5</td>").replace("<td>0</td>", "<td>−3.5</td>")), expected);
  assert.deepEqual(parse(soloRow.replace("</tbody>", "<tr><td>Other Row</td><td>1</td><td>2</td><td>3</td><td>4</td><td>5</td></tr></tbody>")), expected);
  for (const [old, replacement] of [
    ["Day Lodge", "Top Chair"],
    ["<th>Base cm</th>", "<th>Base</th>"],
    ["<th>72 Hour</th>", ""],
    ["<th>Temp &deg;c</th>", ""],
    ["<td>105</td><td>0</td>", "<td>105</td>"],
    ["<td>105</td>", "<td>105.5</td>"],
    ["<td>105</td>", "<td>-5</td>"],
    ["<td>105</td>", "<td>0</td>"],
    ["<td>105</td>", "<td>4000</td>"],
    ["<td>105</td>", "<td>105in</td>"],
    ["<td>105</td><td>0</td>", "<td>17</td><td>105</td>"],
    ["Tuesday", "Monday"],
    ["Dec 29", "Feb 30"],
    ["5:15am", "13:15am"],
  ]) {
    assert.equal(parse(powderKingHtml.replace(old, replacement)), null, replacement);
  }
  const tableStart = powderKingHtml.indexOf("<table>");
  const tableHtml = powderKingHtml.slice(tableStart, powderKingHtml.indexOf("</table>") + 8);
  assert.equal(parse(powderKingHtml.replace("</body>", `${tableHtml}</body>`)), null);
  assert.equal(parse(powderKingHtml.replace("</body>", "<p>SNOW BASE LAST UPDATED: 6:15am Tuesday Dec 29 2026</p></body>")), null);
  assert.equal(
    parse(
      page(
        POWDER_KING_URL,
        "SKI REPORT :: Powder King",
        `${tableHtml}<p>SNOW BASE LAST UPDATED: 5:15am Tuesday Dec 29 2026</p>`,
      ),
    ),
    null,
  );
});

test("Mount Washington pairs headline cm base depth with Mid 1400m in Snow Conditions", () => {
  const { parse } = source("mount-washington-alpine");
  const expected = { minIn: 116, maxIn: 116, observedAt: "2026-12-29T20:06:00.000Z", label: "Mid (1400 m)" };
  assert.deepEqual(parse(mtWashHtml), expected);
  assert.deepEqual(
    parse(mtWashHtml.replace("1400m", "1400 m").replace("1100m", "1100 m").replace("cm base depth", "cm  base  depth").replaceAll("&middot;", "·")),
    expected,
  );
  for (const [old, replacement] of [
    ["<strong>295</strong>", "<strong>285</strong>"],
    ["<strong>295</strong>", "<strong>193</strong>"],
    ["<strong>295</strong> cm base depth", "193–295 cm base depth"],
    ["<strong>295</strong> cm base depth", "193 - 295 cm base depth"],
    ["<strong>295</strong> cm base depth", "193 to 295 cm base depth"],
    ["cm base depth", "base depth"],
    ["cm base depth", "in base depth"],
    ["295 Mid &middot; 1400m</div><div>193 Base &middot; 1100m", "193 Base &middot; 1100m</div><div>295 Mid &middot; 1400m"],
    ["<div>193 Base &middot; 1100m</div>", ""],
    ["295", "0"],
    ["295", "4000"],
    ["<strong>295</strong>", "<strong>295.5</strong>"],
    ["December 29, 2026", "December 29"],
    ["December 29, 2026", "February 30, 2026"],
    ["<div><strong>295</strong> cm base depth</div>", ""],
    ["Snow Conditions", "Weather Conditions"],
  ]) {
    const mutated = old === "295" ? mtWashHtml.replaceAll("295", replacement) : mtWashHtml.replace(old, replacement);
    assert.equal(parse(mutated), null, replacement);
  }
  assert.equal(parse(mtWashHtml.replace("</body>", "<div>295 cm base depth</div></body>")), null);
  assert.equal(
    parse(
      mtWashHtml.replace(
        "<div>9 / 10 lifts open</div>",
        `<div>${"a ".repeat(140)}</div>`,
      ),
    ),
    null,
  );
  assert.equal(
    parse(
      mtWashHtml.replace(
        "<h2>Snow Conditions</h2>",
        "<h2>Snow Conditions</h2><div>295 Mid &middot; 1400m</div><div>193 Base &middot; 1100m</div><p>Updated December 29, 2026 1:06 pm</p><h2>Snow Conditions</h2>",
      ),
    ),
    null,
  );
});
