import { localReportTime, parseRange, reportText } from "./parse";
import { only, reportBody } from "./report-body";
import type { DepthSource, ParsedDepth } from "./types";

const URL = "https://www.smuggs.com/conditions/winter-report/";
const TITLE = "No Bull Snow Report | Smugglers\u2019 Notch Resort Vermont";
const UPDATED_RE = /^Report Last Updated:\s*(\d{2})\/(\d{2})\/(\d{4})\s+(\d{1,2}):(\d{2})\s+(am|pm)(?![\w/:+.-])(?! (?:UTC|GMT|CET|CEST|[ECMPHA][SD]T|AK[SD]T|Z(?=$| )|[+-]\d|\d))/i;

function inchRange(value: string) {
  if (!/(?:inches|inch|in\.?|["″])$/i.test(value)) return null;
  const range = parseRange(value.replace(/ to /i, "-"));
  return range && range.maxIn <= 600 ? range : null;
}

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
  if (/\b(?:Nordic|Closed)\b/i.test(alpine)) return null;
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
  const fields = /^Natural Snow Depth:(.*?) Man-Made Snow Depth: ?(.+)$/i.exec(section);
  if (!fields) return null;
  const natural = fields[1].trim();
  const manufactured = inchRange(fields[2]);
  if (!manufactured) return null;
  // A second range is safe only when both measures are unambiguous and
  // the alpine summary confirms open trails. Keep the same series and label.
  const summary = alpine.slice(0, totals.index);
  const hasNatural = !/^["“”″ ]*$/.test(natural);
  if (hasNatural && !inchRange(natural)) return null;
  if (hasNatural || /\bTrails Open\b/i.test(summary)) {
    if (!only(summary, /\bTrails Open\b/gi)) return null;
    const trails = /(?:^| )(\d{1,3}) out of (\d{1,3}) open Trails Open\b/i.exec(summary);
    if (!trails || +trails[1] < 1 || +trails[1] > +trails[2]) return null;
  }
  return { ...manufactured, observedAt, label: "Man-made snow only" };
}

export const smuggsSource: DepthSource = { slug: "smugglers-notch", url: URL, parse };
