import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import MethodologyPage from "../app/methodology/page";
import { RATING_RULE_COPY } from "../lib/conditions-engine";
import { PCT_OF_NORMAL_MAX, PCT_OF_NORMAL_MIN, PCT_OF_NORMAL_MIN_SWE_IN } from "../lib/resort-copy";

// /methodology is the published rule. lib/conditions-engine.test.ts pins
// RATING_RULE_COPY against computeSnotelRating; this file checks that the
// page a visitor reads actually prints those clauses as whole sentences, and
// that the disclosures an API consumer needs to reproduce a badge are there.

/** The page's markup, for the checks that need a link. */
function pageHtml(): string {
  return renderToStaticMarkup(createElement(MethodologyPage));
}

/** The page as plain text: tags and the JSON-LD block dropped, entities decoded, whitespace collapsed. */
function pageText(): string {
  return pageHtml()
    .replace(/<script[\s\S]*?<\/script>/g, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");
}

const has = (text: string, sentence: string) => assert.ok(text.includes(sentence), `missing from /methodology: ${sentence}`);

test("/methodology#conditions prints the engine's four rule clauses as sentences, in test order", () => {
  const text = pageText();
  has(text, "The conditions rating is a fixed function of the day's numbers, not editorial judgment.");
  has(text, "The tests run in this order and the first one that passes wins.");
  const sentences = [
    `Great is ${RATING_RULE_COPY.great}.`,
    `Good is ${RATING_RULE_COPY.good}.`,
    `Fair is ${RATING_RULE_COPY.fair}.`,
    `Poor is ${RATING_RULE_COPY.poor}.`,
  ];
  for (const s of sentences) has(text, s);
  const at = sentences.map((s) => text.indexOf(s));
  assert.deepEqual(at, [...at].sort((a, b) => a - b), "the tiers must read in the order the engine tests them");
  // Spot-check one clause with its numbers, so an empty or mangled constant cannot pass.
  has(text, "Good is at least 2 inches of new snow in 24 hours on a base of 24 inches or more.");
});

test("/methodology no longer publishes the pre-#68 rule", () => {
  const text = pageText();
  assert.doesNotMatch(text, /Good is 2 inches new, or/);
  assert.doesNotMatch(text, /24-inch base at 100% of normal/);
  assert.doesNotMatch(text, /Fair is a 20-inch base at 70% of normal;/);
  assert.doesNotMatch(text, /The condition rating is/, "the long form is \"conditions rating\"");
});

test("/methodology states where a badge can differ from the rule applied to the numbers shown", () => {
  const text = pageText();
  // A deep base is Fair without new snow, whatever its percent of normal. That is
  // the snow-report rule: two good on-mountain reports can lift a base-only Fair
  // to Good (lib/conditions-engine.test.ts), so the sentence says which stage it
  // describes and links the section on reports.
  has(text, "Before on-mountain reports are blended in, a deep base on its own never rates above Fair, however far above normal it sits: Good and Great both need new snow");
  assert.match(pageHtml(), /Before <a href="#user-reports"[^>]*>on-mountain reports<\/a> are blended in, a deep base/);
  assert.match(pageHtml(), /<h2[^>]* id="user-reports"/);
  assert.doesNotMatch(text, /\. A deep base on its own never rates above Fair/);
  // The missing-depth route is part of the Fair clause itself, with its amount and window;
  // the looser follow-up sentence ("2 inches of new snow still rates Fair") is gone.
  has(text, "Fair is at least 2 inches of new snow in 24 hours on a base of 12 inches or more (or with no depth reading); failing that,");
  assert.doesNotMatch(text, /If the depth reading is missing/);
  // Percent of normal is a veto on one clause, and a missing percentage passes.
  has(text, "at a station below 70% of its 1991–2020 median for the date, a base of 20 inches or more that would have rated Fair on depth alone rates Poor.");
  has(text, "Where there is no percentage to check (every weather-model resort,");
  has(text, "The rating reads the station's percentage whenever one exists, including on days when the figure is withheld from the page");
  // Model rows: rated on 0.1 in values, stored and shown as whole inches (audit #2b).
  has(text, "depth and new snow are stored and shown to the nearest whole inch, but the rating is computed from the model's tenth-of-an-inch values before rounding.");
  has(text, "A model resort can therefore show 6 inches of new snow and not rate Great, because the model estimate was 5.5.");
  // Off-season chip versus the API's rating field.
  has(text, "the site shows an off-season chip in place of the rating during the local warm half of the year, while the API's rating field carries the computed value.");
  // Forecast source follows the report's source, not the country.
  has(text, "National Weather Service forecasts where a station feeds the report, Open-Meteo for weather-model resorts.");
  assert.doesNotMatch(text, /National Weather Service forecasts in the U\.S\., Open-Meteo elsewhere/);
});

test("/methodology#normals states when the percentage is printed and that a missing one is explained (audit #6b)", () => {
  const text = pageText();
  // The numbers are the rule's own constants (lib/resort-copy.ts), the same ones every display surface applies.
  assert.deepEqual([PCT_OF_NORMAL_MIN_SWE_IN, PCT_OF_NORMAL_MIN, PCT_OF_NORMAL_MAX], [2, 10, 300]);
  has(
    text,
    "so PeakCam prints it only once the station holds at least 2 inches of snow water equivalent and the figure sits between 10% and 300%; otherwise the snow report says why the number is missing rather than print “400% of nothing.”",
  );
  assert.doesNotMatch(text, /PeakCam suppresses it rather than print/);
});

test("/methodology#score no longer calls 100% of normal the rating's good line (audit #2c)", () => {
  const text = pageText();
  // 100% stopped being a rating threshold in #68; it is only the score's anchor.
  assert.doesNotMatch(text, /its “good” line/);
  assert.doesNotMatch(text, /The anchors above are the rating's own thresholds/);
  has(text, "70% of normal (below which the rating withholds a base-only Fair) is half marks, 100% (the station's own median) is 24, 125% and above is full.");
  // The depth scale is used whenever no percentage is publishable, not only without a station.
  has(text, "A resort with no publishable percent of normal (no station, a station without a 1991–2020 median, or a day when the figure is withheld) is scored on base depth instead, 20 and 24 inches anchoring the scale");
  // Only the thresholds the rating really uses are claimed as shared.
  has(text, "The snow and depth anchors above (6 and 12 inches of new snow, 20 and 24 inches of base, 70% of normal) are the rating's own thresholds");
  // Which label belongs to which system.
  has(text, "The two can disagree on a given day, on purpose: the rating reads today's snow report alone,");
  has(text, "On cards, the map and tables the rating appears as “Conditions”; the score always carries the words “Snow Score.”");
});

test("/methodology#user-reports says which one-tier moves reports can make", () => {
  has(
    pageText(),
    "In practice two or more reports can lift a Poor to Fair or a Fair to Good, or pull a Great down to Good; they cannot lower a Fair or a Good, or raise a Good to Great.",
  );
});
