import { localReportTime } from "./parse";
import type { DepthSource, ParsedDepth } from "./types";

const ZONE = "America/Los_Angeles";
const LABEL = "Ski patrol sensor (5,000 ft)";
const MAX_BYTES = 64 * 1024;
const MAX_ROWS = 160;
const MAX_STALE_MS = 15 * 60_000;
const MAX_IN = 600;
const DEPTH_COL = 6;
const HEADER = [
  "Date and time", "Temp(F) 5700'", "Humi(%) 5700'", "Wind_Spd(mph) 5700'", "Wind_Dir(deg) 5700'",
  "Barometer(in) 5700'", "Snow_depth(in) 5000'", "Temp(F) 5000'", 'Rain(0.01") 4800\'',
];
const TS_RE = /^(\d{4}) (\d{2})\/(\d{2}) (\d{2}):(\d{2})$/;
const DEPTH_RE = /^\d+(?:\.\d+)?$/;
const UTF8 = new TextEncoder();

const splitRow = (line: string): string[] => line.split(",").map((cell) => cell.trim());

function parseInches(raw: string): number | null {
  if (!DEPTH_RE.test(raw)) return null;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0 || value > MAX_IN) return null;
  const rounded = Math.round(value);
  return rounded >= 1 ? rounded : null;
}

function parse(body: string): ParsedDepth | null {
  if (typeof body !== "string" || body.length > MAX_BYTES || UTF8.encode(body).byteLength > MAX_BYTES) return null;
  const [headerLine, ...dataLines] = body.replace(/\r?\n$/, "").split(/\r?\n/);
  if (headerLine === undefined || dataLines.length === 0 || dataLines.length > MAX_ROWS) return null;
  const head = splitRow(headerLine);
  if (head.length !== HEADER.length || HEADER.some((col, i) => head[i] !== col)) return null;
  const rows: { depth: string; observedAt: string; ms: number }[] = [];
  let prevMs = -Infinity;
  for (const line of dataLines) {
    const cols = splitRow(line);
    const ts = cols[0];
    const depth = cols[DEPTH_COL];
    if (cols.length !== HEADER.length || ts === undefined || depth === undefined) return null;
    const match = TS_RE.exec(ts);
    if (!match) return null;
    const [, y, mo, d, h, min] = match;
    if (!y || !mo || !d || !h || !min || Number(min) % 5 !== 0) return null;
    const observedAt = localReportTime(`${y}-${mo}-${d} ${h}:${min}`, ZONE);
    if (!observedAt) return null;
    const ms = Date.parse(observedAt);
    if (ms <= prevMs) return null;
    prevMs = ms;
    rows.push({ depth, observedAt, ms });
  }
  const endMs = prevMs;
  // Empty snow cells occur even while weather updates continue. Keep the
  // sensor's own timestamp and never convert missing readings into zero.
  for (const row of rows.reverse()) {
    if (endMs - row.ms > MAX_STALE_MS) return null;
    if (row.depth === "") continue;
    const inches = parseInches(row.depth);
    return inches === null ? null : { minIn: inches, maxIn: inches, observedAt: row.observedAt, label: LABEL };
  }
  return null;
}

export const hoodooSource: DepthSource = {
  slug: "hoodoo",
  url: "https://hoodoo.com/the-mountain/mountain-conditions/",
  feedUrl: "https://santiampsp.org/wx/Hoodoo_Butte_12_hour_summary.CSV",
  parse,
};
