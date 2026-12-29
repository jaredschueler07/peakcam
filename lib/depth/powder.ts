import type { DepthSource, ParsedDepth } from "./types";

type PowderConfig = { slug: string; url: string; resortId: number; expectedName: string; label?: string; useBaseRange?: boolean; midStation?: boolean };

const CONFIGS: readonly PowderConfig[] = [
  { slug: "crystal-mountain", url: "https://www.crystalmountainresort.com/the-mountain/mountain-report-and-webcams", resortId: 80, expectedName: "Crystal Mountain" },
  { slug: "palisades-tahoe", url: "https://www.palisadestahoe.com/mountain-information/mountain-report", resortId: 61, expectedName: "Palisades Tahoe" },
  { slug: "snow-summit", url: "https://www.bigbearmountainresort.com/mountain-information", resortId: 58, expectedName: "Snow Summit", useBaseRange: true },
  { slug: "mammoth", url: "https://www.mammothmountain.com/on-the-mountain/mountain-report", resortId: 60, expectedName: "Mammoth Mountain" },
  // Steamboat publishes its mid-mountain depth in BaseArea.BaseIn.
  { slug: "steamboat", url: "https://www.steamboat.com/the-mountain/mountain-report", resortId: 6, expectedName: "Steamboat", label: "Mid-mountain" },
  { slug: "bear-mountain", url: "https://www.bigbearmountainresort.com/mountain-information", resortId: 57, expectedName: "Bear Mountain", useBaseRange: true },
  { slug: "mont-tremblant", url: "https://www.tremblant.ca/mountain-village/mountain-report", resortId: 4, expectedName: "Tremblant" },
  { slug: "snow-valley", url: "https://www.bigbearmountainresort.com/mountain-information", resortId: 173, expectedName: "Snow Valley", useBaseRange: true },
  { slug: "sugarbush", url: "https://www.sugarbush.com/mountain/conditions", resortId: 70, expectedName: "Sugarbush", useBaseRange: true },
  { slug: "snowshoe", url: "https://www.snowshoemtn.com/mountain-info/mountain-report", resortId: 2, expectedName: "Snowshoe" },
  { slug: "june-mountain", url: "https://www.junemountain.com/mountain-information/mountain-report", resortId: 59, expectedName: "June Mountain" },
  { slug: "stratton", url: "https://www.stratton.com/the-mountain/mountain-report", resortId: 1, expectedName: "Stratton" },
  { slug: "winter-park", url: "https://www.winterparkresort.com/the-mountain/mountain-report", resortId: 5, expectedName: "Winter Park", useBaseRange: true },
  { slug: "deer-valley", url: "https://www.deervalley.com/explore-the-mountain/mountain-report", resortId: 49, expectedName: "Deer Valley" },
  { slug: "solitude", url: "https://www.solitudemountain.com/mountain-and-village/conditions-and-maps", resortId: 65, expectedName: "Solitude", midStation: true, label: "Mid-mountain" },
  { slug: "arapahoe-basin", url: "https://www.arapahoebasin.com/snow-report/", resortId: 93, expectedName: "Arapahoe Basin", midStation: true, label: "Mid-mountain" },
];

const MAX_DEPTH_IN = 600;
const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|([+-]\d{2}):(\d{2}))$/;
const POS_NUM_RE = /^\d+(?:\.\d+)?$/;
const BASE_RANGE_RE = /^(\d+(?:\.\d+)?)(?:\s*[-–—−]\s*(\d+(?:\.\d+)?))?$/;
const BAD_RANGE_RE = /^(?:0+(?:\.0+)?(?:\s*-\s*0+(?:\.0+)?)?|-\d.*)$/;
const CLOSED_SEASON_RE = /\b(?:closed\s+for\s+(?:the\s+)?season|season\s+closed|off[- ]?season)\b/i;
const PLACEHOLDERS = new Set(["", "-", "--", "—", "n/a", "na", "none", "null", "undefined", "tbd"]);

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();

function parseTimestamp(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const iso = raw.trim().replace(/([+-]\d{2})(\d{2})$/, "$1:$2").replace(/z$/, "Z");
  const m = ISO_RE.exec(iso);
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1, 7).map(Number);
  if (y < 2000 || mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) return null;
  const dayCheck = new Date(Date.UTC(y, mo - 1, d));
  if (dayCheck.getUTCFullYear() !== y || dayCheck.getUTCMonth() !== mo - 1 || dayCheck.getUTCDate() !== d) return null;
  if (m[7] !== undefined) {
    const oh = Math.abs(Number(m[7]));
    const om = Number(m[8]);
    if (oh > 14 || om > 59 || (oh === 14 && om > 0)) return null;
  }
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function parseDepth(raw: unknown): number | null {
  if (typeof raw === "number") return Number.isFinite(raw) && raw > 0 ? raw : null;
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!POS_NUM_RE.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isFinite(value) && value > 0 ? value : null;
}

function parseBaseRange(raw: unknown): { minIn: number; maxIn: number } | null {
  if (typeof raw === "number") {
    return Number.isFinite(raw) && raw > 0 && raw <= MAX_DEPTH_IN ? { minIn: raw, maxIn: raw } : null;
  }
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 64) return null;
  const m = BASE_RANGE_RE.exec(trimmed);
  if (!m) return null;
  const minIn = parseDepth(m[1]);
  const maxIn = m[2] === undefined ? minIn : parseDepth(m[2]);
  if (minIn === null || maxIn === null || minIn > maxIn || maxIn > MAX_DEPTH_IN) return null;
  return { minIn, maxIn };
}

function isBadRange(raw: unknown): boolean {
  if (raw === undefined) return false;
  if (typeof raw === "number") return !(Number.isFinite(raw) && raw > 0);
  if (typeof raw !== "string") return true;
  const trimmed = raw.trim();
  return PLACEHOLDERS.has(trimmed.toLowerCase()) || BAD_RANGE_RE.test(trimmed);
}

function pickLabel(baseArea: Record<string, unknown>, config: PowderConfig): string {
  if (config.label) return config.label;
  const raw = typeof baseArea.Name === "string" ? baseArea.Name.trim().replace(/\s+/g, " ") : "";
  if (!raw || PLACEHOLDERS.has(raw.toLowerCase()) || norm(raw) === norm(config.expectedName)) return "Base";
  return raw;
}

function parsePowderFeed(body: string, config: PowderConfig): ParsedDepth | null {
  if (typeof body !== "string" || !body) return null;
  let root: unknown;
  try {
    root = JSON.parse(body);
  } catch {
    return null;
  }
  if (!isRecord(root)) return null;
  if (typeof root.Name !== "string" || norm(root.Name) !== norm(config.expectedName)) return null;
  // Plain OperatingStatus === "Closed" can appear alongside active lifts and valid base depths.
  if (typeof root.OperatingStatus === "string" && CLOSED_SEASON_RE.test(root.OperatingStatus)) return null;

  const snow = root.SnowReport;
  if (!isRecord(snow)) return null;
  const observedAt = parseTimestamp(snow.LastUpdate);
  // Solitude and Arapahoe Basin publish only a mid-mountain base. Only
  // use that field on the specific reviewed feeds and show its location.
  const baseArea = config.midStation ? snow.MidMountainArea : snow.BaseArea;
  if (config.midStation && (!isRecord(baseArea) || baseArea.Name !== "Mid-Mountain")) return null;
  if (!observedAt || !isRecord(baseArea)) return null;

  const baseIn = parseDepth(baseArea.BaseIn);
  if (baseIn === null) return null;

  if (config.useBaseRange && snow.SnowBaseRangeIn !== undefined) {
    const range = parseBaseRange(snow.SnowBaseRangeIn);
    if (!range || baseIn < range.minIn || baseIn > range.maxIn) return null;
    return { minIn: range.minIn, maxIn: range.maxIn, observedAt, label: "Snow depth" };
  }
  if (isBadRange(snow.SnowBaseRangeIn)) return null;
  return { minIn: baseIn, maxIn: baseIn, observedAt, label: pickLabel(baseArea, config) };
}

export const powderSources: DepthSource[] = CONFIGS.map((config) => ({
  slug: config.slug,
  url: config.url,
  feedUrl: `https://www.mtnpowder.com/feed?resortId=${config.resortId}`,
  parse: (body: string) => parsePowderFeed(body, config),
}));
