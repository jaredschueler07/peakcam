import { bigSkySource } from "./big-sky";
import type { DepthSource, ParsedDepth } from "./types";

// Boyne ReportPal feeds carry only a whole-report UTC `updated` time (report update, not a snow
// sensor observation). We use it only when the matched location has no granular timestamp field.
type Rec = Record<string, unknown>;
export type BoyneConfig = { slug: string; url: string; feedUrl: string; resortName: string; location: string; label: string; units?: "Metric" };

const MAX_BODY = 1_000_000;
const ISO_UTC_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?Z$/;
const NUM_RE = /^\d+(?:\.\d+)?$/;
const RANGE_RE = /^(\d+(?:\.\d+)?)(?:\s*[-–]\s*(\d+(?:\.\d+)?))?$/;
const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);
const hasGranularTime = (loc: Rec) =>
  Object.entries(loc).some(([k, v]) => /update|timestamp|observed/i.test(k) && v != null && v !== "");

function parseUtcIso(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const m = ISO_UTC_RE.exec(value);
  if (!m) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  const [y, mo, da, h, mi, s] = [m[1], m[2], m[3], m[4], m[5], m[6]].map(Number);
  if (d.getUTCFullYear() !== y || d.getUTCMonth() + 1 !== mo || d.getUTCDate() !== da) return null;
  return d.getUTCHours() === h && d.getUTCMinutes() === mi && d.getUTCSeconds() === s ? value : null;
}

const parseNum = (v: unknown): number | null => {
  if (typeof v !== "string" || !NUM_RE.test(v)) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const parseRange = (v: unknown): [number, number] | null => {
  if (typeof v !== "string") return null;
  const m = RANGE_RE.exec(v);
  if (!m) return null;
  const min = Number(m[1]), max = m[2] === undefined ? min : Number(m[2]);
  return Number.isFinite(min) && Number.isFinite(max) ? [min, max] : null;
};

function hasOpenTrails(counts: unknown): boolean {
  if (!isRec(counts)) return false;
  const { numTrailsOpen: open, numTrailsTotal: total } = counts;
  return typeof open === "number" && typeof total === "number" &&
    Number.isSafeInteger(open) && Number.isSafeInteger(total) && open > 0 && open <= total;
}

export function parseBoyne(body: string, cfg: BoyneConfig): ParsedDepth | null {
  if (typeof body !== "string" || !body || body.length > MAX_BODY) return null;
  let data: unknown;
  try { data = JSON.parse(body); } catch { return null; }
  if (!isRec(data) || data.name !== cfg.resortName || data.units !== (cfg.units ?? "USC")) return null;
  const status = isRec(data.operations) ? data.operations.resortStatus : undefined;
  const cc = data.currentConditions;
  // Brighton sometimes leaves status blank before the lifts start. Require
  // open winter trails in that same report. This never sets operating status.
  if (status != null && typeof status !== "string") return null;
  const normalized = status?.trim();
  if (normalized === "") {
    if (cfg.slug !== "brighton" || !isRec(cc) || !hasOpenTrails(cc.resortwide)) return null;
  } else if (normalized != null && !/^open\b/i.test(normalized)) return null;
  const observedAt = parseUtcIso(data.updated);
  const locs = isRec(cc) && isRec(cc.resortLocations) ? cc.resortLocations.location : null;
  if (!observedAt || !Array.isArray(locs)) return null;
  const matches = locs.filter((x): x is Rec => isRec(x) && x.name === cfg.location);
  if (matches.length !== 1 || hasGranularTime(matches[0])) return null;
  const loc = matches[0];
  if (loc.baseLabel !== "Base Depth" || loc.baseMinLabel !== "Base Depth" || loc.baseMaxLabel !== "Base Depth") return null;
  if (!isRec(loc.base) || !isRec(loc.baseMin) || !isRec(loc.baseMax)) return null;
  const minIn = parseNum(loc.baseMin.inches), maxIn = parseNum(loc.baseMax.inches), rng = parseRange(loc.base.inches);
  if (minIn === null || maxIn === null || !rng || minIn <= 0 || maxIn <= 0 || minIn > maxIn) return null;
  if (cfg.units === "Metric") {
    // Cypress publishes both units at three stations. Accept only a matching
    // pair at the selected alpine station, never the Nordic or lower base.
    const min = parseNum(loc.baseMin.centimeters), max = parseNum(loc.baseMax.centimeters);
    const range = parseRange(loc.base.centimeters);
    if (!range || min === null || max === null || min > max || min !== range[0] || max !== range[1] ||
        Math.round(min / 2.54) !== minIn || Math.round(max / 2.54) !== maxIn || maxIn > 600) return null;
  }
  return rng[0] === minIn && rng[1] === maxIn ? { minIn, maxIn, observedAt, label: cfg.label } : null;
}

const configs: BoyneConfig[] = [
  { slug: "cypress-mountain", url: "https://www.cypressmountain.com/mountain-report", feedUrl: "https://www.cypressmountain.com/api/reportpal?resortName=cy&useReportPal=true", resortName: "Cypress Mountain", location: "Mid Mountain", label: "Mid-mountain", units: "Metric" },
  { slug: "loon", url: "https://www.loonmtn.com/mountain-report", feedUrl: "https://www.loonmtn.com/api/reportpal?resortName=lm&useReportPal=true", resortName: "Loon Mountain", location: "Mountain", label: "Mountain" },
  { slug: "snoqualmie", url: "https://www.summitatsnoqualmie.com/mountain-report", feedUrl: "https://www.summitatsnoqualmie.com/api/reportpal?resortName=ss&useReportPal=true", resortName: "Snoqualmie", location: "Summit West", label: "Summit West" },
  { slug: "sugarloaf", url: "https://www.sugarloaf.com/mountain-report", feedUrl: "https://www.sugarloaf.com/api/reportpal?resortName=sl&useReportPal=true", resortName: "Sugarloaf", location: "Sugarloaf", label: "Base" },
  { slug: "brighton", url: "https://www.brightonresort.com/conditions", feedUrl: "https://www.brightonresort.com/api/reportpal?resortName=br&useReportPal=true", resortName: "Brighton", location: "Brighton", label: "Base" },
];

export const boyneSources: DepthSource[] = [
  ...configs.map((cfg) => ({
    slug: cfg.slug, url: cfg.url, feedUrl: cfg.feedUrl, parse: (body: string) => parseBoyne(body, cfg),
  })),
  bigSkySource,
];
