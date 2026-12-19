// app/api/cam-reports/submit/route.ts
//
// POST /api/cam-reports/submit
// Admission and notification deduplication run in one database transaction.

import { NextResponse, type NextRequest } from "next/server";
import { reportClient, reportIdentity, unavailable } from "@/lib/user-conditions/report-server";
import { parseCamReportBody } from "@/lib/cam-reports/validate";
import { sendCamReportEmail } from "@/lib/cam-reports/email";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  // 1. Parse body
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  // 2. Validate shape
  const parsed = parseCamReportBody(raw);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }
  const { cam_id, reason, resort_link_dead, suggested_url } = parsed.value;

  const identity = reportIdentity(req);
  const supabase = reportClient();
  if (!identity || !supabase) return unavailable();

  // 3. Verify cam exists and fetch context for the email
  const { data: cam, error: camErr } = await supabase
    .from("cams")
    .select("id, name, embed_type, embed_url, youtube_id, resort_id")
    .eq("id", cam_id)
    .single();

  if (camErr || !cam) {
    return NextResponse.json({ error: "Cam not found" }, { status: 404 });
  }

  const { data: resort, error: resortErr } = await supabase
    .from("resorts")
    .select("name, state")
    .eq("id", cam.resort_id)
    .single();

  if (resortErr || !resort) {
    return NextResponse.json({ error: "Resort not found" }, { status: 404 });
  }

  const { data: inserted, error } = await supabase.rpc("record_cam_report", {
    ...identity.keys, p_cam: cam_id, p_reason: reason, p_resort_link_dead: resort_link_dead,
    p_suggested_url: suggested_url, p_agent: req.headers.get("user-agent")?.slice(0, 500) || null,
  });
  if (error || !inserted) return unavailable();
  if (inserted.limited === true) {
    return NextResponse.json({ error: "Already reported recently" }, { status: 429 });
  }
  if (!inserted.id || !inserted.created_at) return unavailable();
  if (inserted.notify !== true) return identity.success(201);
  const since24h = new Date(Date.now() - 24 * 3600_000).toISOString();

  // Counts for email context — fire-and-forget, don't block client
  (async () => {
    try {
      const since7d = new Date(Date.now() - 7 * 24 * 3600_000).toISOString();
      const [{ count: n24 }, { count: n7d }] = await Promise.all([
        supabase
          .from("cam_reports")
          .select("id", { count: "exact", head: true })
          .eq("cam_id", cam_id)
          .gte("created_at", since24h)
          .neq("id", inserted.id),
        supabase
          .from("cam_reports")
          .select("id", { count: "exact", head: true })
          .eq("cam_id", cam_id)
          .gte("created_at", since7d),
      ]);

      await sendCamReportEmail({
        reportId: inserted.id,
        createdAt: inserted.created_at,
        reason,
        resort_link_dead,
        suggested_url,
        cam: {
          id: cam.id,
          name: cam.name,
          embed_type: cam.embed_type,
          embed_url: cam.embed_url,
          youtube_id: cam.youtube_id,
        },
        resort: { name: resort.name, state: resort.state },
        priorReportsIn24h: n24 ?? 0,
        priorReportsIn7d: n7d ?? 1,
      });
    } catch (err) {
      console.error("[cam-reports] post-insert email/context failed:", err);
    }
  })();

  return identity.success(201);
}
