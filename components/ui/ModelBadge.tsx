import { MODEL_ESTIMATE_TITLE } from "@/lib/snow-source";

interface ModelBadgeProps {
  /** "est." instead of "Model": for a mark that sits right after a number. */
  short?: boolean;
  /** `cream` on the ink and alpen bars, `bark` (default) on cream paper. */
  tone?: "bark" | "cream";
  className?: string;
}

/**
 * The mark beside a snow number that is an Open-Meteo weather-model estimate
 * (lib/snow-source.ts isModelEstimate), not a station reading. The tooltip never
 * reaches touch users or most screen readers, so the expansion is also in the
 * markup. No "use client": server and client components both render it.
 */
export function ModelBadge({ short = false, tone = "bark", className = "" }: ModelBadgeProps) {
  return (
    <span
      title={MODEL_ESTIMATE_TITLE}
      className={`font-mono text-[10px] uppercase tracking-[0.08em] ${tone === "cream" ? "text-cream-50" : "text-bark"}${className ? ` ${className}` : ""}`}
    >
      {short ? "est." : "Model"}
      <span className="sr-only"> (weather-model estimate)</span>
    </span>
  );
}
