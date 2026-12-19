// Server routes and server-rendered report lists only. Never reuse a user's
// cookie-bound client for admission or pass service credentials to the browser.
import { createClient } from "@supabase/supabase-js";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { NextResponse, type NextRequest } from "next/server";

export function reportClient(fetchImpl?: typeof fetch) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: fetchImpl },
  });
}

const DAY_MS = 86_400_000;
const COOKIE = "__Host-peakcam-report";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function reportIdentity(req: NextRequest, now = Date.now()) {
  const secret = process.env.CAM_REPORT_SALT;
  // Vercel overwrites this at ingress. Never accept forwarded headers when
  // deployed behind an unknown proxy or when the trusted value is absent.
  const ip = process.env.VERCEL === "1"
    ? req.headers.get("x-vercel-forwarded-for")?.trim()
    : process.env.NODE_ENV === "development" ? "127.0.0.1" : null;
  if (!secret || !ip || !isIP(ip) || ip.includes("%")) return null;

  const digest = (value: string) => createHmac("sha256", secret).update(value).digest("hex");
  const token = req.cookies.get(COOKIE)?.value ?? "";
  const [id, expires, signature, extra] = token.split(".");
  const valid = extra === undefined && UUID.test(id) && /^\d{13}$/.test(expires)
    && Number(expires) > now && /^[0-9a-f]{64}$/.test(signature)
    && timingSafeEqual(Buffer.from(signature), Buffer.from(digest(`report-cookie:${id}.${expires}`)));
  const session = valid ? id : randomUUID();
  const payload = `${session}.${now + DAY_MS}`;
  const day = Math.floor(now / DAY_MS);
  // Compare yesterday's key too, so midnight UTC does not reset a rolling cap.
  return {
    keys: {
      p_session: session,
      p_ip: digest(`report-ip:${day}:${ip}`),
      p_previous_ip: digest(`report-ip:${day - 1}:${ip}`),
    },
    success(status: number) {
      const response = NextResponse.json({ ok: true }, { status, headers: { "Cache-Control": "no-store" } });
      if (!valid) response.cookies.set(COOKIE, `${payload}.${digest("report-cookie:" + payload)}`, {
        secure: true, httpOnly: true, sameSite: "lax", path: "/", maxAge: DAY_MS / 1000,
      });
      return response;
    },
  };
}

export function unavailable() {
  return NextResponse.json({ error: "Reporting is temporarily unavailable." }, { status: 503 });
}
