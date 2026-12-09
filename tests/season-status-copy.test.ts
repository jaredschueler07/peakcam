import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { StatusChip } from "../components/resort/StatusChip";
import { OpeningDatesTable, type OpeningTableResort } from "../components/openings/OpeningDatesTable";
import { OpeningDatesByState, stateSummaryLine } from "../components/openings/OpeningDatesByState";
import { OpeningSummaryChips } from "../components/openings/OpeningSummaryChips";
import { groupOpeningsByState, openingSummary, sortForTable, type ResortOpening } from "../lib/openings";

// audit #10: what the status surfaces print. The rules (deriveStatus, the
// openings helpers, the score points) are pinned in lib/*.test.ts; these
// tests pin the words a visitor reads.

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();

function resort(id: string, name: string, state = "CO", lat = 39.6): OpeningTableResort {
  return { id, name, slug: id, state, lat, camCount: 2 };
}
function opening(over: Partial<ResortOpening> & { resort_id: string }): ResortOpening {
  return { id: `o-${over.resort_id}`, season: "2026-27", projected_open: null, confirmed_open: null, closing_date: null, source_url: null, notes: null, updated_at: "2026-10-01T00:00:00Z", ...over };
}

const DAY = "2026-12-08";
const RESORTS = [resort("taos", "Taos Ski Valley", "NM"), resort("vail", "Vail Mountain"), resort("eldora", "Eldora"), resort("wolf-creek", "Wolf Creek"), resort("monarch", "Monarch Mountain")];
const ROWS = [
  opening({ resort_id: "taos", projected_open: "2026-11-26" }), // projection passed, nothing confirmed
  opening({ resort_id: "vail", confirmed_open: "2026-11-13" }), // open
  opening({ resort_id: "wolf-creek", projected_open: "2026-12-18" }), // projection still ahead
  opening({ resort_id: "monarch", projected_open: "2026-12-04" }), // projection passed
];

// ── 10.3: a projected date that has passed ───────────────────

test("the status chip reads Opening unconfirmed for a passed projection and keeps data-status UNKNOWN", () => {
  const passed = renderToStaticMarkup(createElement(StatusChip, { status: "UNKNOWN", source: "none", projectionPassed: true, sentence: "As of Dec 8, Taos Ski Valley has no confirmed operating status: it was projected to open Nov 26 and that has not been confirmed." }));
  assert.match(passed, /data-status="UNKNOWN"/);
  assert.match(passed, /border-dashed/, "same dashed style as Status unknown");
  assert.match(text(passed), /^Opening unconfirmed \. As of Dec 8, Taos Ski Valley has no confirmed operating status: it was projected to open Nov 26/);
  assert.doesNotMatch(passed, /Status unknown/);

  const plain = renderToStaticMarkup(createElement(StatusChip, { status: "UNKNOWN", source: "none" }));
  assert.match(text(plain), /^Status unknown$/);
  // The flag never relabels another status.
  assert.match(text(renderToStaticMarkup(createElement(StatusChip, { status: "PRE_SEASON", source: "profile", projectionPassed: true }))), /^Pre-season \(projected\)$/);
  assert.match(text(renderToStaticMarkup(createElement(StatusChip, { status: "OPEN", source: "operator", projectionPassed: true }))), /^Open$/);
});

test("/opening-dates: passed projections stay in the Projected group, after the dates still ahead, with an Unconfirmed pill", () => {
  const groups = sortForTable(ROWS, RESORTS, DAY);
  const html = renderToStaticMarkup(createElement(OpeningDatesTable, { groups }));
  const projected = html.slice(html.indexOf('id="openings-projected"'), html.indexOf('id="openings-tba"'));
  assert.match(text(projected), /Projected \(3\) The resort's stated target or a third-party projection, until the resort confirms\. Rows marked Unconfirmed are past their date with no announcement and no lift-feed reading yet\./);
  // Wolf Creek (ahead) first, then the two that have passed, oldest first.
  const order = ["Wolf Creek", "Taos Ski Valley", "Monarch Mountain"].map((name) => projected.indexOf(`>${name}<`));
  assert.ok(order.every((i) => i > 0) && order[0] < order[1] && order[1] < order[2], `order ${order.join(",")}`);
  const pills = [...projected.matchAll(/uppercase tracking-\[0\.08em\][^>]*>(?:<span[^>]*><\/span>)?([^<]+)</g)].map((m) => m[1]);
  assert.deepEqual(pills, ["Projected", "Unconfirmed", "Unconfirmed"]);
  // The passed rows still show their projected date.
  assert.match(projected, /datetime="2026-11-26"/i);
});

test("/opening-dates: the summary chip and the state sentence count the projections past their date", () => {
  const groups = sortForTable(ROWS, RESORTS, DAY);
  const chips = text(renderToStaticMarkup(createElement(OpeningSummaryChips, { summary: openingSummary(groups, DAY) })));
  assert.match(chips, /3 projected 2 past their date/);
  const one = sortForTable(ROWS.filter((r) => r.resort_id !== "monarch"), RESORTS, DAY);
  assert.match(text(renderToStaticMarkup(createElement(OpeningSummaryChips, { summary: openingSummary(one, DAY) }))), /2 projected 1 past its date/);
  const none = sortForTable(ROWS, RESORTS, "2026-11-20");
  assert.doesNotMatch(text(renderToStaticMarkup(createElement(OpeningSummaryChips, { summary: openingSummary(none, "2026-11-20") }))), /past/);

  const states = groupOpeningsByState(groups, DAY);
  const co = states.find((s) => s.key === "CO")!;
  assert.equal(stateSummaryLine(co), "1 of 4 Colorado resorts is open now; next up is Wolf Creek on Fri, Dec 18 (projected). 2 projected (1 past its date, unconfirmed), 1 TBA.");
  const nm = states.find((s) => s.key === "NM")!;
  assert.equal(stateSummaryLine(nm), "None of the 1 New Mexico resort is open yet. 1 projected (1 past its date, unconfirmed).");
  const byState = renderToStaticMarkup(createElement(OpeningDatesByState, { states }));
  const taos = byState.slice(byState.indexOf(">Taos Ski Valley<"));
  assert.match(text(taos.slice(0, taos.indexOf("</li>"))), /Thu, Nov 26 Unconfirmed$/);
});

// ── 10.7: "Open" on /opening-dates means the season has started ──

test("/opening-dates: the Open now group says the season is under way, not that lifts are turning today", () => {
  const groups = sortForTable(ROWS, RESORTS, DAY);
  const html = renderToStaticMarkup(createElement(OpeningDatesTable, { groups }));
  const open = text(html.slice(html.indexOf('id="openings-open"'), html.indexOf('id="openings-projected"')));
  assert.match(open, /Open now \(1\) Season under way\. Some resorts run limited days early on; each resort page shows today's lifts\./);
  assert.doesNotMatch(html, /Lifts are turning/);

  // The in-season note is in the page file (a server component that reads Supabase), so its wording is pinned from source.
  const page = readFileSync(join(__dirname, "..", "app", "opening-dates", "page.tsx"), "utf8");
  assert.doesNotMatch(page, /spinning lifts today/);
  assert.match(page, /have started their season\./);
  assert.match(page, /Check a resort&apos;s page for today&apos;s lifts/);
});

test("/opening-dates: the summary chips count open resorts and confirmed dates ahead separately", () => {
  // Vail opened on a confirmed date, Eldora on the lift feed with only a projection on file, Monarch is confirmed ahead.
  const rows = [
    opening({ resort_id: "vail", confirmed_open: "2026-11-13" }),
    opening({ resort_id: "eldora", projected_open: "2026-11-20", feed_open: "2026-11-21" }),
    opening({ resort_id: "monarch", confirmed_open: "2026-12-12" }),
    opening({ resort_id: "wolf-creek", projected_open: "2026-12-18" }),
  ];
  const summary = openingSummary(sortForTable(rows, RESORTS, DAY), DAY);
  assert.deepEqual([summary.open, summary.confirmed], [2, 3], "the summary shape is unchanged: confirmed still includes the open rows");
  const chips = text(renderToStaticMarkup(createElement(OpeningSummaryChips, { summary })));
  assert.match(chips, /^2 open 1 confirmed ahead Next to open Monarch Mountain Sat, Dec 12 1 projected 1 date TBA$/);
  assert.doesNotMatch(chips, /3 confirmed/, "a feed-opened resort is not counted as a confirmed date");
});

// review r4-2: the resort page's "season opening" Event was emitted while the opening was ahead on US
// Pacific's day; the chip on the same page reads the resort's own day. The page is an async Server Component
// over live reads, so its guard is pinned at the source; the helper it calls is tested in lib/openings.test.ts.
test("the resort page's opening Event is guarded on the resort's own calendar day, like its status chip", () => {
  const page = readFileSync(join(__dirname, "..", "app", "resorts", "[slug]", "page.tsx"), "utf8");
  assert.match(page, /const openingDate = opening \? upcomingOpeningDay\(opening, conditions\.localDate\) : null;/);
  assert.doesNotMatch(page, /toPacificDay/, "nothing on the resort page is decided on US Pacific's day");
});
