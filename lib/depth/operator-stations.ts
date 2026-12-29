import { localReportTime, reportText } from "./parse";
import { normalizeStrictIsoTimestamp } from "./public";
import { MAX_BODY, only, reportBody } from "./report-body";
import type { DepthSource, ParsedDepth } from "./types";

const POWDER = "https://powdermountain.com/conditions";
const months = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

function single(value: number, observedAt: string | null, label: string): ParsedDepth | null {
  return observedAt && Number.isInteger(value) && value >= 1 && value <= 600
    ? { minIn: value, maxIn: value, observedAt, label } : null;
}

function whitePass(html: string) {
  if (html.length > MAX_BODY) return null;
  const text = reportText(html);
  // This fragment has independent weather, snow and avalanche clocks.
  const date = only(text, /\b([a-z]+), ([a-z]+) (\d{1,2}), (\d{4}) \| Snow Report\b/gi);
  const report = only(text, /\bSnow Report Updated ([a-z]+) (\d{1,2})\/(\d{1,2}), (\d{1,2}:\d\d [ap]m) by White Pass Ski Area New Snow 12 Hours .{1,16}? New Snow 24 Hours .{1,16}? Base Depth (\d{1,3})["″] Forecast\b/gi);
  if (!date || !report || !only(text,/\bBase Depth\b/gi) || date[1] !== report[1] || +date[3] !== +report[3] ||
      (months.indexOf(date[2].toLowerCase()) + 1) !== +report[2]) return null;
  const stamp = [date[1], date[2], date[3], date[4], report[4]].join(" ");
  return single(+report[5], localReportTime(stamp, "America/Los_Angeles"), "Base depth");
}

function blacktail(json: string) {
  if (json.length > MAX_BODY) return null;
  let data;
  try { data = JSON.parse(json); } catch { return null; }
  const c = data?.conditions;
  if (data?.success !== true || c?.mountainStatus !== "Open" || !Array.isArray(data.lifts) ||
      !data.lifts.some((l: {name?: string}) => l?.name === "Thunderhead") ||
      !data.lifts.some((l: {name?: string}) => l?.name === "Olympic") ||
      typeof c.baseDepth !== "string" || !/^[1-9]\d{0,2}$/.test(c.baseDepth) || typeof c.lastUpdated !== "string") return null;
  const stamp = /^(\d{4})-(\d\d)-(\d\d) (\d{1,2}:\d\d [AP]M M[SD]T)$/.exec(c.lastUpdated);
  if (!stamp || stamp[0].slice(0,10) !== c.reportDate) return null;
  const time = months[+stamp[2]-1] + " " + stamp[3] + ", " + stamp[1] + " " + stamp[4];
  return single(+c.baseDepth, localReportTime(time, "America/Denver"), "Summit");
}

function powder(html: string) {
  const body = reportBody(html, POWDER, "Current Conditions | Snow & Terrain Reports | Powder Mountain");
  if (!body) return null;
  const shown = only(reportText(body), /\bBase Depth ([1-9]\d{0,2})\s*["″] Season Total\b/g);
  if (!shown) return null;
  // The report shows month and day only. Read the full time from the same
  // low station in the serialized payload, without evaluating any page script.
  const scripts = [...html.matchAll(/<script\b[^<>]*>([^<]*?)<\/script>/gi)]
    .map(m => m[1].trim()).filter(s => s.startsWith("self.__next_f.push(") && s.includes("snowTotalDepth"));
  if (scripts.length !== 1 || !scripts[0].endsWith(")")) return null;
  try {
    const message = JSON.parse(scripts[0].slice("self.__next_f.push(".length,-1));
    if (!Array.isArray(message) || message[0] !== 1 || typeof message[1] !== "string" || !/^[a-f0-9]+:\[/.test(message[1])) return null;
    const row = JSON.parse(message[1].slice(message[1].indexOf(":") + 1));
    const snow = row?.[3]?.children?.[1]?.[3]?.initialData?.conditions?.currentSnow;
    const depth = snow?.snowTotalDepth;
    if (snow?.id !== "919" || snow.name !== "Base" || snow.altitudeLevel !== "LOW" ||
        depth?.countryUnit !== "INCH" || depth.unit !== "CENTIMETER" || !Number.isFinite(depth.value) ||
        depth.countryValue !== +shown[1] || Math.abs(depth.value - depth.countryValue * 2.54) > 0.51) return null;
    return single(depth.countryValue, normalizeStrictIsoTimestamp(snow.lastModified), "Base");
  } catch { return null; }
}

export const operatorStations: DepthSource[] = [
  { slug:"white-pass", url:"https://skiwhitepass.com/the-mountain/snow-report",
    feedUrl:"https://skiwhitepass.com/fragments/blocks/074101ba-e952-45eb-9a87-d90143a17849/shared_component/0", parse:whitePass },
  { slug:"blacktail-mountain", url:"https://adventure.blacktailmountain.com/mountain-report/",
    feedUrl:"https://adventure.blacktailmountain.com/wp-json/blacktail/v1/mountain-report", parse:blacktail },
  { slug:"powder-mountain", url:POWDER, parse:powder },
];
