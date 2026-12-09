// ─────────────────────────────────────────────────────────────
// The per-resort line of /llms.txt (app/llms.txt/route.ts).
//
// Pure, so the wording is unit-tested (lib/llms-txt.test.ts): a route file
// may only export its handlers. An answer engine lifts these lines verbatim,
// so a base depth or 24 h number that is an Open-Meteo weather-model estimate
// says "(model est.)" right after it; a station number is printed bare. The
// cam count is the active catalogue rows, not cams that passed their last
// health check, so it is "N webcams", never "N live webcams" (audit #7).
// ─────────────────────────────────────────────────────────────

import { isModelEstimate } from "./snow-source";
import type { ResortWithData } from "./types";

/** The slice of a resort the line needs; `ResortWithData` satisfies it. */
export type LlmsResort = Pick<ResortWithData, "name" | "slug" | "cams"> & {
  snow_report: Pick<NonNullable<ResortWithData["snow_report"]>, "base_depth" | "new_snow_24h" | "source"> | null;
};

/** `- [Name](url): 68" base (model est.), 10" new in 24h (model est.), 2 webcams` */
export function llmsResortLine(resort: LlmsResort, siteUrl: string): string {
  const snow = resort.snow_report;
  const est = isModelEstimate(snow?.source) ? " (model est.)" : "";
  const facts: string[] = [];
  if (snow?.base_depth != null) facts.push(`${snow.base_depth}" base${est}`);
  if (snow?.new_snow_24h != null && snow.new_snow_24h > 0) facts.push(`${snow.new_snow_24h}" new in 24h${est}`);
  const camCount = resort.cams.filter((c) => c.is_active).length;
  if (camCount > 0) facts.push(`${camCount} webcam${camCount === 1 ? "" : "s"}`);
  const detail = facts.length ? `: ${facts.join(", ")}` : "";
  return `- [${resort.name}](${siteUrl}/resorts/${resort.slug})${detail}`;
}
