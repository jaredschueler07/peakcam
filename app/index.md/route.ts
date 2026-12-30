import { SITE_URL } from "@/lib/site";
import { withCurrentSnow } from "@/lib/depth-display";
import { loadPublicApiCatalog } from "@/lib/public-api/data";
import { indexMarkdown, markdownPageHeaders } from "@/lib/public-api/markdown-page";
import { serializeResortList } from "@/lib/public-api/serialize";

// GET /index.md — the site as one markdown document: a dated summary, the
// best Snow Scores, the measured 24 h leaders, state hubs, and every
// machine-readable entry point.
// Same caching posture as the per-resort alternate (GET only, ISR 900 s).
export const revalidate = 900;

export async function GET(): Promise<Response> {
  const catalog = await loadPublicApiCatalog();
  const resorts = catalog.resorts.map((resort) => withCurrentSnow(resort, catalog.now));
  const list = serializeResortList(resorts, { now: catalog.now, openings: catalog.openings, operators: catalog.operatorStatus ?? null, ...(catalog.scores !== undefined ? { scores: catalog.scores } : {}) });
  return new Response(indexMarkdown(list), { headers: markdownPageHeaders(`${SITE_URL}/`) });
}
