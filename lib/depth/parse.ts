import { resortClockZone } from "../resort-timezone";

const ENTITIES: Record<string, string> = {
  nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", ndash: "–", mdash: "—",
  minus: "−", Prime: "″", prime: "′", deg: "°", thinsp: " ", ensp: " ", emsp: " ",
};

const MONTHS: Record<string, number> = {
  january: 1, jan: 1, february: 2, feb: 2, march: 3, mar: 3, april: 4, apr: 4,
  may: 5, june: 6, jun: 6, july: 7, jul: 7, august: 8, aug: 8,
  september: 9, sep: 9, sept: 9, october: 10, oct: 10, november: 11, nov: 11, december: 12, dec: 12,
};

const DAYS: Record<string, number> = {
  sunday: 0, sun: 0, monday: 1, mon: 1, tuesday: 2, tue: 2, tues: 2,
  wednesday: 3, wed: 3, thursday: 4, thu: 4, thur: 4, thurs: 4, friday: 5, fri: 5, saturday: 6, sat: 6,
};

const RANGE_UNIT = `(?:inches|inch|in\\.?|["″])`;
const RANGE_RE = new RegExp(`^(\\d+)(?:\\s*(${RANGE_UNIT}))?\\s*[-–—−]\\s*(\\d+)(?:\\s*(${RANGE_UNIT}))?$`, "i");
const TZ_PART = `(?:AK|H|P|M|C|E)[SD]T`;
const DATE_PART = `(?:([a-z]+)\\.?(?:,\\s*|\\s+))?([a-z]+)\\.?\\s+(\\d{1,2}),?\\s+(\\d{4})`;
const TIME12_PART = `(\\d{1,2}):(\\d{2})(?::(\\d{2}))?\\s*(am|pm|a\\.m\\.|p\\.m\\.)`;
const DATE_FIRST_RE = new RegExp(`^${DATE_PART}(?:\\s+at\\s+|,\\s*|\\s+)${TIME12_PART}(?:\\s+(${TZ_PART}))?$`, "i");
const TIME_FIRST_RE = new RegExp(`^${TIME12_PART}(?:\\s+(${TZ_PART}))?(?:,\\s*|\\s+(?:on\\s+)?)${DATE_PART}(?:\\s+(${TZ_PART}))?$`, "i");
const ISO_LOCAL_RE = new RegExp(`^(\\d{4})-(\\d{2})-(\\d{2})[ T](\\d{2}):(\\d{2})(?::(\\d{2}))?(?:\\s+(${TZ_PART}))?$`);
const HOUR_MS = 3_600_000;

const own = <T>(map: Record<string, T>, key: string): T | undefined =>
  Object.hasOwn(map, key) ? map[key] : undefined;

function utcMs(y: number, m: number, d: number, h = 0, min = 0, s = 0): number {
  const dt = new Date(0);
  dt.setUTCFullYear(y, m - 1, d);
  dt.setUTCHours(h, min, s, 0);
  return dt.getTime();
}

function wallParts(ms: number, fmt: Intl.DateTimeFormat): { wall: number; tz: string } {
  const p: Record<string, string> = {};
  for (const part of fmt.formatToParts(ms)) p[part.type] = part.value;
  return {
    wall: utcMs(+p.year, +p.month, +p.day, +p.hour, +p.minute, +p.second),
    tz: (p.timeZoneName ?? "").toUpperCase(),
  };
}

export function reportText(html: string): string {
  return html
    .replace(/<!--[\s\S]*?(?:-->|$)|<(script|style)\b[^<>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, " ")
    .replace(/<\/?[a-z!?][^<>]*>/gi, " ")
    .replace(/&([a-z]+);|&#(\d+);|&#x([0-9a-f]+);/gi, (match, name?: string, dec?: string, hex?: string) => {
      if (name) return own(ENTITIES, name) ?? own(ENTITIES, name.toLowerCase()) ?? match;
      const code = dec ? Number.parseInt(dec, 10) : Number.parseInt(hex!, 16);
      return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    })
    .replace(/\s+/g, " ")
    .trim();
}

export function parseRange(text: string): { minIn: number; maxIn: number } | null {
  const match = RANGE_RE.exec(text.trim());
  if (!match) return null;
  const [, rawMin, u1, rawMax, u2] = match;
  const kind = (u: string) => (/^["″]$/.test(u) ? '"' : "in");
  if (u1 && (!u2 || kind(u1) !== kind(u2))) return null;
  const minIn = Number(rawMin);
  const maxIn = Number(rawMax);
  if (!Number.isSafeInteger(minIn) || !Number.isSafeInteger(maxIn) || minIn < 1 || maxIn < minIn) return null;
  return { minIn, maxIn };
}

export function localReportTime(text: string, zone: string): string | null {
  const clean = text.replace(/\s+/g, " ").trim().replace(/^(?:last\s+)?updat(?:ed|e)\b:?\s*/i, "");
  let rawWd: string | undefined, rawTz: string | undefined, rawMer: string | undefined;
  let y: number, m: number | undefined, d: number, h: number, min: number, s: number;
  const match = DATE_FIRST_RE.exec(clean);
  if (match) {
    const [, wd, mon, day, yr, hr, mn, sc, mer, tz] = match;
    rawWd = wd; m = own(MONTHS, mon.toLowerCase()); d = +day; y = +yr; h = +hr; min = +mn; s = sc ? +sc : 0; rawMer = mer; rawTz = tz;
  } else {
    const tm = TIME_FIRST_RE.exec(clean);
    const iso = tm ? null : ISO_LOCAL_RE.exec(clean);
    if (tm) {
      const [, hr, mn, sc, mer, tz1, wd, mon, day, yr, tz2] = tm;
      if (tz1 && tz2) return null;
      rawWd = wd; m = own(MONTHS, mon.toLowerCase()); d = +day; y = +yr; h = +hr; min = +mn; s = sc ? +sc : 0; rawMer = mer; rawTz = tz1 ?? tz2;
    } else if (iso) {
      const [, yr, mo, day, hr, mn, sc, tz] = iso;
      y = +yr; m = +mo; d = +day; h = +hr; min = +mn; s = sc ? +sc : 0; rawTz = tz;
    } else return null;
  }
  if (!m || min > 59 || s > 59) return null;
  if (rawMer) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (rawMer.toLowerCase().startsWith("p") ? 12 : 0);
  } else if (h > 23) return null;
  const dt = new Date(utcMs(y, m, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  if (rawWd !== undefined && dt.getUTCDay() !== own(DAYS, rawWd.toLowerCase())) return null;
  // Match the public site's clock rules on runtimes with old Canadian time
  // zone data. Leave the spring transition day and explicit zones to Intl.
  const timeZone = rawTz ? zone : resortClockZone(dt, zone);
  let fmt: Intl.DateTimeFormat;
  try {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", timeZoneName: "short",
    });
  } catch { return null; }
  const target = utcMs(y, m, d, h, min, s);
  const offsets = new Set([-36, -12, 0, 12, 36].map((dh) => wallParts(target + dh * HOUR_MS, fmt).wall - (target + dh * HOUR_MS)));
  const wantTz = rawTz?.toUpperCase();
  const matches = [...offsets].map((off) => target - off).filter((cand) => {
    const actual = wallParts(cand, fmt);
    return actual.wall === target && (!wantTz || actual.tz === wantTz);
  });
  return matches.length === 1 ? new Date(matches[0]).toISOString() : null;
}
