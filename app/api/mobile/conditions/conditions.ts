// Ported from lib/user-conditions/public-reports.ts and migration 039.
type Row = Record<string, unknown>;
type Reader = (id: string) => Promise<{ live: Row | null; reports: Row[] } | "missing" | null>;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const liveColumns = "resort_id,top_snow_quality,snow_quality_votes,snow_quality_score,top_comfort,comfort_votes,comfort_score,total_votes_12h";
const reportColumns = "id,resort_id,snow_quality,visibility,wind,trail_conditions,notes,created_at";
const liveFields = liveColumns.split(",");
const reportFields = reportColumns.split(",");

function project(row: Row, fields: string[]) {
  return Object.fromEntries(fields.map(key => {
    const value = row[key];
    if (value != null && typeof value !== "string" && typeof value !== "number") {
      throw new Error("Unexpected public field type");
    }
    return [key, value];
  }));
}

const reply = (body: unknown, status: number) => Response.json(body, {
  status, headers: { "Cache-Control": "no-store" },
});
const unavailable = () => reply({ error: "Reporting is temporarily unavailable." }, 503);

export async function conditionsResponse(request: Request, read: Reader, now: () => number = Date.now) {
  const params = new URL(request.url).searchParams;
  const id = params.get("resort_id")?.toLowerCase();
  if (params.size !== 1 || !id || !uuid.test(id)) {
    return reply({ error: "resort_id must be a valid UUID" }, 400);
  }

  try {
    const result = await read(id);
    if (result === "missing") return reply({ error: "Resort not found." }, 404);
    if (!result || !Array.isArray(result.reports)) return unavailable();
    const live = result.live;
    if (live !== null && (live.resort_id !== id || !Number.isSafeInteger(live.total_votes_12h))) {
      return unavailable();
    }
    const time = now();
    const seen = new Set<string>();
    const reports = result.reports
      .filter(row => {
        if (row.resort_id !== id || (row.is_flagged !== undefined && row.is_flagged !== false)) return false;
        if (typeof row.id !== "string" || !uuid.test(row.id) || typeof row.created_at !== "string") return false;
        const age = time - Date.parse(row.created_at);
        return age >= 0 && age <= 48 * 60 * 60 * 1000;
      })
      .sort((a, b) => Date.parse(String(b.created_at)) - Date.parse(String(a.created_at)))
      .filter(row => {
        const key = String(row.id);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .slice(0, 10)
      .map(row => project(row, reportFields));
    return reply({ resort_id: id, live: live && project(live, liveFields), reports }, 200);
  } catch {
    return unavailable();
  }
}
