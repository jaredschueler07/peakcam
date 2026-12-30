import { createSupabaseServerClient } from "@/lib/supabase-server";
import { deletionResponse } from "./deletion";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return deletionResponse(request, createSupabaseServerClient);
}

export function POST(request: Request) {
  return deletionResponse(request, createSupabaseServerClient);
}
