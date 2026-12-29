import { appleResponse } from "../mobile-links";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return appleResponse(request, process.env.PEAKCAM_APPLE_APP_ID_PREFIX);
}
