"use client";

import { useMemo, useState } from "react";
import { useForecastTime } from "./use-forecast-time";

/** Use the page timestamp through hydration, then expire old reports on the shared browser clock. */
export function useDepthTime(nowIso?: string) {
  const forecastTime = useForecastTime();
  const [initial] = useState(() => new Date());
  const serverNow = useMemo(() => nowIso ? new Date(nowIso) : initial, [initial, nowIso]);
  const depthNow = useMemo(() => forecastTime === null ? serverNow : new Date(forecastTime), [forecastTime, serverNow]);
  return { forecastTime, serverNow, depthNow };
}
