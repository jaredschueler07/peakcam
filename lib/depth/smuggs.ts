import { localReportTime, reportText } from "./parse";
import { only, reportBody } from "./report-body";
import type { DepthSource, ParsedDepth } from "./types";

const URL = "https://www.smuggs.com/conditions/winter-report/";
const TITLE = "No Bull Snow Report | Smugglers\u2019 Notch Resort Vermont";
const UNIT = `(?:inches|inch|in\\.?|["″])`;
const UPDATED_RE = /^Report Last Updated:\s*(\d{2})\/(\d{2})\/(\d{4})\s+(\d{1,2}):(\d{2})\s+(am|pm)(?![\w/:+.-])(?! (?:UTC|GMT|CET|CEST|[ECMPHA][SD]T|AK[SD]T|Z(?=$| )|[+-]\d|\d))/i;
const DEPTH_RE = new RegExp(
  `^Natural Snow Depth:\\s*["“”″ ]*Man-Made Snow Depth:\\s*(\\d+)(?:\\s*(${UNIT}))?(?:\\s+to\\s+|\\s*[-–]\\s*)(\\d+)\\s*(${UNIT})$`,
  "i",
);

function parse(body: string): ParsedDepth | null {
  const html = reportBody(body, URL, TITLE);
  if (!html) return null;
  const text = reportText(html);
  const updated = only(text, /\bReport Last Updated\s*:/gi);
  const status = only(text, /\bAlpine Trail & Lift Status\b/gi);
  const full = only(text, /\bFull Alpine Trail & Lift Report\b/gi);
  const depths = only(text, /\bSnow Depths\b/gi);
  const surfaces = only(text, /\bSnow Surfaces\b/gi);
  if (!updated || !status || !full || !depths || !surfaces) return null;
  if (!only(text, /\bNatural Snow Depth\s*:/gi) || !only(text, /\bMan-Made Snow Depth\s*:/gi)) return null;
  if (!(updated.index < status.index && status.index < depths.index && depths.index < surfaces.index && surfaces.index < full.index)) return null;
  const alpineStart = status.index + status[0].length;
  const alpine = text.slice(alpineStart, full.index);
  if (/\bNordic\b/i.test(alpine)) return null;
  const totals = only(alpine, /\bSnow Totals\b/gi);
  if (!totals || alpineStart + totals.index + totals[0].length > depths.index) return null;
  const stamp = UPDATED_RE.exec(text.slice(updated.index, status.index));
  if (!stamp) return null;
  const [, month, day, year, rawHour, minute, meridiem] = stamp;
  const hour = Number(rawHour);
  if (hour < 1 || hour > 12) return null;
  const hour24 = String((hour % 12) + (meridiem.toLowerCase() === "pm" ? 12 : 0)).padStart(2, "0");
  const observedAt = localReportTime(`${year}-${month}-${day} ${hour24}:${minute}`, "America/New_York");
  if (!observedAt) return null;
  // The operator reports separate natural and manufactured snow depths.
  // Never merge them or promote a snowfall total to a depth.
  const section = text.slice(depths.index + depths[0].length, surfaces.index).trim();
  if (section.length > 140) return null;
  const range = DEPTH_RE.exec(section);
  if (!range) return null;
  const [, rawMin, u1, rawMax, u2] = range;
  if (u1 && /^["″]$/.test(u1) !== /^["″]$/.test(u2)) return null;
  const minIn = Number(rawMin);
  const maxIn = Number(rawMax);
  if (!Number.isSafeInteger(minIn) || !Number.isSafeInteger(maxIn) || minIn < 1 || maxIn < minIn || maxIn > 600) return null;
  return { minIn, maxIn, observedAt, label: "Man-made snow only" };
}

export const smuggsSource: DepthSource = { slug: "smugglers-notch", url: URL, parse };
