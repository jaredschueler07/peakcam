import { TIMELAPSE_BUCKET, publicTimelapseUrl } from "@/lib/cam-timelapse";

export const dynamic = "force-dynamic";
const cache = { "Cache-Control": "private, no-store, max-age=0" };
const missing = () => new Response(null, { status: 404, headers: cache });

// Never sign a URL. Every request, including every range, must pass a fresh
// anonymous read against the parent-filtered view before reading private bytes.
export async function GET(request: Request, context: { params: Promise<{ path: string[] }> }) {
  const { path } = await context.params;
  const [slug, cam, file] = path;
  if (path.length !== 3 || !/^[a-z0-9_-]{1,120}$/.test(slug) ||
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(cam) ||
    !/^(24h|storm-\d{4}-\d{2}-\d{2})\.(mp4|jpg)$/.test(file)) return missing();
  const range = request.headers.get("range");
  if (range && !/^bytes=(?:\d{1,10}-\d{0,10}|-\d{1,10})$/.test(range)) return missing();
  const base = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!base || !anon || !key) return missing();
  const object = path.join("/");
  const poster = file.endsWith(".jpg");
  const field = poster ? "poster_url" : "url";
  const filter = file.startsWith("24h") ? "window=eq.24h" : "window=eq.storm&storm_date=eq." + file.slice(6, 16);
  const opts = { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20_000) } as const;
  try {
    const check = await fetch(`${base}/rest/v1/cam_timelapse_current?select=${field}&cam_id=eq.${cam}&${filter}&limit=1`, {
      ...opts, headers: { apikey: anon, authorization: "Bearer " + anon },
    });
    if (!check.ok) return missing();
    const [row] = await check.json();
    if (row?.[field]?.split("?")[0] !== publicTimelapseUrl(object)) return missing();
    const media = await fetch(`${base}/storage/v1/object/authenticated/${TIMELAPSE_BUCKET}/${object}`, {
      ...opts, headers: { apikey: key, authorization: "Bearer " + key, ...(range ? { range } : {}) },
    });
    if (media.status !== 200 && media.status !== 206) {
      await media.body?.cancel();
      return missing();
    }
    const headers = new Headers({ ...cache, "Content-Type": poster ? "image/jpeg" : "video/mp4", "X-Content-Type-Options": "nosniff" });
    for (const name of ["content-length", "content-range", "accept-ranges"]) {
      const value = media.headers.get(name);
      if (value) headers.set(name, value);
    }
    return new Response(media.body, { status: media.status, headers });
  } catch { return missing(); }
}
