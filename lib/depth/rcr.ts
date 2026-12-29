import { localReportTime } from "./parse";
import { metricDepth } from "./canada";
import { MAX_BODY, only } from "./report-body";
import type { DepthSource, ParsedDepth } from "./types";

const ZONE = "America/Edmonton";
const DATE_ID = "snowReportTH_SnowreportRecentSnowSaveDate";
const BASE_ID = "snowReportNewSnowFallPack";
const SITES = [
  { slug: "fernie", origin: "https://skifernie.com", prefix: "fe" },
  { slug: "kimberley", origin: "https://skikimberley.com", prefix: "km" },
  { slug: "kicking-horse", origin: "https://kickinghorseresort.com", prefix: "kh" },
  { slug: "nakiska", origin: "https://skinakiska.com", prefix: "na" },
] as const;

type Prefix = (typeof SITES)[number]["prefix"];

const innerHtmlRe = (id: string) =>
  new RegExp(
    `^[ \\t]*if[ \\t]*\\([ \\t]*parent\\.document\\.getElementById\\('${id}'\\)[ \\t]*\\)[ \\t]*\\{[ \\t]*parent\\.document\\.getElementById\\('${id}'\\)\\.innerHTML[ \\t]*=[ \\t]*"([^"\\r\\n]*)"[ \\t]*;[ \\t]*\\}[ \\t]*$`,
  );
const CAM_STMT_RE =
  /^[ \t]*if[ \t]*\([ \t]*parent\.document\.getElementById\('snowReportCam(\d{1,2})url'\)[ \t]*\)[ \t]*\{[ \t]*parent\.document\.getElementById\('snowReportCam\1url'\)\.src[ \t]*=[ \t]*"([^"\r\n]*)"[ \t]*;[ \t]*\}[ \t]*$/;
const CAM_URL_RE =
  /^https:\/\/secure\.skircr\.com\/cams\/(fe|km|kh|na)cam([1-9]\d?)\/([a-zA-Z0-9][a-zA-Z0-9._-]*\.(?:jpe?g|JPE?G|png|PNG|webp|WEBP))$/;
const DATE_VALUE_RE =
  /^([a-z]+\.?[ \t]+\d{1,2},[ \t]+\d{4})[ \t]*\|[ \t]*(\d{1,2}:\d{2}[ \t]*(?:am|pm))$/i;
const BASE_VALUE_RE = /^\d{1,4}$/;


// This public, same-origin iframe fills the report using one assignment per
// line. Read only the fixed recent-snow timestamp and CM BASE fields as text.
// Camera paths corroborate which mountain issued the report. Never fetch them.
function parseRcr(body: string, prefix: Prefix): ParsedDepth | null {
  if (typeof body !== "string" || !body || body.length > MAX_BODY) return null;
  const html = body.replace(/<!--[\s\S]*?(?:-->|$)|<(template|noscript|textarea|style)\b[^<>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, " ");
  const content = only(html, /<body>([\s\S]*?)<\/body>/gi)?.[1];
  if (!content || content.split(BASE_ID).length !== 3 || content.split(DATE_ID).length !== 3) return null;
  const scripts = [...content.matchAll(/<script>([\s\S]*?)<\/script>/gi)].filter(m => m[1].includes(BASE_ID));
  if (scripts.length !== 1 || /\/\*|[\x60]|\\\r?\n/.test(scripts[0][1])) return null;
  const lines = scripts[0][1].split(/\r?\n/);
  const field = (id: string) => {
    const candidates = lines.filter(line => line.includes(id));
    return candidates.length === 1 ? innerHtmlRe(id).exec(candidates[0])?.[1]?.trim() : null;
  };
  const cameras = lines.filter(line => /snowReportCam\d+url/.test(line));
  if (!cameras.length || !cameras.every(line => {
    const url = CAM_STMT_RE.exec(line)?.[2];
    return url && !url.includes("..") && CAM_URL_RE.exec(url)?.[1] === prefix;
  })) return null;
  const stamp = DATE_VALUE_RE.exec(field(DATE_ID) ?? "");
  const cm = field(BASE_ID);
  if (!stamp || !cm || !BASE_VALUE_RE.test(cm)) return null;
  return metricDepth(+cm, +cm, localReportTime(stamp[1] + " " + stamp[2], ZONE), "Base");
}

export const rcrSources: DepthSource[] = SITES.map(({ slug, origin, prefix }) => ({
  slug,
  url: `${origin}/conditions/snow-report/`,
  feedUrl: `${origin}/refresh/refresh.php`,
  parse: (body: string) => parseRcr(body, prefix),
}));
