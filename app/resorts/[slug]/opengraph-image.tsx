import { ImageResponse } from "next/og";
import { getResortBySlug, getLatestArchivedStill, getLatestSnowpackDays } from "@/lib/supabase";
import { withObservedDate } from "@/lib/provenance";
import { resortDepthDisplay, withCurrentSnow } from "@/lib/depth-display";
import { isOffSeason, OFF_SEASON_COLOR, parseConditionsString } from "@/lib/map-utils";
import { headlineRating } from "@/lib/headline-rating";
import { loadHeadlineScores } from "@/lib/headline-scores";
import { formatOpeningDate } from "@/lib/openings";
import { headlineCaption, headlineStatusText } from "@/lib/rating-labels";
import { formatMountainTime, formatOfficialReportTime, isModelEstimate } from "@/lib/quotable";
import type { CamTimelineFrame } from "@/lib/cam-timeline";

export const runtime = "nodejs";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

const COND_COLOR: Record<string, string> = {
  great: "#2ECC8F",
  good: "#60C8FF",
  fair: "#F59E0B",
  poor: "#f87171",
};

export default async function OgImage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;

  const now = new Date();
  let resort = null;
  try {
    const [loaded, days] = await Promise.all([getResortBySlug(slug), getLatestSnowpackDays()]);
    if (loaded) resort = withCurrentSnow(withObservedDate(loaded, days), now);
  } catch {}

  // Still archive (migration 024): the newest archived frame for the resort
  // becomes the card background. Fails soft to the drawn design: a share card
  // must never 500 because the archive is empty or unreachable.
  let still: CamTimelineFrame | null = null;
  if (resort) {
    try {
      still = await getLatestArchivedStill(resort.id);
    } catch {}
  }

  const offSeason = resort ? isOffSeason(resort.lat, now) : false;
  // The card's one verdict (lib/headline-rating.ts): the resort's Snow Score
  // from the index every page reads, else its conditions rating, each under
  // its own name. loadHeadlineScores() fails soft to an empty index, so an
  // unreadable score table gives the conditions chip, never a 500. Off-season
  // shows neither.
  const headline = resort && !offSeason ? headlineRating(resort, (await loadHeadlineScores())[resort.id]) : null;
  // Social platforms keep this image for days, so a score never goes out
  // without its day: "SNOW SCORE · DEC 9". The status the score counted, when
  // the mountain was not open, has a line of its own, as in HeadlineBadge: on
  // one line it pushes the rest of the row off the card.
  const scoreDay = headline?.kind === "score" ? formatOpeningDate(headline.date) : "";
  const verdictCaption = headline ? [headlineCaption(headline.kind), scoreDay].filter(Boolean).join(" · ") : null;
  const verdictStatus = headline?.kind === "score" && headline.status ? headlineStatusText(headline.status) : null;
  const verdictWord = headline?.rating.toUpperCase() ?? "SNOW REPORT";
  const verdict = headline?.kind === "score" ? `${headline.score} ${verdictWord}` : verdictWord;
  const condColor = resort
    ? offSeason
      ? OFF_SEASON_COLOR
      : ((headline && COND_COLOR[headline.rating]) ?? "#60C8FF")
    : "#60C8FF";
  const snow = resort?.snow_report;
  const depth = resortDepthDisplay(snow, now);
  const official = depth.label === "Resort" ? snow?.official_depth : null;
  // The card is cached by social platforms for days, so it never says "live"
  // or "real-time" about snow: the subtitle names the source of the numbers
  // and dates the report, and a weather-model estimate is marked on each one.
  const est = isModelEstimate(snow?.source) ? " · EST." : "";
  const reportedAt = snow ? formatMountainTime(snow.updated_at) : "";
  const snowSource = official
    ? ` · Resort depth as of ${formatOfficialReportTime(official)}`
    : !snow || resort?.snowReadingsStale
    ? ""
    : ` · ${snow.source === "snotel" ? "SNOTEL station snow report" : isModelEstimate(snow.source) ? "Weather-model snow estimate" : "Snow report"}${reportedAt ? ` · as of ${reportedAt}` : ""}`;

  const { tags, narrative } = parseConditionsString(snow?.conditions);
  const conditionsNarrative = narrative || (tags.length > 0 ? tags.join(" · ") : null);

  return new ImageResponse(
    (
      <div
        style={{
          width: 1200,
          height: 630,
          display: "flex",
          flexDirection: "column",
          background: "linear-gradient(160deg, #060B12 0%, #0E1825 55%, #0D1F35 100%)",
          padding: "52px 64px 48px",
          fontFamily: "Arial, sans-serif",
          color: "#E8F0F8",
          position: "relative",
          overflow: "hidden",
        }}
      >
        {/* Archived cam still as the photo background, darkened so the type
            stays legible; the drawn silhouette below shows when there is none. */}
        {still && (
          <>
            <img
              src={still.url}
              alt=""
              width={1200}
              height={630}
              style={{ position: "absolute", top: 0, left: 0, width: 1200, height: 630, objectFit: "cover" }}
            />
            <div
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                width: 1200,
                height: 630,
                background: "linear-gradient(180deg, rgba(6,11,18,0.55) 0%, rgba(6,11,18,0.35) 45%, rgba(6,11,18,0.88) 100%)",
                display: "flex",
              }}
            />
          </>
        )}

        {/* Mountain silhouette — decorative background layer */}
        <div
          style={{
            position: "absolute",
            bottom: 0,
            left: 0,
            right: 0,
            display: "flex",
          }}
        >
          <svg
            viewBox="0 0 1200 280"
            style={{ width: 1200, height: 280, opacity: 0.07 }}
            xmlns="http://www.w3.org/2000/svg"
          >
            <path
              d="M0,280 L0,200 L120,90 L220,155 L360,35 L480,120 L600,18 L720,100 L840,55 L960,130 L1060,48 L1140,100 L1200,70 L1200,280 Z"
              fill="#60C8FF"
            />
            <path
              d="M0,280 L0,230 L80,170 L180,210 L300,130 L420,185 L540,110 L660,170 L780,125 L900,180 L1020,135 L1120,165 L1200,145 L1200,280 Z"
              fill="#60C8FF"
              opacity="0.5"
            />
          </svg>
        </div>

        {/* Accent glow — top right */}
        <div
          style={{
            position: "absolute",
            top: -80,
            right: -80,
            width: 400,
            height: 400,
            borderRadius: "50%",
            background: "radial-gradient(circle, #60C8FF0A 0%, transparent 70%)",
            display: "flex",
          }}
        />

        {/* Top bar: brand + URL */}
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
          }}
        >
          <div
            style={{
              fontSize: 17,
              color: "#60C8FF",
              letterSpacing: "0.25em",
              fontWeight: 700,
            }}
          >
            PEAKCAM
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
            {still && (
              <div style={{ fontSize: 13, color: "#8AA3BE", letterSpacing: "0.1em", display: "flex" }}>
                CAM STILL · {new Date(still.capturedAt).toISOString().slice(0, 16).replace("T", " ")} UTC
              </div>
            )}
            <div style={{ fontSize: 14, color: still ? "#8AA3BE" : "#2E4A68", letterSpacing: "0.05em", display: "flex" }}>
              peakcam.io
            </div>
          </div>
        </div>

        {/* Main content area */}
        <div
          style={{
            flex: 1,
            display: "flex",
            flexDirection: "column",
            justifyContent: "center",
            marginTop: 20,
          }}
        >
          {resort ? (
            <div style={{ display: "flex", flexDirection: "column" }}>
              {/* State · Region chip */}
              <div
                style={{
                  display: "flex",
                  marginBottom: 18,
                }}
              >
                <div
                  style={{
                    padding: "5px 16px",
                    background: "#1A2840",
                    borderRadius: 4,
                    fontSize: 13,
                    color: "#8AA3BE",
                    letterSpacing: "0.15em",
                    fontWeight: 600,
                    border: "1px solid #243850",
                    display: "flex",
                  }}
                >
                  {resort.state} · {resort.region}
                </div>
              </div>

              {/* Resort name */}
              <div
                style={{
                  fontSize: resort.name.length > 22 ? 58 : resort.name.length > 16 ? 68 : 80,
                  fontWeight: 900,
                  lineHeight: 1.0,
                  letterSpacing: "-0.02em",
                  color: "#E8F0F8",
                  display: "flex",
                }}
              >
                {resort.name}
              </div>

              {/* Cam count subtitle */}
              <div
                style={{
                  fontSize: 20,
                  color: "#4A6480",
                  marginTop: 12,
                  fontWeight: 400,
                  display: "flex",
                }}
              >
                {`${resort.cams.length} webcam${resort.cams.length !== 1 ? "s" : ""}${snowSource}`}
              </div>
            </div>
          ) : (
            <div
              style={{
                fontSize: 80,
                fontWeight: 900,
                color: "#E8F0F8",
                display: "flex",
              }}
            >
              PeakCam
            </div>
          )}
        </div>

        {/* Stats footer row */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 20,
            marginTop: 28,
            paddingTop: 28,
            borderTop: "1px solid #1A2840",
          }}
        >
          {/* The verdict, captioned like the stats beside it: both ratings
              use the same four words (lib/rating-labels.ts), so the caption
              says which one this is. "CONDITIONS: FAIR" inline would add
              126px to a row that is already full for a median-length
              narrative. */}
          <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-start", flexShrink: 0 }}>
            {verdictCaption && (
              <div
                style={{ fontSize: 11, color: "#4A6480", letterSpacing: "0.12em", marginBottom: verdictStatus ? 2 : 5, display: "flex" }}
              >
                {verdictCaption.toUpperCase()}
              </div>
            )}
            {verdictStatus && (
              <div
                style={{ fontSize: 11, color: "#4A6480", letterSpacing: "0.12em", marginBottom: 5, display: "flex" }}
              >
                {verdictStatus.toUpperCase()}
              </div>
            )}
          <div
            style={{
              display: "flex",
              padding: "8px 20px",
              background: condColor + "18",
              border: `1px solid ${condColor}44`,
              borderRadius: 4,
              color: condColor,
              fontSize: 14,
              fontWeight: 700,
              letterSpacing: "0.15em",
            }}
          >
            {resort ? (offSeason ? "OFF-SEASON" : verdict) : "LIVE CAMS"}
          </div>
          </div>

          {/* Base depth */}
          {depth.value != null && (
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                alignItems: "flex-start",
                paddingLeft: 16,
                borderLeft: "1px solid #1A2840",
              }}
            >
              <div
                style={{ fontSize: 11, color: "#4A6480", letterSpacing: "0.12em", display: "flex" }}
              >
                {official ? "BASE · RESORT" : `BASE${est}`}
              </div>
              <div
                style={{ fontSize: 26, fontWeight: 800, color: "#E8F0F8", lineHeight: 1.1, display: "flex" }}
              >
                {depth.formatted.replace("″", '"')}
              </div>
            </div>
          )}

          {/* New snow 24h */}
          {snow?.new_snow_24h != null && snow.new_snow_24h > 0 && (
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                alignItems: "flex-start",
                paddingLeft: 16,
                borderLeft: "1px solid #1A2840",
              }}
            >
              <div
                style={{ fontSize: 11, color: "#4A6480", letterSpacing: "0.12em", display: "flex" }}
              >
                {`NEW 24H${est}`}
              </div>
              <div
                style={{ fontSize: 26, fontWeight: 800, color: "#60C8FF", lineHeight: 1.1, display: "flex" }}
              >
                {snow.new_snow_24h}&quot;
              </div>
            </div>
          )}

          {/* Today's narrative or tags. Captioned "TODAY", not "CONDITIONS":
              beside a column headed "SNOW SCORE" that word would read as the
              conditions rating, and this column is not a rating. It gives
              way: the dated score caption is wider than "CONDITIONS", and a
              long narrative wraps instead of leaving the card. */}
          {conditionsNarrative && (
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                alignItems: "flex-start",
                flexShrink: 1,
                paddingLeft: 16,
                borderLeft: "1px solid #1A2840",
              }}
            >
              <div
                style={{ fontSize: 11, color: "#4A6480", letterSpacing: "0.12em", display: "flex" }}
              >
                TODAY
              </div>
              <div
                style={{ fontSize: 20, fontWeight: 700, color: "#E8F0F8", lineHeight: 1.2, display: "flex" }}
              >
                {conditionsNarrative}
              </div>
            </div>
          )}

          {/* Trails */}
          {snow?.trails_open != null && snow.trails_total != null && (
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                alignItems: "flex-start",
                paddingLeft: 16,
                borderLeft: "1px solid #1A2840",
              }}
            >
              <div
                style={{ fontSize: 11, color: "#4A6480", letterSpacing: "0.12em", display: "flex" }}
              >
                TRAILS
              </div>
              <div
                style={{ fontSize: 26, fontWeight: 800, color: "#E8F0F8", lineHeight: 1.1, display: "flex" }}
              >
                {snow.trails_open}/{snow.trails_total}
              </div>
            </div>
          )}
        </div>
      </div>
    ),
    { width: 1200, height: 630 }
  );
}
