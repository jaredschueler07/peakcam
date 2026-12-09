// Words PeakCam may use about a snow number (audit of 2026-12-09, issue 3).
//
// - "live" is for a webcam that passed a health check. No snow-report number
//   is live: a SNOTEL report is up to 12 h old and an Open-Meteo row is a
//   weather-model estimate.
// - An Open-Meteo row (snow_reports.source = 'open_meteo') carries a mark
//   wherever its number is printed: "Model" or "est." in compact UI
//   (components/ui/ModelBadge.tsx), "model estimate" in a sentence.
//
// The render tests pin the shared mark and the homepage ticker. The source
// scans fail when one of the named surfaces says "live" about snow again.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PowderTicker } from "../components/home/PowderTicker";
import { ModelBadge } from "../components/ui/ModelBadge";
import { MODEL_ESTIMATE_TITLE } from "../lib/snow-source";

/** Markup with the tags and attributes removed: what a reader sees. */
function visibleText(html: string): string {
  return html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

/** Source text without comments, so a comment may explain the rule it follows. */
function code(file: string): string {
  return readFileSync(file, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
}

// ── ModelBadge ───────────────────────────────────────────────────────────────

test("ModelBadge prints Model, or est. when short, with the expansion in the markup", () => {
  const full = renderToStaticMarkup(createElement(ModelBadge, {}));
  assert.equal(visibleText(full), "Model (weather-model estimate)");
  assert.ok(full.includes(`title="${MODEL_ESTIMATE_TITLE}"`));
  assert.match(full, /<span class="sr-only"> \(weather-model estimate\)<\/span>/);
  assert.match(full, /text-bark/);

  const short = renderToStaticMarkup(createElement(ModelBadge, { short: true, tone: "cream", className: "ml-1.5" }));
  assert.equal(visibleText(short), "est. (weather-model estimate)");
  assert.match(short, /text-cream-50/);
  assert.match(short, /ml-1\.5/);
  assert.equal(MODEL_ESTIMATE_TITLE, "Weather-model estimate (no nearby station)");
});

// ── Homepage ticker ──────────────────────────────────────────────────────────

const TICKER_ROWS = [
  { slug: "alta", name: "Alta", snow24h: 12, modelEstimate: false },
  { slug: "shames-mountain", name: "Shames Mountain", snow24h: 10, modelEstimate: true },
];

test("the ticker says last 24 h, never live, and marks the model row", () => {
  const html = renderToStaticMarkup(createElement(PowderTicker, { rows: TICKER_ROWS }));
  const text = visibleText(html);
  assert.match(text, /^Pow day · last 24 h /);
  assert.doesNotMatch(text, /\blive\b/i);
  assert.match(text, /Shames Mountain \+10″ est\. \(weather-model estimate\)/);
  // The station row has no mark: the next thing after its number is the separator.
  assert.match(text, /Alta \+12″ ·/);
  assert.doesNotMatch(html, /&quot;/, "inch mark is the double prime");
});

test("the ticker's second copy of the rows is hidden from screen readers", () => {
  const html = renderToStaticMarkup(createElement(PowderTicker, { rows: TICKER_ROWS }));
  assert.equal(html.match(/Shames Mountain/g)?.length, 2);
  assert.equal(html.match(/<div aria-hidden="true" class="flex items-center gap-2 shrink-0">/g)?.length, TICKER_ROWS.length);
});

test("the ticker renders nothing without rows", () => {
  assert.equal(renderToStaticMarkup(createElement(PowderTicker, { rows: [] })), "");
});

// ── Source scans ─────────────────────────────────────────────────────────────

test("the ticker and the Pow Day banner never say live", () => {
  assert.doesNotMatch(code("components/home/PowderTicker.tsx"), /\blive\b/i);

  const browse = code("components/browse/BrowsePage.tsx");
  const start = browse.indexOf("function PowderAlert(");
  assert.ok(start > 0, "PowderAlert moved: update this test");
  const banner = browse.slice(start, browse.indexOf("\n}\n", start));
  assert.match(banner, /Pow Day/);
  assert.match(banner, /modelEstimate && /, "the banner marks a model row");
  assert.doesNotMatch(banner, /\blive\b/i);
  // The banner takes the server's rows; it must not filter the resorts itself again.
  assert.doesNotMatch(banner, /new_snow_24h/);
});

test("the resort grid is not called real-time", () => {
  assert.doesNotMatch(code("components/browse/BrowsePage.tsx"), /real-time/i);
});
