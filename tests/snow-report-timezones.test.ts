import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  OfficialDepthCallout,
  formatDateTimeInZone,
} from "../components/resort/SnowDepthDisplay";

test("post-transition BC and Alberta dates use permanent numeric UTC offsets", () => {
  // Big White (America/Vancouver): UTC−7 year-round after 2026-03-08T10:00:00Z
  assert.equal(formatDateTimeInZone("2026-12-23T20:00:00Z", "America/Vancouver"), "Dec 23, 1:00 PM UTC−7");
  assert.equal(formatDateTimeInZone(new Date("2026-12-23T20:00:00Z"), "America/Vancouver"), "Dec 23, 1:00 PM UTC−7");

  // Banff (America/Edmonton): UTC−6 year-round after 2026-03-08T09:00:00Z
  assert.equal(formatDateTimeInZone("2026-12-23T20:00:00Z", "America/Edmonton"), "Dec 23, 2:00 PM UTC−6");
  assert.equal(formatDateTimeInZone(new Date("2026-12-23T20:00:00Z"), "America/Edmonton"), "Dec 23, 2:00 PM UTC−6");

  // Summer dates after the change also use numeric UTC offsets, not PDT/MDT
  assert.equal(formatDateTimeInZone("2026-07-15T20:00:00Z", "America/Vancouver"), "Jul 15, 1:00 PM UTC−7");
  assert.equal(formatDateTimeInZone("2026-07-15T20:00:00Z", "America/Edmonton"), "Jul 15, 2:00 PM UTC−6");
});

test("post-transition day and year crossovers match fixed UTC−7 and UTC−6 offsets", () => {
  assert.equal(formatDateTimeInZone("2026-12-24T06:30:00Z", "America/Vancouver"), "Dec 23, 11:30 PM UTC−7");
  assert.equal(formatDateTimeInZone("2026-12-24T07:30:00Z", "America/Vancouver"), "Dec 24, 12:30 AM UTC−7");
  assert.equal(formatDateTimeInZone("2026-12-24T05:30:00Z", "America/Edmonton"), "Dec 23, 11:30 PM UTC−6");
  assert.equal(formatDateTimeInZone("2026-12-24T06:30:00Z", "America/Edmonton"), "Dec 24, 12:30 AM UTC−6");
  assert.equal(formatDateTimeInZone("2027-01-01T06:30:00Z", "America/Vancouver"), "Dec 31, 11:30 PM UTC−7");
  assert.equal(formatDateTimeInZone("2027-01-01T06:30:00Z", "America/Edmonton"), "Jan 1, 12:30 AM UTC−6");
});

test("March 8, 2026 spring transition boundaries switch at exact UTC instants", () => {
  assert.equal(formatDateTimeInZone("2026-03-08T09:59:59Z", "America/Vancouver"), "Mar 8, 1:59 AM PST");
  assert.equal(formatDateTimeInZone("2026-03-08T10:00:00Z", "America/Vancouver"), "Mar 8, 3:00 AM UTC−7");
  assert.equal(formatDateTimeInZone("2026-03-08T08:59:59Z", "America/Edmonton"), "Mar 8, 1:59 AM MST");
  assert.equal(formatDateTimeInZone("2026-03-08T09:00:00Z", "America/Edmonton"), "Mar 8, 3:00 AM UTC−6");
});

test("historical pre-transition dates preserve seasonal abbreviations", () => {
  assert.equal(formatDateTimeInZone("2025-12-23T20:00:00Z", "America/Vancouver"), "Dec 23, 12:00 PM PST");
  assert.equal(formatDateTimeInZone("2025-12-23T20:00:00Z", "America/Edmonton"), "Dec 23, 1:00 PM MST");
  assert.equal(formatDateTimeInZone("2025-07-15T20:00:00Z", "America/Vancouver"), "Jul 15, 1:00 PM PDT");
  assert.equal(formatDateTimeInZone("2025-07-15T20:00:00Z", "America/Edmonton"), "Jul 15, 2:00 PM MDT");
});

test("control zones, direct Etc/GMT zones, and invalid inputs are unchanged", () => {
  assert.equal(formatDateTimeInZone("2026-12-23T20:00:00Z", "America/Los_Angeles"), "Dec 23, 12:00 PM PST");
  assert.equal(formatDateTimeInZone("2026-12-23T20:00:00Z", "America/Denver"), "Dec 23, 1:00 PM MST");
  assert.equal(formatDateTimeInZone("2026-12-23T20:00:00Z", "America/New_York"), "Dec 23, 3:00 PM EST");
  assert.equal(formatDateTimeInZone("2026-12-23T20:00:00Z", "UTC"), "Dec 23, 8:00 PM UTC");
  assert.equal(formatDateTimeInZone("2026-12-23T20:00:00Z", "Etc/GMT+7"), "Dec 23, 1:00 PM GMT-7");
  assert.equal(formatDateTimeInZone("2026-12-23T20:00:00Z", "Etc/GMT+6"), "Dec 23, 2:00 PM GMT-6");
  assert.equal(formatDateTimeInZone("not-a-date", "America/Vancouver"), "not-a-date");
  assert.equal(formatDateTimeInZone(new Date("invalid"), "America/Edmonton"), "");
});

test("OfficialDepthCallout preserves ISO machine dateTime while rendering fixed suffix", () => {
  const html = renderToStaticMarkup(
    createElement(OfficialDepthCallout, {
      depth: { minIn: 52, maxIn: 52, observedAt: "2026-12-23T20:00:00Z", label: "Mid-mountain", url: "https://example.org/conditions" },
      timeZone: "America/Vancouver",
    }),
  );
  assert.match(html, /<time dateTime="2026-12-23T20:00:00Z">Dec 23, 1:00 PM UTC−7<\/time>/);
});
