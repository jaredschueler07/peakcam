"use client";

import { useForecastTime } from "@/lib/use-forecast-time";
import { hasFreshSnowForecast } from "@/lib/snow-forecast";
import { useRef, useState } from "react";
import Link from "next/link";
import { Snowflake, Play } from "lucide-react";
import type { Cam, ResortWithData } from "@/lib/types";
import { camDisplayName } from "@/lib/cam-name";
import { CameraFrame } from "@/components/cam/CameraFrame";
import { bigWhiteSourceUrl, camEmbedSrc, safeCamUrl } from "@/lib/cam-url";
import { openedCamBadge } from "@/lib/cam-health";
import { trackCamPlayed } from "@/lib/posthog";
import { isModelEstimate } from "@/lib/snow-source";
import { resortDepthDisplay } from "@/lib/depth-display";
import { ModelBadge } from "@/components/ui/ModelBadge";

interface SnowCam {
  cam: Cam;
  resort: ResortWithData;
}

interface SnowCamsProps {
  snowCams: SnowCam[];
}

// "Snow forecast" — paper strip, alpen snowflake badge, stamped cam cards
export function SnowCams({ snowCams: candidates }: SnowCamsProps) {
  const forecastTime = useForecastTime();
  const snowCams = candidates.filter(({ resort }) => hasFreshSnowForecast(resort.snow_report, forecastTime ?? NaN));
  const [loadedCams, setLoadedCams] = useState<Set<string>>(new Set());

  if (snowCams.length === 0) return null;

  const handleLoad = (id: string) => {
    setLoadedCams((prev) => new Set(prev).add(id));
  };

  return (
    <section className="relative py-16 px-6 bg-cream">
      <div className="relative max-w-7xl mx-auto">
        {/* Header */}
        <div className="flex items-end justify-between mb-8 flex-wrap gap-4">
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center justify-center w-11 h-11 rounded-full
                             bg-alpen-dk text-cream-50 border-[1.5px] border-ink shadow-stamp-sm">
              <Snowflake size={20} strokeWidth={2.25} />
            </span>
            <div>
              <div className="pc-eyebrow" style={{ color: "var(--pc-bark)" }}>
                Hourly weather outlook
              </div>
              <h2 className="font-display font-black text-3xl md:text-4xl text-ink leading-[0.95] tracking-[-0.02em]">
                Snow <em className="text-alpen italic font-bold">forecast</em>.
              </h2>
            </div>
          </div>
          <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full
                          bg-ink text-cream-50 border-[1.5px] border-ink shadow-stamp-sm">
            <span className="w-2 h-2 bg-alpen rounded-full motion-safe:animate-pulse-live" />
            <span className="font-mono font-bold text-[11px] uppercase tracking-[0.14em]">
              {snowCams.length} {snowCams.length === 1 ? "resort" : "resorts"}
            </span>
          </div>
        </div>

        <p className="text-bark text-sm mb-6">Snow is forecast for the current hour. Check the cams for what’s falling on the mountain.</p>

        {/* Cam grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
          {snowCams.slice(0, 6).map(({ cam, resort }) => (
            <SnowCamCard
              key={cam.id}
              cam={cam}
              resort={resort}
              isLoaded={loadedCams.has(cam.id)}
              onLoad={() => handleLoad(cam.id)}
              now={new Date(forecastTime ?? NaN)}
            />
          ))}
        </div>

        {/* Show more caption */}
        {snowCams.length > 6 && (
          <div className="text-center mt-6">
            <span className="font-mono text-[12px] text-bark uppercase tracking-[0.12em]">
              + {snowCams.length - 6} more resorts with snow forecast
            </span>
          </div>
        )}
      </div>
    </section>
  );
}

// Exported for tests/resort-depth-cards.test.ts.
export function SnowCamCard({
  cam,
  resort,
  isLoaded,
  onLoad,
  now = new Date(NaN),
}: {
  cam: Cam;
  resort: ResortWithData;
  isLoaded: boolean;
  onLoad: () => void;
  now?: Date;
}) {
  const snow = resort.snow_report;
  const depth = resortDepthDisplay(snow, now);
  const name = camDisplayName(cam);
  const [posterFailed, setPosterFailed] = useState(false);
  const [imageFailed, setImageFailed] = useState(false);

  const showPoster = !posterFailed;

  const embedSrc = camEmbedSrc(cam);
  const externalLink = bigWhiteSourceUrl(cam) ?? safeCamUrl(cam.embed_url);
  const isImage = cam.embed_type === "image";
  // "Live" needs a player that passed its last health check; an operator's
  // still is labelled "Still" (lib/cam-health.ts). Opening a card proves nothing.
  const badge = isLoaded && !imageFailed && embedSrc ? openedCamBadge(cam, posterFailed) : null;

  // The feed actually showing (still or player document loaded), as opposed
  // to the "Load cam" click. Once per card.
  const played = useRef(false);
  const handlePlayed = () => {
    if (played.current) return;
    played.current = true;
    trackCamPlayed("home_snow", cam.embed_type, resort.slug);
  };

  return (
    /* The entrance is a CSS keyframe that describes the start state only
       (tailwind.config.ts), so the card is visible in the server HTML. */
    <div
      className="group relative rounded-[18px] overflow-hidden
                 bg-cream-50 border-[1.5px] border-ink shadow-stamp
                 hover:shadow-stamp-hover hover:-translate-x-[1px] hover:-translate-y-[1px]
                 transition-[transform,box-shadow] duration-150
                 motion-safe:animate-enter-rise"
    >
      {/* Cam embed */}
      <div className="relative aspect-video bg-cream border-b-[1.5px] border-ink overflow-hidden">
        {isLoaded ? (
          isImage && embedSrc && !imageFailed ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={embedSrc}
              alt={`${name} webcam`}
              className="w-full h-full object-cover"
              loading="lazy"
              decoding="async"
              onLoad={handlePlayed}
              onError={() => setImageFailed(true)}
            />
          ) : cam.embed_type !== "link" && !imageFailed && embedSrc ? (
            <CameraFrame
              src={embedSrc}
              className="w-full h-full border-0"
              title={name}
              onLoad={handlePlayed}
            />
          ) : (
            <div className="w-full h-full flex flex-col items-center justify-center gap-2 px-4 text-center bg-cream">
              <span className="font-mono text-[11px] font-bold uppercase tracking-[0.12em] text-bark">
                {imageFailed ? "Feed unavailable" : "Opens on resort website"}
              </span>
              {externalLink && (
                <a
                  href={externalLink}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-11 items-center rounded-full border-[1.5px] border-ink bg-cream-50 px-4 py-1.5 text-xs font-bold text-ink shadow-stamp-sm hover:shadow-stamp transition-shadow"
                >
                  Open webcam &rarr;
                </a>
              )}
            </div>
          )
        ) : (
          <button
            onClick={onLoad}
            className="absolute inset-0 w-full h-full flex flex-col items-center justify-center gap-2
                       hover:bg-ink/5 transition-colors overflow-hidden"
          >
            {showPoster && (
              <>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  // Server-rendered: an error that fired before hydration is never replayed, so check the settled element too.
                  ref={(img) => { if (img && img.complete && img.naturalWidth === 0) setPosterFailed(true); }}
                  src="/images/cam-placeholder.jpg"
                  alt=""
                  loading="lazy"
                  decoding="async"
                  onError={() => setPosterFailed(true)}
                  className="absolute inset-0 w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
                />
                <span
                  aria-hidden
                  className="absolute inset-0 bg-gradient-to-t from-ink/80 via-ink/40 to-ink/25"
                />
              </>
            )}
            <span className="relative z-10 inline-flex items-center justify-center w-12 h-12 rounded-full
                             bg-alpen-dk text-cream-50 border-[1.5px] border-ink shadow-stamp-sm
                             group-hover:shadow-stamp transition-shadow">
              <Play className="w-5 h-5 ml-0.5" />
            </span>
            <span className={`relative z-10 font-mono text-[11px] uppercase tracking-[0.14em] ${showPoster ? "text-cream-50 font-bold" : "text-bark"}`}>
              Load cam
            </span>
          </button>
        )}

        {/* Snow forecast badge — alpen stamp */}
        <div className="absolute top-3 left-3 inline-flex items-center gap-1.5 px-2.5 py-0.5
                        bg-alpen-dk text-cream-50 border-[1.5px] border-ink rounded-full
                        shadow-[2px_2px_0_#2a1f14] font-bold text-[11px] uppercase tracking-[0.14em]">
          <Snowflake size={11} strokeWidth={2.5} />
          Snow forecast
        </div>

        {/* Indicator on an opened cam; the dot pulses only on a live claim */}
        {badge && (
          <div className="absolute top-3 right-3 inline-flex items-center gap-1 px-2 py-0.5
                          bg-ink text-cream-50 border-[1.5px] border-ink rounded-full">
            {badge === "live" && <span className="w-1.5 h-1.5 bg-alpen rounded-full motion-safe:animate-pulse-live" />}
            <span className="font-mono font-bold text-[10px] uppercase tracking-[0.14em]">{badge === "live" ? "Live" : "Still"}</span>
          </div>
        )}
      </div>

      {/* Info bar — cream paper footer */}
      <Link
        href={`/resorts/${resort.slug}`}
        className="block px-4 py-3 bg-cream-50 hover:bg-cream transition-colors"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <h3 className="font-display font-black text-ink text-[17px] leading-tight truncate">
              {resort.name}
            </h3>
            <p className="font-mono text-[10.5px] text-bark uppercase tracking-[0.1em] mt-0.5 truncate">
              {name} · {resort.state}
            </p>
          </div>
          <div className="text-right shrink-0">
            {snow && snow.new_snow_24h != null && snow.new_snow_24h > 0 && (
              <div className="font-display font-black text-alpen-dk text-lg leading-none tabular-nums">
                {snow.new_snow_24h}″
              </div>
            )}
            {depth.value != null && (
              <div title={depth.title} className="font-mono text-bark text-[10.5px] tabular-nums mt-0.5 whitespace-nowrap">
                {depth.formatted} {depth.label.toLowerCase()}
                {depth.srNote && <span className="sr-only">{depth.srNote}</span>}
              </div>
            )}
            {isModelEstimate(snow?.source) && (depth.isEstimated || (snow?.new_snow_24h ?? 0) > 0) && (
              <ModelBadge className="block mt-0.5" />
            )}
          </div>
        </div>
      </Link>
    </div>
  );
}
