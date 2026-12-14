import { NextRequest, NextResponse } from "next/server";
import { runAlertTrigger } from "@/lib/alerts/trigger";

// The run itself lives in lib/alerts/trigger.ts. 60 s is inside every Vercel
// plan's ceiling; the webhook fan-out's budget there is sized against it.
export const maxDuration = 60;

// Shared handler for both GET (Vercel Cron) and POST (script) invocations.
// Protected by Authorization: Bearer <CRON_SECRET>
async function handleTrigger(request: NextRequest) {
  // Auth check — fail closed when CRON_SECRET is not configured
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    return NextResponse.json({ error: "CRON_SECRET not configured" }, { status: 500 });
  }
  const auth = request.headers.get("authorization");
  if (auth !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const result = await runAlertTrigger();
  return NextResponse.json(result.body, { status: result.status });
}

// GET — Vercel Cron invokes routes via GET
export async function GET(request: NextRequest) {
  return handleTrigger(request);
}

// POST — powder-alert-check.mjs script uses POST
export async function POST(request: NextRequest) {
  return handleTrigger(request);
}
