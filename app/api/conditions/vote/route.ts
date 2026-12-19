import { NextRequest, NextResponse } from "next/server";
import { reportClient, reportIdentity, unavailable } from "@/lib/user-conditions/report-server";
import type { SnowQuality, ComfortLevel } from "@/lib/types";

const VALID_SNOW: SnowQuality[] = ["powder", "packed", "crud", "ice", "spring"];
const VALID_COMFORT: ComfortLevel[] = ["warm", "perfect", "cold", "freezing"];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => null);

  if (!body || typeof body !== "object") {
    return NextResponse.json(
      { error: "Missing resort_id" },
      { status: 400 }
    );
  }

  const { resort_id, snow_quality, comfort, comment } = body as Record<string, unknown>;

  if (typeof resort_id !== "string" || !UUID_RE.test(resort_id)) {
    return NextResponse.json({ error: "resort_id must be a valid UUID" }, { status: 400 });
  }
  // Validate enum values (reject non-null empty strings / non-strings too).
  if (snow_quality != null && (typeof snow_quality !== "string" || !VALID_SNOW.includes(snow_quality as SnowQuality))) {
    return NextResponse.json({ error: "Invalid snow_quality value" }, { status: 400 });
  }
  if (comfort != null && (typeof comfort !== "string" || !VALID_COMFORT.includes(comfort as ComfortLevel))) {
    return NextResponse.json({ error: "Invalid comfort value" }, { status: 400 });
  }
  if (snow_quality == null && comfort == null) {
    return NextResponse.json({ error: "At least one of snow_quality or comfort is required" }, { status: 400 });
  }
  if (comment != null && (typeof comment !== "string" || comment.length > 280)) {
    return NextResponse.json({ error: "Invalid comment" }, { status: 400 });
  }

  const identity = reportIdentity(request);
  const db = reportClient();
  if (!identity || !db) return unavailable();
  const { data, error } = await db.rpc("record_condition_vote", {
    ...identity.keys, p_resort: resort_id, p_snow: snow_quality ?? null,
    p_comfort: comfort ?? null, p_comment: comment ?? null,
  });
  if (error || typeof data !== "boolean") return unavailable();
  if (!data) return NextResponse.json({ error: "Please try again in an hour." }, { status: 429 });
  return identity.success(200);
}
