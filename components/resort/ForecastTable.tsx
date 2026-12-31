"use client";

import { forecastDate } from "@/lib/forecast/display";
import type { ForecastPeriod } from "@/lib/types";
import WeatherIcon from "@/components/weather/WeatherIcon";
import WindArrow, { normalizeCompass } from "@/components/weather/WindArrow";

interface ForecastTableProps {
  periods: ForecastPeriod[];
}

/** The period's windGust is the maximum hourly speed, not a measured gust.
 * The direction can be blank for calm periods. */
function PeriodWind({ p }: { p: ForecastPeriod }) {
  const mph = Number.isFinite(p.windSpeed) ? Math.round(p.windSpeed) : null;
  if (mph == null) return <span className="text-bark text-xs">Wind unavailable</span>;
  const direction = normalizeCompass(p.windDirection);
  const peak =
    Number.isFinite(p.windGust) && p.windGust > p.windSpeed + 5
      ? Math.round(p.windGust)
      : null;
  return (
    <span className="inline-flex flex-wrap items-center gap-x-1 gap-y-0.5 font-mono text-xs tabular-nums text-ink">
      <span className="whitespace-nowrap"><span className="sr-only">Wind </span>{mph} mph</span>
      {direction && <WindArrow direction={direction} size={14} />}
      {peak != null && <span className="whitespace-nowrap text-bark">up to {peak} mph</span>}
    </span>
  );
}

const PERIOD_LABEL: Record<string, string> = {
  morning: "AM",
  afternoon: "PM",
  evening: "EVE",
};

function snowBarOpacity(inches: number): number {
  if (inches >= 6) return 1;
  if (inches >= 3) return 0.75;
  return 0.5;
}

// Paper-card forecast table — stamped shadow, dashed bark dividers, mono data
export function ForecastTable({ periods }: ForecastTableProps) {
  const days: { day: string; date?: string; periods: ForecastPeriod[] }[] = [];
  for (const p of periods) {
    const last = days[days.length - 1];
    if (last && last.day === p.day && last.date === p.date) {
      last.periods.push(p);
    } else {
      days.push({ day: p.day, date: p.date, periods: [p] });
    }
  }

  // Max snow for scaling bars
  const maxSnow = Math.max(1, ...periods.map((p) => p.dailySnowInches == null ? p.snowInches : 0));

  return (
    <div className="bg-cream-50 border-[1.5px] border-ink rounded-[18px] shadow-stamp overflow-hidden">
      {/* Desktop table */}
      <div className="hidden md:block">
        <table className="w-full text-sm" aria-label="Weather by time of day">
          <thead>
            <tr className="border-b-[1.5px] border-dashed border-bark bg-cream">
              <th scope="col" className="px-4 py-3 text-left font-mono font-bold text-[11px] uppercase tracking-[0.14em] text-bark">Day</th>
              <th scope="col" className="px-3 py-3 text-left font-mono font-bold text-[11px] uppercase tracking-[0.14em] text-bark w-16">Time</th>
              <th scope="col" className="px-3 py-3 text-left font-mono font-bold text-[11px] uppercase tracking-[0.14em] text-bark">High / feels like (°F)</th>
              <th scope="col" className="px-3 py-3 text-left font-mono font-bold text-[11px] uppercase tracking-[0.14em] text-bark">Wind</th>
              <th scope="col" className="px-3 py-3 text-left font-mono font-bold text-[11px] uppercase tracking-[0.14em] text-bark w-32">Snow</th>
              <th scope="col" className="px-3 py-3 text-left font-mono font-bold text-[11px] uppercase tracking-[0.14em] text-bark">Forecast</th>
            </tr>
          </thead>
          {days.map((dayGroup, di) => (
            <tbody key={dayGroup.date ?? dayGroup.day}>
              {dayGroup.periods.map((p, pi) => (
                <tr
                  key={p.period}
                  className={`border-b border-dashed border-bark/40 hover:bg-cream transition-colors ${
                    pi === 0 && di > 0 ? "border-t-[1.5px] border-dashed border-bark" : ""
                  }`}
                >
                  {pi === 0 && (
                    <th scope="rowgroup" rowSpan={dayGroup.periods.length} className="px-4 py-2.5 whitespace-nowrap align-top text-left">
                      <span className="font-display font-black text-ink text-[15px] leading-tight">
                        {dayGroup.day}
                      </span>
                      {dayGroup.date && <time className="block text-xs font-normal text-bark" dateTime={dayGroup.date}>{forecastDate(dayGroup.date)}</time>}
                    </th>
                  )}

                  {/* Period label + icon */}
                  <td className="px-3 py-2.5">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-bark text-[10px] font-bold uppercase tracking-[0.1em] w-8">
                        {PERIOD_LABEL[p.period] ?? p.period.toUpperCase()}
                      </span>
                      <WeatherIcon condition={p.condition} size={20} />
                    </div>
                  </td>

                  {/* Temperature */}
                  <td className="px-3 py-2.5 whitespace-nowrap">
                    <span className="font-mono font-bold text-ink text-[14px] tabular-nums">
                      {Math.round(p.highTemp)}°
                    </span>
                    <span className="font-mono text-bark text-[11px] ml-1 tabular-nums">
                      / {Math.round(p.feelsLike)}°
                    </span>
                  </td>

                  {/* Wind */}
                  <td className="px-3 py-2.5">
                    <PeriodWind p={p} />
                  </td>

                  {p.dailySnowInches == null ? (
                    <td className="px-3 py-2.5">
                      {p.snowInches > 0 ? (
                        <div className="flex items-center gap-2">
                          <div className="flex-1 h-3 bg-cream-dk border-[1.5px] border-ink rounded-full overflow-hidden">
                            <div
                              className="h-full bg-alpen transition-all duration-300"
                              style={{
                                width: `${Math.min((p.snowInches / maxSnow) * 100, 100)}%`,
                                opacity: snowBarOpacity(p.snowInches),
                              }}
                            />
                          </div>
                          <span className="font-mono font-bold text-alpen-dk text-[12px] min-w-8 text-right tabular-nums">
                            {p.snowInches}″
                          </span>
                        </div>
                      ) : (
                        <span className="font-mono text-bark text-[11px]">&mdash;</span>
                      )}
                    </td>
                  ) : pi === 0 && (
                    <td rowSpan={dayGroup.periods.length} className="px-3 py-2.5 text-xs text-bark">
                      <strong className="font-mono text-alpen-dk">{p.dailySnowInches}″</strong> full day
                    </td>
                  )}

                  {/* Short forecast */}
                  <td className="px-3 py-2.5 text-[13px] text-ink max-w-[220px] [overflow-wrap:anywhere]">
                    {p.shortForecast}
                  </td>
                </tr>
              ))}
            </tbody>
          ))}
        </table>
      </div>

      {/* Mobile: stacked cards */}
      <div className="md:hidden divide-y divide-dashed divide-bark/40">
        {days.map((dayGroup, di) => (
          <div key={dayGroup.date ?? dayGroup.day} className={di > 0 ? "border-t-[1.5px] border-dashed border-bark" : ""}>
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 px-4 py-2 bg-cream border-b border-dashed border-bark/40">
              <span className="font-display font-black text-ink text-[15px]">
                {dayGroup.day}
              </span>
              {dayGroup.date && <time className="text-sm text-bark" dateTime={dayGroup.date}>{forecastDate(dayGroup.date)}</time>}
              {dayGroup.periods[0].dailySnowInches != null && (
                <span className="ml-auto text-xs text-bark">
                  <strong className="font-mono text-alpen-dk">{dayGroup.periods[0].dailySnowInches}″</strong> full day
                </span>
              )}
            </div>
            {dayGroup.periods.map((p) => (
              <div
                key={p.period}
                className="px-4 py-3 flex items-center gap-3"
              >
                <span className="font-mono text-bark text-[10px] font-bold uppercase tracking-[0.1em] w-8 shrink-0">
                  {PERIOD_LABEL[p.period] ?? p.period.toUpperCase()}
                </span>
                <WeatherIcon condition={p.condition} size={20} />
                <div className="flex-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                    <span className="font-mono font-bold text-ink tabular-nums">
                      <span className="sr-only">High </span>{Math.round(p.highTemp)}°F
                    </span>
                    <PeriodWind p={p} />
                    {p.dailySnowInches == null && p.snowInches > 0 && (
                      <span className="font-mono font-bold text-alpen-dk text-[12px] tabular-nums">
                        <span className="sr-only">Snow </span>{p.snowInches}″
                      </span>
                    )}
                  </div>
                  <p className="text-bark text-[13px] mt-0.5 [overflow-wrap:anywhere]">
                    {p.shortForecast}
                  </p>
                </div>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
