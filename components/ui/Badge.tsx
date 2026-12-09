import { type ReactNode } from "react";
import { type ConditionRating } from "@/lib/types";
import { CONDITIONS_LABEL, conditionsTitle } from "@/lib/rating-labels";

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
