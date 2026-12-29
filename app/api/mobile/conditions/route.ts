// The same anonymous, bounded read works in preview and production. Never
// pass a user session or a privileged server client to this endpoint.
import { supabase } from "@/lib/supabase";
import { conditionsResponse } from "./conditions";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return conditionsResponse(request, async id => {
    const { data, error } = await supabase.rpc("mobile_conditions", { p_resort_id: id }, { get: true });
    if (error) return null;
    if (data === null) return "missing";
    if (typeof data !== "object" || !("live" in data) || !Array.isArray(data.reports)) return null;
    return { live: data.live, reports: data.reports };
  });
}
