import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CONDITIONS_LABEL,
  CONDITIONS_RATING_LABEL,
  GOODS_FILTER_ACTIVE,
  GOODS_FILTER_DESCRIPTION,
  GOODS_FILTER_HINT,
  GOODS_FILTER_TITLE,
  SNOW_SCORE_LABEL,
  conditionFilterTitle,
  conditionsText,
  conditionsTitle,
  ratingWord,
  scoreVsConditionsNote,
  snowScoreTitle,
} from "./rating-labels";

test("the two systems have exactly these names", () => {
  assert.equal(CONDITIONS_LABEL, "Conditions");
  assert.equal(SNOW_SCORE_LABEL, "Snow Score");
  assert.equal(CONDITIONS_RATING_LABEL, "Conditions rating");
});

test("ratingWord capitalises the four tiers and never throws on anything else", () => {
  assert.equal(ratingWord("great"), "Great");
  assert.equal(ratingWord("good"), "Good");
  assert.equal(ratingWord("fair"), "Fair");
  assert.equal(ratingWord("poor"), "Poor");
  assert.equal(ratingWord("epic"), "Epic");
  assert.equal(ratingWord(""), "");
});

test("the inline form puts the system name in front of the word", () => {
  assert.equal(conditionsText("fair"), "Conditions: Fair");
  assert.equal(conditionsText("great"), "Conditions: Great");
});

test("a conditions tooltip names its own system and says it is not the Snow Score", () => {
  const title = conditionsTitle("fair");
  assert.ok(title.startsWith("Conditions rating: Fair."), title);
  assert.match(title, /Separate from the 0–100 Snow Score\.$/);
  // The tooltip must not print the other system's four words.
  assert.doesNotMatch(title, /great|good|poor/i);
});

test("a Snow Score tooltip carries the number, the word and the day, and says it is not the conditions rating", () => {
  const title = snowScoreTitle(78, "great", "2026-12-08");
  assert.ok(title.startsWith("PeakCam Snow Score 78 of 100 (great), as of 2026-12-08."), title);
  assert.match(title, /Separate from the conditions rating\.$/);
  for (const noDate of [snowScoreTitle(41, "fair"), snowScoreTitle(41, "fair", null)]) {
    assert.ok(noDate.startsWith("PeakCam Snow Score 41 of 100 (fair). "), noDate);
    assert.doesNotMatch(noDate, /as of/);
  }
});

test("the filter tooltips say the chips filter on the conditions rating", () => {
  assert.equal(GOODS_FILTER_TITLE, "Conditions rating Great or Good only");
  assert.equal(conditionFilterTitle("fair"), "Show resorts whose conditions rating is Fair");
});

test("\"The Goods\" is defined in words a tooltip is not needed for, and names the conditions rating", () => {
  assert.equal(GOODS_FILTER_DESCRIPTION, "Resorts whose conditions rating is Great or Good.");
  assert.equal(GOODS_FILTER_HINT, "The Goods: resorts whose conditions rating is Great or Good.");
  assert.equal(GOODS_FILTER_ACTIVE, "Conditions: Great or Good only");
  for (const copy of [GOODS_FILTER_DESCRIPTION, GOODS_FILTER_HINT, GOODS_FILTER_ACTIVE]) {
    assert.match(copy, /conditions/i);
    assert.doesNotMatch(copy, /score|live|real-time|right now/i);
  }
});

test("the score card's note names both systems and says what the score adds", () => {
  const note = scoreVsConditionsNote("fair");
  assert.ok(note.startsWith("The conditions rating is Fair today. "), note);
  assert.match(note, /the Snow Score also counts the last 7 days of snow, the 7-day forecast and whether the lifts are turning, so the two can differ\.$/);
});
