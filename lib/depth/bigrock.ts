import { localReportTime } from "./parse";
import { MAX_BODY } from "./report-body";
import type { DepthSource } from "./types";

const REPORT_TIME_ZONE = "America/New_York";
const REPORT_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const LAST_UPDATED_RE = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/;
const REVISION_RE = /^(\d{8}-\d{6})-[A-Za-z0-9]{6}$/;
const BASE_DEPTH_RE = /^(\d{1,3}) +inch(?:es)?$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function own(record: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

function ownString(record: Record<string, unknown>, key: string): string | null {
  const value = own(record, key);
  return typeof value === "string" ? value : null;
}

function parseBaseDepth(value: string): number | null {
  const match = BASE_DEPTH_RE.exec(value.trim());
  if (!match) return null;
  const depth = Number(match[1]);
  return depth >= 1 && depth <= 600 ? depth : null;
}

export const bigRockSource: DepthSource = {
  slug: "bigrock-mountain",
  url: "https://bigrockmaine.com/mountain/trail-report/",
  feedUrl: "https://bigrockmaine.com/wp-json/bigrock-ops/v1/public-report",
  parse(body) {
    if (typeof body !== "string" || !body || body.length > MAX_BODY) return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      return null;
    }
    if (!isRecord(parsed) || own(parsed, "current") !== true) return null;

    const revision = ownString(parsed, "revision");
    const state = own(parsed, "state");
    if (!revision || !isRecord(state)) return null;

    const reportDate = ownString(state, "report_date");
    const lastUpdated = ownString(state, "last_updated");
    const rawBaseDepth = ownString(state, "base_depth");
    if (!reportDate || !lastUpdated || !rawBaseDepth || !REPORT_DATE_RE.test(reportDate)) return null;

    const updatedMatch = LAST_UPDATED_RE.exec(lastUpdated);
    const revMatch = REVISION_RE.exec(revision);
    if (!updatedMatch || !revMatch) return null;
    const [, datePart, timePart] = updatedMatch;
    if (!datePart || !timePart || datePart !== reportDate) return null;
    if (revMatch[1] !== `${datePart.replace(/-/g, "")}-${timePart.replace(/:/g, "")}`) return null;

    const observedAt = localReportTime(lastUpdated, REPORT_TIME_ZONE);
    const depth = parseBaseDepth(rawBaseDepth);
    if (!observedAt || depth === null) return null;

    return {
      minIn: depth,
      maxIn: depth,
      observedAt,
      label: "Base",
    };
  },
};
