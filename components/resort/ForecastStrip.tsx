"use client";

import type { ForecastSummaryPublic, ForecastBlendDayPublic } from "@/lib/public-api/schema";
import WeatherIcon from "@/components/weather/WeatherIcon";
import { forecastDate, forecastRange } from "@/lib/forecast/display";

/** What the resort page gets from the server: the blended days and the summary, already serialised. */
export interface ForecastStripData {
  summary: ForecastSummaryPublic;
  /** Formatted on the server from the newest contributing issue, even after a missed sync. */
  issuedLabel: string;
  daily: ForecastBlendDayPublic[];
  /** Where to read the method and the per-model view. */
  apiUrl: string;
}

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function dowOf(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  return DAY_NAMES[d.getUTCDay()];
}

function dayNum(date: string): string {
  return String(Number(date.slice(8, 10)));
}

/** "N models agree" when the band is tight, "N models, 2–6 in" when it is not. */
export function agreementCopy(day: ForecastBlendDayPublic): string {
  const n = day.modelCount;
  const spread = day.snowfallHiIn - day.snowfallLoIn;
  if (n <= 1) return "1 model";
  if (spread <= Math.max(1, day.snowfallIn * 0.5)) return `${n} models agree`;
  return `${n} models, ${day.snowfallLoIn}–${day.snowfallHiIn} in`;
}

function headline(summary: ForecastSummaryPublic, count: number): string {
  if (summary.total14dIn <= 0) return "No snow in the blend";
  const week = count > 7 ? `${summary.total7dIn}″ in the first week · ` : "";
  const peak = summary.peak && count > 1 ? ` · peak ${summary.peak.in}″ on ${forecastDate(summary.peak.date)}` : "";
  return `${week}${summary.total14dIn}″ total${peak}`;
}

// Paper-card 14-day strip: the blended median per day with the cross-model
// band, the model count, and the Open-Meteo credit the licence requires.
export function ForecastStrip({ data }: { data: ForecastStripData }) {
  const { summary, daily } = data;
  const maxSnow = Math.max(1, ...daily.map((d) => d.snowfallHiIn));
  const first = daily[0];
  const range = forecastRange(daily);
  return (
    <div className="@container bg-cream-50 border-[1.5px] border-ink rounded-[18px] shadow-stamp overflow-hidden">
      <div className="px-4 py-3 border-b-[1.5px] border-dashed border-bark bg-cream flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <div>
          <p className="font-mono font-bold text-[11px] uppercase tracking-[0.14em] text-bark">{summary.point} snow outlook · {range}</p>
          <p className="font-display font-black text-ink text-[17px] leading-tight">{headline(summary, daily.length)}</p>
          <p className="mt-1 text-xs text-bark">Latest model run · <time dateTime={summary.issuedAt}>{data.issuedLabel}</time></p>
        </div>
        {first && (
          <p className="font-mono text-[11px] text-bark" aria-label="Model agreement for the first day">
            {agreementCopy(first)} for {forecastDate(first.date)} · {summary.models.length} model{summary.models.length === 1 ? "" : "s"} in the blend
          </p>
        )}
      </div>

      <ol className="grid grid-cols-7 @min-[46rem]:grid-cols-[repeat(14,minmax(0,1fr))] divide-x divide-dashed divide-bark/40"
        style={daily.length < 7 ? { gridTemplateColumns: `repeat(${daily.length}, minmax(0,1fr))` } : undefined}
        aria-label={`Blended daily snowfall, ${range}`}>
        {daily.map((d, i) => {
          const h = Math.min(100, (d.snowfallHiIn / maxSnow) * 100);
          const med = Math.min(100, (d.snowfallIn / maxSnow) * 100);
          const lo = Math.min(100, (d.snowfallLoIn / maxSnow) * 100);
          return (
            <li key={d.date} className={`min-w-0 px-px py-2 text-center ${i >= 7 ? "border-t border-dashed border-bark/40 @min-[46rem]:border-t-0" : ""}`}>
              <time dateTime={d.date} aria-label={forecastDate(d.date)} className="block font-mono text-[10px] text-bark">
                <span className="block font-bold uppercase tracking-[0.08em]">{dowOf(d.date)}</span>
                {dayNum(d.date)}
              </time>
              <div className="my-1 flex justify-center">
                <WeatherIcon condition={d.condition} size={18} />
              </div>
              <div
                className="relative mx-auto h-14 w-4 rounded-full border-[1.5px] border-ink bg-cream-dk overflow-hidden"
                role="img"
                aria-label={`${d.snowfallIn} in, ${d.snowfallLoIn} to ${d.snowfallHiIn} in across ${d.modelCount} models`}
                title={agreementCopy(d)}
              >
                <div className="absolute inset-x-0 bottom-0 bg-alpen/35" style={{ height: `${h}%` }} />
                <div className="absolute inset-x-0 bottom-0 bg-alpen" style={{ height: `${med}%` }} />
                <div className="absolute inset-x-0 bottom-0 bg-alpen-dk" style={{ height: `${lo}%` }} />
              </div>
              <p className="mt-1 font-mono text-[11px] font-bold tabular-nums text-alpen-dk @min-[22rem]:text-xs">{d.snowfallIn > 0 ? `${d.snowfallIn}″` : "–"}</p>
              <p className="font-mono text-[11px] tabular-nums leading-tight text-ink">
                <span className="block"><span className="sr-only">High </span>{d.tempMaxF != null ? `${d.tempMaxF}°` : "–"}</span>
                <span className="block text-bark"><span className="sr-only">Low </span>{d.tempMinF != null ? `${d.tempMinF}°` : "–"}</span>
              </p>
              <p className="mt-1 font-mono text-[10px] text-bark">{d.modelCount}<span aria-hidden>m</span><span className="sr-only"> models</span></p>
            </li>
          );
        })}
      </ol>

      <p className="px-4 py-2 border-t border-dashed border-bark/40 text-[11px] text-bark">
        Each day shows median snow, high and low temperatures (°F) and the number of models (m). The pale band spans the 25th to 75th percentile. Updates are scheduled every 8 hours.{" "}
        <a href="https://open-meteo.com" target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-ink">
          Weather data by Open-Meteo.com
        </a>{" "}
        (CC BY 4.0) ·{" "}
        <a href={data.apiUrl} className="underline underline-offset-2 hover:text-ink">
          every model
        </a>{" "}
        ·{" "}
        <a href="/methodology#forecast" className="underline underline-offset-2 hover:text-ink">
          how it is verified
        </a>
      </p>
    </div>
  );
}
