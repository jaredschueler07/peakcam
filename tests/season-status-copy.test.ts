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
import { CURRENT_SEASON, groupOpeningsByState, isOpeningToday, openingSummary, sortForTable, type ResortOpening } from "../lib/openings";
import { cronOpeningsToMail, feedOpeningMailVerdict } from "../lib/alerts/feed-opening-email";
import { serializeSeason } from "../lib/public-api/serialize";
import { buildLlmsFull } from "../lib/public-api/llms-full";
import { buildGptInstructions } from "../lib/public-api/gpt-instructions";
import { buildOpenApiDocument } from "../lib/public-api/openapi";
import { buildJsonSchemas, schemaFileStem } from "../lib/public-api/json-schemas";
import { ResortStatusSchema, publicApiRegistry } from "../lib/public-api/schema";
import MethodologyPage from "../app/methodology/page";
import type { ResortWithData } from "../lib/types";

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

// review r4-3: a season known only by a published closing date that is still ahead reads OPEN (the Andes rows:
// openingStatus, deriveStatus and deriveSeasonState all say so, `statusBasis: closing_date`). Seven published
// legends listed what OPEN can rest on with the word "only" and left that basis out, one of them right under a
// row that used it.
test("every legend that says what OPEN rests on names the in-season closing date too", () => {
  // The rule itself, on the reviewer's fixture: Ski Portillo in August, closing Oct 11, nothing else on file.
  const portillo = {
    id: "portillo", name: "Ski Portillo", slug: "ski-portillo", state: "Chile", country: "CL", region: "Andes", lat: -32.84, lng: -70.13,
    snotel_station_id: null, snow_report: null, cams: [], cond_rating: "fair",
  } as unknown as ResortWithData;
  const season = serializeSeason(portillo, { now: new Date("2026-08-20T18:00:00Z"), opening: opening({ resort_id: "portillo", season: "2026", closing_date: "2026-10-11" }) });
  assert.deepEqual([season.status, season.operatingStatus, season.statusBasis, season.openedOn], ["open", "OPEN", "closing_date", null]);

  const read = (file: string) => readFileSync(join(__dirname, "..", ...file.split("/")), "utf8");
  const api = buildOpenApiDocument() as unknown as { components: { schemas: { Season: { properties: Record<string, { description: string }> }; ResortStatus: { description?: string } } } };
  const methodology = text(renderToStaticMarkup(createElement(MethodologyPage)).replace(/<script[\s\S]*?<\/script>/g, " "));
  const llms = buildLlmsFull();
  const legends: Record<string, string> = {
    "get_resort_conditions description (lib/mcp/tools.ts)": read("lib/mcp/tools.ts").match(/OPEN only on [^;)]*never by default/)?.[0] ?? "",
    "get_opening_dates legend (lib/mcp/tools.ts)": read("lib/mcp/tools.ts").match(/`open` without a confirmed date rests on [^;]*;/)?.[0] ?? "",
    "Season.operatingStatus (OpenAPI)": api.components.schemas.Season.properties.operatingStatus.description.match(/`OPEN`:[^.]*\./)?.[0] ?? "",
    "ResortStatus (registry)": (publicApiRegistry.get(ResortStatusSchema)?.description ?? "").match(/`OPEN`:[^.]*\./)?.[0] ?? "",
    // review fix-4: the registry text is what a client reads only once it is published, so read the published copies.
    "ResortStatus (OpenAPI components)": (api.components.schemas.ResortStatus.description ?? "").match(/`OPEN`:[^.]*\./)?.[0] ?? "",
    "ResortStatus (/.well-known/schemas/resort-status.json)": ((buildJsonSchemas() as Record<string, { description?: string }>)[schemaFileStem("ResortStatus")]?.description ?? "").match(/`OPEN`:[^.]*\./)?.[0] ?? "",
    "llms-full.txt season status": llms.match(/`open` once a resort-confirmed date has passed[^;]*;/)?.[0] ?? "",
    "llms-full.txt conditions status": llms.match(/`data\.status` is OPEN only on [^;]*;/)?.[0] ?? "",
    "markdown Status and freshness footer": read("lib/public-api/markdown-page.ts").match(/Status is OPEN only on [^.]*\./)?.[0] ?? "",
    "/methodology#status": methodology.match(/A resort reads open only when [^.]*\. /)?.[0] ?? "",
    // review fix-3: the Custom GPT instructions were an eighth, and follow their list with "Never call a resort open on any other basis".
    "gpt-instructions.md operating status": buildGptInstructions().match(/`data\.reasons` saying what it rests on \([^)]*\)\. Quote its `sentence`\. Never call a resort open on any other basis/)?.[0] ?? "",
  };
  for (const [where, sentence] of Object.entries(legends)) {
    assert.ok(sentence.length > 40, `${where}: the sentence was not found, update this test`);
    assert.match(sentence, /published closing date (that is )?still ahead/, `${where} lists what OPEN rests on and leaves out an in-season closing date: "${sentence}"`);
  }
  // The row the get_opening_dates legend sits under, and the season schema, already said it.
  assert.match(api.components.schemas.Season.properties.status.description, /a Southern-hemisphere season is still inside its closing date/);
  assert.match(api.components.schemas.Season.properties.statusBasis.description, /`closing_date`: a published closing date \(in season: open; passed: closed\)/);
});

// review r4-5: /opening-dates said in three places that only a confirmed date triggers an opening-day email.
// The email code has two paths: the morning cron mails on a confirmed date, and the lift-feed path mails the
// same day a resort's feed first shows a sustained lift day, with only a projection on file. A projection by
// itself never mails.
test("/opening-dates says what triggers an opening-day email as the two email paths do", () => {
  // What the code does, on a Colorado resort (Mountain time) the morning of Dec 8.
  const morning = new Date("2026-12-08T17:30:00Z"); // 10:30 MST
  const co = { name: "Wolf Creek", slug: "wolf-creek", state: "CO", country: "US", lat: 37.47, lng: -106.79 };
  const row = (over: { confirmed_open?: string | null; feed_open?: string | null }) => ({ resort_id: "wolf-creek", season: CURRENT_SEASON, confirmed_open: null, feed_open: null, resorts: co, ...over });
  // 1. A sustained lift-feed opening today, with only a projection on file: mailed the same day.
  assert.deepEqual(feedOpeningMailVerdict(row({ feed_open: "2026-12-08" }), morning), { mail: true, timeZone: "America/Denver" });
  // ...but not once the lift day is over, and not for a feed day that is no longer today.
  assert.equal(feedOpeningMailVerdict(row({ feed_open: "2026-12-08" }), new Date("2026-12-08T23:30:00Z")).mail, false);
  assert.equal(feedOpeningMailVerdict(row({ feed_open: "2026-12-07" }), morning).mail, false);
  // 2. A confirmed date: the morning cron's rows are the ones whose confirmed date is today (and the feed path stands aside).
  assert.equal(isOpeningToday({ confirmed_open: "2026-12-08" }, "2026-12-08"), true);
  assert.equal(feedOpeningMailVerdict(row({ confirmed_open: "2026-12-08", feed_open: "2026-12-08" }), morning).mail, false);
  assert.equal(cronOpeningsToMail([{ feed_open: null }, { feed_open: "2026-12-08" }, { feed_open: "2026-12-05" }], "2026-12-08").length, 2);
  // 3. A projection alone: neither path.
  assert.equal(isOpeningToday({ confirmed_open: null }, "2026-12-08"), false);
  assert.deepEqual(feedOpeningMailVerdict(row({}), morning), { mail: false, reason: "no feed opening on file" });

  // What the page says. It is an async Server Component over live reads, so the copy is pinned at the source.
  const page = readFileSync(join(__dirname, "..", "app", "opening-dates", "page.tsx"), "utf8").replace(/\s+/g, " ");
  assert.doesNotMatch(page, /are the only ones that trigger an opening-day email/);
  assert.doesNotMatch(page, /only a confirmed date triggers an opening-day email/);
  // The pre-season note, the table footnote and the FAQ each name both triggers and rule out a bare projection.
  assert.match(page, /An opening-day email goes out the morning a confirmed date arrives, or the same day a resort&apos;s lift feed first shows a sustained day of lifts running; never on a projection alone\./);
  assert.match(page, /a projection alone never triggers an opening-day email: a confirmed date does, and so does the first sustained day of lifts running on a resort&apos;s lift feed\./);
  assert.match(page, /The morning a resort's confirmed opening date arrives, PeakCam sends one email with links to its live cams and snow report; if the resort's lift feed shows a sustained day of lifts running before any confirmed date, the email goes out that same day instead\. A projected date alone never sends one\./);
});
