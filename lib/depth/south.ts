import { localReportTime, parseRange, reportText } from "./parse";
import { only, reportBody } from "./report-body";
import type { DepthSource, ParsedDepth } from "./types";

const SANDIA = "https://sandia.ski/snow-report/";
const CATALOOCHEE = "https://cataloochee.com/the-mountain/snow-report/";
const months = "January February March April May June July August September October November December".split(" ");

function sandia(html: string, fetchedAt?: Date): ParsedDepth | null {
  const body = reportBody(html, SANDIA, "Snow Report & Conditions - Sandia Peak Ski Area");
  if (!body) return null;
  const text = reportText(body);
  // The observation omits the year. Use the dated mountain update only on the same local day.
  const date = only(text, /Snowfall & mountain update (?:([A-Za-z]+) (\d{1,2}), (\d{4}):|(\d{1,2})\/(\d{1,2})\/(\d{2}) [–-] )/g);
  const section = only(text, /Sandia Peak conditions 24-hour snow (.{1,330}?) · Valid until ([A-Za-z]{3}) (\d{1,2}), (\d{1,2}:\d\d [ap]m M[DS]T)\b/gi);
  if (!date || !section) return null;
  const depth = only(section[1], /\bBase depth (\d{1,3})["″] Season total \d{1,4}["″] Observed ([A-Za-z]{3}) (\d{1,2}), (\d{1,2}:\d\d [ap]m M[DS]T)$/gi);
  const month = date[1] ?? months[+date[4] - 1];
  const day = +(date[2] ?? date[5]);
  const updateYear = date[3] ? +date[3] : 2000 + Number(date[6]);
  if (!depth || +depth[1] < 1 || +depth[1] > 300 || month?.slice(0, 3) !== depth[2] || day !== +depth[3]) return null;
  const observedAt = localReportTime([month, day, updateYear, depth[4]].join(" "), "America/Denver");
  const year = updateYear + (section[2] === "Jan" && depth[2] === "Dec" ? 1 : 0);
  const expires = localReportTime(section[2] + " " + section[3] + " " + year + " " + section[4], "America/Denver");
  if (!observedAt || !expires || expires <= observedAt || (fetchedAt && +fetchedAt >= Date.parse(expires))) return null;
  return { minIn: +depth[1], maxIn: +depth[1], observedAt, label: "Base" };
}

function cataloochee(html: string): ParsedDepth | null {
  const body = reportBody(html, CATALOOCHEE, "Snow Report - Cataloochee Ski Area");
  if (!body) return null;
  const section = only(reportText(body), /Snow Report SKI AREA OPEN! .{0,180}?Updated: (\d{1,2})\/(\d{1,2})\/(\d{4}) at (\d{1,2}:\d\d [AP]M) Road Conditions (.{1,270}?) Surface\b/gi);
  if (!section) return null;
  const match = only(section[5], /(?:^| )(\d{1,3}["″] ?[-–—] ?\d{1,3}["″]) Base\b/g);
  const range = match && parseRange(match[1]);
  const observedAt = localReportTime(months[+section[1] - 1] + " " + section[2] + " " + section[3] + " " + section[4], "America/New_York");
  if (!observedAt || !range || range.maxIn > 300) return null;
  return { ...range, observedAt, label: "Base" };
}

export const southSources: DepthSource[] = [
  { slug: "sandia-peak", url: SANDIA, parse: sandia },
  { slug: "cataloochee", url: CATALOOCHEE, parse: cataloochee },
];
