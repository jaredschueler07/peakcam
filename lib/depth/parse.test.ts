import assert from "node:assert/strict";
import test from "node:test";
import { localReportTime, parseRange, reportText } from "./parse";

test("Canadian resort reports use permanent local clock rules without losing the 2026 spring gap", () => {
  assert.equal(localReportTime("December 29, 2026 9:47 AM", "America/Edmonton"), "2026-12-29T15:47:00.000Z");
  assert.equal(localReportTime("December 29, 2026 9:47 AM", "America/Vancouver"), "2026-12-29T16:47:00.000Z");
  assert.equal(localReportTime("November 1, 2026 1:30 AM", "America/Edmonton"), "2026-11-01T07:30:00.000Z");
  assert.equal(localReportTime("November 2, 2025 1:30 AM", "America/Edmonton"), null);
  assert.equal(localReportTime("March 8, 2026 2:30 AM", "America/Vancouver"), null);
});

test("reportText strips active blocks, comments, tags and decodes entities once", () => {
  const html =
    `<!-- hidden 99-100" --><script>var x = 1; /* 1-2" */</script><style>.a{color:red}</style>` +
    `<div><dt>Base Depth</dt><dd>34&ndash;46&Prime;</dd><p>Temp &lt; 32&deg; &amp;amp; 12&nbsp;-&nbsp;24&#34; &#x2013; ok</p></div>`;
  assert.equal(reportText(html), `Base Depth 34–46″ Temp < 32° &amp; 12 - 24" – ok`);
  assert.equal(reportText(`a < 5 and 5 > 2 <br/>b&prime;c`), `a < 5 and 5 > 2 b′c`);
  assert.equal(reportText(`<script>unclosed`), ``);
  assert.equal(reportText(`<!-- unclosed`), ``);
  assert.equal(reportText(`&#99999999;&unknown;&constructor;&quot;12&quot;`), `&#99999999;&unknown;&constructor;"12"`);
  for (const html of ["<script ".repeat(20_000), "<a ".repeat(20_000)]) {
    const start = performance.now();
    assert.equal(typeof reportText(html), "string");
    assert.ok(performance.now() - start < 200, "reportText took too long");
  }
});

test("parseRange accepts isolated positive whole inch ranges", () => {
  assert.deepEqual(parseRange("12 - 24 in."), { minIn: 12, maxIn: 24 });
  assert.deepEqual(parseRange('12-24"'), { minIn: 12, maxIn: 24 });
  assert.deepEqual(parseRange("12″–24″"), { minIn: 12, maxIn: 24 });
  assert.deepEqual(parseRange("12 - 24 inches"), { minIn: 12, maxIn: 24 });
  assert.deepEqual(parseRange(" 12-24 "), { minIn: 12, maxIn: 24 });
  assert.deepEqual(parseRange("12 in. — 24 in."), { minIn: 12, maxIn: 24 });
  assert.deepEqual(parseRange("12-12 inch"), { minIn: 12, maxIn: 12 });
  assert.deepEqual(parseRange(reportText("34-46&quot;")), { minIn: 34, maxIn: 46 });
  for (const bad of [
    "", "0-12 in.", "24-12 in.", "12.5-24 in.", "12-24.5\"", "12-24 cm", "Base 12-24 in.", "12-24 in. today",
    '12" - 24', '12" - 24 in.', "8:30am - 4:00pm", '-12-24"', "12-24.", "12-24-30", "12 to 24 in.",
  ]) assert.equal(parseRange(bad), null, `expected null for ${JSON.stringify(bad)}`);
});

test("localReportTime parses supported US English and ISO local formats", () => {
  assert.equal(localReportTime("Updated December 23, 2026 at 5:40 AM MST", "America/Denver"), "2026-12-23T12:40:00.000Z");
  assert.equal(localReportTime("07:04am, December 23, 2026", "America/New_York"), "2026-12-23T12:04:00.000Z");
  assert.equal(localReportTime("07:04am EST, December 23, 2026", "America/New_York"), "2026-12-23T12:04:00.000Z");
  assert.equal(localReportTime("Wednesday, December 23, 2026 7:05am", "America/New_York"), "2026-12-23T12:05:00.000Z");
  assert.equal(localReportTime("Last Updated: Wed, Dec. 23, 2026 at 7:05 a.m.", "America/New_York"), "2026-12-23T12:05:00.000Z");
  assert.equal(localReportTime("2026-12-23 07:30:00", "America/Denver"), "2026-12-23T14:30:00.000Z");
  assert.equal(localReportTime("December 23, 2026 at 12:00 AM", "America/Denver"), "2026-12-23T07:00:00.000Z");
  assert.equal(localReportTime("December 23, 2026 at 12:00 PM", "America/Denver"), "2026-12-23T19:00:00.000Z");
  assert.equal(localReportTime("July 15, 2026 at 5:40 AM MDT", "America/Denver"), "2026-07-15T11:40:00.000Z");
  assert.equal(localReportTime("July 15, 2026 at 5:40 AM MST", "America/Phoenix"), "2026-07-15T12:40:00.000Z");
  assert.equal(localReportTime("February 29, 2024 at 7:00 AM MST", "America/Denver"), "2024-02-29T14:00:00.000Z");
  assert.equal(localReportTime(reportText("Updated:&nbsp;December 23, 2026 8:46&nbsp;am"), "America/Los_Angeles"), "2026-12-23T16:46:00.000Z");
});

test("localReportTime handles DST gaps, ambiguity, invalid dates and mismatched zones", () => {
  assert.equal(localReportTime("March 8, 2026 at 2:30 AM", "America/Denver"), null);
  assert.equal(localReportTime("2026-03-08 02:30:00", "America/Denver"), null);
  assert.equal(localReportTime("November 1, 2026 at 1:30 AM", "America/Denver"), null);
  assert.equal(localReportTime("2026-11-01 01:30:00", "America/Denver"), null);
  assert.equal(localReportTime("November 1, 2026 at 1:30 AM MDT", "America/Denver"), "2026-11-01T07:30:00.000Z");
  assert.equal(localReportTime("November 1, 2026 at 1:30 AM MST", "America/Denver"), "2026-11-01T08:30:00.000Z");
  assert.equal(localReportTime("November 1, 2026 at 1:30 AM", "America/Phoenix"), "2026-11-01T08:30:00.000Z");
  for (const [text, zone] of [
    ["February 29, 2026 at 7:00 AM", "America/Denver"], ["April 31, 2026 at 7:00 AM", "America/Denver"],
    ["Thursday, December 23, 2026 7:05am", "America/New_York"], ["constructor, December 23, 2026 7:05am", "America/New_York"],
    ["December 23, 2026 at 0:30 AM", "America/Denver"], ["December 23, 2026 at 16:00 PM", "America/Denver"],
    ["December 23, 2026 at 7:60 AM", "America/Denver"], ["2026-12-23 24:00:00", "America/Denver"],
    ["2026-02-29 07:30:00", "America/Denver"], ["Updated December 23, 2026 at 5:40 AM PST", "America/Denver"],
    ["Updated December 23, 2026 at 5:40 AM MDT", "America/Denver"], ["Updated July 15, 2026 at 5:40 AM MST", "America/Denver"],
    ["December 23, 2026 7:10 AM local", "America/Denver"], ["December 23, 2026 7:10 AM MST", "Not/A_Zone"],
  ]) assert.equal(localReportTime(text, zone), null, `expected null for ${JSON.stringify([text, zone])}`);
});
