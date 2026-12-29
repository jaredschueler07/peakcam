import { androidResponse } from "../mobile-links";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return androidResponse(request, process.env.PEAKCAM_PLAY_APP_SIGNING_SHA256);
}
