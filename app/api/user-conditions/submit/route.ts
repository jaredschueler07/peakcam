// ─────────────────────────────────────────────────────────────
// POST /api/user-conditions/submit
// Accepts a rich conditions report from an authenticated user.
// Runs profanity check and sets is_flagged accordingly.
// ─────────────────────────────────────────────────────────────

import { NextResponse, type NextRequest } from "next/server";
import { createSupabaseServerClient } from "@/lib/supabase-server";
import { containsProfanity } from "@/lib/profanity";
import { reportClient, unavailable } from "@/lib/user-conditions/report-server";
import type { UserSnowQuality, UserVisibility, UserWind, UserTrailConditions } from "@/lib/types";

const SNOW_QUALITY_VALUES: UserSnowQuality[] = ["powder", "packed", "crud", "ice", "spring"];
const VISIBILITY_VALUES: UserVisibility[] = ["clear", "foggy", "whiteout"];
const WIND_VALUES: UserWind[] = ["calm", "breezy", "gusty", "high"];
const TRAIL_CONDITIONS_VALUES: UserTrailConditions[] = ["groomed", "ungroomed", "moguls", "variable"];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(request: NextRequest) {
  // 1. Parse body
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  if (!body || typeof body !== "object") return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  const { resort_id, snow_quality, visibility, wind, trail_conditions, notes } = body as {
    resort_id: unknown;
    snow_quality: unknown;
    visibility: unknown;
    wind: unknown;
    trail_conditions: unknown;
    notes: unknown;
  };

  // 2. Validate required fields
  if (typeof resort_id !== "string" || !UUID_RE.test(resort_id)) {
    return NextResponse.json({ error: "resort_id must be a valid UUID" }, { status: 400 });
  }
  if (!SNOW_QUALITY_VALUES.includes(snow_quality as UserSnowQuality)) {
    return NextResponse.json({ error: "Invalid snow_quality" }, { status: 400 });
  }
  if (!VISIBILITY_VALUES.includes(visibility as UserVisibility)) {
    return NextResponse.json({ error: "Invalid visibility" }, { status: 400 });
  }
  if (!WIND_VALUES.includes(wind as UserWind)) {
    return NextResponse.json({ error: "Invalid wind" }, { status: 400 });
  }
  if (!TRAIL_CONDITIONS_VALUES.includes(trail_conditions as UserTrailConditions)) {
    return NextResponse.json({ error: "Invalid trail_conditions" }, { status: 400 });
  }
  if (notes !== undefined && notes !== null && typeof notes !== "string") {
    return NextResponse.json({ error: "notes must be a string" }, { status: 400 });
  }

  const notesText = typeof notes === "string" ? notes.slice(0, 500) : null;

  // 3. Verify auth
  const supabase = await createSupabaseServerClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();

  if (authError || !user) {
    return NextResponse.json({ error: "Authentication required" }, { status: 401 });
  }

  // Admission includes flagged reports. Never retry with a less privileged
  // client or bypass the transaction if the database is unavailable.
  const writer = reportClient();
  if (!writer) return unavailable();
  const isFlagged = notesText ? containsProfanity(notesText) : false;
  const { data, error } = await writer.rpc("record_user_condition", {
    p_resort: resort_id, p_user: user.id, p_snow: snow_quality,
    p_visibility: visibility, p_wind: wind, p_trail: trail_conditions,
    p_notes: notesText, p_flagged: isFlagged,
  });
  if (error || typeof data !== "boolean") return unavailable();
  if (!data) {
    return NextResponse.json(
      { error: "You already submitted a report here recently. Try again in an hour." },
      { status: 429 }
    );
  }
  return NextResponse.json({ ok: true, flagged: isFlagged });
}
