import { metricDepth } from "./canada";
import { localReportTime, reportText } from "./parse";
import { only, reportBody } from "./report-body";
import type { DepthSource, ParsedDepth } from "./types";

const CASTLE_URL = "https://www.skicastle.ca/snowreport/";
const PANORAMA_URL = "https://www.panoramaresort.com/panorama-today/daily-snow-report";
const SHAMES_URL = "https://mymountaincoop.ca/shames-mountain/our-mountain/snow-report/";
const POWDER_KING_URL = "https://www.powderking.com/mountain/ski-report";
const MT_WASHINGTON_URL = "https://www.mountwashington.ca/the-mountain/snow-report/";

const TIME12 = String.raw`(\d{1,2}:\d{2}\s*(?:am|pm|a\.m\.|p\.m\.))`;
const SEP = String.raw`(?:\s*,\s*|\s+)`;

function castle(html: string): ParsedDepth | null {
  const body = reportBody(html, CASTLE_URL, "Snow Report | Castle Mountain Resort");
  if (!body) return null;
  const text = reportText(body);
  const header = only(
    text,
    /\bMid mountain Snow\s*&\s*Weather\s+Snow Fall\s*\(\s*cm\s*\)\s+Mid Mountain\s*[-–—]\s*altitude\s*\(\s*1915\s*m\s*\)/gi,
  );
  if (!header) return null;
  const tail = text.slice(header.index + header[0].length, header.index + header[0].length + 320);
  const end = /\bLast updated\s*:\s*(\d{4}-\d{2}-\d{2})\s*[-–—]\s*(\d{2}:\d{2})\s*MT(?![a-z0-9])/i.exec(tail);
  if (!end || /^\s*Last updated\b/i.test(tail.slice(end.index + end[0].length, end.index + end[0].length + 25))) return null;
  const section = tail.slice(0, end.index).trim();
  if (/\bLast updated\b|\b(?:inches|inch|in|ft|feet)\b|["″]/i.test(section) || !only(section, /\bSnow Base\b/gi)) return null;
  const base = /\bTotal Snowfall this season\s+\d[\d.,]{0,6}\s+Snow Base\s+(\d{1,4})$/i.exec(section);
  if (!base) return null;
  const observedAt = localReportTime(`${end[1]} ${end[2]}`, "America/Edmonton");
  return metricDepth(Number(base[1]), Number(base[1]), observedAt, "Mid-mountain (1915 m)");
}

function panorama(html: string): ParsedDepth | null {
  const body = reportBody(
    html,
    PANORAMA_URL,
    "Daily Snow Report & Weather | Panorama Today | Panorama Mountain Resort",
  );
  if (!body) return null;
  const text = reportText(body);
  const block = only(
    text,
    new RegExp(
      String.raw`\bLast published\s+${TIME12}\s+(\d{1,2})\s+([a-z]+)${SEP}(\d{4})\s+Snow Depth\s+(\d{1,4})\s*cm\s+Village\s+\d{1,4}\s*cm\s+Summit\s+Snow Information\b`,
      "gi",
    ),
  );
  if (!block) return null;
  const before = text.slice(Math.max(0, block.index - 200), block.index);
  if (!/\bDaily Snow Report\b/i.test(before) || /\bLast published\b/i.test(before)) return null;
  const observedAt = localReportTime(`${block[1]} ${block[3]} ${block[2]}, ${block[4]}`, "America/Edmonton");
  return metricDepth(Number(block[5]), Number(block[5]), observedAt, "Village");
}

function shames(html: string): ParsedDepth | null {
  const body = reportBody(
    html,
    SHAMES_URL,
    "Snow Report – Shames My Mountain Co-op | Ski and Board in Northern BC",
  );
  if (!body) return null;
  const text = reportText(body);
  const stamp = only(
    text,
    new RegExp(
      String.raw`\bMountain Conditions\s+([a-z]+)\s*,\s*([a-z]+)\s+(\d{1,2})\s*,\s*(\d{4})\s+at\s+${TIME12}(?![a-z0-9])`,
      "gi",
    ),
  );
  const station = only(
    text,
    /\bWeather Station\s*[–—-]\s*Lodge Base\s*\(\s*Avalanche Canada\s*\)\s+Height of Snow\s*:\s*(\d{1,4})\s*cm(?![a-z0-9])/gi,
  );
  if (!stamp || !station || stamp.index >= station.index || station.index - stamp.index > 1500) return null;
  const afterStamp = text.slice(stamp.index + stamp[0].length, stamp.index + stamp[0].length + 10);
  if (/^\s*(?:UTC|GMT|(?:AK|H|P|M|C|E)[SD]?T)\b/.test(afterStamp)) return null;
  const observedAt = localReportTime(`${stamp[1]}, ${stamp[2]} ${stamp[3]}, ${stamp[4]} at ${stamp[5]}`, "America/Vancouver");
  return metricDepth(Number(station[1]), Number(station[1]), observedAt, "Lodge Base");
}

function powderKing(html: string): ParsedDepth | null {
  const body = reportBody(html, POWDER_KING_URL, "SKI REPORT :: Powder King");
  if (!body) return null;
  const text = reportText(body);
  const stamp = only(
    text,
    new RegExp(
      String.raw`\bSNOW BASE LAST UPDATED\s*:\s*${TIME12}\s+([a-z]+)${SEP}([a-z]+)\s+(\d{1,2})${SEP}(\d{4})(?![a-z0-9])`,
      "gi",
    ),
  );
  const row = only(
    text,
    /\b24 Hour\s+48 Hour\s+72 Hour\s+Base\s+cm\s+Temp\s*°\s*c\s+Day Lodge\s+\d{1,3}(?:\.\d+)?\s+\d{1,3}(?:\.\d+)?\s+\d{1,3}(?:\.\d+)?\s+(\d{1,4})\s+[-−+]?\d{1,2}(?:\.\d+)?(?![a-z0-9.])/gi,
  );
  if (!stamp || !row || stamp.index >= row.index || row.index - stamp.index > 250) return null;
  const observedAt = localReportTime(`${stamp[1]} ${stamp[2]}, ${stamp[3]} ${stamp[4]}, ${stamp[5]}`, "America/Vancouver");
  return metricDepth(Number(row[1]), Number(row[1]), observedAt, "Day Lodge");
}

function mountWashington(html: string): ParsedDepth | null {
  const body = reportBody(html, MT_WASHINGTON_URL, "Snow Report - Mount Washington");
  if (!body) return null;
  const text = reportText(body);
  const headline = only(text, /(?<![-–—−\d.])(\d{1,4})\s*cm\s+base\s+depth\b/gi);
  const section = only(
    text,
    new RegExp(
      String.raw`\bUpdated\s+([a-z]+)\s+(\d{1,2})${SEP}(\d{4})\s+${TIME12}\s+Snow Conditions\s+(\d{1,4})\s+Mid\s*(?:·|&middot;)\s*1400\s*m\s+\d{1,4}\s+Base\s*(?:·|&middot;)\s*1100\s*m(?![a-z0-9])`,
      "gi",
    ),
  );
  if (!headline || !section || headline[1] !== section[5]) return null;
  if (headline.index >= section.index || section.index - headline.index > 250) return null;
  if (/(?:[-–—−]|\bto)\s*$/i.test(text.slice(Math.max(0, headline.index - 8), headline.index))) return null;
  const observedAt = localReportTime(`${section[1]} ${section[2]}, ${section[3]} ${section[4]}`, "America/Vancouver");
  return metricDepth(Number(headline[1]), Number(headline[1]), observedAt, "Mid (1400 m)");
}

export const canadianLodgesSources: DepthSource[] = [
  { slug: "castle-mountain", url: CASTLE_URL, parse: castle },
  { slug: "panorama", url: PANORAMA_URL, parse: panorama },
  { slug: "shames-mountain", url: SHAMES_URL, parse: shames },
  { slug: "powder-king", url: POWDER_KING_URL, parse: powderKing },
  { slug: "mount-washington-alpine", url: MT_WASHINGTON_URL, parse: mountWashington },
];
