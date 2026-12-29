import { localReportTime, parseRange, reportText } from "./parse";
import { only, reportBody } from "./report-body";
import type { DepthSource, ParsedDepth } from "./types";

const MAX_DEPTH_IN = 600;
const EAST = "America/New_York";
const CENTRAL = "America/Chicago";
const DATE_TIME = "([A-Za-z]{3,9}\\.? \\d{1,2},? \\d{4},? \\d{1,2}:\\d{2} ?(?:am|pm|a\\.m\\.|p\\.m\\.))";
const DEPTH_UNIT = "(?:inches|inch|in\\.?|[\"″])";
const DEPTH_RANGE = `(\\d{1,3}(?: ?${DEPTH_UNIT})? ?[-–—−] ?\\d{1,3} ?${DEPTH_UNIT})`;
const SINGLE_UNIT = "(?:[\"”″]|inches|inch|in\\.?)";

const ELK_RE = new RegExp(`Conditions Report Updated ${DATE_TIME} ${DEPTH_RANGE} Base depth\\b`, "gi");
const ELK_TIME_RE = new RegExp(`Conditions Report Updated ${DATE_TIME}(?= |$)`, "gi");
const ELK_DEPTH_RE = new RegExp(`${DEPTH_RANGE} Base depth\\b`, "gi");
const CANAAN_TIME_RE = new RegExp(`Quick Stats Last Updated: ${DATE_TIME} Current Weather\\b`, "gi");
const CANAAN_DEPTH_RE = new RegExp(`Secondary Surface ${DEPTH_RANGE} Base Depth\\b`, "gi");
const GIANTS_TIME_RE = /Current Snow Conditions Updated (\d{1,2})\/(\d{1,2})\/(\d{2}) Natural Snow Past 24 Hours\b/gi;
const GIANTS_DEPTH_RE = new RegExp(`Base Snow Depth ${DEPTH_RANGE} Nordic Trails\\b`, "gi");
const WISP_TIME_RE = new RegExp(`\\bUpdated ${DATE_TIME} ?—`, "gi");
const WISP_DEPTH_RE = new RegExp(`Current Base (\\d{1,3}) ?${SINGLE_UNIT} Season Total\\b`, "gi");

function validRange(raw: string): { minIn: number; maxIn: number } | null {
  const range = parseRange(raw);
  return range && range.maxIn <= MAX_DEPTH_IN ? range : null;
}

function depthResult(minIn: number, maxIn: number, observedAt: string | null, label = "Base"): ParsedDepth | null {
  if (!observedAt || !Number.isSafeInteger(minIn) || !Number.isSafeInteger(maxIn) || minIn < 1 || maxIn < minIn || maxIn > MAX_DEPTH_IN) {
    return null;
  }
  return { minIn, maxIn, observedAt, label };
}

function pageText(html: string, url: string, title: string, marker?: string): string | null {
  const body = reportBody(html, url, title);
  if (!body) return null;
  const text = reportText(body);
  return !marker || text.includes(marker) ? text : null;
}

function htmlSource(
  slug: string,
  url: string,
  title: string,
  parseMatch: (text: string) => ParsedDepth | null,
  marker?: string,
): DepthSource {
  return {
    slug,
    url,
    parse(html) {
      const text = pageText(html, url, title, marker);
      return text ? parseMatch(text) : null;
    },
  };
}

export const regionalSources: DepthSource[] = [
  htmlSource("elk-mountain", "https://www.elkskier.com/conditions/", "Conditions - Elk Mountain", (text) => {
    const match = only(text, ELK_RE);
    if (!match || !only(text, ELK_TIME_RE) || !only(text, ELK_DEPTH_RE)) return null;
    const range = validRange(match[2]);
    return range ? depthResult(range.minIn, range.maxIn, localReportTime(match[1], EAST)) : null;
  }),
  htmlSource("canaan-valley", "https://www.canaanresort.com/trail-report", "Trail Report", (text) => {
    const time = only(text, CANAAN_TIME_RE);
    const depth = only(text, CANAAN_DEPTH_RE);
    if (!time || !depth || time.index >= depth.index) return null;
    const range = validRange(depth[1]);
    return range ? depthResult(range.minIn, range.maxIn, localReportTime(time[1], EAST)) : null;
  }, "at Canaan Valley Resort State Park."),
  htmlSource("giants-ridge", "https://www.giantsridge.com/mountain-report/", "Mountain Report - Giants Ridge", (text) => {
    const time = only(text, GIANTS_TIME_RE);
    const depth = only(text, GIANTS_DEPTH_RE);
    if (!time || !depth || time.index >= depth.index) return null;
    const range = validRange(depth[1]);
    const date = `20${time[3]}-${time[1].padStart(2, "0")}-${time[2].padStart(2, "0")} 00:00`;
    return range ? depthResult(range.minIn, range.maxIn, localReportTime(date, CENTRAL), "Base (date only)") : null;
  }),
  htmlSource("wisp", "https://www.wispresort.com/mountain-report-cams/", "Mountain Report + Cams - Wisp", (text) => {
    const time = only(text, WISP_TIME_RE);
    const depth = only(text, WISP_DEPTH_RE);
    if (!time || !depth || time.index >= depth.index) return null;
    const value = Number(depth[1]);
    return depthResult(value, value, localReportTime(time[1], EAST));
  }),
];
