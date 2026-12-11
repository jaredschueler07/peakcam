import { type ReactNode } from "react";
import { type ConditionRating } from "@/lib/types";
import { conditionsOutranks, type HeadlineRating } from "@/lib/headline-rating";
import { CONDITIONS_LABEL, conditionsTitle, conditionsTodayText, headlineCaption, headlineStatusText, headlineTitle } from "@/lib/rating-labels";

// ── Condition chip (pc-chip) ──────────────────────────────────
// great: forest + cream, good: moss + cream, fair: mustard + ink, poor: alpen-dk + cream
const conditionStyles: Record<ConditionRating, string> = {
  great: "bg-great text-cream-50 border-forest-dk",
  good:  "bg-good text-cream-50 border-forest-dk",
  fair:  "bg-fair text-ink border-bark-dk",
  poor:  "bg-poor text-cream-50 border-bark-dk",
};

const conditionDot: Record<ConditionRating, string> = {
  great: "bg-cream-50",
  good:  "bg-cream-50",
  fair:  "bg-ink",
  poor:  "bg-cream-50",
};

interface ConditionBadgeProps {
  rating: ConditionRating;
  label: string;
  size?: "sm" | "md";
  /**
   * Print the word alone. Only where a column header, a `<dt>` or a caption
   * beside the badge already says "Conditions"; everywhere else the badge
   * names its system ("Conditions: Fair"), because the Snow Score uses the
   * same four words in the same colours (lib/rating-labels.ts). A file that
   * passes this is listed in tests/rating-badges.test.ts with its header.
   */
  bare?: boolean;
}

export function ConditionBadge({ rating, label, size = "md", bare = false }: ConditionBadgeProps) {
  return (
    <span
      data-testid="condition-badge"
      data-rating={rating}
      title={conditionsTitle(rating)}
      className={`inline-flex items-center gap-1.5 rounded-full whitespace-nowrap
        font-bold tracking-[0.08em] uppercase
        border
        ${size === "sm" ? "px-2 py-0.5 text-[10.5px]" : "px-2.5 py-1 text-[11.5px]"}
        ${conditionStyles[rating]}`}
    >
      <span aria-hidden="true" className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${conditionDot[rating]}`} />
      {bare ? label : `${CONDITIONS_LABEL}: ${label}`}
    </span>
  );
}

// ── Headline verdict (lib/headline-rating.ts) ─────────────────
// The one verdict a surface shows for a resort: its Snow Score, or the
// conditions rating for a resort with no usable score. Same four fills as
// ConditionBadge; the caption says which system the word came from.

interface HeadlineChipProps {
  headline: HeadlineRating;
  /** The resort's conditions rating: the secondary fact in a score chip's tooltip. */
  conditionsRating?: string | null;
}

/**
 * The verdict chip: "72 GOOD" for a Snow Score, "FAIR" for the conditions
 * fallback. It does not name its system. Use HeadlineBadge, or put it beside
 * headlineCaption() or under a header that says which rating it is
 * (tests/rating-badges.test.ts fails a file that renders it with neither).
 */
export function HeadlineChip({ headline, conditionsRating }: HeadlineChipProps) {
  const word = headline.rating.toUpperCase();
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border-[1.5px] px-2.5 py-1 text-[11px] font-bold uppercase tracking-[0.08em] whitespace-nowrap ${conditionStyles[headline.rating]}`}
      title={headlineTitle(headline, conditionsRating)}
    >
      {headline.kind === "score" ? <span className="font-display text-[15px] leading-none tabular-nums">{headline.score}</span> : null}
      {/* The space is for a screen reader and a copy: "72 GOOD", not "72GOOD". The flex gap sets the distance on screen. */}
      {headline.kind === "score" ? ` ${word}` : word}
    </span>
  );
}

interface HeadlineBadgeProps {
  headline: HeadlineRating;
  /** Which edge the caption and the chip line up on. */
  align?: "start" | "end";
  /**
   * The resort's conditions rating. It goes in a score chip's tooltip, and it
   * gets its own line under the chip when it is great or good and ranks above
   * the score's word (conditionsOutranks). Leave it out off-season.
   */
  conditionsRating?: string | null;
  /** Makes the caption and the chip one link with a 44px target, e.g. "#snow-score". Never inside another link. */
  href?: string;
}

/**
 * Caption above chip: the whole verdict, labelled. The one place that prints
 *  - the status the score counted, under the system's name: the caption reads
 *    "Snow Score · Pre-season" (headlineCaptionWithStatus gives the same text
 *    to a surface that cannot use this component);
 *  - "Conditions today: Great" under the chip on a storm morning, when the
 *    week-scale score has not caught up with today's snow report.
 */
export function HeadlineBadge({ headline, align = "end", conditionsRating, href }: HeadlineBadgeProps) {
  const edge = align === "end" ? "items-end" : "items-start";
  const text = align === "end" ? "text-right" : "text-left";
  const status = headline.kind === "score" ? headline.status : null;
  const outranks = conditionsOutranks(headline, conditionsRating);
  const linked = href ? " group-hover/verdict:underline" : "";
  const caption = status ? (
    // Two short lines, so the badge stays as narrow as its chip in a map popup
    // ("Snow Score · Closed for the season" on one line is wider than the card
    // leaves). The separator is there for a screen reader and a copy.
    <span className={`pc-eyebrow flex flex-col ${edge} leading-tight${linked}`} style={{ fontSize: 9.5 }}>
      <span className="whitespace-nowrap">{headlineCaption(headline.kind)}</span>
      <span className="sr-only"> · </span>
      <span className={`max-w-[7rem] text-balance ${text}`}>{headlineStatusText(status)}</span>
    </span>
  ) : (
    <span className={`pc-eyebrow whitespace-nowrap${linked}`} style={{ fontSize: 9.5 }}>
      {headlineCaption(headline.kind)}
    </span>
  );
  const chip = <HeadlineChip headline={headline} conditionsRating={conditionsRating} />;
  return (
    <div className={`flex shrink-0 flex-col ${edge} gap-1`} data-rating-system={headline.kind}>
      {href ? (
        <a href={href} className={`group/verdict inline-flex min-h-11 min-w-11 flex-col justify-center ${edge} gap-1`}>
          {caption}
          {chip}
        </a>
      ) : (
        <>
          {caption}
          {chip}
        </>
      )}
      {outranks ? (
        // Beside a name (align "end") it wraps under the chip instead of widening the badge: a 20px "Schweitzer" needs the room.
        <span className={`${align === "end" ? "max-w-[7rem] text-balance" : "max-w-[8.5rem]"} text-[11px] font-medium leading-tight text-bark ${text}`} data-testid="conditions-today">
          {conditionsTodayText(outranks)}
        </span>
      ) : null}
    </div>
  );
}

// ── Generic state chip (pc-chip--state) ───────────────────────
// Ink bg, cream text, mono font, uppercase
interface StateBadgeProps {
  children: ReactNode;
  className?: string;
}

export function StateBadge({ children, className = "" }: StateBadgeProps) {
  return (
    <span
      className={`inline-block text-[10.5px] font-bold px-2 py-0.5
        rounded-full bg-ink text-cream-50 font-mono uppercase
        tracking-[0.1em]
        ${className}`}
    >
      {children}
    </span>
  );
}

// ── Embed type pill ───────────────────────────────────────────
type EmbedType = "youtube" | "iframe" | "link";

const embedLabel: Record<EmbedType, string> = {
  youtube: "▶ YouTube",
  iframe:  "⊞ Embed",
  link:    "↗ Link",
};

export function EmbedTypePill({ type }: { type: EmbedType }) {
  return (
    <span className="absolute bottom-2 right-2 bg-ink/80 backdrop-blur-sm
      text-cream-50 text-[10px] font-bold px-2 py-0.5 rounded-full
      uppercase tracking-wider">
      {embedLabel[type]}
    </span>
  );
}
