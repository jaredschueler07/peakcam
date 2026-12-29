"use client";

import "maplibre-gl/dist/maplibre-gl.css";
import { useState, useCallback, useMemo, useRef, useEffect } from "react";
import { useDepthTime } from "@/lib/use-depth-time";
import Map, {
  Source,
  Layer,
  NavigationControl,
  GeolocateControl,
  ScaleControl,
  Popup,
  type MapRef,
  type ViewState,
  type ViewStateChangeEvent,
  type MapLayerMouseEvent,
} from "react-map-gl/maplibre";
import maplibregl from "maplibre-gl";
import type { ResortWithData } from "@/lib/types";
import { headlineBasis, type HeadlineScoreIndex } from "@/lib/headline-rating";
import type { RadarFrame } from "@/lib/weather-radar";
import {
  SATELLITE_TILE_URL,
  SATELLITE_MAX_ZOOM,
  SATELLITE_ATTRIBUTION,
} from "@/lib/weather-radar";
import type { MapMetric } from "@/lib/map-utils";
import type { WeatherLayer } from "./MapControls";
import {
  resortsToGeoJSON,
  resortBounds,
  seasonalDefaultViewState,
  OFF_SEASON_COLOR,
  MODEL_MARKER_PREFIX,
} from "@/lib/map-utils";
import { PC_BARK, PC_BARK_DK } from "@/lib/theme-tokens";
import MapPopupCard from "./MapPopupCard";
import MapControls from "./MapControls";
import MapLegend from "./MapLegend";
import MapWeatherOverlay from "./MapWeatherOverlay";

// ── Tile style ────────────────────────────────────────────────────

function getMapStyle(apiKey: string | undefined): maplibregl.StyleSpecification | string {
  if (apiKey) {
    // Paper/poster aesthetic — landscape (light terrain) vector style
    return `https://api.maptiler.com/maps/landscape/style.json?key=${apiKey}`;
  }
  // Fallback: Carto Voyager raster tiles (light, free, no key)
  return {
    version: 8 as const,
    name: "carto-voyager",
    glyphs: "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf",
    sources: {
      "carto-voyager": {
        type: "raster" as const,
        tiles: [
          "https://a.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}@2x.png",
          "https://b.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}@2x.png",
          "https://c.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}@2x.png",
        ],
        tileSize: 256,
        maxzoom: 18,
        attribution:
          '&copy; <a href="https://www.openstreetmap.org/copyright">OSM</a> &copy; <a href="https://carto.com/">CARTO</a>',
      },
    },
    layers: [
      { id: "carto-voyager-layer", type: "raster" as const, source: "carto-voyager" },
    ],
  };
}

// ── Sequential metric ramp ────────────────────────────────────────
// In base-depth / 24h-snow modes markers use a light→dark single-hue (forest)
// ramp so the COLOR answers the same question as the number, instead of staying
// pinned to the rating. `max` = where the ramp saturates to dark; `mid` =
// where the on-marker number flips ink→cream for contrast against the fill.
const METRIC_RAMP = {
  baseDepth: { max: 100, mid: 45 },
  snow24h: { max: 20, mid: 9 },
} as const;
const RAMP_LIGHT = "#dbe6d4";  // pale forest
const RAMP_DARK = "#1f3322";   // pc-forest-dk
const RAMP_NODATA = "#e3d5b2"; // pc-cream-dk — "no reading"

// ── Props ─────────────────────────────────────────────────────────

interface MapViewProps {
  resorts: ResortWithData[];
  hoveredSlug?: string | null;
  onResortHover?: (slug: string | null) => void;
  /**
   * Fired when a marker is tapped. The parent may use this to show a mobile
   * detail sheet. It does NOT navigate — tapping a marker only *selects* it.
   * Navigation happens on the explicit second action (the popup / sheet's
   * "View resort" button → onViewResort).
   */
  onResortSelect?: (slug: string) => void;
  /** Navigate to a resort detail page — fired by the "View resort" action. */
  onViewResort?: (slug: string) => void;
  /** "sidebar" for browse page, "fullpage" for /map route */
  variant?: "sidebar" | "fullpage";
  /** Radar frames (past + nowcast, oldest first) fetched server-side */
  radarFrames?: RadarFrame[];
  /**
   * Fired when MapLibre itself fails to create a WebGL context (the probe in
   * the parent can pass while the real context creation still fails). The
   * parent may use this to swap in a no-WebGL notice.
   */
  onWebGLError?: () => void;
  /**
   * Today's light Snow Scores keyed by resort id (lib/headline-scores.ts
   * loadHeadlineScores). With it the pins, the clusters, the legend and the
   * popup show each resort's headline verdict (lib/headline-rating.ts): its
   * Snow Score, or its conditions rating when it has none. Without it every
   * verdict is the conditions rating, named as such.
   */
  headlineScores?: HeadlineScoreIndex;
  className?: string;
}

// ── Component ─────────────────────────────────────────────────────

export default function MapView({
  resorts,
  hoveredSlug,
  onResortHover,
  onResortSelect,
  onViewResort,
  variant = "sidebar",
  radarFrames = [],
  onWebGLError,
  headlineScores,
  className = "",
}: MapViewProps) {
  const mapRef = useRef<MapRef>(null);
  const mountedRef = useRef(true);
  useEffect(() => () => {
    mountedRef.current = false;
  }, []);
  const maptilerKey = process.env.NEXT_PUBLIC_MAPTILER_KEY;
  const mapStyle = useMemo(() => getMapStyle(maptilerKey), [maptilerKey]);

  // Season-aware "home" view (NA in NH winter, the Andes in NH summer) —
  // computed once per mount via lazy initializer (initializers run once, so
  // the impure new Date() is safe here; MapView is client-only).
  const [homeView] = useState(() => seasonalDefaultViewState(new Date()));
  const [viewState, setViewState] = useState<ViewState>({
    ...homeView,
    padding: { top: 0, bottom: 0, left: 0, right: 0 },
  });
  const [selectedSlug, setSelectedSlug] = useState<string | null>(null);
  const [metric, setMetric] = useState<MapMetric>("baseDepth");
  // Weather overlay: precipitation radar (RainViewer — no coverage in Chile)
  // or GOES-East satellite (NASA GIBS — whole Americas incl. the Andes).
  const [weatherLayer, setWeatherLayer] = useState<WeatherLayer>("off");
  const [inSeasonOnly, setInSeasonOnly] = useState(false);

  // ── Radar loop state ─────────────────────────────────────────────
  // Frames are past + nowcast, oldest first. Default to the "now" frame — the
  // newest observed (non-nowcast) frame; playback loops through the whole set.
  // No autoplay — the user explicitly presses play. All time math is relative
  // to the "now" frame's own timestamp (pure — no Date.now() during render).
  const nowFrameIdx = useMemo(() => {
    let idx = 0;
    for (let i = 0; i < radarFrames.length; i++) {
      if (!radarFrames[i].nowcast) idx = i;
    }
    return idx;
  }, [radarFrames]);
  const [radarIdx, setRadarIdx] = useState(nowFrameIdx);
  const [radarPlaying, setRadarPlaying] = useState(false);
  // Reset to the "now" frame if the frame set itself changes (adjust-during-
  // render pattern — https://react.dev/learn/you-might-not-need-an-effect).
  const [prevNowIdx, setPrevNowIdx] = useState(nowFrameIdx);
  if (prevNowIdx !== nowFrameIdx) {
    setPrevNowIdx(nowFrameIdx);
    setRadarIdx(nowFrameIdx);
  }
  const safeRadarIdx =
    radarFrames.length > 0
      ? Math.min(Math.max(radarIdx, 0), radarFrames.length - 1)
      : 0;

  useEffect(() => {
    if (!radarPlaying || weatherLayer !== "radar" || radarFrames.length < 2) return;
    const t = setInterval(
      () => setRadarIdx((i) => (i + 1) % radarFrames.length),
      600,
    );
    return () => clearInterval(t);
  }, [radarPlaying, weatherLayer, radarFrames.length]);

  // "-40m" / "Now" / "+10m" label — active frame relative to the "now" frame.
  const radarLabel = useMemo(() => {
    const frame = radarFrames[safeRadarIdx];
    const nowFrame = radarFrames[nowFrameIdx];
    if (!frame || !nowFrame) return "";
    const diffMin = Math.round((frame.time - nowFrame.time) / 60);
    if (diffMin === 0) return "Now";
    return diffMin < 0 ? `${diffMin}m` : `+${diffMin}m`;
  }, [radarFrames, safeRadarIdx, nowFrameIdx]);
  const [cursor, setCursor] = useState<string>("grab");

  // The in-map popup card is a desktop affordance; on smaller screens the
  // parent shows a bottom sheet instead (via onResortSelect). Rendering both
  // let the sheet's full-screen backdrop cover the popup — the two used to
  // race. Gate the popup so exactly one detail surface shows per breakpoint.
  // MapView is client-only (dynamic ssr:false), so window is available at
  // first render — initialize eagerly to avoid a popup flash on mobile.
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window === "undefined"
      ? true
      : window.matchMedia("(min-width: 1024px)").matches,
  );
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)");
    const update = () => {
      setIsDesktop(mq.matches);
      // The desktop popup unmounts below 1024px and the parent only opens its
      // mobile sheet on a fresh tap — clear a dangling desktop selection on a
      // resize down so it doesn't linger invisibly.
      if (!mq.matches) setSelectedSlug(null);
    };
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  // Build GeoJSON from resorts
  // Filter off-season resorts out BEFORE clustering (so off-season-only regions
  // don't leave a stray cluster) when the "in-season only" toggle is on.
  const { depthNow } = useDepthTime();
  const geojson = useMemo(() => {
    const fc = resortsToGeoJSON(resorts, depthNow, headlineScores);
    if (!inSeasonOnly) return fc;
    return {
      ...fc,
      features: fc.features.filter((f) => !f.properties.offSeason),
    };
  }, [resorts, inSeasonOnly, headlineScores, depthNow]);

  // Which system the verdicts come from: the Snow Score once any resort has
  // one. It names the third metric pill and heads the legend.
  const basis = useMemo(() => headlineBasis(headlineScores), [headlineScores]);
  // An in-season pin with no Snow Score among scored ones: it keeps its
  // conditions colour and word, and the legend says so.
  const unscoredPins = useMemo(
    () => basis === "score" && geojson.features.some((f) => !f.properties.offSeason && f.properties.snowScore == null),
    [basis, geojson],
  );

  // Find selected resort for popup
  const selectedResort = useMemo(
    () => (selectedSlug ? resorts.find((r) => r.slug === selectedSlug) ?? null : null),
    [selectedSlug, resorts],
  );

  // Fit bounds when filtered resorts change (state chips, search, etc.).
  // Key by slug set so Chile→Argentina (same count, different places) still flies.
  // On first paint keep the seasonal home view. When the set spans both
  // hemispheres (filter cleared), fly home rather than zooming to the world.
  const prevResortKeyRef = useRef<string>("");
  useEffect(() => {
    const map = mapRef.current;
    if (!map || resorts.length === 0) return;

    const key = resorts
      .map((r) => r.slug)
      .sort()
      .join(",");
    if (key === prevResortKeyRef.current) return;
    const isInitial = prevResortKeyRef.current === "";
    prevResortKeyRef.current = key;
    if (isInitial) return;

    const bounds = resortBounds(resorts);
    if (!bounds) return;

    const [, south, , north] = bounds;
    // Spans both hemispheres (e.g. filter cleared) — return to the seasonal home
    if (north - south > 50) {
      map.flyTo({
        center: [homeView.longitude, homeView.latitude],
        zoom: homeView.zoom,
        duration: 800,
      });
      return;
    }

    map.fitBounds(bounds as [number, number, number, number], {
      padding: variant === "sidebar" ? 40 : 80,
      duration: 800,
      maxZoom: 8,
    });
  }, [resorts, variant, homeView]);

  // Ease to hovered resort from sidebar
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !hoveredSlug) return;
    const resort = resorts.find((r) => r.slug === hoveredSlug);
    if (!resort) return;
    map.easeTo({
      center: [resort.lng, resort.lat],
      duration: 600,
    });
  }, [hoveredSlug, resorts]);

  // ── Metric-dependent text field expression ──────────────────────

  // A weather-model number is prefixed "~" (MODEL_MARKER_PREFIX; the legend
  // explains it) so it does not read as a station value until the pin is tapped.
  const textFieldExpr = useMemo(() => {
    const forMetric = (() => {
      switch (metric) {
        case "baseDepth":
          return [
            "case",
            ["!=", ["get", "baseDepth"], null],
            ["concat", ["case", ["get", "baseEstimated"], MODEL_MARKER_PREFIX, ""], ["get", "baseText"]],
            "—",
          ];
        case "snow24h":
          return [
            "case",
            ["!=", ["get", "snow24h"], null],
            ["concat", ["case", ["get", "modelEstimate"], MODEL_MARKER_PREFIX, ""], ["to-string", ["get", "snow24h"]], '"'],
            "—",
          ];
        // The verdict: the Snow Score's number, or the word of the conditions
        // rating for a resort without one. No model prefix: a score is
        // computed, not a reading.
        case "headline":
          return ["case", ["!=", ["get", "snowScore"], null], ["to-string", ["get", "snowScore"]], ["get", "headlineRating"]];
      }
    })();
    // Blank the on-marker readout for off-season resorts — a neutral dot with no
    // number reads as "closed for the season", not "0 inches".
    return ["case", ["get", "offSeason"], "", forMetric];
  }, [metric]);

  // ── Metric-dependent marker fill + on-marker text color ─────────
  // Off-season always wins (neutral bark). In the verdict mode the fill is the
  // headline rating's color (the Snow Score's tier, or the conditions rating's
  // for a resort without a score); in a metric mode it's the sequential ramp
  // (null → no-data cream). The on-marker number's color tracks fill lightness
  // so it stays legible at both ends of the ramp.
  const circleColorExpr = useMemo(() => {
    const ratingColor = [
      "match", ["get", "headlineRating"],
      "great", "#3c5a3a", "good", "#5a753c", "fair", "#e2a740", "poor", "#a93f20",
      PC_BARK,
    ];
    const byMetric =
      metric === "headline"
        ? ratingColor
        : [
            "case",
            ["==", ["get", metric], null], RAMP_NODATA,
            [
              "interpolate", ["linear"], ["to-number", ["get", metric], 0],
              0, RAMP_LIGHT,
              METRIC_RAMP[metric].max, RAMP_DARK,
            ],
          ];
    return ["case", ["get", "offSeason"], OFF_SEASON_COLOR, byMetric];
  }, [metric]);

  const markerTextColorExpr = useMemo(() => {
    if (metric === "headline") {
      return ["match", ["get", "headlineRating"], "fair", "#2a1f14", "#faf4e6"];
    }
    return [
      "case",
      ["==", ["get", metric], null], "#2a1f14", // no-data (light) → ink
      ["step", ["to-number", ["get", metric], 0], "#2a1f14", METRIC_RAMP[metric].mid, "#faf4e6"],
    ];
  }, [metric]);

  // ── Interaction handlers ────────────────────────────────────────

  // Hover is throttled: onMouseMove fires on every native mousemove (every
  // pixel), and each call re-renders hover-highlight state across every grid
  // card. Diff against the last-emitted slug and coalesce to one rAF tick so
  // we only notify the parent when the hovered marker actually changes.
  const lastHoverRef = useRef<string | null>(null);
  const hoverRafRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (hoverRafRef.current) cancelAnimationFrame(hoverRafRef.current);
    },
    [],
  );

  const cancelPendingHover = useCallback(() => {
    if (hoverRafRef.current) {
      cancelAnimationFrame(hoverRafRef.current);
      hoverRafRef.current = null;
    }
  }, []);

  const onMouseEnter = useCallback(() => setCursor("pointer"), []);
  const onMouseLeave = useCallback(() => {
    setCursor("grab");
    // Cancel any queued hover so a stale slug can't re-highlight a marker the
    // pointer has already left the map from.
    cancelPendingHover();
    lastHoverRef.current = null;
    onResortHover?.(null);
  }, [onResortHover, cancelPendingHover]);

  const onMouseMove = useCallback(
    (e: MapLayerMouseEvent) => {
      const slug = e.features?.[0]?.properties?.slug as string | undefined;
      // Moved onto empty map space — drop any pending hover and clear.
      if (!slug) {
        if (lastHoverRef.current !== null) {
          cancelPendingHover();
          lastHoverRef.current = null;
          onResortHover?.(null);
        }
        return;
      }
      if (slug === lastHoverRef.current) return;
      lastHoverRef.current = slug;
      cancelPendingHover();
      hoverRafRef.current = requestAnimationFrame(() => onResortHover?.(slug));
    },
    [onResortHover, cancelPendingHover],
  );

  const onClick = useCallback(
    (e: MapLayerMouseEvent) => {
      if (!e.features || e.features.length === 0) {
        setSelectedSlug(null);
        return;
      }

      const feature = e.features[0];

      // Handle cluster click — zoom into cluster
      if (feature.properties?.cluster) {
        const clusterId = feature.properties.cluster_id as number;
        const map = mapRef.current;
        if (!map) return;

        const source = map.getSource("resorts") as maplibregl.GeoJSONSource | undefined;
        if (!source) return;
        source
          .getClusterExpansionZoom(clusterId)
          .then((zoom: number) => {
            if (!mountedRef.current || mapRef.current !== map) return;
            const coords = (feature.geometry as GeoJSON.Point).coordinates;
            map.flyTo({
              center: [coords[0], coords[1]],
              zoom,
              duration: 800,
            });
          })
          .catch(() => {});
        return;
      }

      // Handle resort marker click — SELECT only, never navigate. On desktop
      // this drives the in-map popup; on mobile the parent shows a sheet via
      // onResortSelect. Navigation is deferred to the "View resort" action.
      const slug = feature.properties?.slug as string;
      if (!slug) return;

      setSelectedSlug(slug);
      onResortSelect?.(slug);

      const coords = (feature.geometry as GeoJSON.Point).coordinates;
      mapRef.current?.flyTo({
        center: [coords[0], coords[1]],
        zoom: Math.max(mapRef.current?.getZoom() ?? 6, 10),
        duration: 1200,
      });
    },
    [onResortSelect],
  );

  const handlePopupClose = useCallback(() => setSelectedSlug(null), []);

  const handleViewResort = useCallback(
    (slug: string) => {
      if (onViewResort) {
        onViewResort(slug);
      } else {
        window.location.href = `/resorts/${slug}`;
      }
    },
    [onViewResort],
  );

  // MapLibre reports a failed WebGL context creation through the map's `error`
  // event. Surface only WebGL-shaped failures to the parent; everything else
  // (tile 404s, style hiccups) is non-fatal and stays a console warning.
  const handleMapError = useCallback(
    (e: { error?: Error }) => {
      const message = e?.error?.message ?? "";
      if (/webgl/i.test(message)) {
        onWebGLError?.();
      } else if (process.env.NODE_ENV !== "production") {
        console.warn("[MapView] map error:", message || e);
      }
    },
    [onWebGLError],
  );

  // ── Render ──────────────────────────────────────────────────────

  return (
    <div className={`relative w-full h-full ${className}`}>
      <Map
        ref={mapRef}
        {...viewState}
        onMove={(e: ViewStateChangeEvent) => setViewState(e.viewState)}
        mapLib={maplibregl}
        mapStyle={mapStyle}
        cursor={cursor}
        interactiveLayerIds={["resort-markers-hit", "resort-markers", "clusters"]}
        onMouseEnter={onMouseEnter}
        onMouseLeave={onMouseLeave}
        onMouseMove={onMouseMove}
        onClick={onClick}
        onError={handleMapError}
        attributionControl={{}}
        /* Sidebar map lives inside a scrollable page — require a modifier /
           two-finger gesture to pan/zoom so it doesn't hijack page scroll.
           NOTE: cooperativeGestures is honored only at map construction, so we
           must NOT reuseMaps — a recycled instance would carry the previous
           variant's gesture setting across the /↔/map route change (react-map-gl
           pools maps globally without keying on props), silently defeating this. */
        cooperativeGestures={variant === "sidebar"}
      >
        {/* Navigation controls */}
        <NavigationControl position="top-right" showCompass visualizePitch />
        {/* "Where near me" on both surfaces — the sidebar map used to lack it. */}
        <GeolocateControl position="top-right" />
        <ScaleControl position="bottom-left" />
        <MapLegend metric={metric} basis={basis} unscoredPins={unscoredPins} />

        {/* Resort markers — clustered GeoJSON source */}
        <Source
          id="resorts"
          type="geojson"
          data={geojson}
          cluster={true}
          clusterMaxZoom={10}
          clusterRadius={50}
          /* Aggregate a per-rating count into each cluster so the bubble can
             show the dominant verdict of the region, not just a headcount. The
             rating counted is the headline one (the Snow Score's word, or the
             conditions rating for a resort without a score), in every metric
             mode; the legend's cluster key names it. */
          clusterProperties={{
            great: ["+", ["case", ["all", ["!", ["get", "offSeason"]], ["==", ["get", "headlineRating"], "great"]], 1, 0]],
            good: ["+", ["case", ["all", ["!", ["get", "offSeason"]], ["==", ["get", "headlineRating"], "good"]], 1, 0]],
            fair: ["+", ["case", ["all", ["!", ["get", "offSeason"]], ["==", ["get", "headlineRating"], "fair"]], 1, 0]],
            poor: ["+", ["case", ["all", ["!", ["get", "offSeason"]], ["==", ["get", "headlineRating"], "poor"]], 1, 0]],
          }}
        >
          {/* Cluster circles — filled with the DOMINANT rating's color
             (ties break toward the better rating), cream stroke for stamp feel. */}
          <Layer
            id="clusters"
            type="circle"
            filter={["has", "point_count"]}
            paint={{
              "circle-radius": [
                "interpolate", ["linear"], ["get", "point_count"],
                2, 18,
                10, 24,
                50, 32,
              ],
              "circle-color": [
                "let",
                "g", ["to-number", ["get", "great"], 0],
                "o", ["to-number", ["get", "good"], 0],
                "f", ["to-number", ["get", "fair"], 0],
                "p", ["to-number", ["get", "poor"], 0],
                [
                  "case",
                  ["all",
                    ["==", ["var", "g"], 0],
                    ["==", ["var", "o"], 0],
                    ["==", ["var", "f"], 0],
                    ["==", ["var", "p"], 0]], PC_BARK,            /* all off-season → neutral bark */
                  ["all",
                    [">=", ["var", "g"], ["var", "o"]],
                    [">=", ["var", "g"], ["var", "f"]],
                    [">=", ["var", "g"], ["var", "p"]]], "#3c5a3a",  /* great → forest */
                  ["all",
                    [">=", ["var", "o"], ["var", "f"]],
                    [">=", ["var", "o"], ["var", "p"]]], "#5a753c",  /* good → moss */
                  [">=", ["var", "f"], ["var", "p"]], "#e2a740",     /* fair → mustard */
                  "#a93f20",                                          /* poor → alpen-dk */
                ],
              ],
              "circle-stroke-width": 2,
              "circle-stroke-color": "#faf4e6",    /* pc-cream-50 */
            }}
          />

          {/* Cluster count labels — ink on a mustard (fair-dominant) bubble for
             contrast, cream otherwise. Mirrors the circle-color case order so
             the text tone always matches the resolved dominant background. */}
          <Layer
            id="cluster-count"
            type="symbol"
            filter={["has", "point_count"]}
            layout={{
              "text-field": ["get", "point_count_abbreviated"],
              "text-size": 12,
              "text-font": ["Noto Sans Bold"],
            }}
            paint={{
              "text-color": [
                "let",
                "g", ["to-number", ["get", "great"], 0],
                "o", ["to-number", ["get", "good"], 0],
                "f", ["to-number", ["get", "fair"], 0],
                "p", ["to-number", ["get", "poor"], 0],
                [
                  "case",
                  ["all",
                    ["==", ["var", "g"], 0],
                    ["==", ["var", "o"], 0],
                    ["==", ["var", "f"], 0],
                    ["==", ["var", "p"], 0]], "#faf4e6",           /* all off-season → cream */
                  ["all",
                    [">=", ["var", "g"], ["var", "o"]],
                    [">=", ["var", "g"], ["var", "f"]],
                    [">=", ["var", "g"], ["var", "p"]]], "#faf4e6",  /* great → cream */
                  ["all",
                    [">=", ["var", "o"], ["var", "f"]],
                    [">=", ["var", "o"], ["var", "p"]]], "#faf4e6",  /* good → cream */
                  [">=", ["var", "f"], ["var", "p"]], "#2a1f14",     /* fair → ink */
                  "#faf4e6",                                          /* poor → cream */
                ],
              ],
            }}
          />

          {/* Invisible hit area layer for mobile tap targets (44px) */}
          <Layer
            id="resort-markers-hit"
            type="circle"
            filter={["!", ["has", "point_count"]]}
            paint={{
              "circle-radius": 22,
              "circle-opacity": 0,
              "circle-stroke-opacity": 0,
            }}
          />

          {/* Visible resort markers — earth palette, ink stroke */}
          <Layer
            id="resort-markers"
            type="circle"
            filter={["!", ["has", "point_count"]]}
            paint={{
              "circle-radius": [
                "case",
                ["==", ["get", "slug"], hoveredSlug ?? ""],
                16,
                14,
              ],
              /* Off-season → neutral bark; verdict mode → rating color;
                 metric mode → sequential ramp. See circleColorExpr. */
              "circle-color": circleColorExpr as maplibregl.ExpressionSpecification,
              /* The ink stroke is a REQUIRED accessibility layer, not just a
                 stamp-feel flourish: "fair" (mustard #e2a740) is only 1.74:1
                 on cream and "good" (moss) is a marginal 3.17:1 — both fail /
                 barely pass WCAG 1.4.11 (3:1 non-text) on fill alone. The 2px
                 ink outline is what carries the contrast. Do not drop it. */
              "circle-stroke-width": [
                "case",
                ["==", ["get", "slug"], hoveredSlug ?? ""],
                2.5,
                2,
              ],
              "circle-stroke-color": "#2a1f14",    /* pc-ink — always ink for stamp feel + a11y contrast */
              "circle-opacity": 0.95,
            }}
          />

          {/* Metric value text centered on markers */}
          <Layer
            id="resort-marker-text"
            type="symbol"
            filter={["!", ["has", "point_count"]]}
            layout={{
              "text-field": textFieldExpr as maplibregl.ExpressionSpecification,
              "text-size": 10,
              "text-allow-overlap": true,
              "text-ignore-placement": true,
              "text-font": ["Noto Sans Bold"],
            }}
            paint={{
              /* Ink on light fills (mustard / low ramp / no-data), cream on
                 dark fills — see markerTextColorExpr. */
              "text-color": markerTextColorExpr as maplibregl.ExpressionSpecification,
            }}
          />

          {/* Data labels above markers at higher zoom — metric-driven */}
          <Layer
            id="resort-labels"
            type="symbol"
            filter={["!", ["has", "point_count"]]}
            minzoom={6}
            layout={{
              "text-field": textFieldExpr as maplibregl.ExpressionSpecification,
              "text-size": 11,
              "text-offset": [0, -2.2],
              "text-anchor": "bottom",
              "text-allow-overlap": false,
              "text-font": ["Noto Sans Bold"],
            }}
            paint={{
              "text-color": "#2a1f14",             /* pc-ink */
              "text-halo-color": "#faf4e6",        /* pc-cream-50 halo */
              "text-halo-width": 1.5,
            }}
          />

          {/* Resort name labels at high zoom — unclustered only */}
          <Layer
            id="resort-name-labels"
            type="symbol"
            filter={["!", ["has", "point_count"]]}
            minzoom={8}
            layout={{
              "text-field": ["get", "name"],
              "text-size": 12,
              "text-offset": [0, 1.2],
              "text-anchor": "top",
              "text-allow-overlap": false,
              "text-max-width": 10,
              "text-font": ["Noto Sans Regular"],
            }}
            paint={{
              "text-color": PC_BARK_DK,
              "text-halo-color": "#faf4e6",        /* pc-cream-50 halo */
              "text-halo-width": 1.25,
            }}
          />
        </Source>

        {/* Weather radar overlay — inserted BELOW the resort markers
            (beforeId) so condition dots stay the figure and radar is the
            background context, per standard weather-map layering. */}
        {weatherLayer === "radar" && radarFrames.length > 0 && (
          <MapWeatherOverlay
            frames={radarFrames}
            activeIndex={safeRadarIdx}
            beforeId="clusters"
          />
        )}

        {/* GOES-East satellite (NASA GIBS, "default" = newest 10-min frame).
            Full imagery, so a bit more opaque than radar; still below the
            condition markers. Tiles outside the GOES-East disk 404 → skipped. */}
        {weatherLayer === "satellite" && (
          <Source
            id="satellite-goes"
            type="raster"
            tiles={[SATELLITE_TILE_URL]}
            tileSize={256}
            maxzoom={SATELLITE_MAX_ZOOM}
            attribution={SATELLITE_ATTRIBUTION}
          >
            <Layer
              id="satellite-goes-layer"
              type="raster"
              beforeId="clusters"
              paint={{ "raster-opacity": 0.7, "raster-fade-duration": 300 }}
            />
          </Source>
        )}

        {/* Selected resort popup — desktop only (mobile gets the parent's
            bottom sheet; see isDesktop note above). */}
        {isDesktop && selectedResort && (
          <Popup
            longitude={selectedResort.lng}
            latitude={selectedResort.lat}
            onClose={handlePopupClose}
            closeButton={true}
            closeOnClick={false}
            /* No fixed anchor: a fixed "bottom" disables MapLibre's collision
               repositioning, so the (now-taller) card clipped at the container
               top for northern markers. Auto-anchor flips it below when there
               is no room above. */
            offset={16}
            maxWidth="320px"
            className="peakcam-maplibre-popup"
          >
            <MapPopupCard
              resort={selectedResort}
              headlineScores={headlineScores}
              onViewResort={handleViewResort}
            />
          </Popup>
        )}
      </Map>

      {/* Custom controls overlay */}
      <MapControls
        metric={metric}
        onMetricChange={setMetric}
        basis={basis}
        weatherLayer={weatherLayer}
        onWeatherLayerChange={(layer) => {
          setWeatherLayer(layer);
          setRadarPlaying(false);
        }}
        radarAvailable={radarFrames.length > 0}
        radarScrubber={
          weatherLayer === "radar" && radarFrames.length > 1
            ? {
                count: radarFrames.length,
                index: safeRadarIdx,
                playing: radarPlaying,
                label: radarLabel,
                onScrub: (i) => {
                  setRadarPlaying(false);
                  setRadarIdx(i);
                },
                onTogglePlay: () => setRadarPlaying((v) => !v),
              }
            : null
        }
        inSeasonOnly={inSeasonOnly}
        onToggleInSeason={() => setInSeasonOnly((v) => !v)}
        variant={variant}
      />
    </div>
  );
}
