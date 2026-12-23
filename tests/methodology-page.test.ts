import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import MethodologyPage from "../app/methodology/page";
import { RATING_RULE_COPY } from "../lib/conditions-engine";
import { CONDITIONS_LABEL, SNOW_SCORE_LABEL, conditionsTodayText, headlineStatusText } from "../lib/rating-labels";
import { THIN_BASE_IN, THIN_BASE_MAX_SCORE } from "../lib/score";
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
  has(text, "Each is always shown under its own name, and the Snow Score leads.");
  // One row per day, written by two runs (launchd 07:45 and 19:45 Central): "once a day" was not true.
  assert.doesNotMatch(text, /scored once a day/);
  has(text, "one number from 0 to 100 per resort per day, set by a fixed formula and computed twice a day, the evening score replacing the morning's.");
  has(text, "The score is computed at about 7:45 a.m. U.S. Central and again at about 7:45 p.m., and the evening score replaces the morning's.");
});

test("/methodology#headline says which rating leads, when the other stands in, and how the API names them", () => {
  const html = pageHtml();
  const text = pageText();
  // The API's text links this anchor (lib/public-api/llms-full.ts, /index.md).
  assert.match(html, /<h2[^>]* id="headline"[^>]*>Which rating leads<\/h2>/);
  const section = html.slice(html.indexOf('id="headline"'), html.indexOf('id="snotel"'));
  for (const anchor of ["score", "conditions"]) {
    assert.ok(section.includes(`href="#${anchor}"`), `#headline does not link #${anchor}`);
    assert.ok(html.includes(`id="${anchor}"`), `#${anchor} is gone`);
  }
  has(text, "The one it leads with is the Snow Score: one number from 0 to 100");
  // The map opens on Base Depth, where a pin's colour is its depth; the clusters are what the headline colours in every mode.
  has(text, "It sets the chip on a resort's card, the color of a cluster on the map and what the rating filters keep.");
  has(text, "The other is the conditions rating, which reads today's snow report alone.");
  // The captions and the demoted name are the ones the site prints (lib/rating-labels.ts).
  has(text, `“${conditionsTodayText("fair")},”`);
  has(text, `“${SNOW_SCORE_LABEL}” or “${CONDITIONS_LABEL}.”`);
  has(text, `“${headlineStatusText("PRE_SEASON")}” or “${headlineStatusText("OFF_SEASON")}” when the score counted one of those.`);
  has(text, "no usable Snow Score, meaning none from the last three days that was computed with a snow report to read.");
  has(text, "In the resort's local warm half of the year an off-season chip replaces both.");
  has(text, "In the API, headline says which rating leads for a resort and carries its word. The Snow Score is score; the conditions rating is rating on a list row and snow.rating on the resort document.");
});

test("/methodology#score publishes the thin-base limit with the formula's own numbers", () => {
  const text = pageText();
  has(text, "Five components add up to it, up to the thin-base limit below,");
  has(text, `A base under ${THIN_BASE_IN} inches holds the score at ${THIN_BASE_MAX_SCORE}, the top of fair, at most, however much more the components add up to.`);
  has(text, "A storm is no exception: a day the conditions rating calls great can still read fair here while the base is thin.");
  has(text, "the score still uses a raw modelled zero here, whereas public pages always hide it (fresh operator readings, where available, are shown separately).");
  assert.doesNotMatch(text, /a modelled zero counts here even at an open resort/);
  has(text, "A resort with no base depth on file is not limited.");
});

test("/methodology#status says recommendableToday never reads the Snow Score", () => {
  has(pageText(), "It reads the status, a current base depth and the conditions rating, never the Snow Score, so it can say no on a day the score is good; its reasons are listed with it.");
});

test("/methodology#user-reports says which one-tier moves reports can make", () => {
  has(
    pageText(),
    "In practice two or more reports can lift a Poor to Fair or a Fair to Good, or pull a Great down to Good; they cannot lower a Fair or a Good, or raise a Good to Great.",
  );
});
