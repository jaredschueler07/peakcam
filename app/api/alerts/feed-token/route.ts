import { NextRequest, NextResponse } from "next/server";
import { hashToken, isManageToken, issueToken } from "@/lib/alerts/capabilities";
import { feedUrlsFor } from "@/lib/alerts/manage";
import { serviceFetch } from "@/lib/alerts/service-fetch";

// Mint/rotate and revoke both require the current management capability.
// Only the digest goes into storage, so readers get a link once per rotation.
export async function POST(request: NextRequest) {
  const input = await request.json().catch(() => null);
  if (typeof input?.token !== "string" || !isManageToken(input.token) ||
      (input.action !== "rotate" && input.action !== "revoke")) {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }
  const token = input.action === "rotate" ? issueToken("f") : null;
  const resp = await serviceFetch("/alert_subscribers?manage_token=eq." + input.token + "&select=id", {
    method: "PATCH",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify({ feed_token_hash: token && hashToken(token) }),
  });
  if (!resp.ok) return NextResponse.json({ error: "Cannot update feed links" }, { status: 503 });
  const [updated] = await resp.json();
  if (!updated) return NextResponse.json({ error: "Invalid management link" }, { status: 404 });
  return NextResponse.json({ feeds: token && feedUrlsFor(token) }, {
    headers: { "Cache-Control": "private, no-store" },
  });
}
