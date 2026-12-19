import { NextRequest, NextResponse } from "next/server";
import { sendWelcomeEmail, sendManageLinkEmail } from "@/lib/email";
import { handleSubscribe, type SubscribeDeps } from "@/lib/alerts/subscribe-core";
import { inList, isTimeoutError, SERVICE_TIMEOUT, serviceFetch } from "@/lib/alerts/service-fetch";
import { reserveMail } from "@/lib/alerts/mail-admission";

const deps: Omit<SubscribeDeps, "reserve"> = {
  async findActiveResorts(resortIds) {
    // Caller-supplied strings going into a service-role PostgREST filter —
    // inList quotes and encodes them so none can escape the `in.(…)` operand.
    const resp = await serviceFetch(
      `/resorts?id=in.(${inList(resortIds)})&select=id,name&is_active=eq.true`
    );
    return resp.ok ? await resp.json() : [];
  },

  sendWelcomeEmail,
  sendManageLinkEmail,
  logError: (message) => console.error(message),
};

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => null);
  try {
    const { status, body: json } = await handleSubscribe(body, {
      ...deps, reserve: (email, prefs) => reserveMail(email, prefs, request.headers),
    });
    return NextResponse.json(json, { status });
  } catch (err) {
    // A serviceFetch timeout propagates out of the deps above; report it as
    // such instead of letting the caller's spinner run to the function limit.
    if (isTimeoutError(err)) {
      return NextResponse.json(SERVICE_TIMEOUT.body, { status: SERVICE_TIMEOUT.status });
    }
    return NextResponse.json({ error: "Alerts are temporarily unavailable" }, { status: 503 });
  }
}
