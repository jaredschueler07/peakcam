"use client";

import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { CameraFrame } from "@/components/cam/CameraFrame";
import { camEmbedSrc, safeCamUrl } from "@/lib/cam-url";
import { Camera, ChevronLeft, ChevronRight, Mountain } from "lucide-react";
import { MAP_TILE_CREDITS, mapTileUrl } from "@/lib/map-tile";
import { availableCameras, cameraPreview, cameraPreviews } from "@/lib/cam-preview";
import { camDisplayName, camElevationFt } from "@/lib/cam-name";
import { conditionsOutranks, headlineRating } from "@/lib/headline-rating";
import { isOffSeason } from "@/lib/map-utils";
import { conditionsTodayText, headlineCaption, ratingWord } from "@/lib/rating-labels";
import { isModelEstimate } from "@/lib/snow-source";
import { useDepthTime } from "@/lib/use-depth-time";
import { resortDepthDisplay } from "@/lib/depth-display";
import { ModelBadge } from "@/components/ui/ModelBadge";
import { publishablePctOfNormal } from "@/lib/resort-copy";
import { camLive, dashboardCamBadge } from "@/lib/cam-health";
import type { Cam, ConditionRating, ResolvedWidget, Resort, SnowReport, WidgetConfig } from "@/lib/types";

const verdictColors: Record<ConditionRating, string> = {
  great: "bg-great text-cream-50 border-forest-dk",
  good:  "bg-good text-cream-50 border-forest-dk",
  fair:  "bg-fair text-ink border-bark-dk",
  poor:  "bg-poor text-cream-50 border-bark-dk",
};

const REFRESH_MS = 30_000;

function formatInches(n: number | null | undefined): string {
  return n == null ? "\u2014" : `${n}″`;
}

function appendCacheBust(src: string, tick: number): string {
  if (!tick) return src;
  return `${src}${src.includes("?") ? "&" : "?"}_t=${tick}`;
}

function useInView(rootMargin = "200px") {
  const ref = useRef<HTMLDivElement | null>(null);
  const [inView, setInView] = useState(
    () => typeof window !== "undefined" && typeof IntersectionObserver === "undefined",
  );
  const [pageHidden, setPageHidden] = useState(
    () => typeof document !== "undefined" && document.visibilityState === "hidden",
  );

  useEffect(() => {
    const node = ref.current;
    if (!node || typeof IntersectionObserver === "undefined") {
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          setInView(entry.isIntersecting);
        }
      },
      { rootMargin, threshold: 0.05 },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [rootMargin]);

  useEffect(() => {
    const syncVisibility = () => setPageHidden(document.visibilityState === "hidden");
    document.addEventListener("visibilitychange", syncVisibility);
    return () => document.removeEventListener("visibilitychange", syncVisibility);
  }, []);

  return { ref, active: inView && !pageHidden, inView };
}

/**
 * Orders a resort's active cameras with editorial/health-ranked previewable cams first,
 * followed by any remaining embeddable cams (e.g. generic iframes without a static preview).
 * Cams flagged `card_preview: false` (dead, placeholder or wrong view) are left out
 * unless they are the only cams the resort has.
 */
export function selectDashboardCams(cams: readonly Cam[]): Cam[] {
  const rankedPreviews = cameraPreviews(cams).map((p) => p.cam);
  const seen = new Set(rankedPreviews.map((c) => c.id));
  const embeddable = availableCameras(cams).filter((c) => !seen.has(c.id) && c.embed_type !== "link");
  const rest = embeddable.filter((c) => c.card_preview !== false);
  const primary = [...rankedPreviews, ...rest];
  if (primary.length > 0) return primary;
  return embeddable.filter((c) => c.card_preview === false);
}

/** A viewport transition alone must never contact a camera provider. */
function DashboardCamera(props: Parameters<typeof DashboardFeed>[0]) {
  const { cam } = props;
  const [requested, setRequested] = useState<string | null>(null);
  const source = camEmbedSrc(cam);
  const name = camDisplayName(cam);
  const elevation = camElevationFt(cam.elevation);
  const external = safeCamUrl(cam.embed_url);
  const button = "relative z-20 flex min-h-11 items-center gap-1 px-2 text-sm font-bold text-cream-50 underline";
  if (source && cam.embed_type !== "link" && requested === source) {
    return <DashboardFeed {...props} />;
  }
  return <div className="flex h-full flex-col items-center justify-center bg-ink text-cream-50">
    {props.showLabel !== false && <span className="max-w-full truncate px-2 text-xs">{name}</span>}
    {props.showLabel !== false && !props.compact && elevation && (
      <div className="font-mono text-[9.5px] font-bold uppercase tracking-[0.12em] text-cream-50/75 truncate">{elevation}</div>
    )}
    {source && cam.embed_type !== "link"
      ? <button type="button" className={button} aria-label={`Load camera: ${name}`} onClick={() => setRequested(source)}>
          <Camera size={15} aria-hidden /> Load camera
        </button>
      : external ? <a className={button} href={external} target="_blank" rel="noopener noreferrer">Open camera ↗</a>
        : <span>Camera unavailable</span>}
  </div>;
}

export function DashboardFeed({
  cam,
  resortName,
  active,
  inView,
  showLabel = true,
  compact = false,
  onExhausted,
}: {
  cam: Cam;
  resortName?: string;
  active: boolean;
  inView: boolean;
  showLabel?: boolean;
  compact?: boolean;
  onExhausted?: (camId: string) => void;
}) {
  const preview = useMemo(() => cameraPreview(cam), [cam]);
  const [tick, setTick] = useState(0);
  const [failedCamId, setFailedCamId] = useState<string | null>(null);
  const [loadedIframeCamId, setLoadedIframeCamId] = useState<string | null>(null);
  const imgFailed = failedCamId === cam.id;
  const iframeLoaded = loadedIframeCamId === cam.id;
  const camName = camDisplayName(cam);
  const elevation = camElevationFt(cam.elevation);

  // Auto-refresh live image & snapshot-backed (Brownrice, IPCamLive, Ozolio, TSV) feeds in-viewport
  const isLiveSnapshot =
    Boolean(preview) &&
    (cam.embed_type === "image" || preview?.label === "Camera still");

  useEffect(() => {
    if (!active || !isLiveSnapshot || imgFailed) return;
    const id = window.setInterval(() => {
      setTick(Date.now());
    }, REFRESH_MS);
    return () => window.clearInterval(id);
  }, [active, isLiveSnapshot, imgFailed]);

  const iframeSrc = cam.embed_type === "youtube" || cam.embed_type === "iframe"
    ? camEmbedSrc(cam) : null;
  const shouldMountYoutube = cam.embed_type === "youtube" && !!iframeSrc && inView;
  const shouldMountGenericIframe = cam.embed_type === "iframe" && !!iframeSrc && (!preview || imgFailed) && inView;

  const showStill = Boolean(preview) && !imgFailed;
  // "Live" and its pulsing dot need a passed health check and a still that did not fail (audit #9).
  const badge = dashboardCamBadge({
    playerMounted: shouldMountYoutube || shouldMountGenericIframe,
    health: camLive(cam),
    stillFailed: imgFailed,
    stillShown: showStill,
    refreshingStill: isLiveSnapshot,
  });
  const stillSrc = preview
    ? isLiveSnapshot
      ? appendCacheBust(preview.src, tick)
      : preview.src
    : null;

  return (
    <div className="relative w-full h-full min-w-0 overflow-hidden bg-ink select-none">
      {showStill && stillSrc && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          referrerPolicy="no-referrer"
          src={stillSrc}
          alt={`${camName}${resortName ? ` at ${resortName}` : ""}`}
          className={`absolute inset-0 w-full h-full object-cover transition-opacity duration-300 ${
            iframeLoaded ? "opacity-0" : "opacity-100"
          }`}
          loading="lazy"
          decoding="async"
          onError={() => {
            setFailedCamId(cam.id);
            // A failed still only exhausts a cam that has nothing else to show.
            // YouTube and iframe cams fall through to their embed (mounted once
            // the card scrolls into view), so a 404 poster must not drop them.
            if (cam.embed_type !== "youtube" && cam.embed_type !== "iframe") {
              onExhausted?.(cam.id);
            }
          }}
        />
      )}

      {(shouldMountYoutube || shouldMountGenericIframe) && iframeSrc && (
        <CameraFrame
          src={iframeSrc}
          title={`${camName}${resortName ? ` — ${resortName}` : ""}`}
          className={`absolute inset-0 w-full h-full border-0 pointer-events-none transition-opacity duration-300 ${
            iframeLoaded || !showStill ? "opacity-100" : "opacity-0"
          }`}
          onLoad={() => setLoadedIframeCamId(cam.id)}
        />
      )}

      {!showStill && !shouldMountYoutube && !shouldMountGenericIframe && (
        <div className="absolute inset-0 flex flex-col items-center justify-center p-3 text-center bg-ink text-cream-50/80">
          <Camera size={18} className="mb-1 opacity-70" />
          <span className="font-mono text-[10px] font-bold uppercase tracking-[0.14em] truncate max-w-full">
            {camName}
          </span>
        </div>
      )}

      {badge && (
        <span className="absolute left-2 top-2 z-10 inline-flex items-center gap-1 rounded-full bg-ink/85 px-2 py-0.5 font-mono text-[9.5px] font-bold uppercase tracking-[0.14em] text-cream-50 border border-cream-50/15">
          {badge === "live" && <span className="h-1.5 w-1.5 rounded-full bg-alpen motion-safe:animate-[livePulse_2s_ease-in-out_infinite]" aria-hidden />}
          {badge === "live" ? "Live" : badge === "still" ? "Still" : "Preview"}
        </span>
      )}

      {showLabel && (
        <div className="absolute inset-x-0 bottom-0 z-10 min-w-0 bg-gradient-to-t from-ink/85 via-ink/40 to-transparent px-2.5 pb-1.5 pt-5">
          <div
            className={`font-display font-bold text-cream-50 truncate ${
              compact ? "text-xs" : "text-xs sm:text-sm"
            }`}
          >
            {camName}
          </div>
          {elevation && !compact && (
            <div className="font-mono text-[9.5px] font-bold uppercase tracking-[0.12em] text-cream-50/75 truncate">
              {elevation}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function ZeroCamFallback({
  resort,
  snow,
}: {
  resort: Resort;
  snow: SnowReport | null;
}) {
  const tileUrl = useMemo(() => mapTileUrl(resort.lat, resort.lng, process.env.NEXT_PUBLIC_MAPTILER_KEY), [resort.lat, resort.lng]);
  const [tileFailed, setTileFailed] = useState(false);

  const metrics: Array<{ label: string; value: string }> = [];
  if (snow?.new_snow_48h != null) metrics.push({ label: "48h", value: `${snow.new_snow_48h}″` });
  if (snow?.swe_in != null) metrics.push({ label: "SWE", value: `${snow.swe_in}″` });
  const pctNormal = publishablePctOfNormal(snow, Boolean(resort.snotel_station_id));
  if (pctNormal != null) metrics.push({ label: "Normal", value: `${Math.round(pctNormal)}%` });
  if (resort.elevation_summit_ft) {
    metrics.push({ label: "Summit", value: `${resort.elevation_summit_ft.toLocaleString()}'` });
  } else if (typeof resort.lat === "number" && typeof resort.lng === "number") {
    metrics.push({
      label: "Coords",
      value: `${Math.abs(resort.lat).toFixed(1)}°${resort.lat >= 0 ? "N" : "S"}`,
    });
  }

  return (
    <div className="relative w-full h-full min-h-[76px] rounded-xl overflow-hidden border border-ink/20 bg-cream pc-topo flex flex-col justify-between p-2.5">
      {tileUrl && !tileFailed && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={tileUrl}
          alt=""
          aria-hidden="true"
          className="absolute inset-0 w-full h-full object-cover opacity-35 mix-blend-multiply pointer-events-none"
          loading="lazy"
          onError={() => setTileFailed(true)}
        />
      )}
      <div className="relative z-10 flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1 rounded-full bg-ink/85 px-2 py-0.5 font-mono text-[9.5px] font-bold uppercase tracking-[0.14em] text-cream-50">
          <Mountain size={11} aria-hidden />
          Telemetry
        </span>
        {resort.elevation_base_ft && resort.elevation_summit_ft && (
          <span className="font-mono text-[10px] font-bold uppercase tracking-[0.1em] text-ink/80 bg-cream-50/85 px-1.5 py-0.5 rounded border border-ink/15">
            {resort.elevation_base_ft.toLocaleString()}&apos;–{resort.elevation_summit_ft.toLocaleString()}&apos;
          </span>
        )}
      </div>

      {tileUrl && !tileFailed && (
        // MapTiler asks for both credits, visible and linked, wherever its tiles
        // show. z-20 lifts the links above ResortBody's stretched link, like the
        // cam switcher.
        <p className="relative z-20 mt-auto self-end rounded bg-cream-50/85 px-1 font-mono text-[8px] leading-tight text-ink/70">
          {MAP_TILE_CREDITS.map((credit, i) => (
            <Fragment key={credit.href}>
              {i > 0 && " "}
              <a href={credit.href} target="_blank" rel="noopener noreferrer" className="underline hover:text-ink">
                © {credit.name}
              </a>
            </Fragment>
          ))}
        </p>
      )}

      {metrics.length > 0 && (
        <div className="relative z-10 grid grid-cols-2 sm:grid-cols-4 gap-1.5 pt-2">
          {metrics.slice(0, 4).map((m) => (
            <div
              key={m.label}
              className="rounded-lg bg-cream-50/90 border border-ink/15 px-2 py-1 backdrop-blur-[2px]"
            >
              <div className="font-mono font-bold text-xs text-ink tabular-nums truncate">
                {m.value}
              </div>
              <div className="font-mono font-bold text-[9px] uppercase tracking-[0.12em] text-bark truncate">
                {m.label}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function MissingBody({ type }: { type: WidgetConfig["type"] }) {
  return (
    <div className="w-full h-full flex flex-col items-center justify-center p-4 text-center overflow-hidden">
      <span className="font-mono font-bold text-[10px] uppercase tracking-[0.14em] text-bark">
        {type}
      </span>
      <span className="font-display font-black text-ink mt-1">Couldn&apos;t load this {type}</span>
      <p className="text-bark text-xs mt-1">It may have been removed. Try refreshing.</p>
    </div>
  );
}

function ResortBody({
  widget,
  resolved,
  isListView = false,
}: {
  widget: WidgetConfig;
  resolved: Extract<ResolvedWidget, { kind: "resort" }>;
  isListView?: boolean;
}) {
  const { resort, snow, cams, score } = resolved;
  const { depthNow } = useDepthTime();
  const depth = resortDepthDisplay(snow, depthNow);
  const { ref, active, inView } = useInView("200px");
  const [failedCamIds, setFailedCamIds] = useState<Set<string>>(() => new Set());
  const [selectedIdx, setSelectedIdx] = useState(0);

  const usableCams = useMemo(
    () => selectDashboardCams(cams).filter((c) => !failedCamIds.has(c.id)),
    [cams, failedCamIds],
  );

  const offSeason = useMemo(() => {
    if (typeof resort.lat !== "number" || !Number.isFinite(resort.lat)) return false;
    return isOffSeason(resort.lat, new Date());
  }, [resort.lat]);

  const showOffSeasonBadge = offSeason;
  // The widget's one verdict: the Snow Score, or the captioned conditions rating for a resort with no usable score.
  const headline = headlineRating(resort, score);
  const verdict = headline && (headline.kind === "score" ? `${headline.score} ${ratingWord(headline.rating)}` : ratingWord(headline.rating));
  // The storm-morning case: today's snow report rates above the week-scale score.
  const outranks = offSeason ? null : conditionsOutranks(headline, resort.cond_rating);
  const camCount = cams.length;

  // Multi-cam bento mode for tall/large grid cards with 2+ usable cameras
  const isBentoMultiCam =
    !isListView &&
    usableCams.length >= 2 &&
    (widget.h >= 4 || (widget.w >= 6 && widget.h >= 3));

  const bentoCount =
    usableCams.length >= 4 && widget.h >= 4 && widget.w >= 4 ? 4 : 2;
  const safeIdx = usableCams.length > 0 ? selectedIdx % usableCams.length : 0;
  const primaryCam = usableCams[safeIdx] ?? null;

  const handleExhausted = (camId: string) => {
    setFailedCamIds((prev) => {
      if (prev.has(camId)) return prev;
      const next = new Set(prev);
      next.add(camId);
      return next;
    });
  };

  // The whole card opens the resort through a stretched link rendered after
  // the content (last in the DOM, z-10), so the card body is never inside an
  // <a> and the camera switcher buttons (z-20) sit above the link as valid,
  // independently focusable controls instead of interactive content nested
  // in an anchor.
  return (
    <div ref={ref} className="relative w-full h-full min-w-0 overflow-hidden">
      <div className="w-full h-full flex flex-col min-w-0 overflow-hidden p-3.5 sm:p-4">
        <div className="flex items-start justify-between gap-2 min-w-0">
          <div className="min-w-0">
            <span className="block font-mono font-bold text-[10px] uppercase tracking-[0.14em] text-bark truncate">
              {resort.state} · {resort.region}
            </span>
            <h3 className="font-display font-black text-ink text-lg sm:text-xl leading-[1.05] tracking-[-0.02em] truncate mt-0.5 min-w-0">
              {resort.name}
            </h3>
          </div>
        </div>

        {/* Click-to-load middle viewport: Multi-Cam Bento, Single Live Cam + Switcher, or Telemetry Fallback */}
        <div className="flex-1 min-h-[76px] my-2.5 relative overflow-hidden rounded-xl">
          {isBentoMultiCam ? (
            <div
              className={`w-full h-full grid gap-1.5 ${
                bentoCount === 4
                  ? "grid-cols-2 grid-rows-2"
                  : widget.w >= widget.h * 2
                    ? "grid-cols-2 grid-rows-1"
                    : "grid-cols-1 grid-rows-2 sm:grid-cols-2 sm:grid-rows-1"
              }`}
            >
              {usableCams.slice(0, bentoCount).map((cam) => (
                <div
                  key={cam.id}
                  className="relative w-full h-full min-h-0 rounded-lg overflow-hidden border border-ink/20"
                >
                  <DashboardCamera
                    cam={cam}
                    resortName={resort.name}
                    active={active}
                    inView={inView}
                    compact={bentoCount === 4}
                    onExhausted={handleExhausted}
                  />
                </div>
              ))}
            </div>
          ) : primaryCam ? (
            <div className="relative w-full h-full rounded-xl overflow-hidden border border-ink/20">
              <DashboardCamera
                key={primaryCam.id}
                cam={primaryCam}
                resortName={resort.name}
                active={active}
                inView={inView}
                onExhausted={handleExhausted}
              />
              {usableCams.length > 1 && (
                <div className="absolute right-2 top-2 z-20 inline-flex items-center gap-0.5 rounded-full bg-ink/85 p-0.5 text-cream-50 border border-cream-50/15">
                  <button
                    type="button"
                    aria-label="Previous camera"
                    onClick={() => setSelectedIdx((i) => (i - 1 + usableCams.length) % usableCams.length)}
                    className="inline-flex items-center justify-center min-h-6 min-w-6 pointer-coarse:min-h-11 pointer-coarse:min-w-11 p-1.5 hover:text-alpen transition-colors rounded-full"
                  >
                    <ChevronLeft size={12} strokeWidth={2.5} />
                  </button>
                  <span className="px-1 font-mono text-[9.5px] font-bold tabular-nums">
                    {safeIdx + 1}/{usableCams.length}
                  </span>
                  <button
                    type="button"
                    aria-label="Next camera"
                    onClick={() => setSelectedIdx((i) => (i + 1) % usableCams.length)}
                    className="inline-flex items-center justify-center min-h-6 min-w-6 pointer-coarse:min-h-11 pointer-coarse:min-w-11 p-1.5 hover:text-alpen transition-colors rounded-full"
                  >
                    <ChevronRight size={12} strokeWidth={2.5} />
                  </button>
                </div>
              )}
            </div>
          ) : (
            <ZeroCamFallback resort={resort} snow={snow} />
          )}
        </div>

        <div className="flex items-end justify-between gap-2 min-w-0 pt-0.5">
          <div className="flex items-baseline gap-3 min-w-0">
            <div className="min-w-0">
              <div className="font-mono font-bold text-base sm:text-lg text-ink tabular-nums leading-tight">
                {depth.formatted}
              </div>
              <div
                title={depth.title}
                className="font-mono font-bold text-[10px] uppercase tracking-[0.14em] text-bark"
              >
                {depth.label}
                {depth.srNote && <span className="sr-only">{depth.srNote}</span>}
              </div>
            </div>
            <div className="min-w-0">
              <div className="font-mono font-bold text-base sm:text-lg text-ink tabular-nums leading-tight">
                {formatInches(snow?.new_snow_24h)}
              </div>
              <div className="font-mono font-bold text-[10px] uppercase tracking-[0.14em] text-bark">
                24h
              </div>
            </div>
            {snow?.new_snow_48h != null && widget.w >= 4 && (
              <div className="min-w-0 hidden sm:block">
                <div className="font-mono font-bold text-base sm:text-lg text-ink tabular-nums leading-tight">
                  {formatInches(snow.new_snow_48h)}
                </div>
                <div className="font-mono font-bold text-[10px] uppercase tracking-[0.14em] text-bark">
                  48h
                </div>
              </div>
            )}
            {/* On the label line: these numbers are weather-model estimates. */}
            {isModelEstimate(snow?.source) && <ModelBadge className="self-end" />}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {showOffSeasonBadge ? (
              <span
                className="inline-flex items-center px-2 py-0.5 rounded-full border border-bark-dk bg-bark/20 text-ink font-mono font-bold text-[10px] uppercase tracking-[0.14em]"
                role="img"
                aria-label="Conditions: Off-season"
              >
                Off-season
              </span>
            ) : (
              headline && (
                /* Read like the stats beside it, value over name, and no wider
                   than they leave room for (HeadlineBadge is). The name says
                   which system the word is from. No tooltip: the stretched link
                   covers the card, so nobody could reach one. */
                <div className="flex flex-col items-end" data-rating-system={headline.kind}>
                  <span
                    className={`inline-flex items-center px-2 py-0.5 rounded-full border font-mono font-bold text-[10px] uppercase tracking-[0.14em] whitespace-nowrap tabular-nums ${verdictColors[headline.rating]}`}
                    role="img"
                    aria-label={`${headlineCaption(headline.kind)}: ${verdict}`}
                  >
                    {verdict}
                  </span>
                  <span aria-hidden="true" className="font-mono font-bold text-[10px] uppercase tracking-[0.14em] text-bark whitespace-nowrap">
                    {headlineCaption(headline.kind)}
                  </span>
                </div>
              )
            )}
            <div
              className="flex items-center gap-1 text-bark-dk"
              role="img"
              aria-label={`${camCount} webcam${camCount !== 1 ? "s" : ""} available`}
            >
              <Camera size={14} strokeWidth={2.3} />
              <span className="font-mono font-bold text-[13px] tabular-nums">{camCount}</span>
            </div>
          </div>
        </div>
        {outranks && (
          /* Its own row: beside the stats it would push them into each other. */
          <p className="pt-1 text-right text-[11px] font-medium leading-tight text-bark" data-testid="conditions-today">
            {conditionsTodayText(outranks)}
          </p>
        )}
      </div>
      <Link
        href={`/resorts/${resort.slug}`}
        aria-label={`Open ${resort.name}`}
        className="absolute inset-0 z-10 rounded-[inherit] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-alpen"
      />
    </div>
  );
}

function CamBody({ resolved }: { resolved: Extract<ResolvedWidget, { kind: "cam" }> }) {
  const { cam, resort } = resolved;
  const { ref, active, inView } = useInView("200px");
  const camName = camDisplayName(cam);

  const inner = (
    <div ref={ref} className="relative w-full h-full min-w-0 overflow-hidden bg-ink">
      <DashboardCamera
        cam={cam}
        resortName={resort?.name}
        active={active}
        inView={inView}
        showLabel={false}
      />
      <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 min-w-0 bg-gradient-to-t from-ink/85 via-ink/40 to-transparent px-3 pb-2 pt-6">
        <div className="font-display font-black text-cream-50 truncate">{camName}</div>
        {resort && (
          <div className="font-mono font-bold text-[10px] uppercase tracking-[0.14em] text-cream-50/80 truncate">
            {resort.name}
          </div>
        )}
      </div>
    </div>
  );

  // The load button and the resort link must be separate interactive controls.
  return <div className="relative w-full h-full min-w-0 overflow-hidden">
    {inner}
    {resort && <Link href={`/resorts/${resort.slug}`} aria-label={`Open ${resort.name}`} className="absolute inset-0 z-10" />}
  </div>;
}

export function DashboardWidget({
  widget,
  resolved,
  isListView = false,
}: {
  widget: WidgetConfig;
  resolved?: ResolvedWidget;
  isListView?: boolean;
}) {
  if (!resolved || resolved.kind === "missing") {
    return <MissingBody type={resolved?.kind === "missing" ? resolved.type : widget.type} />;
  }
  if (resolved.kind === "resort") {
    return <ResortBody widget={widget} resolved={resolved} isListView={isListView} />;
  }
  return <CamBody resolved={resolved} />;
}
