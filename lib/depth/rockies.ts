import { localReportTime, parseRange, reportText } from "./parse";
import { only, reportBody } from "./report-body";
import type { DepthSource, ParsedDepth } from "./types";

const ZONE = "America/Denver";
const Q = `["″]`;
const GQ = `["“”″]`;
const VAL = `\\d{1,3}(?:\\.\\d{1,2})? ?${Q}`;
const GVAL = `\\d{1,3}(?:\\.\\d{1,2})? ?${GQ}`;
const MON = `[a-z]{3,9}\\.?`;
const DATE = `${MON} \\d{1,2},? \\d{4}`;
const TIME = `\\d{1,2}:\\d{2}(?::\\d{2})? ?(?:[ap]m|[ap]\\.m\\.)`;
const TZ = `(?: (?:(?:AK|[HPMCENA])[SD]T|UTC|GMT|Z))`;

function single(raw: string, observedAt: string | null, label: string): ParsedDepth | null {
  const n = Number(raw);
  return observedAt && /^\d{1,3}$/.test(raw) && n >= 1 ? { minIn: n, maxIn: n, observedAt, label } : null;
}

function rockiesSource(
  slug: string,
  url: string,
  title: string,
  extract: (text: string) => ParsedDepth | null,
): DepthSource {
  return {
    slug,
    url,
    parse(html) {
      const body = reportBody(html, url, title);
      return body ? extract(reportText(body)) : null;
    },
  };
}

// Verified from samples.json; beaver-mountain is omitted because its excerpts lack the depth field.
export const rockiesSources: DepthSource[] = [
  rockiesSource(
    "granby-ranch",
    "https://granbyranch.com/mountain-info/",
    "Mountain Information and Weather Report at Granby Ranch",
    (text) => {
      const m = only(
        text,
        new RegExp(
          `\\bSnow Report:? Updated (${DATE} at ${TIME}${TZ}?) Base (\\d{1,3}) ?${GQ} 24 Hour ${GVAL} 48 Hour ${GVAL} 72 Hour ${GVAL}`,
          "gi",
        ),
      );
      return m ? single(m[2], localReportTime(m[1], ZONE), "Base") : null;
    },
  ),
  rockiesSource(
    "loveland",
    "https://skiloveland.com/snow-report/",
    "Loveland Snow Report | Loveland Ski Area",
    (text) => {
      const when = only(
        text,
        new RegExp(`\\bSnow Report & Weather (${TIME}${TZ}?) REPORT [-–—] (${DATE}${TZ}?)\\b`, "gi"),
      );
      const depth = only(text, /\bOTHER INFORMATION (\d{1,3}) ?["″] MID-MTN\b(?! ?[-–—−] ?\d)/gi);
      const anyMid = only(text, /\b\d{1,3}(?:\.\d{1,2})? ?["″] MID-MTN\b/gi);
      if (!when || !depth || !anyMid) return null;
      return single(depth[1], localReportTime(`${when[1]} ${when[2]}`, ZONE), "Mid-mountain");
    },
  ),
  rockiesSource(
    "monarch-mountain",
    "https://skimonarch.com/conditions/",
    "Snow Report & Mountain Conditions | Monarch Mountain",
    (text) => {
      const m = only(
        text,
        new RegExp(
          `\\bSnow Report ${VAL} ${VAL} ${VAL} ${VAL} (\\d{1,3}) ?${Q} ${VAL} Overnight 24 hours 48 hours 7 days Base Season total Last Updated:? (${DATE}) [-–—] (${TIME}${TZ}?)(?!\\w)`,
          "gi",
        ),
      );
      return m ? single(m[1], localReportTime(`${m[2]} ${m[3]}`, ZONE), "Base") : null;
    },
  ),
  rockiesSource(
    "red-river",
    "https://www.redriverskiarea.com/winter/winter-mountain/snow-report/",
    "New Mexico snow ski conditions report at Red River Ski Area",
    (text) => {
      const m = only(
        text,
        new RegExp(
          `\\bUpdated (${TIME}${TZ}?, ${DATE}${TZ}?) Base Depth (\\d{1,3}(?: ?${Q})? ?[-–—−] ?\\d{1,3} ?${Q}) Last 24 Hours ${VAL}`,
          "gi",
        ),
      );
      if (!m) return null;
      const range = parseRange(m[2]);
      const observedAt = localReportTime(m[1], ZONE);
      return range && observedAt ? { ...range, observedAt, label: "Base depth" } : null;
    },
  ),
];
