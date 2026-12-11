// ─────────────────────────────────────────────────────────────
// Today's Snow Scores for the headline verdict: the one read every page uses.
//
// Server side only. A page calls loadHeadlineScores() and passes the light
// index to its client component; lib/headline-rating.ts turns each entry into
// the resort's verdict. The converters live in lib/headline-score-rows.ts
// and are re-exported here.
//
// This file imports lib/supabase.ts, which throws at import without its env
// vars. A pure module (lib/public-api/serialize.ts, anything a client
// component can reach) takes the converters from lib/headline-score-rows.ts
// instead.
// ─────────────────────────────────────────────────────────────

import type { HeadlineScoreIndex } from "@/lib/headline-rating";
import { toHeadlineScoreIndex } from "@/lib/headline-score-rows";
import { getLatestScoresIndex } from "@/lib/supabase";
import type { ResortScoreRow } from "@/lib/types";

export { toHeadlineScore, toHeadlineScoreIndex } from "@/lib/headline-score-rows";

type ScoreIndexReader = () => Promise<Readonly<Record<string, ResortScoreRow>> | null | undefined>;

/**
 * Today's light scores for every resort, keyed by resort id. Fails soft: when
 * the index cannot be read the page still renders, with every verdict on the
 * labelled conditions-rating fallback, and the failure is logged.
 *
 * The read is getLatestScoresIndex(): the newest row per resort at most 3 days
 * old, cached for 15 minutes. A page that calls this therefore revalidates
 * every 900 s, whatever its own `revalidate` says. `read` is for tests, and for
 * the resort page, which needs the raw rows too and shares one read.
 */
export async function loadHeadlineScores(read: ScoreIndexReader = getLatestScoresIndex): Promise<HeadlineScoreIndex> {
  try {
    return toHeadlineScoreIndex(await read());
  } catch (error) {
    console.error("[PeakCam] Snow Score index unreadable; verdicts fall back to the conditions rating:", error instanceof Error ? error.message : error);
    return {};
  }
}
