import assert from "node:assert/strict";
import { test } from "node:test";
import { smuggsSource } from "./smuggs";

const URL = "https://www.smuggs.com/conditions/winter-report/";
const TITLE = "No Bull Snow Report | Smugglers\u2019 Notch Resort Vermont";
const HEAD = `<link rel="canonical" href="${URL}"><meta property="og:url" content="${URL}"><meta property="article:modified_time" content="2026-12-26T13:20:03+00:00"><title>${TITLE}</title>`;
const DEPTH_BLOCK = `<p><strong>Snow Depths</strong></p><p>Natural Snow Depth: &#8220;</p><p>Man-Made Snow Depth: 10 to 24&#8243;</p>`;
const BODY = `<nav>Snow Totals Nordic Report</nav><p>Daily Message: 12/30 tickets sold out.</p><p><strong>Report Last Updated:</strong></p><p>12/29/2026 5:37 pm</p><nav>Snow Report Nordic Report</nav><h2>Alpine Trail &amp; <br>Lift Status</h2><h2>Snow Totals</h2><p>7&#8243; New Snowfall</p><p>35&#8243; Season Total</p>${DEPTH_BLOCK}<p><strong>Snow Surfaces</strong></p><p>Primary: Powder</p><h2>Full Alpine Trail &amp; <br>Lift Report</h2><p>Update: 8 inches new, 2 to 6 inches forecast.</p>`;
const page = (body = BODY, head = HEAD) => `<!doctype html><html><head>${head}</head><body>${body}</body></html>`;
const parse = (body = BODY, head = HEAD) => smuggsSource.parse(page(body, head));

test("smuggsSource metadata and sample-shaped report", () => {
  assert.equal(smuggsSource.slug, "smugglers-notch");
  assert.equal(smuggsSource.url, URL);
  assert.deepEqual(parse(), {
    minIn: 10, maxIn: 24, observedAt: "2026-12-29T22:37:00.000Z", label: "Man-made snow only",
  });
});

test("accepts valid timestamps, blank natural variants, and inch depth formats", () => {
  assert.equal(parse(BODY.replace("12/29/2026 5:37 pm", "12/29/2026 12:00 am"))?.observedAt, "2026-12-29T05:00:00.000Z");
  assert.equal(parse(BODY.replace("12/29/2026 5:37 pm", "12/29/2026 12:00 pm"))?.observedAt, "2026-12-29T17:00:00.000Z");
  assert.equal(parse(BODY.replace("12/29/2026 5:37 pm", "07/04/2026 8:15 am"))?.observedAt, "2026-07-04T12:15:00.000Z");
  for (const blank of ["", " ", '"', "&#8221;", "\u201c\u201d", "&#8243;"]) {
    assert.equal(parse(BODY.replace("&#8220;", blank))?.minIn, 10, `blank=${JSON.stringify(blank)}`);
  }
  for (const [raw, minIn, maxIn] of [
    ["1 to 600&#8243;", 1, 600], ["600 to 600\"", 600, 600], ["10 to 24 inches", 10, 24],
    ["10 in. to 24 in.", 10, 24], ["10-24&#8243;", 10, 24], ["10&#8243; to 24&#8243;", 10, 24],
  ] as const) {
    const got = parse(BODY.replace("10 to 24&#8243;", raw));
    assert.deepEqual(got && [got.minIn, got.maxIn], [minIn, maxIn], raw);
  }
});

const dualReport = BODY
  .replace("12/29/2026 5:37 pm", "12/30/2026 9:59 am")
  .replace("<h2>Snow Totals", "<p>9 out of 78 open Trails Open</p><p>3 out of 8 open Lifts Open</p><h2>Snow Totals")
  .replace("&#8220;", "8 to 14&#8243;")
  .replace("10 to 24&#8243;", "16 to 32&#8243;");

test("Smuggs keeps the labelled man-made range when alpine trails have both kinds of snow", () => {
  const expected = { minIn: 16, maxIn: 32, observedAt: "2026-12-30T14:59:00.000Z", label: "Man-made snow only" };
  assert.deepEqual(parse(dualReport), expected);
  assert.deepEqual(parse(dualReport.replace("8 to 14&#8243;", "6 to 20 inches")), expected);
  assert.deepEqual(parse(dualReport.replace("16 to 32&#8243;", "17–30&#8243;")), { ...expected, minIn: 17, maxIn: 30 });
  assert.deepEqual(parse(dualReport.replaceAll("Depth: ", "Depth:")), expected);
  assert.deepEqual(parse(BODY.replace("Depth: 10", "Depth:10")), parse(BODY));
});

test("Smuggs rejects a malformed second measure, closed terrain and ambiguous labels", () => {
  for (const raw of ["14 to 8&#8243;", "0 to 14&#8243;", "8 to 601&#8243;", "8 to 14", "8 to 14 cm", "8 to 14&#8243; / 18&#8243;", "8&#8243; to 14 in.", "trace"]) {
    assert.equal(parse(dualReport.replace("8 to 14&#8243;", raw)), null, raw);
  }
  for (const bad of [
    dualReport.replace("9 out of 78", "0 out of 78"), dualReport.replace("9 out of 78", "79 out of 78"),
    dualReport.replace("9 out of 78", "-9 out of 78"), dualReport.replace("9 out of 78", "1.9 out of 78"),
    dualReport.replace("9 out of 78", "9 out of 0"), dualReport.replace("9 out of 78", "9 out of 78.5"),
    dualReport.replace("9 out of 78", "Closed 9 out of 78"),
    dualReport.replace("Trails Open", "Trails Open 3 out of 78 open Trails Open"),
    dualReport.replace("Natural Snow Depth:", "New Snowfall:"),
    dualReport.replace("Man-Made Snow Depth:", "Natural Snow Depth:"),
    dualReport.replace("16 to 32&#8243;", ""), dualReport.replace("16 to 32&#8243;", "16 to 32 cm"),
    dualReport.replace("16 to 32&#8243;", "16 to 32&#8243; Man-Made Snow Depth: 12 to 20&#8243;"),
  ]) assert.equal(parse(bad), null, bad);
});

test("Smuggs does not publish a man-made range beside a contradictory trail summary", () => {
  const blank = dualReport.replace("8 to 14&#8243;", "&#8220;");
  assert.deepEqual(parse(blank), parse(dualReport));
  assert.equal(parse(blank.replace("9 out of 78", "0 out of 78")), null);
  assert.equal(parse(blank.replace("Trails Open", "Trails Open 0 out of 78 open Trails Open")), null);
});

test("rejects wrong head identity and missing timestamp (never uses article meta)", () => {
  assert.equal(parse(BODY, HEAD.replace(TITLE, "Wrong Title")), null);
  assert.equal(parse(BODY, HEAD.replace("\u2019", "'")), null);
  assert.equal(parse(BODY, HEAD.replace(URL, "https://www.smuggs.com/conditions/nordic-report/")), null);
  assert.equal(parse(BODY, HEAD.replace(`content="${URL}"`, 'content="https://www.smuggs.com/other/"')), null);
  assert.equal(parse(BODY.replace("Report Last Updated:", "Updated:")), null);
  assert.equal(parse(BODY.replace("<p><strong>Report Last Updated:</strong></p><p>12/29/2026 5:37 pm</p>", "")), null);
});

test("rejects out-of-order, Nordic-contaminated, missing, or duplicate sections", () => {
  for (const bad of [
    BODY.replace("<p><strong>Report Last Updated:</strong></p><p>12/29/2026 5:37 pm</p>", "").replace("<h2>Alpine Trail &amp; <br>Lift Status</h2>", "<h2>Alpine Trail &amp; <br>Lift Status</h2><p><strong>Report Last Updated:</strong></p><p>12/29/2026 5:37 pm</p>"),
    `${BODY}<p>Report Last Updated: 12/28/2026 8:00 am</p>`,
    BODY.replace("<p><strong>Report Last Updated:</strong></p><p>12/29/2026 5:37 pm</p>", "<!-- Report Last Updated: 12/29/2026 5:37 pm -->"),
    BODY.replace("<p><strong>Report Last Updated:</strong></p><p>12/29/2026 5:37 pm</p>", "<script>Report Last Updated: 12/29/2026 5:37 pm</script>"),
    BODY.replace("<h2>Alpine Trail &amp; <br>Lift Status</h2>", ""),
    BODY.replace("<h2>Snow Totals</h2>", ""),
    BODY.replace("<h2>Snow Totals</h2>", "<h2>Snow Totals</h2><h2>Snow Totals</h2>"),
    BODY.replace(`<h2>Snow Totals</h2><p>7&#8243; New Snowfall</p><p>35&#8243; Season Total</p>${DEPTH_BLOCK}`, `${DEPTH_BLOCK}<h2>Snow Totals</h2>`),
    BODY.replace("<h2>Snow Totals</h2>", "<h2>Nordic Snow Totals</h2>"),
    BODY.replace("<h2>Full Alpine Trail &amp; <br>Lift Report</h2>", ""),
    BODY.replace(`${DEPTH_BLOCK}<p><strong>Snow Surfaces</strong></p>`, "<p><strong>Snow Surfaces</strong></p>"),
    `${BODY}${DEPTH_BLOCK}`,
    BODY.replace("<h2>Snow Totals</h2>", "<h2>Snow Totals</h2><p>Man-Made Snow Depth: 20 to 30&#8243;</p>"),
    BODY.replace("<h2>Snow Totals</h2>", "<h2>Snow Totals</h2><p>Natural Snow Depth: 4&#8243;</p>"),
    BODY.replace("<p>Natural Snow Depth: &#8220;</p>", ""),
    BODY.replace(DEPTH_BLOCK, "<p><strong>Snow Depths</strong></p><p>Man-Made Snow Depth: 10 to 24&#8243;</p><p>Natural Snow Depth: &#8220;</p>"),
    BODY.replace("Man-Made Snow Depth: 10 to 24&#8243;", "Man-Made Snow Depth: 10 to 24&#8243;</p><p>Extra: 12&#8243;"),
    BODY.replace("<p><strong>Snow Surfaces</strong></p>", ""),
    BODY.replace("10 to 24&#8243;</p><p><strong>Snow Surfaces</strong></p>", "10 to 24&#8243;</p><h2>Full Alpine Trail &amp; <br>Lift Report</h2><p><strong>Snow Surfaces</strong></p>").replace("<h2>Full Alpine Trail &amp; <br>Lift Report</h2><p>Update", "<p>Update"),
  ]) assert.equal(parse(bad), null, bad);
});

test("rejects conflicting natural readings, malformed dates, missing units, and invalid values", () => {
  for (const val of ["0&#8243;", "4&#8243;", "6 to 12&#8243;", "trace", "N/A", "-", "&ldquo;"]) {
    assert.equal(parse(BODY.replace("&#8220;", val)), null, `natural=${val}`);
  }
  for (const ts of [
    "02/29/2026 5:37 pm", "13/01/2026 5:37 pm", "12/32/2026 5:37 pm", "12/29/2026 0:37 am",
    "12/29/2026 13:37 pm", "12/29/2026 5:60 pm", "12/29/26 5:37 pm", "1/5/2026 5:37 pm",
    "2026-12-29 5:37 pm", "12/29/2026 5:37:00 pm", "12/29/2026 5:37 pm EST",
    "12/29/2026 5:37 pm UTC", "12/29/2026 5:37 pm 2026", "12/29/2026 5:37 pm.",
    "03/08/2026 2:30 am", "11/01/2026 1:30 am",
  ]) assert.equal(parse(BODY.replace("12/29/2026 5:37 pm", ts)), null, `ts=${ts}`);
  for (const depth of [
    "10 to 24", "10&#8243; to 24", '10" to 24 inches', "10 to 24 cm", "10 to 24 ft",
    "10 to 24&#8242;", "10.5 to 24&#8243;", "24 to 10&#8243;", "0 to 24&#8243;",
    "1 to 601&#8243;", "-5 to 10&#8243;", "18&#8243;", "10 to 24&#8243; / 30&#8243;",
  ]) assert.equal(parse(BODY.replace("10 to 24&#8243;", depth)), null, `depth=${depth}`);
});
