import assert from "node:assert/strict";
import { test } from "node:test";
import { revelstokeSource } from "./revelstoke";
import { MAX_BODY } from "./report-body";

const TITLE = "Printable Snow Report | Revelstoke Mountain Resort | British Columbia, Canada";
const HEADERS = ["New Snow (reset at 3pm)", "24h Snow", "7 Day Snow", "Season Total", "Base Depth"];
const AVY = `<td rowspan="4" width="25%"><div><h3>Backcountry Avalanche Ratings</h3><table width="100%"><tbody><tr><th>Zone A</th><td>777 cm</td></tr><tr><th>Zone B</th><td>Moderate</td></tr></tbody></table></div></td>`;
const WEATHER = `<tr><th>High Temp</th><th>Mid Temp</th><th>Base Temp</th><th>Wind</th><th>Dir</th></tr><tr><td>-7 C</td><td>-4 C</td><td>1 C</td><td>35 km/h</td><td>SE</td></tr>`;

function page(opts: {
  title?: string;
  h1?: string;
  stamp?: string;
  headers?: string[];
  snow?: string[];
  avy?: string;
  weather?: string;
  extraRows?: string;
  headExtra?: string;
  bodyBefore?: string;
  bodyAfter?: string;
  tableAttrs?: string;
  wrapTable?: boolean;
} = {}): string {
  const ths = (opts.headers ?? HEADERS).map((h) => `<th>${h}</th>`).join("");
  const tds = (opts.snow ?? ["0 cm", "15 cm", "59 cm", "416 cm", "146 cm"]).map((v) => `<td>${v}</td>`).join("");
  const table = `<table${opts.tableAttrs ?? ' class="snow-report-table" width="100%"'}><tbody><tr>${ths}${opts.avy ?? AVY}</tr><tr>${tds}</tr>${opts.weather ?? WEATHER}${opts.extraRows ?? ""}</tbody></table>`;
  const inner = opts.wrapTable === false ? table : `<div class="printable-snow-report"><div class="printable-snow-report__header"><h1 class="hdr-three">${opts.h1 ?? "Snow Report"}</h1><h2 class="hdr-16">${opts.stamp ?? "Report Author - Tuesday, December 29, 2026 5:21pm"}</h2></div><div class="printable-snow-report__table">${table}</div></div>`;
  return `<!DOCTYPE html><html><head><title>${opts.title ?? TITLE}</title>${opts.headExtra ?? ""}</head><body>${opts.bodyBefore ?? ""}${inner}${opts.bodyAfter ?? ""}</body></html>`;
}

test("source metadata matches official report URLs", () => {
  assert.equal(revelstokeSource.slug, "revelstoke");
  assert.equal(revelstokeSource.url, "https://www.revelstokemountainresort.com/mountain/conditions/snow-report/");
  assert.equal(revelstokeSource.feedUrl, "https://www.revelstokemountainresort.com/internal/printable-avalanche-report/");
});

test("parses valid reports, ignores decoy avalanche table and outer scripts", () => {
  assert.deepEqual(
    revelstokeSource.parse(page({
      snow: ["0 cm", "15 cm", "59 cm", "416 cm", "148 cm"],
      headExtra: `<script>var x = "<table class='snow-report-table'></table>";</script><style>.x{color:red}</style>`,
      bodyBefore: `<!-- header --><noscript><p>Enable JS</p></noscript>`,
      bodyAfter: `<p>Forecast Snow: 99 cm Base Depth 250 cm</p><script defer></script>`,
    })),
    { minIn: 58, maxIn: 58, observedAt: "2026-12-30T00:21:00.000Z", label: "Base (report time)" },
  );
  assert.deepEqual(
    revelstokeSource.parse(page({ stamp: "Report Author - Tuesday, December 29, 2026 5:21pm" })),
    { minIn: 57, maxIn: 57, observedAt: "2026-12-30T00:21:00.000Z", label: "Base (report time)" },
  );
  assert.deepEqual(
    revelstokeSource.parse(page({
      stamp: "Patrol-Desk &amp; Ops - Tuesday, December 29, 2026 4:16pm",
      snow: ["0 cm", "12 cm", "40 cm", "300 cm", "147 cm"],
    })),
    { minIn: 58, maxIn: 58, observedAt: "2026-12-29T23:16:00.000Z", label: "Base (report time)" },
  );
});

test("accepts varied valid numbers, clocks, entities, and compact 2-row table", () => {
  assert.deepEqual(
    revelstokeSource.parse(page({ snow: ["0 cm", "0 cm", "0 cm", "0 cm", "2 cm"], stamp: "A - Tuesday, December 29, 2026 12:00am" })),
    { minIn: 1, maxIn: 1, observedAt: "2026-12-29T07:00:00.000Z", label: "Base (report time)" },
  );
  assert.deepEqual(
    revelstokeSource.parse(page({ snow: ["5&nbsp;cm", "10 cm", "20 cm", "500 cm", "1525 cm"], stamp: "Shift Lead - Tuesday, December 29, 2026 12:30pm" })),
    { minIn: 600, maxIn: 600, observedAt: "2026-12-29T19:30:00.000Z", label: "Base (report time)" },
  );
  assert.deepEqual(
    revelstokeSource.parse(page({ avy: "", weather: "", snow: ["1 cm", "2 cm", "3 cm", "4 cm", "250 cm"], stamp: "Desk - Monday, December 28, 2026 9:05am" })),
    { minIn: 98, maxIn: 98, observedAt: "2026-12-28T16:05:00.000Z", label: "Base (report time)" },
  );
});

test("rejects bad identity, duplicate markup, scripts in data, and bad timestamps", () => {
  for (const bad of [
    "",
    "x".repeat(MAX_BODY + 1),
    page({ title: "Other Resort | Snow Report" }),
    page({ headExtra: `<title lang="en">${TITLE}</title>` }),
    page({ title: `Printable Snow Report<script>x</script> | Revelstoke Mountain Resort | British Columbia, Canada` }),
    page({ h1: "Conditions" }),
    page().replace('class="hdr-16"', 'class="forecast-time"'),
    page({ bodyAfter: "<h1>Snow Report</h1>" }),
    page({ bodyAfter: `<div class="printable-snow-report__header"><h1>Snow Report</h1><h2>A - Tuesday, December 29, 2026 5:21pm</h2></div>` }),
    page({ bodyBefore: `<script>unclosed` }),
    page({ bodyAfter: page().replace("<!DOCTYPE html>", "") }),
    page({ stamp: "Tuesday, December 29, 2026 5:21pm" }),
    page({ stamp: "123 - Tuesday, December 29, 2026 5:21pm" }),
    page({ stamp: "A - B - Tuesday, December 29, 2026 5:21pm" }),
    page({ stamp: `${"A".repeat(81)} - Tuesday, December 29, 2026 5:21pm` }),
    page({ stamp: "Report Author - Wednesday, December 29, 2026 5:21pm" }),
    page({ stamp: "Report Author - Tue, Dec 29, 2026 5:21pm" }),
    page({ stamp: "Report Author - Sunday, February 30, 2026 5:21pm" }),
    page({ stamp: "Report Author - Tuesday, December 29, 2026 17:21" }),
    page({ stamp: "Report Author - Tuesday, December 29, 2026 05:21pm" }),
    page({ stamp: "Report Author - Tuesday, December 29, 2026 5:21pm PST" }),
    page({ stamp: "Report Author - Tuesday, December 29, 2026 5:60pm" }),
    page({ stamp: "Report Author - Tuesday, December 29, 2026" }),
  ]) assert.equal(revelstokeSource.parse(bad), null);
  assert.equal(revelstokeSource.parse(null as unknown as string), null);
  assert.equal(revelstokeSource.parse(page().replace("146 cm", "146 cm\0")), null);
});

test("rejects tampered tables, headers, avalanche cell, rows, and numeric values", () => {
  for (const bad of [
    page({ tableAttrs: ' class="snow-report-table extra"' }),
    page({ bodyAfter: `<table class="snow-report-table"><tbody></tbody></table>` }),
    page({ bodyBefore: `<table><tbody><tr><td>`, bodyAfter: `</td></tr></tbody></table>` }),
    page({ headers: ["New Snow (reset at 3pm)", "24h Snow", "7 Day Snow", "Base Depth", "Season Total"] }),
    page({ headers: ["New Snow (reset at 3pm)", "24h Snow", "7 Day Snow", "Season Total"] }),
    page({ headers: ["New Snow (reset at 3pm)", "24h Snow", "7 Day Snow", "Season Total", "Base Depth", "Extra"] }),
    page({ headers: ["New Snow (reset at 3pm)", "24h Snow", "7 Day Snow", "Base Depth", "Base Depth"] }),
    page({ avy: `<td rowspan="4"><h3>Wrong</h3><table><tbody><tr><th>A</th><td>1</td></tr></tbody></table></td>` }),
    page({ avy: `<td colspan="2" rowspan="4"><h3>Backcountry Avalanche Ratings</h3><table><tbody><tr><th>A</th><td>1</td></tr></tbody></table></td>` }),
    page({ avy: `<td rowspan="9"><h3>Backcountry Avalanche Ratings</h3><table><tbody><tr><th>A</th><td>1</td></tr></tbody></table></td>` }),
    page({ avy: "", weather: "<tr><td>1</td><td>2</td><td>3</td><td>4</td><td>5</td></tr>" }),
    page({ avy: "", weather: "", extraRows: "<tr><td>0 cm</td><td>1 cm</td><td>2 cm</td><td>3 cm</td><td>146 cm</td></tr>" }),
    page({ extraRows: "<tr><td>x</td></tr>" }),
    page({ weather: `<tr>${HEADERS.map((h) => `<th>${h}</th>`).join("")}</tr><tr><td>0 cm</td><td>1 cm</td><td>2 cm</td><td>3 cm</td><td>146 cm</td></tr>` }),
    page({ weather: `<tr><th>A</th><th>B</th><th>C</th><th>D</th><th>E</th></tr><tr><td>0 cm</td><td>1 cm</td><td>2 cm</td><td>3 cm</td><td>146 cm</td></tr>` }),
    ...["0 cm", "1 cm", "1526 cm", "0146 cm", "00 cm", "146.5 cm", "146,5 cm", "140-150 cm", "140–150 cm", "-146 cm", "146 in", "146 m", "146CM", "146cm", "146", "", "N/A", "146 cm approx", "146<script></script> cm", "146<!--x--> cm", "<span>146 cm</span>"].map((v) =>
      page({ snow: ["0 cm", "15 cm", "59 cm", "416 cm", v] }),
    ),
    page({ snow: ["-1 cm", "15 cm", "59 cm", "416 cm", "146 cm"] }),
    page({ snow: ["0 cm", "15 cm", "59 cm", "416 cm"] }),
    page().replace("<td>146 cm</td>", '<td colspan="1">146 cm</td>'),
    page().replace("<th>Base Depth</th>", '<th rowspan="1">Base Depth</th>'),
    page().replace("<tbody><tr><th>New Snow", "<thead><tr><th>New Snow").replace("</tr><tr><td>0 cm", "</tr></thead><tbody><tr><td>0 cm"),
    `<html><head><title>${TITLE}</title></head><body><script>1</script>${AVY}</body></html>`,
    `<table class="snow-report-table"><tbody><tr><td>146 cm</td></tr></tbody></table>`,
  ]) assert.equal(revelstokeSource.parse(bad), null);
});

test("handles large malformed input within bounded time", () => {
  const start = Date.now();
  assert.equal(revelstokeSource.parse("<table>".repeat(50_000)), null);
  assert.equal(revelstokeSource.parse("<!--".repeat(50_000)), null);
  assert.ok(Date.now() - start < 2_000);
});
