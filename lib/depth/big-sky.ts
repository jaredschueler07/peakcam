import { localReportTime } from "./parse";
import type { DepthSource, ParsedDepth } from "./types";

type Rec = Record<string, unknown>;
const MAX_BODY = 1_000_000, MAX_DEPTH_IN = 600, MAX_SPREAD_MS = 2 * 3_600_000;
const SCRIPT_OPEN_RE = /<script\b([^<>]*)>/gi, SCRIPT_CLOSE_RE = /<\/script\s*>/gi;
const SRC_RE = /(?:^|\s)src\s*=/i, TYPE_RE = /(?:^|\s)type\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;
const JS_TYPES = new Set(["", "text/javascript", "application/javascript"]), PUSH_PREFIX = "self.__next_f.push(";
const STATIONS_KEY_RE = /(?:[{,])\s*"stations"\s*:\s*(?!"\$[0-9a-fA-F]+:)/g, STATIONS_REF_RE = /^\$[0-9a-fA-F]+:/;
const LOCAL_ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/;
const STATIONS = new Map([["andesite", "Andesite"], ["bavaria", "Bavaria"], ["lobo", "Lobo"], ["lookoutridge", "Lookout Ridge"], ["libertybowl", "Liberty Bowl"]]);
const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);
const scriptType = (a: string) => (TYPE_RE.exec(a)?.slice(1).find((x) => x !== undefined) ?? "").toLowerCase();

function extractStations(html: string): unknown[] | null {
  const found: unknown[] = [];
  let keyHits = 0;
  SCRIPT_OPEN_RE.lastIndex = 0;
  for (let open = SCRIPT_OPEN_RE.exec(html); open; open = SCRIPT_OPEN_RE.exec(html)) {
    SCRIPT_CLOSE_RE.lastIndex = open.index + open[0].length;
    const close = SCRIPT_CLOSE_RE.exec(html);
    if (!close) return null;
    SCRIPT_OPEN_RE.lastIndex = close.index + close[0].length;
    if (SRC_RE.test(open[1]) || !JS_TYPES.has(scriptType(open[1]))) continue;
    const raw = html.slice(open.index + open[0].length, close.index).trim().replace(/;$/, "");
    if (!raw.startsWith(PUSH_PREFIX) || !raw.endsWith(")")) continue;
    let push: unknown;
    try { push = JSON.parse(raw.slice(PUSH_PREFIX.length, -1)); } catch { return null; }
    if (!Array.isArray(push) || push.length !== 2 || push[0] !== 1 || typeof push[1] !== "string") return null;
    keyHits += push[1].match(STATIONS_KEY_RE)?.length ?? 0;
    for (const line of push[1].split("\n")) {
      const sep = line.indexOf(":"), data = sep > 0 ? line.slice(sep + 1) : "";
      if (!data || (data[0] !== "[" && data[0] !== "{") || !data.includes('"stations"')) continue;
      let root: unknown;
      try { root = JSON.parse(data); } catch { return null; }
      for (const stack = [root]; stack.length > 0; ) {
        const cur = stack.pop();
        if (isRec(cur) && Object.hasOwn(cur, "stations") && !(typeof cur.stations === "string" && STATIONS_REF_RE.test(cur.stations))) found.push(cur.stations);
        const kids = Array.isArray(cur) ? cur : isRec(cur) ? Object.values(cur) : null;
        if (kids) for (const v of kids) if (v && typeof v === "object") stack.push(v);
      }
    }
  }
  return keyHits === 1 && found.length === 1 && Array.isArray(found[0]) ? found[0] : null;
}

export function parseBigSky(body: string): ParsedDepth | null {
  const stations = typeof body === "string" && body && body.length <= MAX_BODY ? extractStations(body) : null;
  if (!stations) return null;
  const seen = new Set<string>(), live: Array<{ depth: number; ms: number }> = [];
  for (const st of stations) {
    if (!isRec(st) || typeof st.Name !== "string" || !STATIONS.has(st.Name) || seen.has(st.Name)) return null;
    seen.add(st.Name);
    if (st.DisplayName !== STATIONS.get(st.Name) || (st.Error !== undefined && typeof st.Error !== "boolean")) return null;
    if (st.Error === true) continue;
    if ((st.ErrorMessage !== undefined && st.ErrorMessage !== null && st.ErrorMessage !== "") || !isRec(st.CurrentData)) return null;
    const { updateDate, snowDepth } = st.CurrentData;
    const iso = typeof updateDate === "string" && LOCAL_ISO_RE.test(updateDate) ? localReportTime(updateDate, "America/Denver") : null;
    if (!iso) return null;
    if (snowDepth === undefined || snowDepth === null || snowDepth === 0) continue;
    if (typeof snowDepth !== "number" || !Number.isSafeInteger(snowDepth) || snowDepth < 1 || snowDepth > MAX_DEPTH_IN) return null;
    live.push({ depth: snowDepth, ms: Date.parse(iso) });
  }
  const newestMs = live.length >= 2 ? Math.max(...live.map((x) => x.ms)) : NaN;
  const fresh = live.filter((x) => newestMs - x.ms <= MAX_SPREAD_MS);
  if (fresh.length < 2) return null;
  return { minIn: Math.min(...fresh.map((x) => x.depth)), maxIn: Math.max(...fresh.map((x) => x.depth)), observedAt: new Date(Math.min(...fresh.map((x) => x.ms))).toISOString(), label: `${fresh.length} resort snow stakes` };
}

export const bigSkySource: DepthSource = { slug: "big-sky", url: "https://www.bigskyresort.com/current-conditions", feedUrl: "https://app-int-eus-bsr-snowdepth-dev.azurewebsites.net/", parse: parseBigSky };
