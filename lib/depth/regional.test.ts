import assert from "node:assert/strict";
import test from "node:test";
import { regionalSources } from "./regional";
import type { DepthSource } from "./types";

const ELK_URL = "https://www.elkskier.com/conditions/";
const ELK_TITLE = "Conditions - Elk Mountain";
const CANAAN_URL = "https://www.canaanresort.com/trail-report";
const CANAAN_TITLE = "Trail Report";
const GIANTS_URL = "https://www.giantsridge.com/mountain-report/";
const GIANTS_TITLE = "Mountain Report - Giants Ridge";
const WISP_URL = "https://www.wispresort.com/mountain-report-cams/";
const WISP_TITLE = "Mountain Report + Cams - Wisp";

function source(slug: string): DepthSource {
  const found = regionalSources.find((entry) => entry.slug === slug);
  assert.ok(found, `Missing source ${slug}`);
  return found;
}

function page(
  url: string,
  title: string,
  body: string,
  opts: { canonical?: string; ogUrl?: string; hrefBeforeRel?: boolean; extraHead?: string } = {},
): string {
  const canonical = opts.canonical ?? url;
  const ogUrl = opts.ogUrl ?? url;
  const link = opts.hrefBeforeRel
    ? `<link href="${canonical}" rel="canonical">`
    : `<link rel="canonical" href="${canonical}">`;
  return `<!doctype html><html><head><title>${title}</title>${link}<meta property="og:url" content="${ogUrl}">${opts.extraHead ?? ""}</head><body>${body}</body></html>`;
}

const elkBody = (time = "December 29, 2026 1:00 pm", depth = '12" - 24"', label = "Base depth") =>
  `<section><h2>Conditions Report</h2><p>Updated ${time}</p><div>${depth}</div><div>${label}</div><div>0 New snow, 24 hours</div></section>`;

const canaanBody = (
  time = "December 29, 2026, 9:00am",
  depth = '12" - 18"',
  label = "Base Depth",
  marker = "at Canaan Valley Resort State Park.",
) =>
  `<main><p>Skiing ${marker}</p><div>Quick Stats Last Updated: ${time} Current Weather</div><div>Secondary Surface ${depth} ${label} 5.8" Snowfall (Last 24 hrs)</div></main>`;

const giantsBody = (
  date = "12/29/26",
  depth = "24-36 inches",
  label = "Base Snow Depth",
  next = "Nordic Trails",
) =>
  `<main><div>Current Snow Conditions Updated ${date} Natural Snow Past 24 Hours 2 inches</div><div>Snow Conditions Groomed / Powder ${label} ${depth} ${next} 7 of 12 trails open 3-4 inch base</div></main>`;

const wispBody = (
  updated = "Updated December 29, 2026 7:28 AM —",
  depth = "13”",
  label = "Current Base",
  headerTime = "December 29, 2026 7:28 AM",
) =>
  `<main><header>Wisp Resort Mountain Report Currently at Wisp Resort ${headerTime} ${updated}</header><section>Current Conditions Overnight 1” Last 24 hrs. 1” Last 48 hrs. 9” ${label} ${depth} Season Total 13.5” Mountain Cams</section></main>`;

test("exports the four expected regional sources", () => {
  assert.deepEqual(
    regionalSources.map((entry) => entry.slug),
    ["elk-mountain", "canaan-valley", "giants-ridge", "wisp"],
  );
  assert.equal(regionalSources.every((entry) => entry.feedUrl === undefined), true);
});

test("parses valid synthetic fixtures and ignores fetchedAt and unrelated fields", () => {
  const staleCheck = new Date("2025-01-01T00:00:00.000Z");

  assert.deepEqual(source("elk-mountain").parse(page(ELK_URL, ELK_TITLE, elkBody()), staleCheck), {
    minIn: 12,
    maxIn: 24,
    observedAt: "2026-12-29T18:00:00.000Z",
    label: "Base",
  });
  assert.deepEqual(source("elk-mountain").parse(page(ELK_URL, ELK_TITLE, elkBody("December 29, 2026 1:00 p.m.", '590" - 600"'))), {
    minIn: 590,
    maxIn: 600,
    observedAt: "2026-12-29T18:00:00.000Z",
    label: "Base",
  });

  assert.deepEqual(
    source("canaan-valley").parse(page(CANAAN_URL, CANAAN_TITLE, canaanBody(), { hrefBeforeRel: true }), staleCheck),
    {
      minIn: 12,
      maxIn: 18,
      observedAt: "2026-12-29T14:00:00.000Z",
      label: "Base",
    },
  );

  assert.deepEqual(source("giants-ridge").parse(page(GIANTS_URL, GIANTS_TITLE, giantsBody()), staleCheck), {
    minIn: 24,
    maxIn: 36,
    observedAt: "2026-12-29T06:00:00.000Z",
    label: "Base (date only)",
  });
  assert.deepEqual(source("giants-ridge").parse(page(GIANTS_URL, GIANTS_TITLE, giantsBody("1/5/27"))), {
    minIn: 24,
    maxIn: 36,
    observedAt: "2027-01-05T06:00:00.000Z",
    label: "Base (date only)",
  });
  assert.deepEqual(source("giants-ridge").parse(page(GIANTS_URL, GIANTS_TITLE, giantsBody("07/04/26"))), {
    minIn: 24,
    maxIn: 36,
    observedAt: "2026-07-04T05:00:00.000Z",
    label: "Base (date only)",
  });

  assert.deepEqual(
    source("wisp").parse(
      page(WISP_URL, WISP_TITLE, wispBody("Updated December 29, 2026 7:28 AM &mdash;", "13&#8221;", "Current Base", "December 29, 2026 5:10 PM")),
      staleCheck,
    ),
    {
      minIn: 13,
      maxIn: 13,
      observedAt: "2026-12-29T12:28:00.000Z",
      label: "Base",
    },
  );
  assert.deepEqual(source("wisp").parse(page(WISP_URL, WISP_TITLE, wispBody("Updated December 29, 2026 7:28 AM —", '600"'))), {
    minIn: 600,
    maxIn: 600,
    observedAt: "2026-12-29T12:28:00.000Z",
    label: "Base",
  });
});

test("rejects wrong resort, bad head metadata, and script-only markup", () => {
  assert.equal(source("elk-mountain").parse(page(ELK_URL, "Conditions - Other", elkBody())), null);
  assert.equal(source("elk-mountain").parse(page(ELK_URL, ELK_TITLE, elkBody(), { ogUrl: "https://example.com/" })), null);
  assert.equal(
    source("elk-mountain").parse(
      page(ELK_URL, ELK_TITLE, elkBody(), { extraHead: `<link rel="canonical" href="${ELK_URL}">` }),
    ),
    null,
  );
  assert.equal(source("elk-mountain").parse(page(ELK_URL, ELK_TITLE, `<script>${elkBody()}</script>`)), null);
  assert.equal(source("canaan-valley").parse(page(CANAAN_URL, CANAAN_TITLE, canaanBody(), { canonical: `${CANAAN_URL}/`, hrefBeforeRel: true })), null);
  assert.equal(
    source("canaan-valley").parse(page(CANAAN_URL, CANAAN_TITLE, canaanBody(undefined, undefined, undefined, "at Another Park."), { hrefBeforeRel: true })),
    null,
  );
  assert.equal(source("giants-ridge").parse(page(GIANTS_URL, "Other Report", giantsBody())), null);
  assert.equal(source("wisp").parse(page(WISP_URL, WISP_TITLE, wispBody(), { canonical: "https://example.com/" })), null);
});

test("rejects duplicates", () => {
  const elk = source("elk-mountain");
  assert.equal(elk.parse(page(ELK_URL, ELK_TITLE, elkBody() + elkBody())), null);
  assert.equal(elk.parse(page(ELK_URL, ELK_TITLE, `<p>Conditions Report Updated December 28, 2026 9:00 am</p>${elkBody()}`)), null);
  assert.equal(elk.parse(page(ELK_URL, ELK_TITLE, `${elkBody()}<p>18" - 30" Base depth</p>`)), null);

  const canaan = source("canaan-valley");
  assert.equal(canaan.parse(page(CANAAN_URL, CANAAN_TITLE, canaanBody() + canaanBody(), { hrefBeforeRel: true })), null);
  assert.equal(
    canaan.parse(page(CANAAN_URL, CANAAN_TITLE, `${canaanBody()}<div>Secondary Surface 14" - 20" Base Depth</div>`, { hrefBeforeRel: true })),
    null,
  );

  const giants = source("giants-ridge");
  assert.equal(giants.parse(page(GIANTS_URL, GIANTS_TITLE, giantsBody() + giantsBody())), null);
  assert.equal(giants.parse(page(GIANTS_URL, GIANTS_TITLE, `${giantsBody()}<div>Base Snow Depth 20-30 inches Nordic Trails</div>`)), null);

  const wisp = source("wisp");
  assert.equal(wisp.parse(page(WISP_URL, WISP_TITLE, wispBody() + wispBody())), null);
  assert.equal(wisp.parse(page(WISP_URL, WISP_TITLE, `${wispBody()}<div>Current Base 14” Season Total</div>`)), null);
});

test("rejects placeholders, zero, reversed ranges, non-integers, overflow, missing units, and wrong units", () => {
  const badRanges = ['TBD', '--"', 'N/A', '0" - 24"', '24" - 12"', '12.5" - 24"', '12" - 601"', '12" - 1000"', "12 - 24", '12" - 24', '12 cm - 24 cm', '12" - 24 inches', "12-24 ft"];
  for (const raw of badRanges) {
    assert.equal(source("elk-mountain").parse(page(ELK_URL, ELK_TITLE, elkBody(undefined, raw))), null, `elk:${raw}`);
    assert.equal(source("canaan-valley").parse(page(CANAAN_URL, CANAAN_TITLE, canaanBody(undefined, raw), { hrefBeforeRel: true })), null, `canaan:${raw}`);
    assert.equal(source("giants-ridge").parse(page(GIANTS_URL, GIANTS_TITLE, giantsBody(undefined, raw))), null, `giants:${raw}`);
  }

  const badSingles = ["TBD", "--”", "N/A", "0”", "13.5”", "601”", "1000”", "13", "13 cm", "13 ft", "18” - 12”"];
  for (const raw of badSingles) {
    assert.equal(source("wisp").parse(page(WISP_URL, WISP_TITLE, wispBody(undefined, raw))), null, `wisp:${raw}`);
  }
});

test("rejects wrong fields and out-of-order sections", () => {
  assert.equal(source("elk-mountain").parse(page(ELK_URL, ELK_TITLE, elkBody(undefined, undefined, "New snow"))), null);
  assert.equal(source("canaan-valley").parse(page(CANAAN_URL, CANAAN_TITLE, canaanBody(undefined, undefined, "Snowfall"), { hrefBeforeRel: true })), null);
  assert.equal(
    source("canaan-valley").parse(
      page(
        CANAAN_URL,
        CANAAN_TITLE,
        'at Canaan Valley Resort State Park. Secondary Surface 12" - 18" Base Depth Quick Stats Last Updated: December 29, 2026, 9:00am Current Weather',
        { hrefBeforeRel: true },
      ),
    ),
    null,
  );
  assert.equal(source("giants-ridge").parse(page(GIANTS_URL, GIANTS_TITLE, giantsBody(undefined, undefined, "Nordic Snow Depth"))), null);
  assert.equal(source("giants-ridge").parse(page(GIANTS_URL, GIANTS_TITLE, giantsBody(undefined, undefined, undefined, "Other Section"))), null);
  assert.equal(
    source("giants-ridge").parse(
      page(GIANTS_URL, GIANTS_TITLE, "Base Snow Depth 24-36 inches Nordic Trails Current Snow Conditions Updated 12/29/26 Natural Snow Past 24 Hours"),
    ),
    null,
  );
  assert.equal(source("wisp").parse(page(WISP_URL, WISP_TITLE, wispBody(undefined, undefined, "Last 48 hrs."))), null);
  assert.equal(
    source("wisp").parse(
      page(WISP_URL, WISP_TITLE, "Current Base 13” Season Total Updated December 29, 2026 7:28 AM —"),
    ),
    null,
  );
});

test("rejects missing, invalid, or unconfirmed timestamps", () => {
  for (const bad of ["December 29, 2026 1:00", "February 30, 2026 1:00 pm", "December 29, 2026 13:00 pm", "December 29, 2026 1:00 pm PST"]) {
    assert.equal(source("elk-mountain").parse(page(ELK_URL, ELK_TITLE, elkBody(bad))), null, `elk:${bad}`);
  }
  assert.equal(source("canaan-valley").parse(page(CANAAN_URL, CANAAN_TITLE, canaanBody("December 32, 2026, 9:00am"), { hrefBeforeRel: true })), null);
  assert.equal(
    source("canaan-valley").parse(
      page(CANAAN_URL, CANAAN_TITLE, 'at Canaan Valley Resort State Park. Quick Stats Last Updated: December 29, 2026, 9:00am Secondary Surface 12" - 18" Base Depth', { hrefBeforeRel: true }),
    ),
    null,
  );
  for (const bad of ["2/29/26", "13/01/26", "0/10/26", "12/29/2026", "12/29/26 8:00 AM"]) {
    assert.equal(source("giants-ridge").parse(page(GIANTS_URL, GIANTS_TITLE, giantsBody(bad))), null, `giants:${bad}`);
  }
  for (const bad of ["", "Updated December 29, 2026 7:28 AM", "Updated December 29, 2026 25:00 AM —", "Updated February 30, 2026 7:28 AM —"]) {
    assert.equal(source("wisp").parse(page(WISP_URL, WISP_TITLE, wispBody(bad))), null, `wisp:${bad}`);
  }
});
