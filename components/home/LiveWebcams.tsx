"use client";

import { motion, useReducedMotion } from "motion/react";
import { Camera, Play } from "lucide-react";
import { useRef, useState } from "react";
import type { Cam } from "@/lib/types";
import { camDisplayName, camElevationFt } from "@/lib/cam-name";
import { camEmbedSrc, safeCamUrl } from "@/lib/cam-url";
import { cameraPreview } from "@/lib/cam-preview";
import { openedCamBadge } from "@/lib/cam-health";
import { trackCamPlayed } from "@/lib/posthog";

interface LiveWebcamsProps {
  cams: Cam[];
  /** Live resort count for copy — avoids hardcoding coverage numbers. */
  resortCount?: number;
}

// Poster "Live feeds" — paper section, Fraunces headline with alpen italic, stamped cam tiles
export function LiveWebcams({ cams, resortCount }: LiveWebcamsProps) {
  const [loadedCams, setLoadedCams] = useState<Set<string>>(new Set());

  if (cams.length === 0) return null;

  const handleLoadCam = (id: string) => {
    setLoadedCams((prev) => new Set(prev).add(id));
  };

  const heroCam = cams[0];
  const secondaryCams = cams.slice(1);
  const countPhrase =
    typeof resortCount === "number" && resortCount > 0
      ? `${resortCount} resorts across both hemispheres`
      : "resorts across both hemispheres";

  return (
    <section className="relative py-20 px-6 pc-topo">
      {/* Masthead */}
      <div className="relative max-w-7xl mx-auto">
        <div className="mb-12 text-center">
          <div className="pc-eyebrow mb-3" style={{ color: "var(--pc-bark)" }}>
            Live from the mountain
          </div>
          <h2 className="font-display font-black text-5xl md:text-6xl text-ink leading-[0.95] tracking-[-0.02em]">
            Live <em className="text-alpen italic font-bold">feeds</em>.
          </h2>
          <p className="text-bark text-lg mt-3">
            Real-time conditions from {countPhrase}.
          </p>
        </div>

        {/* Webcam grid */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {/* Hero camera — full width */}
          <div className="md:col-span-2">
            <WebcamTile
              cam={heroCam}
              isLoaded={loadedCams.has(heroCam.id)}
              onLoad={() => handleLoadCam(heroCam.id)}
              isHero
            />
          </div>

          {/* Secondary cameras */}
          {secondaryCams.map((cam) => (
            <WebcamTile
              key={cam.id}
              cam={cam}
              isLoaded={loadedCams.has(cam.id)}
              onLoad={() => handleLoadCam(cam.id)}
            />
          ))}
        </div>
      </div>
    </section>
  );
}

function WebcamTile({
  cam,
  isLoaded,
  onLoad,
  isHero = false,
}: {
  cam: Cam;
  isLoaded: boolean;
  onLoad: () => void;
  isHero?: boolean;
}) {
  const name = camDisplayName(cam);
  // The column is free text ("11068"): one shared parser, or no pill at all.
  const elevation = camElevationFt(cam.elevation);
  const [posterFailed, setPosterFailed] = useState(false);
  const [imageFailed, setImageFailed] = useState(false);
  // Motion drives the hover lift only. The entrance is a CSS keyframe that
  // describes the start state only ("enter-rise" in tailwind.config.ts,
  // behind motion-safe), so the tile is visible in the server HTML and
  // without JS.
  const reducedMotion = useReducedMotion();

  const preview = cameraPreview(cam);
  const showPoster = Boolean(preview && !posterFailed);

  const embedSrc = camEmbedSrc(cam);
  const externalLink = safeCamUrl(cam.embed_url);
  const isImage = cam.embed_type === "image";
  // "Live" needs a player that passed its last health check; an operator's
  // still is labelled "Still" (lib/cam-health.ts). Opening a tile proves nothing.
  const badge = isLoaded && !imageFailed && embedSrc ? openedCamBadge(cam, posterFailed) : null;

  // The feed actually showing (player document loaded), as opposed to the
  // "Load live feed" click. Once per tile: a player that navigates internally
  // fires `load` again. This strip only knows the cam, not its resort.
  const played = useRef(false);
  const handlePlayed = () => {
    if (played.current) return;
    played.current = true;
    trackCamPlayed("home_live", cam.embed_type);
  };

  return (
    <motion.div
      className="group relative aspect-video rounded-[18px] overflow-hidden
                 bg-cream-50 border-[1.5px] border-ink shadow-stamp
                 hover:shadow-stamp-hover transition-shadow duration-150
                 motion-safe:animate-enter-rise"
      transition={{ duration: 0.15 }}
      whileHover={reducedMotion ? undefined : { y: -2, x: -1 }}
    >
      {/* Loaded state: actual embed */}
      {isLoaded && (
        isImage && embedSrc && !imageFailed ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={embedSrc}
            alt={name}
            className="w-full h-full object-cover"
            loading="lazy"
            decoding="async"
            onLoad={handlePlayed}
            onError={() => setImageFailed(true)}
          />
        ) : cam.embed_type !== "link" && !imageFailed && embedSrc ? (
          <iframe
            src={embedSrc}
            className="w-full h-full border-0"
            allow="autoplay; encrypted-media"
            allowFullScreen
            title={name}
            onLoad={handlePlayed}
          />
        ) : (
          <div className="w-full h-full flex flex-col items-center justify-center gap-3 px-4 text-center bg-cream">
            <span className="font-mono text-[11px] font-bold uppercase tracking-[0.12em] text-bark">
              {imageFailed ? "Feed unavailable" : "Opens on resort website"}
            </span>
            {externalLink && (
              <a
                href={externalLink}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-11 items-center rounded-full border-[1.5px] border-ink bg-cream-50 px-5 py-2 text-xs font-bold text-ink shadow-stamp-sm hover:shadow-stamp transition-shadow"
              >
                Open {name} &rarr;
              </a>
            )}
          </div>
        )
      )}

      {/* Unloaded poster overlay */}
      {!isLoaded && (
        <motion.div
          className="absolute inset-0 bg-cream flex flex-col items-center justify-center gap-4
                     bg-[image:var(--pc-grain)] bg-[length:160px_160px]"
          initial={{ opacity: 1 }}
          exit={{ opacity: 0 }}
        >
          {showPoster && preview && (
            <>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                // Server-rendered: an error that fired before hydration is never replayed, so check the settled element too.
                ref={(img) => { if (img && img.complete && img.naturalWidth === 0) setPosterFailed(true); }}
                src={preview.src}
                alt=""
                loading="lazy"
                decoding="async"
                onError={() => setPosterFailed(true)}
                className="absolute inset-0 w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
              />
              <span
                aria-hidden
                className="absolute inset-0 bg-gradient-to-t from-ink/85 via-ink/50 to-ink/35"
              />
            </>
          )}
          <span className="relative z-10 inline-flex items-center justify-center rounded-full
                         bg-cream-50 border-[1.5px] border-ink shadow-stamp-sm p-3">
            <Camera className="text-ink" size={isHero ? 40 : 32} strokeWidth={2} />
          </span>
          <div className="relative z-10 text-center px-4">
            <h3 className={`font-display font-black text-2xl leading-tight ${showPoster ? "text-cream-50 drop-shadow-sm" : "text-ink"}`}>
              {name}
            </h3>
            {elevation && (
              <span className="mt-2 inline-block font-mono font-bold text-[10.5px] px-2.5 py-0.5
                               rounded-full bg-ink text-cream-50 uppercase tracking-[0.14em]">
                {elevation}
              </span>
            )}
          </div>
          <button
            onClick={onLoad}
            className="relative z-10 inline-flex items-center gap-2 px-5 py-2.5 pointer-coarse:min-h-11
                       bg-alpen-dk text-cream-50 font-semibold text-[14px]
                       rounded-full border-[1.5px] border-ink shadow-stamp
                       hover:shadow-stamp-hover hover:-translate-x-[1px] hover:-translate-y-[1px]
                       transition-[transform,box-shadow] duration-100"
          >
            <Play size={16} />
            {isImage ? "Load latest still" : openedCamBadge(cam, posterFailed) === "live" ? "Load live feed" : "Load feed"}
          </button>
        </motion.div>
      )}

      {/* Indicator on loaded cams — alpen stamp pill; the dot pulses only on a live claim */}
      {badge && (
        <div className="absolute top-3 left-3 inline-flex items-center gap-1.5 px-2.5 py-0.5
                        bg-alpen-dk text-cream-50 border-[1.5px] border-ink rounded-full
                        shadow-[2px_2px_0_#2a1f14] font-bold text-[11px] uppercase tracking-[0.14em]">
          {badge === "live" && <span className="w-1.5 h-1.5 bg-cream-50 rounded-full motion-safe:animate-pulse-live" />}
          {badge === "live" ? "Live" : "Still"}
        </div>
      )}
    </motion.div>
  );
}
