import { localReportTime, reportText } from "./parse";
import { only, reportBody } from "./report-body";
import type { DepthSource, ParsedDepth } from "./types";

const ZONE = "America/Edmonton";
const LAKE_LOUISE = "https://www.skilouise.com/snow-conditions/";
const LAKE_LOUISE_TITLE = "Conditions & Weather | Ski Louise";
const BANFF_SUNSHINE = "https://www.skibanff.com/the-mountain/mountain-report/current-conditions";
const BANFF_SUNSHINE_TITLE = "Current Conditions | Banff Sunshine Village Ski & Snowboard Resort";

const CM_IN_PAIR = "(\\d{1,4}) cm (\\d{1,4}\\.\\d{2}) in";
const LAKE_LOUISE_RE = new RegExp(
  `^Mid Mountain Snowfall ([A-Z][a-z]{2,8} \\d{1,2}, \\d{4}) \\| (\\d{1,2}:\\d{2} [ap]m) ` +
  `${CM_IN_PAIR} Overnight ${CM_IN_PAIR} Last 24 Hours ${CM_IN_PAIR} Last 48 Hours ${CM_IN_PAIR} Last 7 days ${CM_IN_PAIR} Base ${CM_IN_PAIR} This Season\\b`,
);

const BANFF_STAMP_RE = /^Current Conditions Updated: ([A-Z][a-z]{5,8}), ([A-Z][a-z]{2,8}) (\d{1,2})(st|nd|rd|th), (\d{4}) (\d{1,2}:\d{2} [AP]M) Sign up for Powder Alerts\b/;
const FT_IN_PAIR = "(\\d{1,4}) cm (?:(\\d{1,2}) ft )?(\\d{1,2}) in";
const BANFF_MID_RE = new RegExp(
  `^Mid Mountain Snow Report 7 Days ${FT_IN_PAIR} Settled Base ${FT_IN_PAIR} Cumulative ${FT_IN_PAIR}\\b`,
);

function metricDepth(cm: number, observedAt: string | null, fetchedAt?: Date): ParsedDepth | null {
  if (!observedAt || !Number.isSafeInteger(cm) || cm < 1) return null;
  if (fetchedAt && (!Number.isFinite(fetchedAt.getTime()) || Date.parse(observedAt) > fetchedAt.getTime())) return null;
  const inches = Math.round(cm / 2.54);
  return inches > 0 && inches <= 600 ? { minIn: inches, maxIn: inches, observedAt, label: "Mid-mountain" } : null;
}

function sameInches(rawCm: string | undefined, rawIn: string | undefined): boolean {
  return !!rawCm && !!rawIn && Math.abs(Number(rawIn) - Number(rawCm) / 2.54) < 0.01;
}

function sameFeetInches(rawCm: string, rawFt: string | undefined, rawIn: string | undefined): boolean {
  if (!rawIn) return false;
  const ft = rawFt === undefined ? 0 : Number(rawFt);
  const inches = Number(rawIn);
  if (rawFt !== undefined && ft < 1) return false;
  return inches < 12 && ft * 12 + inches === Math.round(Number(rawCm) / 2.54);
}

function lakeLouise(html: string, fetchedAt?: Date): ParsedDepth | null {
  const body = reportBody(html, LAKE_LOUISE, LAKE_LOUISE_TITLE);
  if (!body) return null;
  const text = reportText(body);
  const start = only(text, /\bMid Mountain Snowfall\b/g);
  const match = start && LAKE_LOUISE_RE.exec(text.slice(start.index, start.index + 320));
  if (!match) return null;
  const [, date, time, ovCm, ovIn, h24Cm, h24In, h48Cm, h48In, d7Cm, d7In, baseCm, baseIn, seasonCm, seasonIn] = match;
  const pairs = [[ovCm, ovIn], [h24Cm, h24In], [h48Cm, h48In], [d7Cm, d7In], [baseCm, baseIn], [seasonCm, seasonIn]] as const;
  if (!date || !time || !baseCm || pairs.some(([cm, inches]) => !sameInches(cm, inches))) return null;
  return metricDepth(+baseCm, localReportTime(`${date} ${time}`, ZONE), fetchedAt);
}

function banffSunshine(html: string, fetchedAt?: Date): ParsedDepth | null {
  const body = reportBody(html, BANFF_SUNSHINE, BANFF_SUNSHINE_TITLE);
  if (!body) return null;
  const text = reportText(body);
  const stamp = only(text, /\bCurrent Conditions Updated:/g);
  const section = only(text, /\bMid Mountain Snow Report\b/g);
  if (!stamp || !section || stamp.index >= section.index) return null;
  const stampMatch = BANFF_STAMP_RE.exec(text.slice(stamp.index, stamp.index + 140));
  const midMatch = BANFF_MID_RE.exec(text.slice(section.index, section.index + 200));
  if (!stampMatch || !midMatch) return null;
  const [, weekday, month, rawDay, suffix, year, time] = stampMatch;
  if (!weekday || !month || !rawDay || !suffix || !year || !time) return null;
  const day = Number(rawDay);
  const wantSuffix = day >= 11 && day <= 13 ? "th" : (["th", "st", "nd", "rd"][day % 10] ?? "th");
  if (suffix !== wantSuffix) return null;
  const [, d7Cm, d7Ft, d7In, baseCm, baseFt, baseIn, cumCm, cumFt, cumIn] = midMatch;
  if (
    !d7Cm || !baseCm || !cumCm ||
    !sameFeetInches(d7Cm, d7Ft, d7In) ||
    !sameFeetInches(baseCm, baseFt, baseIn) ||
    !sameFeetInches(cumCm, cumFt, cumIn)
  ) return null;
  return metricDepth(+baseCm, localReportTime(`${weekday}, ${month} ${day}, ${year} ${time}`, ZONE), fetchedAt);
}

export const albertaSources: DepthSource[] = [
  { slug: "lake-louise", url: LAKE_LOUISE, parse: lakeLouise },
  { slug: "banff-sunshine", url: BANFF_SUNSHINE, parse: banffSunshine },
];
