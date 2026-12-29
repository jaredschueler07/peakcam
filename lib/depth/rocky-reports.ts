import { localReportTime } from "./parse";
import type { DepthSource, ParsedDepth } from "./types";

const MAX_BODY = 1_000_000;
const DENVER_TZ = "America/Denver";
const PHOENIX_TZ = "America/Phoenix";
const FULL_MONTHS = "January|February|March|April|May|June|July|August|September|October|November|December";
const SHORT_MONTHS = "Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec";
const POWER_TIME_RE = new RegExp(`^(?:${FULL_MONTHS}) \\d{1,2}, \\d{4} \\d{1,2}:[0-5]\\d (?:am|pm)$`);
const ASPEN_TIME_RE = new RegExp(`^\\d{2}:[0-5]\\d (?:AM|PM) (?:${SHORT_MONTHS}) \\d{1,2}, \\d{4}$`);
const POWER_BASE_RE = /^([1-9]\d{0,4})["\u201d\u2033]$/;
const POS_INT_RE = /^[1-9]\d{0,4}$/;
const ASPEN_URL = "https://www.aspensnowmass.com/four-mountains/snow-report";
const ASPEN_FEED = "https://www.aspensnowmass.com/AspenSnowmass/SnowReport/Feed?mountain=";

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const own = (o: Record<string, unknown>, k: string): unknown =>
  Object.hasOwn(o, k) ? o[k] : undefined;

function parseObject(body: string): Record<string, unknown> | null {
  if (body.length === 0 || body.length > MAX_BODY) return null;
  try {
    const value: unknown = JSON.parse(body);
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

function parseTime(raw: unknown, re: RegExp, zone: string): string | null {
  if (typeof raw !== "string" || !re.test(raw)) return null;
  return localReportTime(raw, zone);
}

function parsePower(body: string, zone: string): ParsedDepth | null {
  const root = parseObject(body);
  if (!root) return null;
  const observedAt = parseTime(own(root, "conditions_table_updated"), POWER_TIME_RE, zone);
  const ct = own(root, "conditions_table");
  if (!observedAt || !isRecord(ct) || own(ct, "conditions_table_live") !== true) return null;
  const table = own(ct, "table");
  if (!Array.isArray(table)) return null;
  let value: unknown;
  let count = 0;
  for (const row of table) {
    if (!isRecord(row)) return null;
    if (own(row, "field_type") === "Base" && own(row, "label") === "Base Depth") {
      value = own(row, "value");
      count += 1;
    }
  }
  if (count !== 1 || typeof value !== "string") return null;
  const match = POWER_BASE_RE.exec(value);
  if (!match?.[1]) return null;
  const inches = Number(match[1]);
  return { minIn: inches, maxIn: inches, observedAt, label: "Base" };
}

function parseAspen(body: string): ParsedDepth | null {
  const root = parseObject(body);
  if (!root || own(root, "status") !== "Open") return null;
  const observedAt = parseTime(own(root, "lastUpdated"), ASPEN_TIME_RE, DENVER_TZ);
  const base = own(root, "snowBase");
  if (!observedAt || !isRecord(base)) return null;
  const rawIn = own(base, "inches");
  const rawCm = own(base, "centimeters");
  if (typeof rawIn !== "string" || typeof rawCm !== "string") return null;
  if (!POS_INT_RE.test(rawIn) || !POS_INT_RE.test(rawCm)) return null;
  const inches = Number(rawIn);
  if (Number(rawCm) !== Math.floor((inches * 254 + 50) / 100)) return null;
  return { minIn: inches, maxIn: inches, observedAt, label: "Base" };
}

const power = (slug: string, url: string, feedUrl: string, zone = DENVER_TZ): DepthSource => ({
  slug, url, feedUrl, parse: (body) => parsePower(body, zone),
});
const aspen = (slug: string, mountain: string): DepthSource => ({
  slug, url: ASPEN_URL, feedUrl: `${ASPEN_FEED}${mountain}`, parse: parseAspen,
});

export const rockyReportSources: DepthSource[] = [
  power("sipapu", "https://www.sipapu.ski/snow-report/", "https://www.sipapu.ski/wp-content/uploads/sites/6/m-json/weather.json"),
  power("arizona-snowbowl", "https://www.snowbowl.ski/the-mountain/weather-conditions-webcams/", "https://www.snowbowl.ski/wp-content/uploads/sites/9/m-json/weather.json", PHOENIX_TZ),
  power("brian-head", "https://www.brianhead.com/weather-conditions-webcams/", "https://www.brianhead.com/wp-content/uploads/sites/7/m-json/weather.json"),
  power("purgatory", "https://www.purgatory.ski/mountain/weather-conditions-webcams/snow-weather/", "https://www.purgatory.ski/wp-content/uploads/sites/2/m-json/weather.json"),
  power("nordic-valley", "https://www.nordicvalley.ski/nordic-valley-weather-conditions-webcams/", "https://www.nordicvalley.ski/wp-content/uploads/sites/10/m-json/weather.json"),
  power("pajarito", "https://www.pajarito.ski/weather-conditions-webcams/", "https://www.pajarito.ski/wp-content/uploads/sites/8/m-json/weather.json"),
  aspen("aspen-mountain", "AspenMountain"),
  aspen("aspen-highlands", "AspenHighlands"),
  aspen("buttermilk", "Buttermilk"),
  aspen("aspen-snowmass", "Snowmass"),
];
