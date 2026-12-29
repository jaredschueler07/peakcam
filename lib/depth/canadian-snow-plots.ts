import { metricDepth } from "./canada";
import { MAX_BODY, only } from "./report-body";
import { localReportTime, reportText } from "./parse";
import type { DepthSource } from "./types";

const MARMOT = "https://www.skimarmot.com/mountain/weather-conditions/";
const WHITEWATER = "https://whitewatermountainresort.com/conditions/";

// Marmot has no canonical link. Whitewater's canonical path starts with //.
// Both operators publish their exact report identity in og:url.
function snowPage(html: string, title: string, identity: string) {
  if (!html || html.length > MAX_BODY) return null;
  const clean = html.replace(/<!--[\s\S]*?(?:-->|$)|<(script|style|template|noscript)\b[^<>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, " ");
  const head = only(clean, /<head\b[^<>]*>([\s\S]*?)<\/head>/gi)?.[1];
  if (!head || only(head, /<title>([^<>]*)<\/title>/gi)?.[1] !== title ||
    only(head, /<meta\s+property="og:url"\s+content="([^"]+)"[^<>]*>/gi)?.[1] !== identity) return null;
  const body = only(clean, /<body\b[^<>]*>([\s\S]*?)<\/body>/gi)?.[1];
  return body ? reportText(body) : null;
}

function marmot(html: string) {
  const text = snowPage(html, "On Hill Weather Conditions | Marmot Basin Ski Resort", MARMOT.slice(6));
  if (!text || !only(text, /\bSnow Base\b/gi)) return null;
  const snow = only(text, /\bSnow Report Updated ([a-z]+\.? \d{1,2}, \d{4}, \d{1,2}:\d{2} [ap]\.m\.) Last 24 Hours .{1,100}? Snow Base (\d{1,4}) cm Season Total\b/gi);
  if (!snow) return null;
  return metricDepth(+snow[2], +snow[2], localReportTime(snow[1], "America/Edmonton"), "Snow base");
}

function whitewater(html: string) {
  const text = snowPage(html, "Current Weather Conditions | Whitewater Mountain Resort", WHITEWATER);
  if (!text || !only(text, /\bCurrent Base\b/gi)) return null;
  const update = only(text, /\bUpdated on ([a-z]+ \d{1,2}, \d{4}) at ([01]\d|2[0-3]):([0-5]\d) The daily snow report is taken at the Summit weather plot at 1950m\./gi);
  const depth = only(text, /\bTotal Snowfall (\d{1,4}) CM Current Base Snow report is taken at the 1950m Summit weather plot\./gi);
  if (!update || !depth) return null;
  const h = +update[2];
  const time = update[1] + " " + (h % 12 || 12) + ":" + update[3] + (h >= 12 ? " pm" : " am");
  return metricDepth(+depth[1], +depth[1], localReportTime(time, "America/Vancouver"), "Summit plot (1950 m)");
}

export const canadianSnowPlots: DepthSource[] = [
  { slug: "marmot-basin", url: MARMOT, parse: marmot },
  { slug: "whitewater", url: WHITEWATER, parse: whitewater },
];
