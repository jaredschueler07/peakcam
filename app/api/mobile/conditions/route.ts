// Ported from lib/user-conditions/public-reports.ts. Keep the existing server-side
// reader off both mobile clients and distinguish an outage from a quiet resort.
import { withFetchRetry, withFetchTimeout, SUPABASE_FETCH_TIMEOUT_MS } from "@/lib/supabase";
import { reportClient } from "@/lib/user-conditions/report-server";
import { conditionsResponse, liveColumns, reportColumns } from "./conditions";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return conditionsResponse(request, async id => {
    const db = reportClient(withFetchRetry(withFetchTimeout(fetch, SUPABASE_FETCH_TIMEOUT_MS)));
    if (!db) return null;
    const [live, reports] = await Promise.all([
      db.from("resort_conditions_live").select(liveColumns).eq("resort_id", id).maybeSingle(),
      db.from("public_user_conditions").select(reportColumns).eq("resort_id", id)
        .order("created_at", { ascending: false }).limit(10),
    ]);
    if (live.error || reports.error || !reports.data) return null;
    return { live: live.data, reports: reports.data };
  });
}
